import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import { REASON_LABELS, withLegacyState, type InstallCtx, type Piece, type PieceStatus } from "./manifest.ts";
import type { RuntimePaths } from "./paths.ts";
import { installerEnv } from "./pieces/common.ts";

/**
 * Installs pieces into the runtime folder, one at a time, under a lock that
 * every server sharing the folder respects. A piece builds inside
 * `staging/<id>` and moves its result into place itself as its last step; it
 * counts as ready only once `verify` passes and `state.json` holds its version.
 * Partial downloads (`<file>.part`) survive in the stage, so the next try or
 * the next run resumes them. A piece that would leave too little disk space
 * fails before it starts, and every failure carries a short `reason` for the UI.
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
	/** Free bytes on the volume holding `dir` (test seam). */
	freeBytes?: (dir: string) => number;
};

const TRIES = 3;
const RETRY_DELAYS_MS = [2000, 10_000];
const LOCK_POLL_MS = 2000;
const PROGRESS_EVERY_MS = 500;
/** A lock file still empty after this long was left by a process that died while taking it. */
const EMPTY_LOCK_STALE_MS = 10_000;
const PARTIAL = ".part";
/** Space a piece needs before it starts: twice its download (archive plus unpacked) and 2 GB to spare. */
const SPARE_BYTES = 2e9;

const NO_INTERNET = "No internet connection.";
const NO_SPACE = "Not enough disk space.";
/** Node's and undici's network error codes, and fetch's own messages ("terminated": the body was cut off). */
const NETWORK_CODES = /\b(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)\b|fetch failed/;
const NETWORK_MESSAGES = new Set(["terminated"]);
/** What uv, pip, huggingface_hub, tlmgr and curl print when the network is down. */
const CHILD_NETWORK = /failed to fetch|connection refused|could not resolve host|name or service not known|nodename nor servname|network is unreachable|timed out|temporary failure in name resolution|ConnectionError|MaxRetryError|unable to download/i;
const DISK_FULL = /\bENOSPC\b|No space left on device/i;
/** Thrown by the video env on older macOS; shown as is. */
const OLD_MACOS = "Videos need macOS 14 or later.";

/** The messages, codes and child stderr of an error, its causes and an AggregateError's errors. */
function errorParts(error: unknown): { texts: string[]; stderr: string[] } {
	const texts: string[] = [];
	const stderr: string[] = [];
	const queue: unknown[] = [error];
	for (let n = 0; queue.length > 0 && n < 20; n++) {
		const e = queue.shift();
		if (e == null) continue;
		if (typeof e !== "object") {
			texts.push(String(e));
			continue;
		}
		const x = e as { message?: unknown; code?: unknown; stderr?: unknown; cause?: unknown; errors?: unknown };
		texts.push(String(x.message ?? ""), String(x.code ?? ""));
		if (typeof x.stderr === "string") stderr.push(x.stderr);
		queue.push(x.cause);
		if (Array.isArray(x.errors)) queue.push(...x.errors);
	}
	return { texts, stderr };
}

/** The one short line the UI shows under `Setup failed · Retry`. Looks through
 *  the error, its codes, its causes (fetch hides the network code there) and a
 *  failed child's whole stderr. */
export function classifyFailure(error: unknown, piece: Pick<Piece, "id">): string {
	const { texts, stderr } = errorParts(error);
	const text = texts.join("\n");
	if (texts.includes(OLD_MACOS)) return OLD_MACOS;
	if (DISK_FULL.test(text) || stderr.some((t) => DISK_FULL.test(t))) return NO_SPACE;
	if (NETWORK_CODES.test(text) || texts.some((t) => NETWORK_MESSAGES.has(t))) return NO_INTERNET;
	if (stderr.some((t) => CHILD_NETWORK.test(t))) return NO_INTERNET;
	return `Couldn't install ${REASON_LABELS[piece.id]}.`;
}

function freeBytes(dir: string): number {
	try {
		const s = fs.statfsSync(dir);
		return s.bavail * s.bsize;
	} catch {
		return Infinity; // unknown: let the install try
	}
}

export async function runPieces(pieces: Piece[], o: RunOptions): Promise<PieceStatus[]> {
	const statuses: PieceStatus[] = pieces.map((p) => ({ id: p.id, label: p.label, state: "missing", doneBytes: 0, totalBytes: p.bytes }));
	let checked = false;
	const emit = () => o.onStatus(statuses.map((x) => ({ ...x })), checked);
	/** Read-only: state.json plus each piece's own verify. Safe without the lock. */
	const checkAll = async () => {
		const state = withLegacyState(readState(o.paths.state), pieces);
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
	delete s.error;
	delete s.reason;
	if ((o.freeBytes ?? freeBytes)(o.paths.root) < piece.bytes * 2 + SPARE_BYTES) {
		s.state = "failed";
		s.doneBytes = 0;
		s.error = s.reason = NO_SPACE;
		return emit();
	}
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
				s.reason = classifyFailure(error, piece);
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
			// Keep fetch's own message ("fetch failed") and the error itself: its cause holds the network code.
			const message = error instanceof Error ? error.message : String(error);
			const cause = error instanceof Error ? (error.cause as { message?: unknown; code?: unknown } | undefined) : undefined;
			const detail = String(cause?.message || cause?.code || "");
			throw new Error(`download failed for ${name}: ${message}${detail ? `: ${detail}` : ""}`, { cause: error });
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
		const child = spawn(cmd, args, { cwd, env: installerEnv(process.env, o.paths), stdio: ["ignore", "ignore", "pipe"], detached: true });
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
			// The whole stderr rides along, so classifyFailure can spot a network error above the last line.
			reject(Object.assign(new Error(last ?? `${path.basename(cmd)} exited with ${code ?? signal}`), { stderr }));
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
				fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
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

/** A lock's owner: `{pid, startedAt}`, or a bare PID from older versions. */
function lockOwner(text: string): { pid: number; startedAt?: number } | null {
	try {
		const value: unknown = JSON.parse(text);
		if (typeof value === "number") return { pid: value };
		if (value && typeof value === "object") {
			const { pid, startedAt } = value as { pid?: unknown; startedAt?: unknown };
			if (typeof pid === "number") return { pid, startedAt: typeof startedAt === "number" ? startedAt : undefined };
		}
	} catch {
		// not JSON
	}
	return null;
}

/** Stale when its process is gone, or when it was taken before this boot (the
 *  PID may since belong to something else). A bare-PID lock is stale only when
 *  its process is gone. */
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
	const owner = lockOwner(text);
	if (!owner || !Number.isInteger(owner.pid) || owner.pid <= 0) return true;
	if (owner.startedAt !== undefined && owner.startedAt < Date.now() - os.uptime() * 1000) return true;
	try {
		process.kill(owner.pid, 0);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ESRCH"; // EPERM: alive, someone else's
	}
}

/** Removes the lock if this process holds it. Synchronous, so a signal handler can call it. */
export function releaseLock(lock: string): void {
	try {
		if (lockOwner(fs.readFileSync(lock, "utf8").trim())?.pid === process.pid) fs.rmSync(lock, { force: true });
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
