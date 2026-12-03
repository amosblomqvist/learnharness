import type { Feature, FeatureStage, RuntimeStatus } from "../../core/runtime-status.ts";
export type { Feature, FeatureStage, RuntimeStatus } from "../../core/runtime-status.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { emit } from "../../core/events.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import { classifyFailure, releaseLock, runPieces } from "./engine.ts";
import { PIECES, type Piece, type PieceId, type PieceStatus } from "./manifest.ts";
import { runtimePaths, runtimeSupported, type RuntimePaths } from "./paths.ts";
import { ownPieces, refreshOwnChecks } from "../own-tools.ts";

// Practice is always wanted; other features once requested or once one of their own pieces is installed.
// State lives on globalThis so hot reloads and Next's separate module graphs share one job and one download.




// Videos also need TeX, which practice brings.
const FEATURES: Record<Feature, PieceId[]> = {
	practice: ["tex"],
	videos: ["uv", "python", "video-env", "kokoro", "ffmpeg"],
	dictation: ["uv", "python", "whisper-env", "whisper-model"],
	// ffmpeg converts the uploaded clip; the Whisper model (dictation's) times the words, and
	// downloads with the Dictation Python, so a Mac without dictation gets that too.
	voice: ["uv", "python", "ffmpeg", "whisper-env", "zonos-env", "zonos-model", "whisper-model"],
};
// Excludes shared pieces (uv, Python, ffmpeg, the Whisper model), which other features install too.
const IMPLIED_BY: Record<Feature, PieceId[]> = {
	practice: [],
	videos: ["video-env", "kokoro"],
	dictation: ["whisper-env"],
	voice: ["zonos-env", "zonos-model"],
};
const REQUESTABLE = ["videos", "dictation", "voice"] as const;
export type RequestableFeature = (typeof REQUESTABLE)[number];
const ENVS_OF: Partial<Record<Feature, PieceId[]>> = { videos: ["video-env"], dictation: ["whisper-env"], voice: ["whisper-env", "zonos-env"] };
const BUILDERS: PieceId[] = ["uv", "python"];

type OwnPieces = ReadonlyMap<PieceId, string | null>;

// A model downloads with its feature's Python, so a failed own Python blocks it.
function blockedBy(p: Piece, own: OwnPieces): string | null {
	for (const need of p.needs) {
		const reason = own.get(need);
		if (reason) return reason;
	}
	return null;
}

// uv and Python only while one of its envs is built rather than an own copy.
function featurePieces(feature: Feature, own: OwnPieces): PieceId[] {
	const built = (ENVS_OF[feature] ?? []).some((env) => !own.has(env));
	return FEATURES[feature].filter((id) => !BUILDERS.includes(id) || built);
}

// Bump whenever Job's fields change, so a job left by a hot reload of older code is replaced.
const JOB_SHAPE = 2;

type Job = {
	shape: number;
	supported: boolean;
	skip: boolean;
	pieces: Piece[];
	paths: RuntimePaths;
	statuses: PieceStatus[];
	computed: boolean;
	checked: boolean;
	running: Promise<void> | null;
	runningFor: Set<PieceId>;
	// A feature was requested mid-run: run once more when this one ends.
	again: boolean;
	abort: AbortController | null;
};

const g = globalThis as typeof globalThis & { __jltRuntime?: Job; __jltRuntimeSignals?: Set<NodeJS.Signals> };

const missingStatus = (p: Piece): PieceStatus => ({ id: p.id, label: p.label, state: "missing", doneBytes: 0, totalBytes: p.bytes });
const skippedStatus = (p: Piece, reason: string): PieceStatus => ({ id: p.id, label: p.label, state: "skipped", doneBytes: 0, totalBytes: p.bytes, reason });
const ownStatus = (p: Piece, reason: string | null = null): PieceStatus =>
	reason
		? { id: p.id, label: p.label, state: "failed", doneBytes: 0, totalBytes: 0, own: true, error: reason, reason }
		: { id: p.id, label: p.label, state: "ready", doneBytes: 0, totalBytes: 0, own: true };

function job(): Job {
	// The install lock keeps an old job and a fresh one apart.
	if (g.__jltRuntime?.shape === JOB_SHAPE) return g.__jltRuntime;
	return (g.__jltRuntime = {
		shape: JOB_SHAPE,
		supported: runtimeSupported(),
		skip: Boolean(process.env.CI),
		pieces: PIECES,
		paths: runtimePaths(),
		statuses: PIECES.map(missingStatus),
		computed: false,
		checked: false,
		running: null,
		runningFor: new Set(),
		again: false,
		abort: null,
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

function readRequested(p: RuntimePaths): Set<RequestableFeature> {
	const value = readJson(requestedFile(p));
	const list = value && typeof value === "object" ? (value as { features?: unknown }).features : null;
	return new Set(Array.isArray(list) ? REQUESTABLE.filter((f) => list.includes(f)) : []);
}

// An own copy makes a feature wanted for the status, but never starts a download.
function wantedNow(j: Job): { features: Record<Feature, boolean>; ids: Set<PieceId>; pieces: Piece[]; own: OwnPieces } {
	const own = ownPieces();
	const features: Record<Feature, boolean> = { practice: false, videos: false, dictation: false, voice: false };
	const downloads: Record<Feature, boolean> = { ...features };
	if (j.supported) {
		const state = readState(j.paths.state);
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

// While the engine is still checking, a piece known ready stays ready instead of flickering.
function merge(j: Job, from: PieceStatus[], checked: boolean): void {
	const byId = new Map(from.map((s) => [s.id, s]));
	const next = j.statuses.map((old) => {
		const s = byId.get(old.id);
		if (!s) return old;
		return !checked && old.state === "ready" && s.state === "missing" ? old : s;
	});
	set(j, next, j.checked || checked);
}

// Detached children (tlmgr, uv) ignore Ctrl-C, so abort them and release the lock here; the process
// may be gone before the job's own cleanup runs.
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
		paths: j.paths, signal: abort.signal,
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

// What is wanted may be the thing that failed to read, so every piece not ready fails.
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

export function startRuntimeSetup(): void {
	try {
		safeRun(job(), "start setup");
	} catch (err) {
		console.error("[runtime] could not start setup:", err);
	}
}

export function requestFeature(feature: Feature): void {
	try {
		const j = job();
		if (!j.supported || j.skip) return;
		const requested = readRequested(j.paths);
		// Practice is always wanted, but may lack pieces (an own LaTeX switched back to the download).
		if (feature !== "practice" && !requested.has(feature)) {
			requested.add(feature);
			fs.mkdirSync(j.paths.root, { recursive: true });
			writeFileAtomicSync(requestedFile(j.paths), `${JSON.stringify({ features: REQUESTABLE.filter((f) => requested.has(f)) }, null, "\t")}\n`);
		}
		if (!j.running) safeRun(j, "start the requested setup");
		else if (wantedNow(j).pieces.some((p) => !j.runningFor.has(p.id))) j.again = true;
		emit("runtime-changed", {});
	} catch (err) {
		console.error("[runtime] could not request setup:", err);
	}
}

// Rechecks own copies first, so a fixed copy unblocks its pieces in one Retry.
export async function retryRuntimeSetup(): Promise<void> {
	try {
		const j = job();
		await refreshOwnChecks().catch((err: unknown) => console.error("[runtime] could not check own copies:", err));
		safeRun(j, "retry setup");
	} catch (err) {
		console.error("[runtime] could not retry setup:", err);
	}
}

// Skipped while a job runs, since its statuses are fresher.
export async function refreshRuntimeStatus(): Promise<RuntimeStatus> {
	const j = job();
	if (j.supported && !j.running) {
		const state = readState(j.paths.state);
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

// The first call with no job also starts one background check (verify spawns processes).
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
