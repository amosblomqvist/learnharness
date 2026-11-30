import * as fs from "node:fs";
import { emit } from "../../core/events.ts";
import { runPieces } from "./engine.ts";
import { PIECES, type Piece, type PieceId, type PieceStatus } from "./manifest.ts";
import { runtimePaths, runtimeRoot, runtimeSupported, type RuntimePaths } from "./paths.ts";

/**
 * The one setup job per process: installs every piece in the background and
 * keeps a status the UI reads. State lives on globalThis so dev hot reloads
 * and Next's separate module graphs share one job (and so one download).
 */

export type Feature = "practice" | "videos" | "dictation";

export type RuntimeStatus = {
	supported: boolean;
	/** False until every piece's state is known; the UI shows nothing before then. */
	checked: boolean;
	pieces: PieceStatus[];
	doneBytes: number;
	totalBytes: number;
	ready: Record<Feature, boolean>;
	percent: Record<Feature, number>;
};

const FEATURES: Record<Feature, PieceId[]> = {
	practice: ["tex"],
	videos: ["tex", "uv", "python", "video-env", "kokoro", "ffmpeg"],
	dictation: ["uv", "python", "whisper"],
};

export type SetupOptions = {
	env?: NodeJS.ProcessEnv;
	pieces?: Piece[];
	/** Test seam: pretend to be (un)supported hardware. */
	supported?: boolean;
	/** Test seam: the engine's pause between tries. */
	retryDelaysMs?: number[];
};

type Job = {
	supported: boolean;
	skip: boolean;
	pieces: Piece[];
	paths: RuntimePaths;
	statuses: PieceStatus[];
	/** Whether a background check was started (or a job ran) yet. */
	computed: boolean;
	/** Every piece's state is known. */
	checked: boolean;
	running: Promise<void> | null;
	abort: AbortController | null;
	signalsHooked: boolean;
	retryDelaysMs?: number[];
};

const g = globalThis as typeof globalThis & { __jltRuntime?: Job };

const missing = (pieces: Piece[]): PieceStatus[] => pieces.map((p) => ({ id: p.id, label: p.label, state: "missing", doneBytes: 0, totalBytes: p.bytes }));

function job(o: SetupOptions = {}): Job {
	if (g.__jltRuntime) return g.__jltRuntime;
	const env = o.env ?? process.env;
	const pieces = o.pieces ?? PIECES;
	return (g.__jltRuntime = {
		supported: o.supported ?? runtimeSupported(),
		skip: Boolean(env.CI) || (env.NODE_ENV === "test" && !o.pieces),
		pieces,
		paths: runtimePaths(runtimeRoot(env)),
		statuses: missing(pieces),
		computed: false,
		checked: false,
		running: null,
		abort: null,
		signalsHooked: false,
		retryDelaysMs: o.retryDelaysMs,
	});
}

function set(j: Job, statuses: PieceStatus[], checked = j.checked): void {
	j.statuses = statuses;
	j.computed = true;
	j.checked = checked;
	emit("runtime-changed", {});
}

/** Detached children (tlmgr, uv) ignore the terminal's Ctrl-C, so abort them
 *  ourselves, then let the signal's default behavior go on. */
function hookSignals(j: Job): void {
	if (j.signalsHooked) return;
	j.signalsHooked = true;
	for (const sig of ["SIGINT", "SIGTERM"] as const) {
		process.once(sig, () => {
			j.abort?.abort();
			if (process.listenerCount(sig) === 0) process.kill(process.pid, sig);
		});
	}
}

function run(j: Job): void {
	if (!j.supported || j.skip || j.running) return;
	const abort = (j.abort = new AbortController());
	hookSignals(j);
	j.running = runPieces(j.pieces, { paths: j.paths, signal: abort.signal, retryDelaysMs: j.retryDelaysMs, onStatus: (s, checked) => set(j, s, checked) })
		.then((s) => set(j, s, true))
		.catch((err) => {
			console.error("[runtime] setup failed:", err);
			const error = err instanceof Error ? err.message : String(err);
			set(j, j.statuses.map((p) => (p.state === "ready" ? p : { ...p, state: "failed", error })), true);
		})
		.finally(() => {
			j.running = null;
		});
}

export function startRuntimeSetup(o: SetupOptions = {}): void {
	try {
		run(job(o));
	} catch (err) {
		console.error("[runtime] could not start setup:", err);
	}
}

/** Restarts the job; the engine skips pieces that are already ready. */
export function retryRuntimeSetup(): void {
	try {
		run(job());
	} catch (err) {
		console.error("[runtime] could not retry setup:", err);
	}
}

/** Resolves when no job is running (tests, shutdown). */
export async function runtimeSetupIdle(): Promise<void> {
	while (g.__jltRuntime?.running) await g.__jltRuntime.running;
}

function readState(file: string): Record<string, unknown> {
	try {
		const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
		return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

/** Reads state.json and verifies each piece; installs nothing. Skipped while a
 *  job runs (its own statuses are fresher) and on unsupported machines. */
export async function refreshRuntimeStatus(): Promise<RuntimeStatus> {
	const j = job();
	if (j.supported && !j.running) {
		const state = readState(j.paths.state);
		const next = missing(j.pieces);
		for (const [i, piece] of j.pieces.entries()) {
			if (state[piece.id] === piece.version && (await piece.verify(j.paths).catch(() => false))) {
				next[i] = { ...next[i]!, state: "ready", doneBytes: piece.bytes };
			}
			// A job may have started meanwhile; its statuses win.
			if (j.running) break;
			set(j, [...next], i === j.pieces.length - 1);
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

function summarize(j: Job): RuntimeStatus {
	const ready = {} as Record<Feature, boolean>;
	const percent = {} as Record<Feature, number>;
	for (const [feature, ids] of Object.entries(FEATURES) as [Feature, PieceId[]][]) {
		const group = j.statuses.filter((s) => ids.includes(s.id));
		const total = group.reduce((n, s) => n + s.totalBytes, 0);
		const done = group.reduce((n, s) => n + (s.state === "ready" ? s.totalBytes : Math.min(s.doneBytes, s.totalBytes)), 0);
		ready[feature] = group.length > 0 && group.every((s) => s.state === "ready");
		percent[feature] = ready[feature] ? 100 : total ? Math.min(99, Math.round((100 * done) / total)) : 0;
	}
	return {
		supported: j.supported,
		checked: !j.supported || j.checked,
		pieces: j.statuses.map((s) => ({ ...s })),
		doneBytes: j.statuses.reduce((n, s) => n + s.doneBytes, 0),
		totalBytes: j.statuses.reduce((n, s) => n + s.totalBytes, 0),
		ready,
		percent,
	};
}
