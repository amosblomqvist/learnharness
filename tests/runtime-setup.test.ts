import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, test } from "node:test";
import { subscribe } from "../src/core/events.ts";
import type { Piece, PieceId } from "../src/server/runtime/manifest.ts";
import { refreshRuntimeStatus, requestFeature, retryRuntimeSetup, runtimeSetupIdle, runtimeStatus, startRuntimeSetup, type SetupOptions } from "../src/server/runtime/setup.ts";

const IDS: PieceId[] = ["tex", "uv", "python", "video-env", "kokoro", "ffmpeg", "whisper-env", "whisper-model", "zonos-env", "zonos-model"];

beforeEach(() => {
	delete (globalThis as { __jltRuntime?: unknown }).__jltRuntime;
	installs = [];
});

function tempEnv(): NodeJS.ProcessEnv {
	return { LH_RUNTIME_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "lh-setup-")) } as unknown as NodeJS.ProcessEnv;
}

/** Fake pieces: installing writes a marker file; `fail` ids throw until cleared.
 *  `active` counts installs running at once, across every fake. */
const active = { now: 0, max: 0 };
/** Every fake install, in order. */
let installs: string[] = [];
function fakePieces(calls: Record<string, number>, fail = new Set<string>(), gates: Partial<Record<PieceId, Promise<void>>> = {}): Piece[] {
	return IDS.map((id) => ({
		id,
		label: id,
		version: "1",
		bytes: 100,
		needs: [],
		async install(ctx) {
			calls[id] = (calls[id] ?? 0) + 1;
			installs.push(id);
			active.max = Math.max(active.max, ++active.now);
			try {
				await gates[id];
			} finally {
				active.now--;
			}
			if (fail.has(id)) throw new Error("no network");
			fs.mkdirSync(ctx.paths.bin, { recursive: true });
			fs.writeFileSync(path.join(ctx.paths.bin, id), "x");
		},
		async verify(p) {
			return fs.existsSync(path.join(p.bin, id));
		},
	}));
}

const opts = (env: NodeJS.ProcessEnv, pieces: Piece[]): SetupOptions => ({ env, pieces, supported: true, retryDelaysMs: [0, 0], lockPollMs: 10, freeBytes: () => Infinity });
const VIDEO_INSTALLS = { tex: 1, uv: 1, python: 1, "video-env": 1, kokoro: 1, ffmpeg: 1 };
const requestedFile = (env: NodeJS.ProcessEnv) => path.join(env.LH_RUNTIME_DIR!, "requested.json");
/** A fresh process: the next start builds a new job from disk. */
const restart = () => { delete (globalThis as { __jltRuntime?: unknown }).__jltRuntime; };
const gate = () => {
	let open!: () => void;
	const promise = new Promise<void>((resolve) => { open = resolve; });
	return { promise, open };
};
async function until(check: () => boolean): Promise<void> {
	for (let i = 0; i < 500 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
	assert.ok(check(), "timed out");
}

test("starting twice runs one job", async () => {
	const calls: Record<string, number> = {};
	const o = opts(tempEnv(), fakePieces(calls));
	startRuntimeSetup(o);
	startRuntimeSetup(o);
	await runtimeSetupIdle();
	assert.deepEqual(calls, { tex: 1 });
	assert.equal(runtimeStatus().ready.practice, true);
});

test("first open installs only TeX", async () => {
	const calls: Record<string, number> = {};
	startRuntimeSetup(opts(tempEnv(), fakePieces(calls)));
	await runtimeSetupIdle();
	assert.deepEqual(calls, { tex: 1 });
	const s = runtimeStatus();
	assert.deepEqual(s.wanted, { practice: true, videos: false, dictation: false, voice: false });
	assert.equal(s.skipped, false);
	assert.deepEqual(s.ready, { practice: true, videos: false, dictation: false, voice: false });
	assert.deepEqual(Object.fromEntries(s.pieces.map((p) => [p.id, p.state])), { tex: "ready", uv: "missing", python: "missing", "video-env": "missing", kokoro: "missing", ffmpeg: "missing", "whisper-env": "missing", "whisper-model": "missing", "zonos-env": "missing", "zonos-model": "missing" });
});

test("first open counts only TeX's bytes, and the sidebar line clears once TeX is ready", async () => {
	const tex = gate();
	startRuntimeSetup(opts(tempEnv(), fakePieces({}, new Set(), { tex: tex.promise })));
	await until(() => runtimeStatus().pieces[0]?.state === "installing");
	const mid = runtimeStatus();
	assert.equal(mid.totalBytes, 100, "only TeX's bytes");
	assert.equal(mid.stage.practice, "setting-up");
	tex.open();
	await runtimeSetupIdle();
	const done = runtimeStatus();
	assert.equal(done.totalBytes, 100);
	assert.equal(done.doneBytes, 100);
	assert.equal(done.percent.practice, 100);
	assert.equal(done.percent.videos, 0);
	assert.ok(done.pieces.some((p) => p.id === "video-env" && p.state === "missing"));
	assert.deepEqual(done.stage, { practice: "ready", videos: "needs-choice", dictation: "needs-choice", voice: "needs-choice" }, "nothing wanted is missing");
});

test("requesting videos installs the video pieces once and persists the request", async () => {
	const env = tempEnv();
	const calls: Record<string, number> = {};
	startRuntimeSetup(opts(env, fakePieces(calls)));
	await runtimeSetupIdle();
	requestFeature("videos");
	requestFeature("videos");
	await runtimeSetupIdle();
	requestFeature("videos");
	await runtimeSetupIdle();
	assert.deepEqual(calls, VIDEO_INSTALLS);
	assert.deepEqual(JSON.parse(fs.readFileSync(requestedFile(env), "utf8")), { features: ["videos"] });
	let s = runtimeStatus();
	assert.deepEqual(s.wanted, { practice: true, videos: true, dictation: false, voice: false });
	assert.equal(s.ready.videos, true);
	assert.equal(s.totalBytes, 600);

	restart();
	startRuntimeSetup(opts(env, fakePieces(calls)));
	await runtimeSetupIdle();
	s = runtimeStatus();
	assert.deepEqual(s.wanted, { practice: true, videos: true, dictation: false, voice: false });
	assert.equal(s.ready.videos, true);
	assert.deepEqual(calls, VIDEO_INSTALLS, "nothing is reinstalled");
});

test("a request during a running job is installed by the same process, never two jobs at once", async () => {
	const calls: Record<string, number> = {};
	const tex = gate();
	active.max = 0;
	startRuntimeSetup(opts(tempEnv(), fakePieces(calls, new Set(), { tex: tex.promise })));
	await until(() => calls.tex === 1);
	requestFeature("videos");
	assert.equal(runtimeStatus().wanted.videos, true);
	tex.open();
	await runtimeSetupIdle();
	assert.deepEqual(calls, VIDEO_INSTALLS);
	assert.equal(active.max, 1);
	assert.equal(runtimeStatus().ready.videos, true);
});

test("a request recorded while another process holds the lock is installed by the next run", async () => {
	const env = tempEnv();
	const root = env.LH_RUNTIME_DIR!;
	const lock = path.join(root, "setup.lock");
	fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, startedAt: Date.now() })); // another live server
	const calls: Record<string, number> = {};
	startRuntimeSetup(opts(env, fakePieces(calls)));
	await until(() => runtimeStatus().pieces[0]?.state === "waiting");
	requestFeature("videos");
	assert.deepEqual(JSON.parse(fs.readFileSync(requestedFile(env), "utf8")), { features: ["videos"] });
	await new Promise((r) => setTimeout(r, 50));
	assert.deepEqual(calls, {}, "the waiting server installs nothing");
	fs.rmSync(lock);
	await runtimeSetupIdle();
	assert.deepEqual(calls, VIDEO_INSTALLS);
});

test("a feature whose pieces are already installed counts as wanted without a request", async () => {
	const env = tempEnv();
	const root = env.LH_RUNTIME_DIR!;
	fs.mkdirSync(path.join(root, "bin"), { recursive: true });
	for (const id of ["tex", "kokoro"]) fs.writeFileSync(path.join(root, "bin", id), "x");
	fs.writeFileSync(path.join(root, "state.json"), JSON.stringify({ tex: "1", kokoro: "1" }));
	const calls: Record<string, number> = {};
	startRuntimeSetup(opts(env, fakePieces(calls)));
	await runtimeSetupIdle();
	assert.deepEqual(runtimeStatus().wanted, { practice: true, videos: true, dictation: false, voice: false });
	assert.deepEqual(calls, { uv: 1, python: 1, "video-env": 1, ffmpeg: 1 });
	assert.equal(runtimeStatus().ready.videos, true);
	assert.equal(fs.existsSync(requestedFile(env)), false, "nothing is recorded");
});

test("installing dictation's pieces doesn't make videos wanted on the next start", async () => {
	const env = tempEnv();
	const calls: Record<string, number> = {};
	startRuntimeSetup(opts(env, fakePieces(calls)));
	requestFeature("dictation");
	await runtimeSetupIdle();
	assert.deepEqual(calls, { tex: 1, uv: 1, python: 1, "whisper-env": 1, "whisper-model": 1 });
	assert.equal(runtimeStatus().ready.dictation, true);
	restart();
	startRuntimeSetup(opts(env, fakePieces(calls)));
	await runtimeSetupIdle();
	assert.deepEqual(runtimeStatus().wanted, { practice: true, videos: false, dictation: true, voice: false });
	assert.deepEqual(calls, { tex: 1, uv: 1, python: 1, "whisper-env": 1, "whisper-model": 1 }, "no video piece");
});

test("requesting voice installs only what it lacks, and needBytes counts only that", async () => {
	const env = tempEnv();
	const calls: Record<string, number> = {};
	startRuntimeSetup(opts(env, fakePieces(calls)));
	requestFeature("dictation");
	await runtimeSetupIdle();
	assert.equal(runtimeStatus().needBytes.voice, 300, "ffmpeg and the voice clone env and model");
	for (const id of Object.keys(calls)) delete calls[id];
	requestFeature("voice");
	await runtimeSetupIdle();
	assert.deepEqual(calls, { ffmpeg: 1, "zonos-env": 1, "zonos-model": 1 });
	const s = runtimeStatus();
	assert.equal(s.ready.voice, true);
	assert.equal(s.needBytes.voice, 0);
	assert.deepEqual(JSON.parse(fs.readFileSync(requestedFile(env), "utf8")), { features: ["dictation", "voice"] });
});

test("installing voice (with the shared ffmpeg) doesn't make videos wanted on the next start; dictation is there and downloads nothing more", async () => {
	const env = tempEnv();
	const calls: Record<string, number> = {};
	startRuntimeSetup(opts(env, fakePieces(calls)));
	requestFeature("voice");
	await runtimeSetupIdle();
	restart();
	startRuntimeSetup(opts(env, fakePieces(calls)));
	await runtimeSetupIdle();
	assert.deepEqual(runtimeStatus().wanted, { practice: true, videos: false, dictation: true, voice: true });
	assert.deepEqual(calls, { tex: 1, uv: 1, python: 1, ffmpeg: 1, "whisper-env": 1, "whisper-model": 1, "zonos-env": 1, "zonos-model": 1 });
});

test("requesting voice on a fresh runtime installs the Dictation Python before the Whisper model", async () => {
	startRuntimeSetup(opts(tempEnv(), fakePieces({})));
	requestFeature("voice");
	await runtimeSetupIdle();
	assert.deepEqual(installs, ["tex", "uv", "python", "ffmpeg", "whisper-env", "whisper-model", "zonos-env", "zonos-model"]);
	assert.equal(runtimeStatus().ready.voice, true);
});

test("whisper split: dictation installs its env, then its model", async () => {
	startRuntimeSetup(opts(tempEnv(), fakePieces({})));
	requestFeature("dictation");
	await runtimeSetupIdle();
	assert.deepEqual(installs, ["tex", "uv", "python", "whisper-env", "whisper-model"]);
	assert.equal(runtimeStatus().ready.dictation, true);
});

test("a runtime with the old whisper piece installed wants dictation and downloads nothing again", async () => {
	const env = tempEnv();
	const root = env.LH_RUNTIME_DIR!;
	fs.mkdirSync(path.join(root, "bin"), { recursive: true });
	for (const id of ["tex", "uv", "python", "whisper-env", "whisper-model"]) fs.writeFileSync(path.join(root, "bin", id), "x");
	fs.writeFileSync(path.join(root, "state.json"), JSON.stringify({ tex: "1", uv: "1", python: "1", whisper: "old" }));
	const calls: Record<string, number> = {};
	const pieces = fakePieces(calls).map((p) => (p.id.startsWith("whisper-") ? { ...p, legacy: (s: Record<string, unknown>) => s.whisper === "old" } : p));
	startRuntimeSetup(opts(env, pieces));
	await runtimeSetupIdle();
	assert.deepEqual(runtimeStatus().wanted, { practice: true, videos: false, dictation: true, voice: false });
	assert.equal(runtimeStatus().ready.dictation, true);
	assert.deepEqual(calls, {});
	restart();
	startRuntimeSetup({ ...opts({ ...env, CI: "1" }, pieces) });
	const s = await refreshRuntimeStatus();
	assert.equal(s.ready.dictation, true, "the status check maps the old entry too");
});

test("an own copy is never installed or counted and counts as ready", async () => {
	const calls: Record<string, number> = {};
	startRuntimeSetup({ ...opts(tempEnv(), fakePieces(calls)), ownCopies: () => new Map<PieceId, string | null>([["tex", null]]) });
	await runtimeSetupIdle();
	assert.deepEqual(calls, {});
	const s = runtimeStatus();
	assert.equal(s.ready.practice, true);
	assert.equal(s.totalBytes, 0);
	assert.deepEqual(s.pieces.find((p) => p.id === "tex"), { id: "tex", label: "tex", state: "ready", doneBytes: 0, totalBytes: 0, own: true });
});

const own = (entries: [PieceId, string | null][]) => () => new Map(entries);

test("your own Voice clone Python still brings uv and Python for the Dictation Python voice needs", async () => {
	startRuntimeSetup({ ...opts(tempEnv(), fakePieces({})), ownCopies: own([["zonos-env", null]]) });
	assert.equal(runtimeStatus().needBytes.voice, 600, "uv, Python, ffmpeg, the Dictation Python and both models");
	requestFeature("voice");
	await runtimeSetupIdle();
	assert.deepEqual(installs, ["tex", "uv", "python", "ffmpeg", "whisper-env", "whisper-model", "zonos-model"]);
	assert.equal(runtimeStatus().stage.voice, "ready");
});

test("pointed items are never installed, and uv and Python aren't wanted when both envs are your own", async () => {
	startRuntimeSetup({ ...opts(tempEnv(), fakePieces({})), ownCopies: own([["video-env", null], ["whisper-env", null]]) });
	requestFeature("videos");
	requestFeature("dictation");
	await runtimeSetupIdle();
	assert.deepEqual(installs, ["tex", "kokoro", "ffmpeg", "whisper-model"]);
	const s = runtimeStatus();
	assert.deepEqual(s.ready, { practice: true, videos: true, dictation: true, voice: false });
	assert.equal(s.totalBytes, 400, "uv and Python aren't counted either");
	assert.deepEqual(s.pieces.filter((p) => p.id === "uv" || p.id === "python").map((p) => p.state), ["missing", "missing"]);
});

test("an env built for you still brings uv and Python, even when the other env is your own", async () => {
	startRuntimeSetup({ ...opts(tempEnv(), fakePieces({})), ownCopies: own([["tex", null], ["video-env", null], ["kokoro", null], ["ffmpeg", null]]) });
	requestFeature("videos");
	requestFeature("dictation");
	await runtimeSetupIdle();
	assert.deepEqual(installs, ["uv", "python", "whisper-env", "whisper-model"]);
	assert.equal(runtimeStatus().ready.videos, true, "your own LaTeX is the TeX videos need");
});

test("stage: needs-choice until something will download it, setting-up while it does, then ready or failed", async () => {
	const kokoro = gate();
	startRuntimeSetup({ ...opts(tempEnv(), fakePieces({}, new Set(["ffmpeg"]), { kokoro: kokoro.promise })), ownCopies: own([["whisper-env", null]]) });
	await runtimeSetupIdle();
	assert.deepEqual(runtimeStatus().stage, { practice: "ready", videos: "needs-choice", dictation: "needs-choice", voice: "needs-choice" }, "your own Dictation Python alone downloads no model");
	requestFeature("videos");
	await until(() => runtimeStatus().pieces.find((p) => p.id === "kokoro")?.state === "installing");
	assert.equal(runtimeStatus().stage.videos, "setting-up");
	kokoro.open();
	await runtimeSetupIdle();
	assert.equal(runtimeStatus().stage.videos, "failed");
});

test("first open: Videos still need a choice while only TeX downloads", async () => {
	const tex = gate();
	startRuntimeSetup(opts(tempEnv(), fakePieces({}, new Set(), { tex: tex.promise })));
	await until(() => runtimeStatus().pieces[0]?.state === "installing");
	const s = runtimeStatus();
	assert.equal(s.stage.practice, "setting-up");
	assert.equal(s.stage.videos, "needs-choice");
	tex.open();
	await runtimeSetupIdle();
});

test("failure names the first failed wanted piece; Videos count TeX's failure as theirs", async () => {
	startRuntimeSetup(opts(tempEnv(), fakePieces({}, new Set(["kokoro"]))));
	requestFeature("videos");
	await runtimeSetupIdle();
	assert.deepEqual(runtimeStatus().failure, { practice: null, videos: "Couldn't install Voice model.", dictation: null, voice: null });
	restart();
	startRuntimeSetup(opts(tempEnv(), fakePieces({}, new Set(["tex"]))));
	requestFeature("videos");
	await runtimeSetupIdle();
	assert.deepEqual(runtimeStatus().failure, { practice: "Couldn't install LaTeX.", videos: "Couldn't install LaTeX.", dictation: null, voice: null });
});

/** The fakes, with the real pieces' env needs: each model downloads with its feature's Python. */
const withNeeds = (pieces: Piece[]) => pieces.map((p) => (p.id === "kokoro" ? { ...p, needs: ["video-env" as PieceId] } : p.id === "whisper-model" ? { ...p, needs: ["whisper-env" as PieceId] } : p));

test("an own copy that failed its check blocks its feature with the reason and installs nothing", async () => {
	const reason = "Your Dictation Python no longer works: can't import mlx_whisper";
	startRuntimeSetup({ ...opts(tempEnv(), withNeeds(fakePieces({}))), ownCopies: own([["whisper-env", reason]]) });
	requestFeature("dictation");
	await runtimeSetupIdle();
	assert.deepEqual(installs, ["tex"], "not the model either: it would download with the broken Python");
	const s = runtimeStatus();
	assert.deepEqual(s.pieces.find((p) => p.id === "whisper-env"), { id: "whisper-env", label: "whisper-env", state: "failed", doneBytes: 0, totalBytes: 0, own: true, error: reason, reason });
	assert.deepEqual(s.pieces.find((p) => p.id === "whisper-model"), { id: "whisper-model", label: "whisper-model", state: "skipped", doneBytes: 0, totalBytes: 100, reason });
	assert.equal(s.ready.dictation, false);
	assert.equal(s.failure.dictation, reason);
});

test("an own copy alone shows its feature's failure but downloads nothing without a request", async () => {
	const pointed = new Map<PieceId, string | null>([["whisper-env", null]]);
	startRuntimeSetup({ ...opts(tempEnv(), withNeeds(fakePieces({}))), ownCopies: () => pointed });
	await runtimeSetupIdle();
	assert.deepEqual(installs, ["tex"], "never the Dictation model, uv or Python");
	assert.equal(runtimeStatus().totalBytes, 100, "only TeX is counted");
	const reason = "Your Dictation Python no longer works: can't import mlx_whisper";
	pointed.set("whisper-env", reason);
	const s = runtimeStatus();
	assert.equal(s.wanted.dictation, true);
	assert.equal(s.failure.dictation, reason);
});

test("Retry checks own copies again before it runs, so a fixed copy unblocks its pieces at once", async () => {
	const pointed = new Map<PieceId, string | null>([["whisper-env", "Your Dictation Python no longer works: can't import mlx_whisper"]]);
	const recheckOwn = async () => { await new Promise((r) => setTimeout(r, 20)); pointed.set("whisper-env", null); };
	startRuntimeSetup({ ...opts(tempEnv(), withNeeds(fakePieces({}))), ownCopies: () => pointed, recheckOwn });
	requestFeature("dictation");
	await runtimeSetupIdle();
	assert.deepEqual(installs, ["tex"]);
	await retryRuntimeSetup();
	await runtimeSetupIdle();
	assert.deepEqual(installs, ["tex", "whisper-model"]);
	assert.equal(runtimeStatus().ready.dictation, true);
});

test("switching an item back to download requests its feature once", async () => {
	const pointed = new Map<PieceId, string | null>([["tex", null]]);
	const calls: Record<string, number> = {};
	startRuntimeSetup({ ...opts(tempEnv(), fakePieces(calls)), ownCopies: () => pointed });
	await runtimeSetupIdle();
	assert.deepEqual(calls, {});
	pointed.delete("tex");
	assert.equal(runtimeStatus().pieces.find((p) => p.id === "tex")?.state, "missing", "no longer shown as yours");
	requestFeature("practice");
	requestFeature("practice");
	await runtimeSetupIdle();
	assert.deepEqual(calls, { tex: 1 });
	assert.equal(runtimeStatus().ready.practice, true);
});

test("switching back mid-download: no second job, and the status follows the download", async () => {
	const pointed = new Map<PieceId, string | null>([["kokoro", null]]);
	const calls: Record<string, number> = {};
	const ffmpeg = gate();
	active.max = 0;
	startRuntimeSetup({ ...opts(tempEnv(), fakePieces(calls, new Set(), { ffmpeg: ffmpeg.promise })), ownCopies: () => pointed });
	requestFeature("videos");
	await until(() => calls.ffmpeg === 1);
	pointed.delete("kokoro");
	requestFeature("videos");
	requestFeature("videos");
	assert.equal(runtimeStatus().pieces.find((p) => p.id === "kokoro")?.state, "missing");
	assert.equal(runtimeStatus().ready.videos, false);
	ffmpeg.open();
	await runtimeSetupIdle();
	assert.deepEqual(calls, { tex: 1, uv: 1, python: 1, "video-env": 1, ffmpeg: 1, kokoro: 1 });
	assert.equal(active.max, 1);
	assert.equal(runtimeStatus().ready.videos, true);
});

test("skipped status on CI, and a request there records nothing", async () => {
	const env = { ...tempEnv(), CI: "1" };
	const calls: Record<string, number> = {};
	startRuntimeSetup(opts(env, fakePieces(calls)));
	requestFeature("videos");
	await runtimeSetupIdle();
	assert.equal(runtimeStatus().skipped, true);
	assert.deepEqual(calls, {});
	assert.equal(fs.existsSync(requestedFile(env)), false);
});

test("a request on an unsupported machine records nothing and starts nothing", async () => {
	const env = tempEnv();
	const calls: Record<string, number> = {};
	startRuntimeSetup({ ...opts(env, fakePieces(calls)), supported: false });
	requestFeature("dictation");
	await runtimeSetupIdle();
	assert.deepEqual(calls, {});
	assert.equal(fs.existsSync(requestedFile(env)), false);
	const s = runtimeStatus();
	assert.equal(s.skipped, false);
	assert.deepEqual(s.wanted, { practice: false, videos: false, dictation: false, voice: false });
});

test("the signal handler releases the lock before re-raising", async () => {
	const env = tempEnv();
	const lock = path.join(env.LH_RUNTIME_DIR!, "setup.lock");
	const tex = gate();
	const calls: Record<string, number> = {};
	startRuntimeSetup(opts(env, fakePieces(calls, new Set(), { tex: tex.promise })));
	await until(() => calls.tex === 1);
	assert.equal(JSON.parse(fs.readFileSync(lock, "utf8")).pid, process.pid);
	// Stands in for the default handler, so the test process survives the re-raise.
	const reraised: string[] = [];
	const stand = () => reraised.push(fs.existsSync(lock) ? "locked" : "released");
	process.on("SIGTERM", stand);
	try {
		process.emit("SIGTERM");
		assert.equal(fs.existsSync(lock), false, "released synchronously, inside the handler");
	} finally {
		process.off("SIGTERM", stand);
		tex.open();
	}
	await runtimeSetupIdle();
	assert.deepEqual(reraised, ["released"]);
});

test("skipped in tests and CI", async () => {
	const calls: Record<string, number> = {};
	startRuntimeSetup({ ...opts({ ...tempEnv(), CI: "1" }, fakePieces(calls)) });
	await runtimeSetupIdle();
	assert.deepEqual(calls, {});
	await refreshRuntimeStatus();
	assert.ok(runtimeStatus().pieces.every((p) => p.state === "missing"));
});

test("unsupported machines report supported: false and never install", async () => {
	const calls: Record<string, number> = {};
	startRuntimeSetup({ ...opts(tempEnv(), fakePieces(calls)), supported: false });
	await retryRuntimeSetup();
	await runtimeSetupIdle();
	assert.deepEqual(calls, {});
	const s = runtimeStatus();
	assert.equal(s.supported, false);
	assert.equal(s.ready.practice, false);
});

test("status groups pieces per feature", async () => {
	const env = tempEnv();
	const root = env.LH_RUNTIME_DIR!;
	fs.mkdirSync(path.join(root, "bin"), { recursive: true });
	fs.writeFileSync(path.join(root, "bin", "tex"), "x");
	fs.writeFileSync(path.join(root, "state.json"), JSON.stringify({ tex: "1" }));
	// No job running (CI): status comes from state.json + verify.
	{
		startRuntimeSetup({ ...opts({ ...env, CI: "1" }, fakePieces({})) });
		const s = await refreshRuntimeStatus();
		assert.equal(s.ready.practice, true);
		assert.equal(s.ready.videos, false);
		assert.equal(s.ready.dictation, false);
		assert.equal(s.percent.practice, 100);
		assert.equal(s.percent.videos, 0);
		assert.equal(s.percent.dictation, 0);
		assert.equal(s.doneBytes, 100);
		assert.equal(s.totalBytes, 100, "only wanted pieces count");
	}
});

test("retry restarts only pieces that are not ready", async () => {
	const calls: Record<string, number> = {};
	const fail = new Set(["kokoro"]);
	startRuntimeSetup(opts(tempEnv(), fakePieces(calls, fail)));
	requestFeature("videos");
	await runtimeSetupIdle();
	const kokoro = runtimeStatus().pieces.find((p) => p.id === "kokoro");
	assert.equal(kokoro?.state, "failed");
	assert.equal(kokoro?.reason, "Couldn't install Voice model.");
	fail.clear();
	for (const k of Object.keys(calls)) calls[k] = 0;
	await retryRuntimeSetup();
	await runtimeSetupIdle();
	assert.deepEqual(Object.fromEntries(Object.entries(calls).filter(([, n]) => n > 0)), { kokoro: 1 });
	assert.equal(runtimeStatus().ready.videos, true);
});

test("every status change emits runtime-changed", async () => {
	let n = 0;
	const off = subscribe((e) => {
		if (e.type === "runtime-changed") n++;
	});
	startRuntimeSetup(opts(tempEnv(), fakePieces({})));
	requestFeature("videos");
	requestFeature("dictation");
	await runtimeSetupIdle();
	off();
	assert.ok(n >= 8, `expected many emits, got ${n}`);
});

test("status is known piece by piece on a machine that is already set up", async () => {
	const env = tempEnv();
	const root = env.LH_RUNTIME_DIR!;
	const calls: Record<string, number> = {};
	const pieces = fakePieces(calls);
	fs.mkdirSync(path.join(root, "bin"), { recursive: true });
	for (const id of IDS) fs.writeFileSync(path.join(root, "bin", id), "x");
	fs.writeFileSync(path.join(root, "state.json"), JSON.stringify(Object.fromEntries(IDS.map((id) => [id, "1"]))));
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	let reached!: () => void;
	const atUv = new Promise<void>((resolve) => { reached = resolve; });
	const uv = pieces.find((p) => p.id === "uv")!;
	const verify = uv.verify.bind(uv);
	uv.verify = async (p) => { reached(); await gate; return verify(p); };

	startRuntimeSetup(opts(env, pieces));
	assert.equal(runtimeStatus().checked, false, "nothing is known before the first check");
	await atUv;
	const mid = runtimeStatus();
	assert.equal(mid.checked, false);
	assert.equal(mid.ready.practice, true, "tex is known as soon as its own check passes");
	assert.equal(mid.ready.videos, false);
	release();
	await runtimeSetupIdle();
	const done = runtimeStatus();
	assert.equal(done.checked, true);
	assert.equal(done.ready.videos, true);
	assert.deepEqual(calls, {}, "nothing is reinstalled");
});

test("a setup that cannot start marks every wanted piece failed", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-setup-"));
	const file = path.join(dir, "not-a-folder");
	fs.writeFileSync(file, "x");
	const calls: Record<string, number> = {};
	startRuntimeSetup(opts({ LH_RUNTIME_DIR: path.join(file, "runtime") } as unknown as NodeJS.ProcessEnv, fakePieces(calls)));
	await runtimeSetupIdle();
	const s = runtimeStatus();
	assert.equal(s.checked, true);
	const tex = s.pieces.find((p) => p.id === "tex");
	assert.ok(tex?.state === "failed" && tex.error);
	assert.equal(tex.reason, "Couldn't install LaTeX.");
	assert.ok(s.pieces.filter((p) => p.id !== "tex").every((p) => p.state === "missing"), "unwanted pieces stay missing");
	assert.deepEqual(calls, {});
});

test("a follow-up run that throws is logged and marks pieces failed, never an unhandled rejection", async () => {
	const calls: Record<string, number> = {};
	const tex = gate();
	let boom = false;
	const ownCopies = () => {
		if (boom) { boom = false; throw new Error("settings unreadable"); }
		return new Map<PieceId, string | null>();
	};
	const logged: unknown[][] = [];
	const realError = console.error;
	console.error = (...args: unknown[]) => { logged.push(args); };
	try {
		startRuntimeSetup({ ...opts(tempEnv(), fakePieces(calls, new Set(), { tex: tex.promise })), ownCopies });
		await until(() => calls.tex === 1);
		requestFeature("videos");
		boom = true; // the follow-up's first look at what is wanted throws
		tex.open();
		await runtimeSetupIdle();
	} finally {
		console.error = realError;
	}
	assert.ok(logged.some((args) => String(args[0]).startsWith("[runtime]")), "logged with [runtime]");
	const s = runtimeStatus();
	assert.equal(s.pieces.find((p) => p.id === "tex")?.state, "ready");
	const kokoro = s.pieces.find((p) => p.id === "kokoro");
	assert.equal(kokoro?.state, "failed");
	assert.equal(kokoro?.reason, "Couldn't install Voice model.");
	assert.deepEqual(calls, { tex: 1 });
});
