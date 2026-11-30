import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import type { InstallCtx, Piece, PieceStatus } from "./manifest.ts";
import { runtimeEnv, type RuntimePaths } from "./paths.ts";

/**
 * Installs pieces into the runtime folder, one at a time, under a lock that
 * every server sharing the folder respects. A piece builds inside
 * `staging/<id>` and moves its result into place itself as its last step; it
 * counts as ready only once `verify` passes and `state.json` holds its version.
 * Partial downloads (`<file>.part`) survive in the stage, so the next try or
 * the next run resumes them.
 */

export type RunOptions = {
	paths: RuntimePaths;
	signal: AbortSignal;
	/** `checked` is false until every piece's state is known (ready or not), which
	 *  is learned piece by piece, each reported as soon as it is checked. */
	onStatus(s: PieceStatus[], checked: boolean): void;
	fetch?: typeof fetch;
	retryDelaysMs?: number[];
	/** How often a runner waiting on another live process's lock looks again. */
	lockPollMs?: number;
};

const TRIES = 3;
const RETRY_DELAYS_MS = [2000, 10_000];
const LOCK_POLL_MS = 2000;
const PROGRESS_EVERY_MS = 500;
/** A lock file still empty after this long was left by a process that died while taking it. */
const EMPTY_LOCK_STALE_MS = 10_000;
const PARTIAL = ".part";

export async function runPieces(pieces: Piece[], o: RunOptions): Promise<PieceStatus[]> {
	const statuses: PieceStatus[] = pieces.map((p) => ({ id: p.id, label: p.label, state: "missing", doneBytes: 0, totalBytes: p.bytes }));
	let checked = false;
	const emit = () => o.onStatus(statuses.map((x) => ({ ...x })), checked);
	/** Read-only: state.json plus each piece's own verify. Safe without the lock. */
	const checkAll = async () => {
		const state = readState(o.paths.state);
		for (const [i, piece] of pieces.entries()) {
			const s = statuses[i]!;
			const ready = state[piece.id] === piece.version && (await piece.verify(o.paths).catch(() => false));
			s.state = ready ? "ready" : "missing";
			s.doneBytes = ready ? piece.bytes : 0;
			if (i === pieces.length - 1) checked = true;
			emit();
		}
		if (pieces.length === 0) checked = true;
	};
	const whileWaiting = async () => {
		await checkAll();
		for (const s of statuses) if (s.state !== "ready") s.state = "waiting";
		emit();
	};
	if (!(await takeLock(o, whileWaiting))) {
		if (statuses.some((s) => s.state === "waiting")) {
			for (const s of statuses) if (s.state === "waiting") s.state = "missing";
			emit();
		}
		return statuses;
	}
	try {
		await checkAll();
		for (const [i, piece] of pieces.entries()) {
			const s = statuses[i]!;
			if (s.state === "ready") continue;
			if (o.signal.aborted) break;
			const blocked = piece.needs.some((id) => {
				const need = statuses.find((x) => x.id === id)?.state;
				return need === "failed" || need === "skipped";
			});
			if (blocked) {
				s.state = "skipped";
				emit();
				continue;
			}
			await install(piece, s, o, emit);
		}
	} finally {
		releaseLock(o.paths.lock);
	}
	return statuses;
}

async function install(piece: Piece, s: PieceStatus, o: RunOptions, emit: () => void): Promise<void> {
	const delays = o.retryDelaysMs ?? RETRY_DELAYS_MS;
	const stage = path.join(o.paths.staging, piece.id);
	s.state = "installing";
	s.doneBytes = 0;
	emit();
	for (let attempt = 1; ; attempt++) {
		try {
			o.signal.throwIfAborted();
			freshStage(stage);
			await piece.install(installCtx(s, stage, o, emit));
			if (!(await piece.verify(o.paths))) throw new Error(`${piece.label} failed its check after installing`);
			writeState(o.paths.state, piece.id, piece.version);
			fs.rmSync(stage, { recursive: true, force: true });
			s.state = "ready";
			s.doneBytes = s.totalBytes;
			return emit();
		} catch (error) {
			if (o.signal.aborted) {
				s.state = "missing";
				s.doneBytes = 0;
				return emit();
			}
			if (attempt >= TRIES) {
				s.state = "failed";
				s.error = error instanceof Error ? error.message : String(error);
				return emit();
			}
			await sleep(delays[attempt - 1] ?? 0, o.signal);
		}
	}
}

/** Empties the stage of everything but partial downloads, so a half-built piece never carries over. */
function freshStage(stage: string): void {
	fs.mkdirSync(stage, { recursive: true });
	for (const name of fs.readdirSync(stage)) {
		if (!name.endsWith(PARTIAL)) fs.rmSync(path.join(stage, name), { recursive: true, force: true });
	}
}

function installCtx(s: PieceStatus, stage: string, o: RunOptions, emit: () => void): InstallCtx {
	let lastProgressAt = 0;
	let downloaded = 0; // the expected bytes of this try's finished downloads
	const progress = (doneBytes: number) => {
		s.doneBytes = Math.min(Math.max(doneBytes, 0), s.totalBytes);
		const now = Date.now();
		if (now - lastProgressAt < PROGRESS_EVERY_MS) return;
		lastProgressAt = now;
		emit();
	};
	return {
		paths: o.paths,
		stage,
		signal: o.signal,
		progress,
		async download(url, sha256, bytes) {
			const file = await download(url, sha256, stage, o, (got) => progress(downloaded + Math.min(got, bytes)));
			downloaded += bytes;
			return file;
		},
		run: (cmd, args, ro) => run(cmd, args, ro?.cwd, o),
	};
}

/** Streams `url` to `<stage>/<basename>`, resuming `<basename>.part` with `Range`. */
async function download(url: string, sha256: string, stage: string, o: RunOptions, onBytes: (got: number) => void): Promise<string> {
	const name = path.basename(new URL(url).pathname);
	const file = path.join(stage, name);
	const partial = file + PARTIAL;
	const get = async (from: number): Promise<Response> => {
		try {
			return await (o.fetch ?? fetch)(url, { signal: o.signal, headers: from > 0 ? { Range: `bytes=${from}-` } : {} });
		} catch (error) {
			if (o.signal.aborted) throw error;
			const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error);
			throw new Error(`download failed for ${name}: ${cause}`);
		}
	};
	let have = fs.existsSync(partial) ? fs.statSync(partial).size : 0;
	let res = await get(have);
	if (res.status === 416) {
		// The partial file is no prefix of this download: start over.
		await res.body?.cancel();
		fs.rmSync(partial, { force: true });
		have = 0;
		res = await get(0);
	}
	if (!res.ok || !res.body) {
		await res.body?.cancel();
		throw new Error(`download failed for ${name}: HTTP ${res.status}`);
	}
	if (res.status !== 206) have = 0; // the server ignored the range
	const hash = createHash("sha256");
	if (have > 0) for await (const chunk of fs.createReadStream(partial)) hash.update(chunk as Buffer);
	const fd = fs.openSync(partial, have > 0 ? "a" : "w");
	try {
		if (have > 0) onBytes(have);
		for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
			fs.writeSync(fd, chunk);
			hash.update(chunk);
			have += chunk.length;
			onBytes(have);
		}
	} finally {
		fs.closeSync(fd);
	}
	if (hash.digest("hex") !== sha256.toLowerCase()) {
		fs.rmSync(partial, { force: true });
		throw new Error(`checksum mismatch for ${name}`);
	}
	fs.renameSync(partial, file);
	return file;
}

function run(cmd: string, args: string[], cwd: string | undefined, o: RunOptions): Promise<void> {
	return new Promise((resolve, reject) => {
		if (o.signal.aborted) return reject(o.signal.reason);
		// Its own process group, so an abort also ends what it starts.
		const child = spawn(cmd, args, { cwd, env: runtimeEnv(process.env, o.paths), stdio: ["ignore", "ignore", "pipe"], detached: true });
		let stderr = "";
		child.stderr.setEncoding("utf8").on("data", (c: string) => { stderr = (stderr + c).slice(-100_000); });
		const kill = () => { try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } };
		o.signal.addEventListener("abort", kill, { once: true });
		child.on("error", (error) => {
			o.signal.removeEventListener("abort", kill);
			reject(error);
		});
		child.on("close", (code, signal) => {
			o.signal.removeEventListener("abort", kill);
			if (code === 0) return resolve();
			if (o.signal.aborted) return reject(o.signal.reason);
			const last = stderr.trim().split("\n").filter(Boolean).at(-1);
			reject(new Error(last ?? `${path.basename(cmd)} exited with ${code ?? signal}`));
		});
	});
}

/** Waits for the lock (calling `onWaiting` once if another live process holds it); false when aborted. */
async function takeLock(o: RunOptions, onWaiting: () => Promise<void>): Promise<boolean> {
	let waiting = false;
	while (!o.signal.aborted) {
		if (tryLock(o.paths.lock)) return true;
		if (!waiting) {
			waiting = true;
			await onWaiting();
		}
		await sleep(o.lockPollMs ?? LOCK_POLL_MS, o.signal);
	}
	return false;
}

function tryLock(lock: string): boolean {
	fs.mkdirSync(path.dirname(lock), { recursive: true });
	for (let i = 0; i < 2; i++) {
		try {
			const fd = fs.openSync(lock, "wx");
			try {
				fs.writeSync(fd, String(process.pid));
			} finally {
				fs.closeSync(fd);
			}
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
		if (!lockIsStale(lock)) return false;
		fs.rmSync(lock, { force: true });
	}
	return false;
}

function lockIsStale(lock: string): boolean {
	let text: string;
	let age: number;
	try {
		text = fs.readFileSync(lock, "utf8").trim();
		age = Date.now() - fs.statSync(lock).mtimeMs;
	} catch {
		return true; // already gone
	}
	if (!text) return age > EMPTY_LOCK_STALE_MS; // its owner may be writing its PID right now
	const pid = Number(text);
	if (!Number.isInteger(pid) || pid <= 0) return true;
	try {
		process.kill(pid, 0);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ESRCH"; // EPERM: alive, someone else's
	}
}

function releaseLock(lock: string): void {
	try {
		if (fs.readFileSync(lock, "utf8").trim() === String(process.pid)) fs.rmSync(lock, { force: true });
	} catch {
		// already gone
	}
}

function readState(file: string): Record<string, string> {
	try {
		const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
		return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, string>) : {};
	} catch {
		return {};
	}
}

function writeState(file: string, id: string, version: string): void {
	writeFileAtomicSync(file, `${JSON.stringify({ ...readState(file), [id]: version }, null, "\t")}\n`);
}

/** Resolves after `ms`, or at once when `signal` aborts; leaves no timer behind. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) return resolve();
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
	});
}
