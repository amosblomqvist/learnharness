import * as fs from "node:fs";
import * as path from "node:path";
import { emit } from "../../core/events.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import { classifyFailure, releaseLock, runPieces } from "./engine.ts";
import { PIECES, withLegacyState, type Piece, type PieceId, type PieceStatus } from "./manifest.ts";
import { runtimePaths, runtimeRoot, runtimeSupported, type RuntimePaths } from "./paths.ts";
import { ownPieces, refreshOwnChecks } from "../own-tools.ts";

/**
 * The one setup job per process: installs the pieces of the features that are
 * wanted, in the background, and keeps a status the UI reads. Practice is
 * always wanted; videos, dictation and voice once requested (`requested.json`) or
 * once one of their own pieces is installed. A piece the user's own copy stands
 * in for (own-tools.ts) is never installed. State lives on globalThis so dev
 * hot reloads and Next's separate module graphs share one job (and so one
 * download).
 */

export type Feature = "practice" | "videos" | "dictation" | "voice";

export type RuntimeStatus = {
	supported: boolean;
	/** Setup never runs here (CI, tests): the UI shows nothing. */
	skipped: boolean;
	/** False until every wanted piece's state is known; the UI shows nothing before then. */
	checked: boolean;
	/** Every piece; those no wanted feature needs stay `missing`. */
	pieces: PieceStatus[];
	/** Over the wanted features' pieces only. */
	doneBytes: number;
	totalBytes: number;
	wanted: Record<Feature, boolean>;
	ready: Record<Feature, boolean>;
	percent: Record<Feature, number>;
	/** Why a wanted feature can't be used: its first failed piece's reason (Videos: TeX's too),
	 *  or `Your {item} no longer works: …` for an own copy that failed its check. */
	failure: Record<Feature, string | null>;
	/** What the UI shows for each feature (it renders from this, `percent` and `failure` only):
	 *  unavailable (unsupported or skipped), failed, ready, setting-up (something it lacks is
	 *  being installed), or needs-choice (it lacks something nothing will download yet). */
	stage: Record<Feature, FeatureStage>;
	/** Bytes of each feature's pieces that aren't ready yet (own copies never count): what it still has to download. */
	needBytes: Record<Feature, number>;
};

export type FeatureStage = "ready" | "setting-up" | "needs-choice" | "failed" | "unavailable";

/** What each feature downloads. Videos also need TeX, which practice brings. */
const FEATURES: Record<Feature, PieceId[]> = {
	practice: ["tex"],
	videos: ["uv", "python", "video-env", "kokoro", "ffmpeg"],
	dictation: ["uv", "python", "whisper-env", "whisper-model"],
	// ffmpeg converts the uploaded clip; the Whisper model (dictation's) times the words, and
	// downloads with the Dictation Python, so a Mac without dictation gets that too.
	voice: ["uv", "python", "ffmpeg", "whisper-env", "zonos-env", "zonos-model", "whisper-model"],
};
/** Installed pieces that mean a feature was asked for: its own, not the shared uv and Python,
 *  nor ffmpeg and the Whisper model, which voice installs too. */
const IMPLIED_BY: Record<Feature, PieceId[]> = {
	practice: [],
	videos: ["video-env", "kokoro"],
	dictation: ["whisper-env"],
	voice: ["zonos-env", "zonos-model"],
};
const REQUESTABLE = ["videos", "dictation", "voice"] as const;
export type RequestableFeature = (typeof REQUESTABLE)[number];
/** The envs uv and Python build for a feature. */
const ENVS_OF: Partial<Record<Feature, PieceId[]>> = { videos: ["video-env"], dictation: ["whisper-env"], voice: ["whisper-env", "zonos-env"] };
const BUILDERS: PieceId[] = ["uv", "python"];

/** Pieces own copies stand in for, each with why its copy failed its check (null: it works). */
type OwnPieces = ReadonlyMap<PieceId, string | null>;

/** Why `p` can't be installed now: a piece it needs is an own copy that failed its check
 *  (a model downloads with its feature's Python). Null when nothing stands in its way. */
function blockedBy(p: Piece, own: OwnPieces): string | null {
	for (const need of p.needs) {
		const reason = own.get(need);
		if (reason) return reason;
	}
	return null;
}

/** What a feature needs: uv and Python only while one of its envs is built for the user rather than their own copy. */
function featurePieces(feature: Feature, own: OwnPieces): PieceId[] {
	const built = (ENVS_OF[feature] ?? []).some((env) => !own.has(env));
	return FEATURES[feature].filter((id) => !BUILDERS.includes(id) || built);
}

export type SetupOptions = {
	env?: NodeJS.ProcessEnv;
	pieces?: Piece[];
	/** Test seam: pretend to be (un)supported hardware. */
	supported?: boolean;
	/** Test seam: the engine's pause between tries. */
	retryDelaysMs?: number[];
	/** Test seam: how often a job waiting on another process's lock looks again. */
	lockPollMs?: number;
	/** Test seam: free bytes on the runtime's volume. */
	freeBytes?: (dir: string) => number;
	/** Test seam: the pieces the user's own copies stand in for, with their failed check's reason. */
	ownCopies?: () => OwnPieces;
	/** Test seam: checks every own copy again (Retry waits for it). */
	recheckOwn?: () => Promise<unknown>;
};

type Job = {
	supported: boolean;
	skip: boolean;
	pieces: Piece[];
	paths: RuntimePaths;
	statuses: PieceStatus[];
	/** Whether a background check was started (or a job ran) yet. */
	computed: boolean;
	/** Every wanted piece's state is known. */
	checked: boolean;
	running: Promise<void> | null;
	/** The pieces the running job installs. */
	runningFor: Set<PieceId>;
	/** A feature was requested mid-run: run once more when this one ends. */
	again: boolean;
	abort: AbortController | null;
	retryDelaysMs?: number[];
	lockPollMs?: number;
	freeBytes?: (dir: string) => number;
	ownPieces: () => OwnPieces;
	recheckOwn: () => Promise<unknown>;
};

const g = globalThis as typeof globalThis & { __jltRuntime?: Job; __jltRuntimeSignals?: Set<NodeJS.Signals> };

const missingStatus = (p: Piece): PieceStatus => ({ id: p.id, label: p.label, state: "missing", doneBytes: 0, totalBytes: p.bytes });
const skippedStatus = (p: Piece, reason: string): PieceStatus => ({ id: p.id, label: p.label, state: "skipped", doneBytes: 0, totalBytes: p.bytes, reason });
const ownStatus = (p: Piece, reason: string | null = null): PieceStatus =>
	reason
		? { id: p.id, label: p.label, state: "failed", doneBytes: 0, totalBytes: 0, own: true, error: reason, reason }
		: { id: p.id, label: p.label, state: "ready", doneBytes: 0, totalBytes: 0, own: true };

function job(o: SetupOptions = {}): Job {
	// A job left by a hot reload of older code lacks `recheckOwn`: start a fresh one (the lock keeps them apart).
	if (g.__jltRuntime?.recheckOwn) return g.__jltRuntime;
	const env = o.env ?? process.env;
	const pieces = o.pieces ?? PIECES;
	return (g.__jltRuntime = {
		supported: o.supported ?? runtimeSupported(),
		skip: Boolean(env.CI) || (env.NODE_ENV === "test" && !o.pieces),
		pieces,
		paths: runtimePaths(runtimeRoot(env)),
		statuses: pieces.map(missingStatus),
		computed: false,
		checked: false,
		running: null,
		runningFor: new Set(),
		again: false,
		abort: null,
		retryDelaysMs: o.retryDelaysMs,
		lockPollMs: o.lockPollMs,
		freeBytes: o.freeBytes,
		ownPieces: o.ownCopies ?? ownPieces,
		recheckOwn: o.recheckOwn ?? refreshOwnChecks,
	});
}

function readJson(file: string): unknown {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}

function readState(file: string): Record<string, unknown> {
	const value = readJson(file);
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const requestedFile = (p: RuntimePaths) => path.join(p.root, "requested.json");

/** `requested.json`: `{"features": [...]}`; anything else reads as no requests. */
function readRequested(p: RuntimePaths): Set<RequestableFeature> {
	const value = readJson(requestedFile(p));
	const list = value && typeof value === "object" ? (value as { features?: unknown }).features : null;
	return new Set(Array.isArray(list) ? REQUESTABLE.filter((f) => list.includes(f)) : []);
}

/** Which features are wanted and the pieces they need (`ids`), for the status: requested, or
 *  implied by an installed piece or an own copy of one of theirs. Which pieces to install
 *  (`pieces`): only for features requested or implied by an installed piece, since an own copy
 *  never starts a download (R-A7); never own copies, nor pieces behind an own copy that failed its check. */
function wantedNow(j: Job): { features: Record<Feature, boolean>; ids: Set<PieceId>; pieces: Piece[]; own: OwnPieces } {
	const own = j.ownPieces();
	const features: Record<Feature, boolean> = { practice: false, videos: false, dictation: false, voice: false };
	const downloads: Record<Feature, boolean> = { ...features };
	if (j.supported) {
		const state = withLegacyState(readState(j.paths.state), j.pieces);
		const requested = readRequested(j.paths);
		features.practice = downloads.practice = true;
		for (const f of REQUESTABLE) {
			downloads[f] = requested.has(f) || IMPLIED_BY[f].some((id) => state[id] !== undefined);
			features[f] = downloads[f] || IMPLIED_BY[f].some((id) => own.has(id));
		}
	}
	const needed = (want: Record<Feature, boolean>) => new Set((Object.keys(FEATURES) as Feature[]).filter((f) => want[f]).flatMap((f) => featurePieces(f, own)));
	const install = needed(downloads);
	return { features, ids: needed(features), pieces: j.pieces.filter((p) => install.has(p.id) && !own.has(p.id) && !blockedBy(p, own)), own };
}

function set(j: Job, statuses: PieceStatus[], checked = j.checked): void {
	j.statuses = statuses;
	j.computed = true;
	j.checked = checked;
	emit("runtime-changed", {});
}

/** Takes in the engine's statuses for its pieces. While the engine is still
 *  checking, a piece already known ready stays ready instead of flickering. */
function merge(j: Job, from: PieceStatus[], checked: boolean): void {
	const byId = new Map(from.map((s) => [s.id, s]));
	const next = j.statuses.map((old) => {
		const s = byId.get(old.id);
		if (!s) return old;
		return !checked && old.state === "ready" && s.state === "missing" ? old : s;
	});
	set(j, next, j.checked || checked);
}

/** Detached children (tlmgr, uv) ignore the terminal's Ctrl-C, so abort them
 *  ourselves and release the lock (the process may be gone before the job's
 *  own cleanup runs), then let the signal's default behavior go on. Hooked once
 *  per process, for whichever job is current. */
function hookSignals(): void {
	const hooked = (g.__jltRuntimeSignals ??= new Set());
	for (const sig of ["SIGINT", "SIGTERM"] as const) {
		if (hooked.has(sig)) continue;
		hooked.add(sig);
		process.once(sig, () => {
			hooked.delete(sig);
			const j = g.__jltRuntime;
			j?.abort?.abort();
			if (j) releaseLock(j.paths.lock);
			if (process.listenerCount(sig) === 0) process.kill(process.pid, sig);
		});
	}
}

function run(j: Job): void {
	if (!j.supported || j.skip || j.running) return;
	const { pieces, own } = wantedNow(j);
	const ids = new Set(pieces.map((p) => p.id));
	// Own copies are ready; pieces nothing wanted needs are missing; the rest keep what is known.
	j.statuses = j.pieces.map((p, i) => (own.has(p.id) ? ownStatus(p, own.get(p.id)) : !ids.has(p.id) ? missingStatus(p) : j.statuses[i]?.own ? missingStatus(p) : j.statuses[i]!));
	if (pieces.length === 0) return set(j, j.statuses, true);
	const abort = (j.abort = new AbortController());
	hookSignals();
	j.runningFor = ids;
	j.running = runPieces(pieces, {
		paths: j.paths, signal: abort.signal, retryDelaysMs: j.retryDelaysMs, lockPollMs: j.lockPollMs, freeBytes: j.freeBytes,
		onStatus: (s, checked) => merge(j, s, checked),
	})
		.then((s) => merge(j, s, true))
		.catch((err) => {
			console.error("[runtime] setup failed:", err);
			const error = err instanceof Error ? err.message : String(err);
			set(j, j.statuses.map((s) => {
				const piece = pieces.find((p) => p.id === s.id);
				return !piece || s.state === "ready" ? s : { ...s, state: "failed", error, reason: classifyFailure(err, piece) };
			}), true);
		})
		.finally(() => {
			j.running = null;
			j.runningFor = new Set();
			if (j.again && !abort.signal.aborted) {
				j.again = false;
				safeRun(j, "run the follow-up setup");
			}
		});
}

/** `run`, but a throw is logged and shown as failed pieces. What is wanted may be
 *  the thing that failed to read, so every piece not ready (and not an own copy) fails. */
function safeRun(j: Job, what: string): void {
	try {
		run(j);
	} catch (err) {
		console.error(`[runtime] could not ${what}:`, err);
		const error = err instanceof Error ? err.message : String(err);
		set(j, j.statuses.map((s) => {
			const piece = j.pieces.find((p) => p.id === s.id);
			return !piece || s.state === "ready" ? s : { ...s, state: "failed", doneBytes: 0, error, reason: classifyFailure(err, piece) };
		}), true);
	}
}

export function startRuntimeSetup(o: SetupOptions = {}): void {
	try {
		safeRun(job(o), "start setup");
	} catch (err) {
		console.error("[runtime] could not start setup:", err);
	}
}

/** Records that the user wants `feature` (kept across restarts) and installs its
 *  pieces: now, or right after the running job, in this same process. Does
 *  nothing where setup never runs (unsupported, CI, tests). */
export function requestFeature(feature: Feature): void {
	try {
		const j = job();
		if (!j.supported || j.skip) return;
		const requested = readRequested(j.paths);
		// Practice is always wanted: nothing to record, but what it lacks is installed (an own LaTeX switched back to the download).
		if (feature !== "practice" && !requested.has(feature)) {
			requested.add(feature);
			fs.mkdirSync(j.paths.root, { recursive: true });
			writeFileAtomicSync(requestedFile(j.paths), `${JSON.stringify({ features: REQUESTABLE.filter((f) => requested.has(f)) }, null, "\t")}\n`);
		}
		if (!j.running) safeRun(j, "start the requested setup");
		else if (wantedNow(j).pieces.some((p) => !j.runningFor.has(p.id))) j.again = true;
		emit("runtime-changed", {}); // `wanted` changed
	} catch (err) {
		console.error("[runtime] could not request setup:", err);
	}
}

/** Checks the user's own copies again, then restarts the job for the wanted pieces (the engine
 *  skips pieces that are already ready), so a fixed copy unblocks its pieces in one Retry. */
export async function retryRuntimeSetup(): Promise<void> {
	try {
		const j = job();
		await j.recheckOwn().catch((err: unknown) => console.error("[runtime] could not check own copies:", err));
		safeRun(j, "retry setup");
	} catch (err) {
		console.error("[runtime] could not retry setup:", err);
	}
}

/** Resolves when no job is running (tests, shutdown). */
export async function runtimeSetupIdle(): Promise<void> {
	while (g.__jltRuntime?.running) await g.__jltRuntime.running;
}

/** Reads state.json and verifies each wanted piece; installs nothing. Skipped
 *  while a job runs (its own statuses are fresher) and on unsupported machines. */
export async function refreshRuntimeStatus(): Promise<RuntimeStatus> {
	const j = job();
	if (j.supported && !j.running) {
		const state = withLegacyState(readState(j.paths.state), j.pieces);
		const { pieces, own } = wantedNow(j);
		const next = j.pieces.map((p) => (own.has(p.id) ? ownStatus(p, own.get(p.id)) : missingStatus(p)));
		if (pieces.length === 0) set(j, next, true);
		for (const [n, piece] of pieces.entries()) {
			const i = j.pieces.indexOf(piece);
			if (state[piece.id] === piece.version && (await piece.verify(j.paths).catch(() => false))) {
				next[i] = { ...next[i]!, state: "ready", doneBytes: piece.bytes };
			}
			// A job may have started meanwhile; its statuses win.
			if (j.running) break;
			set(j, [...next], n === pieces.length - 1);
		}
	}
	return summarize(j);
}

/** Cheap and synchronous: the cached statuses. The first call with no job also
 *  kicks off one background check (verify spawns processes), which emits
 *  `runtime-changed` when it lands. */
export function runtimeStatus(): RuntimeStatus {
	const j = job();
	if (!j.computed && !j.running && j.supported) {
		j.computed = true;
		void refreshRuntimeStatus().catch((err) => console.error("[runtime] status check failed:", err));
	}
	return summarize(j);
}

const doneOf = (s: PieceStatus) => (s.state === "ready" ? s.totalBytes : Math.min(s.doneBytes, s.totalBytes));

function summarize(j: Job): RuntimeStatus {
	const { features: wanted, ids: needed, pieces, own } = wantedNow(j);
	// Own copies as their last check left them; a wanted piece behind a failed own copy is skipped
	// with its reason; a piece no longer pointed at an own copy is missing until a job looks.
	const statuses = j.statuses.map((s) => {
		const piece = j.pieces.find((p) => p.id === s.id);
		if (!piece) return { ...s };
		if (own.has(s.id)) return ownStatus(piece, own.get(s.id));
		const blocked = needed.has(s.id) ? blockedBy(piece, own) : null;
		if (blocked) return skippedStatus(piece, blocked);
		return s.own ? missingStatus(piece) : { ...s };
	});
	const ready = {} as Record<Feature, boolean>;
	const percent = {} as Record<Feature, number>;
	const failure = {} as Record<Feature, string | null>;
	const needBytes = {} as Record<Feature, number>;
	for (const feature of Object.keys(FEATURES) as Feature[]) {
		const ids = featurePieces(feature, own);
		const group = statuses.filter((s) => ids.includes(s.id));
		const total = group.reduce((n, s) => n + s.totalBytes, 0);
		const done = group.reduce((n, s) => n + doneOf(s), 0);
		needBytes[feature] = group.filter((s) => !own.has(s.id) && s.state !== "ready").reduce((n, s) => n + s.totalBytes, 0);
		ready[feature] = group.length > 0 && group.every((s) => s.state === "ready");
		percent[feature] = ready[feature] ? 100 : total ? Math.min(99, Math.round((100 * done) / total)) : 0;
		// Videos render with practice's TeX, so its failure is theirs too.
		const uses = feature === "videos" ? ["tex", ...ids] : ids;
		const failed = statuses.find((s) => uses.includes(s.id) && s.state === "failed");
		failure[feature] = wanted[feature] && failed ? (failed.reason ?? failed.error ?? null) : null;
	}
	ready.videos &&= ready.practice;
	if (!ready.videos) percent.videos = Math.min(percent.videos, 99);
	const installing = new Set(pieces.map((p) => p.id));
	const stage = {} as Record<Feature, FeatureStage>;
	for (const feature of Object.keys(FEATURES) as Feature[]) {
		// Its own pieces decide; Videos' borrowed TeX only once their own pieces are all there.
		const lackingOf = (ids: PieceId[]) => statuses.filter((s) => ids.includes(s.id) && !own.has(s.id) && s.state !== "ready");
		const lacking = lackingOf(featurePieces(feature, own));
		const waiting = lacking.length > 0 ? lacking : feature === "videos" ? lackingOf(["tex"]) : [];
		stage[feature] = !j.supported || j.skip ? "unavailable"
			: failure[feature] ? "failed"
			: ready[feature] ? "ready"
			: waiting.some((s) => installing.has(s.id)) ? "setting-up"
			: "needs-choice";
	}
	const counted = statuses.filter((s) => pieces.some((p) => p.id === s.id));
	return {
		supported: j.supported,
		skipped: j.skip,
		checked: !j.supported || j.checked,
		pieces: statuses,
		doneBytes: counted.reduce((n, s) => n + doneOf(s), 0),
		totalBytes: counted.reduce((n, s) => n + s.totalBytes, 0),
		wanted,
		ready,
		percent,
		failure,
		stage,
		needBytes,
	};
}
