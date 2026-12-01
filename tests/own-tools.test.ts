import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";

// Settings are written here: this file's own data folder and runtime, never another test file's.
process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-own-data-"));
process.env.LH_RUNTIME_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-own-runtime-"));

const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { sanitizeUserSettings } = await import("../src/core/settings.ts");
const { runtimePaths } = await import("../src/server/runtime/paths.ts");
const { PIECES, PINS } = await import("../src/server/runtime/manifest.ts");
const { hfSnapshot } = await import("../src/server/runtime/pieces/common.ts");
const { kokoroPiece } = await import("../src/server/runtime/pieces/kokoro.ts");
const { whisperModelPiece } = await import("../src/server/runtime/pieces/whisper.ts");
const own = await import("../src/server/own-tools.ts");
const setup = await import("../src/server/runtime/setup.ts");
const route = await import("../app/api/tools/route.ts");
const { latexDeps, compileTex } = await import("../src/server/latex.ts");
const { whisperDeps } = await import("../src/server/whisper.ts");
const { checkOwnCopy, ownCopyRoots, toolPaths, recheckOwnCopies, forgetOwnChecks, ownToolsDeps, ownPieces } = own;

const tmp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `jlt-own-${name}-`));
/** Install roots must pass the sandbox's checks, which refuse system temp and the repo: these live in ~/.cache. */
const cacheDirs: string[] = [];
const cached = (name: string) => {
	fs.mkdirSync(path.join(os.homedir(), ".cache"), { recursive: true });
	const dir = fs.mkdtempSync(path.join(os.homedir(), ".cache", `jlt-own-tools-${name}-`));
	cacheDirs.push(dir);
	return dir;
};
after(() => { for (const d of cacheDirs) fs.rmSync(d, { recursive: true, force: true }); });

const exe = (file: string, body = "exit 0") => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
	return file;
};
/** A stand-in interpreter: answers the check's one question from probe.json beside it. */
function fakePython(dir: string, probe: { bad?: string[]; prefix?: string; base?: string; espeak?: string | null } = {}): string {
	const python = exe(path.join(dir, "bin", "python3"), 'cat "$(dirname "$0")/probe.json"');
	fs.mkdirSync(path.join(dir, "lib"), { recursive: true });
	setProbe(python, probe);
	return python;
}
const setProbe = (python: string, probe: { bad?: string[]; prefix?: string; base?: string; espeak?: string | null }) => {
	const prefix = path.dirname(path.dirname(python));
	fs.writeFileSync(path.join(path.dirname(python), "probe.json"), JSON.stringify({ bad: [], prefix, base: prefix, espeak: null, ...probe }));
};
function fakeTex(dir: string, programs = ["latex", "dvisvgm", "kpsewhich", "latexmk"]): string {
	const bin = path.join(dir, "bin");
	for (const p of programs) exe(path.join(bin, p));
	fs.mkdirSync(bin, { recursive: true });
	return bin;
}
const FILTERS = " .. ass               V->V       Render ASS subtitles onto input video using the libass library.\n .. subtitles         V->V       Render text subtitles onto input video using the libass library.\n";
function fakeFfmpeg(dir: string, o: { libass?: boolean; ffprobe?: boolean } = {}): string {
	const ffmpeg = exe(path.join(dir, "bin", "ffmpeg"), `printf '%s' '${o.libass === false ? " .. scale V->V Scale\n" : FILTERS}'`);
	if (o.ffprobe !== false) exe(path.join(dir, "bin", "ffprobe"));
	return ffmpeg;
}
function fakeVoice(dir: string, files = ["config.json", "kokoro-v1_0.pth", "voices/"]): string {
	for (const f of files) {
		if (f.endsWith("/")) fs.mkdirSync(path.join(dir, f), { recursive: true });
		else fs.writeFileSync(path.join(dir, f), "x");
	}
	return dir;
}

const realDeps = { ...ownToolsDeps };
beforeEach(() => {
	writeSettings({ version: 1 });
	forgetOwnChecks();
	// Own copies are used only where setup runs (Apple silicon, not tests or CI): pretend so here.
	ownToolsDeps.active = () => true;
});
afterEach(() => { Object.assign(ownToolsDeps, realDeps); });

// ─── Each item's check and its problem copy ──────────────────────────────

test("LaTeX: a TeX bin folder with latex, dvisvgm, kpsewhich and latexmk", async () => {
	assert.deepEqual(await checkOwnCopy("latex", fakeTex(cached("tex"))), { ok: true });
	assert.deepEqual(await checkOwnCopy("latex", path.join(tmp("tex"), "nowhere")), { ok: false, problem: "not found" });
	assert.deepEqual(await checkOwnCopy("latex", fakeTex(tmp("tex"), ["latex", "kpsewhich"])), { ok: false, problem: "missing dvisvgm, latexmk" });
});

test("Video Python: imports manim, kokoro, pydub, soundfile, fitz, pptx", async () => {
	assert.deepEqual(await checkOwnCopy("videoPython", fakePython(cached("venv"))), { ok: true });
	assert.deepEqual(await checkOwnCopy("videoPython", fakePython(tmp("venv"), { bad: ["manim", "kokoro"] })), { ok: false, problem: "can't import manim, kokoro" });
	assert.deepEqual(await checkOwnCopy("videoPython", path.join(tmp("venv"), "python3")), { ok: false, problem: "not found" });
});

test("ffmpeg: lists the ass and subtitles filters, with ffprobe beside it", async () => {
	assert.deepEqual(await checkOwnCopy("ffmpeg", fakeFfmpeg(cached("ffmpeg"))), { ok: true });
	assert.deepEqual(await checkOwnCopy("ffmpeg", fakeFfmpeg(tmp("ffmpeg"), { libass: false })), { ok: false, problem: "no caption support (libass)" });
	assert.deepEqual(await checkOwnCopy("ffmpeg", fakeFfmpeg(tmp("ffmpeg"), { ffprobe: false })), { ok: false, problem: "missing ffprobe" });
	assert.deepEqual(await checkOwnCopy("ffmpeg", "/nowhere/ffmpeg"), { ok: false, problem: "not found" });
});

test("Voice model: a Kokoro-82M folder with config.json, the .pth weights and voices/", async () => {
	assert.deepEqual(await checkOwnCopy("voiceModel", fakeVoice(tmp("voice"))), { ok: true });
	assert.deepEqual(await checkOwnCopy("voiceModel", fakeVoice(tmp("voice"), ["config.json"])), { ok: false, problem: "missing kokoro-v1_0.pth, voices/" });
	assert.deepEqual(await checkOwnCopy("voiceModel", path.join(tmp("voice"), "gone")), { ok: false, problem: "not found" });
});

test("Dictation Python imports mlx_whisper; Dictation model is config.json plus .safetensors or .npz weights", async () => {
	assert.deepEqual(await checkOwnCopy("dictationPython", fakePython(tmp("wenv"))), { ok: true });
	assert.deepEqual(await checkOwnCopy("dictationPython", fakePython(tmp("wenv"), { bad: ["mlx_whisper"] })), { ok: false, problem: "can't import mlx_whisper" });
	assert.deepEqual(await checkOwnCopy("dictationModel", fakeVoice(tmp("wmodel"), ["config.json", "weights.npz"])), { ok: true });
	assert.deepEqual(await checkOwnCopy("dictationModel", fakeVoice(tmp("wmodel"), ["config.json", "weights.safetensors"])), { ok: true });
	assert.deepEqual(await checkOwnCopy("dictationModel", fakeVoice(tmp("wmodel"), ["README.md"])), { ok: false, problem: "missing config.json, weights.safetensors" });
});

test("Voice clone Python imports zonos3_mlx and mlx_whisper; Voice clone model is a folder with the three GGUFs", async () => {
	assert.deepEqual(await checkOwnCopy("clonePython", fakePython(tmp("zenv"))), { ok: true });
	assert.deepEqual(await checkOwnCopy("clonePython", fakePython(tmp("zenv"), { bad: ["zonos3_mlx"] })), { ok: false, problem: "can't import zonos3_mlx" });
	assert.deepEqual(await checkOwnCopy("cloneModel", fakeVoice(tmp("zmodel"), ["backbone-ptq.gguf", "spk-encoder.gguf", "zac-keep2.gguf"])), { ok: true });
	assert.deepEqual(await checkOwnCopy("cloneModel", fakeVoice(tmp("zmodel"), ["backbone-ptq.gguf", "spk-encoder.gguf"])), { ok: false, problem: "missing zac-keep2.gguf" });
});

test("Video Python: the import check includes spaCy's English model, so narration never installs it into your env", async () => {
	// Reports every module it was asked about as failing.
	const python = exe(path.join(tmp("venv"), "bin", "python3"), 'shift 3; list=""; for m in "$@"; do list="$list${list:+,}\\"$m\\""; done; echo "{\\"bad\\": [$list], \\"prefix\\": \\"/x\\", \\"base\\": \\"/x\\"}"');
	assert.deepEqual(await checkOwnCopy("videoPython", python), { ok: false, problem: "can't import manim, kokoro, pydub, soundfile, fitz, pptx, en_core_web_sm" });
});

test("a broad prefix is refused before anything under it is read", async () => {
	const python = fakePython(tmp("venv"), { prefix: "/usr", base: "/usr" });
	const t = Date.now();
	const result = await checkOwnCopy("videoPython", python);
	assert.match(result.ok ? "" : result.problem, /^The sandbox won't open \/usr to your tools/);
	assert.ok(Date.now() - t < 1500, `took ${Date.now() - t} ms`);
});

test("a library scan that would pass its cap fails the check instead of reading part of it", async () => {
	const venv = cached("venv");
	const python = fakePython(venv);
	for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(venv, "lib", `m${i}.so`), "x");
	ownToolsDeps.maxScanEntries = 3;
	assert.deepEqual(await checkOwnCopy("videoPython", python), { ok: false, problem: "too many files to check" });
});

test("an interpreter reporting a prefix that isn't there is not found", async () => {
	const python = fakePython(tmp("venv"), { prefix: "/nowhere/venv" });
	assert.deepEqual(await checkOwnCopy("videoPython", python), { ok: false, problem: "not found" });
});

test("checks run in a fresh temp folder that is removed after, and a hung interpreter is killed with what it started", async () => {
	const dir = tmp("venv");
	const cwdPython = exe(path.join(dir, "bin", "python3"), 'pwd > "$(dirname "$0")/cwd.txt"; cat "$(dirname "$0")/probe.json"');
	setProbe(cwdPython, {});
	await checkOwnCopy("dictationPython", cwdPython);
	const cwd = fs.readFileSync(path.join(dir, "bin", "cwd.txt"), "utf8").trim();
	assert.notEqual(cwd, fs.realpathSync(process.cwd()));
	assert.match(path.basename(cwd), /^jlt-check-/);
	assert.equal(fs.existsSync(cwd), false, "removed after the check");

	const hung = exe(path.join(tmp("venv"), "bin", "python3"), 'sleep 60 & echo $! > "$(dirname "$0")/child.pid"; wait');
	ownToolsDeps.checkTimeoutMs = 300;
	const result = await checkOwnCopy("dictationPython", hung);
	assert.deepEqual(result, { ok: false, problem: "can't import mlx_whisper" });
	const pid = Number(fs.readFileSync(path.join(path.dirname(hung), "child.pid"), "utf8"));
	await new Promise((r) => setTimeout(r, 100));
	assert.throws(() => process.kill(pid, 0), "the interpreter's child is gone too");
});

test("own copies are used only on a Mac where setup runs: elsewhere they're ignored and PUT refuses", async () => {
	writeSettings({ version: 1, tools: { videoPython: "/v/bin/python" } });
	ownToolsDeps.active = () => false;
	assert.equal(toolPaths().videoPython, runtimePaths().videoPython);
	assert.equal(toolPaths().own.videoPython, false);
	assert.deepEqual([...ownPieces()], [], "nothing checked in the background either");
	const res = await route.PUT(req("PUT", { item: "voiceModel", path: fakeVoice(tmp("voice")) }));
	assert.equal(res.status, 409);
	assert.deepEqual(await res.json(), { error: "Your own copies are only used on a Mac with Apple silicon." });
});

test("a copy whose install root the sandbox won't open fails its check with the sandbox's reason", async () => {
	// The interpreter lives in system temp, which the sandbox never opens.
	const result = await checkOwnCopy("videoPython", fakePython(tmp("venv")));
	assert.equal(result.ok, false);
	assert.match(result.ok ? "" : result.problem, /^The sandbox won't open .+ to your tools/);
});

// ─── Settings and lookups ────────────────────────────────────────────────

test("settings keep only absolute paths for known items", () => {
	const s = sanitizeUserSettings({ version: 1, tools: { latex: "/Library/TeX/texbin", videoPython: "tools/python", ffmpeg: 3, other: "/x", voiceModel: "~/kokoro" } });
	assert.deepEqual(s?.tools, { latex: "/Library/TeX/texbin" });
	assert.deepEqual(sanitizeUserSettings({ version: 1, tools: "nope" })?.tools, {});
});

test("toolPaths() returns your own copies when set, the runtime's otherwise", () => {
	const p = runtimePaths();
	const none = toolPaths();
	assert.deepEqual(none, {
		latexBin: p.texBin, videoPython: p.videoPython, ffmpeg: p.ffmpeg, ffprobe: p.ffprobe,
		voiceModel: hfSnapshot(p, PINS.kokoro), dictationPython: p.whisperPython, dictationModel: hfSnapshot(p, PINS.whisper.model),
		zonosPython: p.zonosPython, zonosModel: p.zonosModel,
		own: { latex: false, videoPython: false, ffmpeg: false, voiceModel: false, dictationPython: false, dictationModel: false, clonePython: false, cloneModel: false },
	});
	writeSettings({ version: 1, tools: { latex: "/t/bin", videoPython: "/v/bin/python", ffmpeg: "/f/bin/ffmpeg", voiceModel: "/k", dictationPython: "/w/bin/python", dictationModel: "/m", clonePython: "/z/bin/python", cloneModel: "/zm" } });
	assert.deepEqual(toolPaths(), {
		latexBin: "/t/bin", videoPython: "/v/bin/python", ffmpeg: "/f/bin/ffmpeg", ffprobe: "/f/bin/ffprobe",
		voiceModel: "/k", dictationPython: "/w/bin/python", dictationModel: "/m", zonosPython: "/z/bin/python", zonosModel: "/zm",
		own: { latex: true, videoPython: true, ffmpeg: true, voiceModel: true, dictationPython: true, dictationModel: true, clonePython: true, cloneModel: true },
	});
	assert.equal(whisperDeps.python(), "/w/bin/python");
	assert.equal(whisperDeps.modelPath(), "/m");
});

test("ownCopyRoots(): the realpath'd install roots of your LaTeX, Video Python (prefix and base prefix) and ffmpeg", async () => {
	const texDir = cached("tex");
	const venv = cached("venv");
	const base = cached("base");
	fakePython(base);
	const python = fakePython(venv, { base });
	const ffDir = cached("ff");
	const tools = { latex: fakeTex(texDir), videoPython: python, ffmpeg: fakeFfmpeg(ffDir) };
	writeSettings({ version: 1, tools });
	assert.deepEqual(ownCopyRoots(), [], "nothing until the copies are checked");
	assert.deepEqual(await recheckOwnCopies(["latex", "videoPython", "ffmpeg"]), []);
	const real = (p: string) => fs.realpathSync.native(p);
	assert.deepEqual(ownCopyRoots().sort(), [real(texDir), real(venv), real(base), real(ffDir)].sort());
	writeSettings({ version: 1 });
	assert.deepEqual(ownCopyRoots(), []);
});

// ─── Pieces use the copy in use ──────────────────────────────────────────

function fakeCtx(root: string, ran: string[]) {
	const paths = runtimePaths(root);
	return {
		paths, stage: path.join(paths.staging, "x"), signal: new AbortController().signal,
		download: async () => { throw new Error("no downloads"); },
		progress: () => {},
		// Stands in for snapshot_download: makes the model's folder in the stage's hub.
		run: async (cmd: string, args: string[]) => {
			ran.push(cmd);
			const hub = args.at(-1)!;
			fs.mkdirSync(path.join(hub, `models--${args.at(-3)!.replaceAll("/", "--")}`, "snapshots"), { recursive: true });
		},
	};
}

test("Kokoro downloads with your own Video Python when you use one", async () => {
	const root = tmp("rt");
	const ran: string[] = [];
	await kokoroPiece(PINS.kokoro).install(fakeCtx(root, ran));
	assert.deepEqual(ran, [runtimePaths(root).videoPython]);
	ownToolsDeps.saved = () => ({ videoPython: "/mine/bin/python" });
	await kokoroPiece(PINS.kokoro).install(fakeCtx(root, ran));
	assert.deepEqual(ran, [runtimePaths(root).videoPython, "/mine/bin/python"]);
});

test("the Dictation model downloads with your own Dictation Python when you use one", async () => {
	const ran: string[] = [];
	ownToolsDeps.saved = () => ({ dictationPython: "/mine/bin/python" });
	await whisperModelPiece(PINS.whisper).install(fakeCtx(tmp("rt"), ran));
	assert.deepEqual(ran, ["/mine/bin/python"]);
});

// ─── Status: own copies stand in for pieces ──────────────────────────────

/** A setup job that never installs (CI) on supported hardware, so status comes from state and own copies. */
function statusJob(features: string[] = []) {
	delete (globalThis as { __jltRuntime?: unknown }).__jltRuntime;
	const root = tmp("status");
	fs.writeFileSync(path.join(root, "requested.json"), JSON.stringify({ features }));
	const pieces = PIECES.map((p) => ({ ...p, install: async () => {}, verify: async () => false }));
	setup.startRuntimeSetup({ env: { LH_RUNTIME_DIR: root, CI: "1" } as unknown as NodeJS.ProcessEnv, supported: true, pieces });
}

test("own copies that stopped passing their check block their features with the reason", async () => {
	const venv = cached("venv");
	const python = fakePython(venv);
	writeSettings({ version: 1, tools: { latex: fakeTex(cached("tex")), videoPython: python } });
	assert.deepEqual(await recheckOwnCopies(["latex", "videoPython"]), []);
	statusJob(["videos"]);
	let s = setup.runtimeStatus();
	assert.equal(s.pieces.find((p) => p.id === "video-env")?.state, "ready");
	assert.equal(s.ready.practice, true, "your LaTeX counts as TeX");
	assert.equal(s.failure.videos, null);

	setProbe(python, { bad: ["manim"] });
	assert.deepEqual(await recheckOwnCopies(["videoPython"]), [], "checked less than a minute ago: the cached result stands");
	forgetOwnChecks();
	assert.deepEqual(await recheckOwnCopies(["latex", "videoPython"]), ["Your Video Python no longer works: can't import manim"]);
	s = setup.runtimeStatus();
	const env = s.pieces.find((p) => p.id === "video-env");
	assert.equal(env?.state, "failed");
	assert.equal(env?.reason, "Your Video Python no longer works: can't import manim");
	assert.equal(s.ready.videos, false);
	assert.equal(s.failure.videos, "Your Video Python no longer works: can't import manim");
	assert.equal(s.failure.practice, null);
	assert.equal(s.ready.practice, true);
});

// ─── The route ───────────────────────────────────────────────────────────

const req = (method: string, body?: unknown) => new Request("http://x/api/tools", { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json" } });

test("GET lists the eight items: downloaded, yours (with path and check) or not set up", async () => {
	const voice = fakeVoice(tmp("voice"));
	writeSettings({ version: 1, tools: { voiceModel: voice, dictationModel: path.join(tmp("gone"), "x") } });
	statusJob();
	const res = await route.GET();
	const { items } = (await res.json()) as { items: { item: string; label: string; feature: string; state: string; path?: string; ok?: boolean }[] };
	assert.deepEqual(items.map((i) => [i.item, i.label]), [
		["latex", "LaTeX"], ["videoPython", "Video Python"], ["ffmpeg", "ffmpeg"], ["voiceModel", "Voice model"], ["dictationPython", "Dictation Python"], ["dictationModel", "Dictation model"],
		["clonePython", "Voice clone Python"], ["cloneModel", "Voice clone model"],
	]);
	assert.equal(items.find((i) => i.item === "cloneModel")?.feature, "voice");
	assert.deepEqual(items.find((i) => i.item === "voiceModel"), { item: "voiceModel", label: "Voice model", feature: "videos", state: "yours", path: voice, ok: true, failure: null });
	assert.equal(items.find((i) => i.item === "dictationModel")?.ok, false);
	assert.deepEqual(items.find((i) => i.item === "latex"), { item: "latex", label: "LaTeX", feature: "practice", state: "not-set-up", failure: null });
});

test("PUT checks before saving; a failed check saves nothing and says why", async () => {
	statusJob();
	const bad = await route.PUT(req("PUT", { item: "voiceModel", path: fakeVoice(tmp("voice"), ["config.json"]) }));
	assert.equal(bad.status, 422);
	assert.deepEqual(await bad.json(), { ok: false, problem: "missing kokoro-v1_0.pth, voices/" });
	assert.equal(readSettings()?.tools, undefined);
	const voice = fakeVoice(tmp("voice"));
	const good = await route.PUT(req("PUT", { item: "voiceModel", path: voice }));
	assert.equal(good.status, 200);
	assert.deepEqual(readSettings()?.tools, { voiceModel: voice });
	assert.equal((await route.PUT(req("PUT", { item: "voiceModel", path: "relative/kokoro" }))).status, 400);
	assert.equal((await route.PUT(req("PUT", { item: "nope", path: "/x" }))).status, 400);
});

test("DELETE goes back to the download and keeps the other items", async () => {
	statusJob();
	writeSettings({ version: 1, tools: { voiceModel: "/k", latex: "/t" } });
	const res = await route.DELETE(req("DELETE", { item: "voiceModel" }));
	assert.equal(res.status, 200);
	assert.deepEqual(readSettings()?.tools, { latex: "/t" });
});

test("practice uses your own LaTeX, with its bin folder first on PATH and its own TeX caches", async () => {
	const bin = fakeTex(tmp("tex"));
	// latexmk writes the PDF and records what it ran with.
	exe(path.join(bin, "latexmk"), 'echo "$PATH" > env.txt; echo "$TEXMFVAR" >> env.txt; echo "%PDF" > set.pdf');
	ownToolsDeps.saved = () => ({ latex: bin });
	const saved = { ...latexDeps };
	Object.assign(latexDeps, { supported: () => true, setup: () => ({ ready: true, percent: 100 }) });
	try {
		const dir = tmp("set");
		fs.writeFileSync(path.join(dir, "set.tex"), "x");
		const r = await compileTex(dir);
		assert.equal(r.ok, true);
		const [pathVar, texmfvar] = fs.readFileSync(path.join(dir, "env.txt"), "utf8").trim().split("\n");
		assert.equal(pathVar!.split(path.delimiter)[0], fs.realpathSync.native(bin));
		assert.notEqual(texmfvar, path.join(runtimePaths().texRoot, "texmf-var"), "never the runtime TeX's own format cache");
	} finally {
		Object.assign(latexDeps, saved);
	}
});
