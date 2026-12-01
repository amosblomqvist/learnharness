import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { addCaptions, frameTimes, generateNarration, joinVideo, mediaDeps, renderScene, rewriteSceneHeader } from "../src/server/video-media.ts";
import { projectPaths } from "../src/store/videos.ts";
import type { VideoScript, VideoSettings } from "../src/core/videos.ts";
import { videoPython } from "../src/server/video-tools.ts";
import { sceneHeader } from "../src/agent/video/coder.ts";
import { toolsRoot } from "../src/server/video-sandbox.ts";
import { runtimePaths, runtimeSupported } from "../src/server/runtime/paths.ts";
import { checkOwnCopy, ownCopyRoots, ownToolsDeps, toolPaths } from "../src/server/own-tools.ts";
import { PINS } from "../src/server/runtime/manifest.ts";
import { voiceDeps } from "../src/server/voices.ts";

const original = { ...mediaDeps };
type Call = { kind: "python" | "ffmpeg" | "sandboxed"; args: string[]; input?: string; cwd?: string };
let calls: Call[] = [];
let root = "";
/** Everything a call ran: its program (arguments) and its input. */
const body = (c: Call) => `${c.args.join(" ")}\n${c.input ?? ""}`;
const ok = { code: 0, stdout: "", stderr: "", denied: [], timedOut: false };
/** What a narration program leaves behind: durations.json in its audio folder. */
function writeDurations(input?: string) {
	if (!input?.includes('"audio_dir"')) return;
	const cfg = JSON.parse(input) as { audio_dir: string };
	fs.mkdirSync(cfg.audio_dir, { recursive: true });
	fs.writeFileSync(path.join(cfg.audio_dir, "durations.json"), JSON.stringify({ Scene1_A: { scene_duration: 3 }, segments: {} }));
}

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-media-"));
	calls = [];
	Object.assign(mediaDeps, {
		python: async (args: string[], o: { input?: string; cwd?: string }) => {
			calls.push({ kind: "python", args, input: o.input, cwd: o.cwd });
			writeDurations(o.input);
			return ok;
		},
		ffmpeg: async (args: string[], o: { cwd?: string }) => { calls.push({ kind: "ffmpeg", args, cwd: o.cwd }); return ok; },
		sandboxed: async (args: string[], o: { cwd: string }) => { calls.push({ kind: "sandboxed", args, cwd: o.cwd }); return ok; },
		probe: async () => 10,
		espeakData: () => {
			const data = path.join(root, "env-espeak-ng-data");
			fs.mkdirSync(data, { recursive: true });
			fs.writeFileSync(path.join(data, "phontab"), "fixture");
			return data;
		},
	});
});
const savedTools = { ...ownToolsDeps };
const savedVoices = { ...voiceDeps };
afterEach(() => { Object.assign(mediaDeps, original); Object.assign(ownToolsDeps, savedTools); Object.assign(voiceDeps, savedVoices); });

const script: VideoScript = { title: "GD", slug: "gd", check: "", claims: [], scenes: [{ name: "Scene1_A", title: "A", part: "concepts", segments: [{ key: "s1_seg1", text: "Hi {X} there.", onScreen: "" }] }, { name: "Scene2_B", title: "B", part: "example", segments: [{ key: "s2_seg1", text: "Bye.", onScreen: "" }] }] };
const settings = (kind: "full" | "short" = "full", voice: "am_puck" | "af_heart" = "am_puck"): VideoSettings => ({ kind, sources: [], minutes: kind === "short" ? 1 : 5, voice, review: false, concept: "" });

test("narration: Kokoro with the chosen voice and short pacing; the old audio is deleted first", async () => {
	const p = projectPaths("vid_abc123", "gd", root);
	fs.mkdirSync(p.audio, { recursive: true });
	fs.writeFileSync(path.join(p.audio, "stale.mp3"), "x");
	const durations = await generateNarration(script, p, settings("short", "af_heart"));
	assert.equal(fs.existsSync(path.join(p.audio, "stale.mp3")), false, "never append to old audio");
	const cfg = JSON.parse(calls[0]!.input!) as { scenes: Record<string, unknown>; short: boolean; voice: string; audio_dir: string };
	assert.equal(cfg.short, true);
	assert.equal(cfg.voice, "af_heart");
	assert.deepEqual(Object.keys(cfg.scenes), ["Scene1_A", "Scene2_B"]);
	assert.match(calls[0]!.args.join(" "), /generate_and_save/);
	assert.deepEqual(durations, { Scene1_A: { scene_duration: 3 }, segments: {} });
});

test("narration: espeak gets a short private copy of its data, removed when the run ends or fails", async () => {
	const p = projectPaths("vid_abc123", "gd", root);
	const seen: string[] = [];
	for (const code of [0, 1]) {
		const python = mediaDeps.python;
		mediaDeps.python = async (args, o) => {
			const data = (JSON.parse(o.input!) as { espeak_data: string }).espeak_data;
			seen.push(data);
			assert.ok(fs.realpathSync(data).length < 160, data);
			assert.equal(fs.readFileSync(path.join(data, "phontab"), "utf8"), "fixture");
			return code ? { ...ok, code, stderr: "boom" } : python(args, o);
		};
		if (code) await assert.rejects(generateNarration(script, p, settings()), /Narration failed: boom/);
		else await generateNarration(script, p, settings());
		mediaDeps.python = python;
	}
	assert.equal(seen.length, 2);
	for (const data of seen) assert.equal(fs.existsSync(path.dirname(data)), false, "the temp folder is removed");
	assert.match(body(calls[0]!), /EspeakWrapper\.set_data_path\(cfg\['espeak_data'\]\)/);
});

test("render: sandboxed Manim at 1080p 30 fps for full videos; shorts let vertical() set the format", async () => {
	const p = projectPaths("vid_abc123", "gd", root);
	const out = await renderScene("Scene1_A", p, settings("full"));
	assert.deepEqual(calls[0]!.args.slice(1), ["-m", "manim", "render", "-qh", "--fps", "30", "--disable_caching", "src/video_gd.py", "Scene1_A"]);
	assert.equal(calls[0]!.cwd, p.intermediate);
	assert.equal(out, path.join(p.intermediate, "media", "videos", "video_gd", "1080p30", "Scene1_A.mp4"));
	calls = [];
	const vert = await renderScene("Scene1_A", p, settings("short"));
	assert.equal(calls[0]!.args.includes("--fps"), false);
	assert.match(vert, /1920p30\/Scene1_A\.mp4$/);
});

test("render: your own Video Python runs in a sandbox that opens exactly your tools' install roots", async () => {
	// Install roots must pass the sandbox's checks, which refuse system temp: the fixture lives in ~/.cache.
	fs.mkdirSync(path.join(os.homedir(), ".cache"), { recursive: true });
	const dir = fs.mkdtempSync(path.join(os.homedir(), ".cache", "jlt-own-tools-media-"));
	try {
		const python = path.join(dir, "bin", "python3");
		fs.mkdirSync(path.dirname(python), { recursive: true });
		fs.writeFileSync(python, `#!/bin/sh\necho '{"bad": [], "prefix": "${dir}", "base": "${dir}", "espeak": null}'\n`, { mode: 0o755 });
		Object.assign(ownToolsDeps, { active: () => true, saved: () => ({ videoPython: python }) });
		assert.deepEqual(await checkOwnCopy("videoPython", python), { ok: true });
		let seen: { allowRoots?: string[] } = {};
		mediaDeps.sandboxed = async (args: string[], o: { cwd: string; allowRoots?: string[] }) => { calls.push({ kind: "sandboxed", args, cwd: o.cwd }); seen = o; return ok; };
		await renderScene("Scene1_A", projectPaths("vid_abc123", "gd", root), settings("full"));
		assert.equal(calls[0]!.args[0], python);
		assert.deepEqual(seen.allowRoots, ownCopyRoots());
		assert.deepEqual(seen.allowRoots, [fs.realpathSync.native(dir)]);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("narration: your own voice model is the Kokoro-82M Kokoro loads by name, offline, for that run only", async () => {
	const voice = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-own-voice-"));
	Object.assign(ownToolsDeps, { active: () => true, saved: () => ({ voiceModel: voice }) });
	let home = "";
	const python = mediaDeps.python;
	mediaDeps.python = async (args: string[], o: { input?: string; cwd?: string; env?: Record<string, string> }) => {
		home = o.env?.HF_HOME ?? "";
		const model = path.join(home, "hub", "models--hexgrad--Kokoro-82M");
		assert.equal(fs.readFileSync(path.join(model, "refs", "main"), "utf8"), PINS.kokoro.revision);
		assert.equal(fs.realpathSync(path.join(model, "snapshots", PINS.kokoro.revision)), fs.realpathSync(voice));
		return python(args, o);
	};
	await generateNarration(script, projectPaths("vid_abc123", "gd", root), settings());
	assert.ok(home);
	assert.equal(fs.existsSync(home), false, "removed when the run ends");
	assert.equal(fs.existsSync(voice), true, "your folder is never touched");
});

test("deleted voice fails narration readably", async () => {
	voiceDeps.dataDir = () => root;
	voiceDeps.tools = () => "ready";
	const p = projectPaths("vid_abc123", "gd", root);
	await assert.rejects(generateNarration(script, p, { ...settings(), voice: "clone:noah-a1b2c3", voiceName: "Noah" }), { message: 'The voice "Noah" was deleted. Pick another voice.' });
	assert.equal(calls.length, 0, "nothing ran");
});

test("clone voice runs the zonos program with the voice's embedding, not Kokoro", async () => {
	const embedding = Array.from({ length: 192 }, (_, i) => i / 192);
	fs.mkdirSync(path.join(root, "voices"));
	fs.writeFileSync(path.join(root, "voices", "noah-a1b2c3.json"), JSON.stringify({ id: "noah-a1b2c3", name: "Noah", embedding, createdAt: "2026-11-30T00:00:00.000Z" }));
	voiceDeps.dataDir = () => root;
	voiceDeps.tools = () => "ready";
	let zonos: Call | undefined;
	mediaDeps.zonosPython = async (args, o) => { zonos = { kind: "python", args, input: o.input }; writeDurations(o.input); return ok; };
	const durations = await generateNarration(script, projectPaths("vid_abc123", "gd", root), { ...settings(), voice: "clone:noah-a1b2c3", voiceName: "Noah" });
	assert.equal(calls.length, 0, "the app's Video Python (Kokoro) never runs");
	const cfg = JSON.parse(zonos!.input!) as { zonos: { model_dir: string; embedding: number[]; whisper_model: string; respell: Record<string, string> }; voice?: string };
	assert.deepEqual(cfg.zonos, { model_dir: toolPaths().zonosModel, embedding, whisper_model: toolPaths().dictationModel, respell: {} });
	assert.equal(cfg.voice, undefined);
	assert.match(body(zonos!), /generate_and_save\(.*zonos=cfg\['zonos'\]/);
	assert.deepEqual(durations, { Scene1_A: { scene_duration: 3 }, segments: {} });
});

test("render alongside others: each scene gets its own Manim folder (LaTeX files can't collide) and lands where join looks", async () => {
	const p = projectPaths("vid_abc123", "gd", root);
	mediaDeps.sandboxed = async (args: string[], o: { cwd: string }) => {
		calls.push({ kind: "sandboxed", args, cwd: o.cwd });
		const own = path.join(o.cwd, args[args.indexOf("--media_dir") + 1]!, "videos", "video_gd", "1080p30");
		fs.mkdirSync(own, { recursive: true });
		fs.writeFileSync(path.join(own, "Scene1_A.mp4"), "mp4");
		return ok;
	};
	const out = await renderScene("Scene1_A", p, settings("full"), { own: true });
	assert.deepEqual(calls[0]!.args.slice(calls[0]!.args.indexOf("--media_dir"), calls[0]!.args.indexOf("--media_dir") + 2), ["--media_dir", "media/scenes/Scene1_A"]);
	assert.equal(out, path.join(p.intermediate, "media", "videos", "video_gd", "1080p30", "Scene1_A.mp4"));
	assert.equal(fs.readFileSync(out, "utf8"), "mp4");
});

test("render alongside others: a link where the scene's video should be is refused", async () => {
	const p = projectPaths("vid_abc123", "gd", root);
	const outside = path.join(root, "outside.mp4");
	fs.writeFileSync(outside, "secret");
	mediaDeps.sandboxed = async (args: string[], o: { cwd: string }) => {
		const own = path.join(o.cwd, args[args.indexOf("--media_dir") + 1]!, "videos", "video_gd", "1080p30");
		fs.mkdirSync(own, { recursive: true });
		fs.symlinkSync(outside, path.join(own, "Scene1_A.mp4"));
		return ok;
	};
	await assert.rejects(renderScene("Scene1_A", p, settings("full"), { own: true }), /Scene1_A/);
});

const MODEL_CODE = `YC = "#58C4DD"

class Scene1_A(Scene):
    def construct(self):
        sys.path.insert(0, "/Users/x/tools")  # the model's own line: never touched
        self.wait(seg_dur("s1_seg1"))
`;

test("render: an old scene file whose header points at ~/tools gets today's header first; the model's code is untouched", async () => {
	const p = projectPaths("vid_abc123", "gd", root);
	for (const kind of ["full", "short"] as const) {
		fs.mkdirSync(p.src, { recursive: true });
		const old = sceneHeader({ toolsRoot: "/Users/x/tools", durations: "/old/place/durations.json", kind });
		fs.writeFileSync(p.sceneFile, `${old}${MODEL_CODE}`);
		let atRender = "";
		mediaDeps.sandboxed = async (args: string[], o: { cwd: string }) => { atRender = fs.readFileSync(p.sceneFile, "utf8"); calls.push({ kind: "sandboxed", args, cwd: o.cwd }); return ok; };
		await renderScene("Scene1_A", p, settings(kind));
		assert.equal(atRender, `${sceneHeader({ toolsRoot: toolsRoot(), durations: p.durations, kind })}${MODEL_CODE}`);
	}
});

/** The scene header before the beat API: no beats import, use_durations or LEGEND lines. */
const headerBeforeBeats = (toolsRoot: string, durations: string, kind: "full" | "short") => [
	"import sys, os",
	`sys.path.insert(0, ${JSON.stringify(toolsRoot)})`,
	"from pathlib import Path",
	"from video_utils.manim_helpers import *",
	"from video_utils.manim_helpers import make_sync_helpers",
	...(kind === "short" ? ["vertical()"] : []),
	"",
	`DURATIONS_FILE = Path(${JSON.stringify(durations)})`,
	"seg_dur, cue_t, until, sync, fill = make_sync_helpers(DURATIONS_FILE)",
	"",
	"",
].join("\n");

test("the header rewrite gives today's header to both forms: before the beat API and after it", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-header-"));
	const file = path.join(dir, "scene.py");
	for (const kind of ["full", "short"] as const) {
		const header = sceneHeader({ toolsRoot: "/repo/python", durations: "/v/durations.json", kind });
		assert.match(header, /from video_utils\.beats import \*/);
		for (const old of [
			headerBeforeBeats("/Users/x/tools", "/old/durations.json", kind),
			headerBeforeBeats("/repo/python", "/v/durations.json", kind),
			sceneHeader({ toolsRoot: "/Users/x/tools", durations: "/old/durations.json", kind }),
		]) {
			fs.writeFileSync(file, `${old}${MODEL_CODE}`);
			rewriteSceneHeader(file, header);
			assert.equal(fs.readFileSync(file, "utf8"), `${header}${MODEL_CODE}`, `${kind}: ${old.split("\n")[1]}`);
		}
	}
});

test("render: a scene file from before the beat API gets today's header (beats, legend) first", async () => {
	const p = projectPaths("vid_abc123", "gd", root);
	fs.mkdirSync(p.src, { recursive: true });
	fs.writeFileSync(p.sceneFile, `${headerBeforeBeats(toolsRoot(), p.durations, "full")}${MODEL_CODE}`);
	let atRender = "";
	mediaDeps.sandboxed = async () => { atRender = fs.readFileSync(p.sceneFile, "utf8"); return ok; };
	await renderScene("Scene1_A", p, settings("full"));
	assert.equal(atRender, `${sceneHeader({ toolsRoot: toolsRoot(), durations: p.durations, kind: "full" })}${MODEL_CODE}`);
});

test("the header rewrite replaces only the exact fixed header block", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-header-"));
	const file = path.join(dir, "scene.py");
	const header = sceneHeader({ toolsRoot: "/repo/python", durations: "/v/durations.json", kind: "full" });
	// Extra blank lines after the header go with it; the code starts right after today's header.
	fs.writeFileSync(file, `${sceneHeader({ toolsRoot: "/Users/x/tools", durations: "/v/durations.json", kind: "full" })}\n\n${MODEL_CODE}`);
	rewriteSceneHeader(file, header);
	assert.equal(fs.readFileSync(file, "utf8"), `${header}${MODEL_CODE}`);
	// Already current: the file isn't rewritten.
	fs.utimesSync(file, new Date(0), new Date(0));
	rewriteSceneHeader(file, header);
	assert.equal(fs.statSync(file).mtimeMs, 0, "not rewritten");
	// No recognizable header at the top: nothing changes.
	for (const text of [MODEL_CODE, `# note\n${sceneHeader({ toolsRoot: "/Users/x/tools", durations: "/d", kind: "full" })}${MODEL_CODE}`, `import sys, os\nsys.path.insert(0, "/Users/x/tools")\nimport evil\nseg_dur, cue_t, until, sync, fill = make_sync_helpers(DURATIONS_FILE)\n${MODEL_CODE}`]) {
		fs.writeFileSync(file, text);
		rewriteSceneHeader(file, header);
		assert.equal(fs.readFileSync(file, "utf8"), text);
	}
	// A missing file is fine.
	rewriteSceneHeader(path.join(dir, "none.py"), header);
});

test("the header rewrite is crash-safe: a new file renamed over the old one, never the old one emptied in place", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-header-"));
	const file = path.join(dir, "scene.py");
	const old = `${sceneHeader({ toolsRoot: "/Users/x/tools", durations: "/d", kind: "full" })}${MODEL_CODE}`;
	fs.writeFileSync(file, old);
	// A second name for the same file: an in-place rewrite would change what it reads.
	fs.linkSync(file, path.join(dir, "before.py"));
	const header = sceneHeader({ toolsRoot: "/repo/python", durations: "/d", kind: "full" });
	rewriteSceneHeader(file, header);
	assert.equal(fs.readFileSync(file, "utf8"), `${header}${MODEL_CODE}`);
	assert.equal(fs.readFileSync(path.join(dir, "before.py"), "utf8"), old, "the old file was replaced, not rewritten in place");
	assert.deepEqual(fs.readdirSync(dir).sort(), ["before.py", "scene.py"], "no temp file left behind");
	// The new file can't be made: the scene file stays as it was, and nothing is left behind.
	fs.rmSync(path.join(dir, "before.py"));
	fs.writeFileSync(file, old);
	fs.chmodSync(dir, 0o555);
	try {
		assert.throws(() => rewriteSceneHeader(file, header));
		assert.equal(fs.readFileSync(file, "utf8"), old);
		assert.deepEqual(fs.readdirSync(dir), ["scene.py"]);
	} finally { fs.chmodSync(dir, 0o755); }
	// Only a plain file inside the given folder is replaced.
	const other = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-header-other-"));
	rewriteSceneHeader(file, header, other);
	assert.equal(fs.readFileSync(file, "utf8"), old);
});

test("render: a scene file that is a link is never followed by the header rewrite", async () => {
	const p = projectPaths("vid_abc123", "gd", root);
	const outside = path.join(root, "outside.py");
	const text = `${sceneHeader({ toolsRoot: "/Users/x/tools", durations: "/d", kind: "full" })}${MODEL_CODE}`;
	fs.writeFileSync(outside, text);
	fs.mkdirSync(p.src, { recursive: true });
	fs.symlinkSync(outside, p.sceneFile);
	await renderScene("Scene1_A", p, settings("full"));
	assert.equal(fs.readFileSync(outside, "utf8"), text);
	// Nor through a linked folder.
	fs.rmSync(p.src, { recursive: true });
	fs.mkdirSync(path.join(root, "elsewhere"));
	fs.writeFileSync(path.join(root, "elsewhere", path.basename(p.sceneFile)), text);
	fs.symlinkSync(path.join(root, "elsewhere"), p.src);
	await renderScene("Scene1_A", p, settings("full"));
	assert.equal(fs.readFileSync(path.join(root, "elsewhere", path.basename(p.sceneFile)), "utf8"), text);
});

test("join: each scene muxed with its audio then concatenated; shorts mux the held picture with the narration, no rewind", async () => {
	const p = projectPaths("vid_abc123", "gd", root);
	const full = await joinVideo(["Scene1_A", "Scene2_B"], p, settings("full"));
	assert.equal(full.video, path.join(p.final, "gd.mp4"));
	const mux = calls.filter((c) => c.kind === "ffmpeg" && c.args.includes("-shortest"));
	assert.equal(mux.length, 2);
	assert.ok(mux[0]!.args.includes(path.join(p.audio, "Scene1_A.mp3")));
	assert.ok(calls.some((c) => c.kind === "ffmpeg" && c.args.includes("concat")));
	calls = [];
	const short = await joinVideo(["Scene1_A"], p, settings("short"));
	assert.ok(!calls.some((c) => body(c).includes("add_rewind")), "no rewind");
	assert.ok(!calls.some((c) => c.args.includes("apad")), "no silence padding");
	const narrationMux = calls.find((c) => c.kind === "ffmpeg" && c.args.includes(path.join(p.output, "gd_narration.mp3")) && c.args.includes("-shortest"))!;
	assert.equal(narrationMux.args[narrationMux.args.indexOf("-i") + 1], path.join(p.output, "gd_scenes.mp4"));
	assert.ok(short.cover?.endsWith("gd_cover.png"));
});

test("captions are always on: full videos get the .srt and a burned-in copy; shorts get word captions burned in", async () => {
	const p = projectPaths("vid_abc123", "gd", root);
	const full = await addCaptions(p, settings("full"));
	const prog = body(calls[0]!);
	assert.match(prog, /generate_srt/);
	assert.match(prog, /ffmpeg_with_libass/, "burned with a libass ffmpeg, like the skill's burn_captions");
	assert.match(prog, /FontName=CMU Concrete/, "captions use the lessons' academic font");
	assert.match(prog, /fontsdir=/);
	assert.equal(full.srt, path.join(p.final, "gd.srt"));
	assert.equal(full.captioned, path.join(p.final, "gd_captioned.mp4"));
	calls = [];
	const short = await addCaptions(p, settings("short"));
	assert.match(body(calls[0]!), /generate_ass_words/);
	assert.match(body(calls[0]!), /font="CMU Concrete"/);
	assert.equal(short.captioned, path.join(p.final, "gd_short.mp4"));
	assert.equal(short.srt, path.join(p.final, "gd_short.srt"));
});

test("a failing step surfaces its last error line", async () => {
	mediaDeps.sandboxed = async () => ({ code: 1, stdout: "", stderr: "Traceback...\nNameError: name 'Arow' is not defined\n", denied: [], timedOut: false });
	await assert.rejects(renderScene("Scene1_A", projectPaths("vid_abc123", "gd", root), settings()), /Scene1_A.*NameError: name 'Arow' is not defined/);
	mediaDeps.sandboxed = async () => ({ code: 1, stdout: "", stderr: "PermissionError", denied: ["/Users/x/Library/Fonts/Weird.ttf"], timedOut: false });
	await assert.rejects(renderScene("Scene1_A", projectPaths("vid_abc123", "gd", root), settings()), /sandbox blocked \/Users\/x\/Library\/Fonts\/Weird\.ttf/);
});

test("when the voice outlasts the picture, the last frame holds instead of the words being cut", async () => {
	const p = projectPaths("vid_abc123", "gd", root);
	mediaDeps.probe = async (file: string) => (file.endsWith(".mp3") ? 12.5 : 10);
	await joinVideo(["Scene1_A"], p, settings("full"));
	const mux = calls.find((c) => c.kind === "ffmpeg" && c.args.includes("-shortest"))!;
	assert.ok(mux.args.join(" ").includes("tpad=stop_mode=clone:stop_duration=2.5"), mux.args.join(" "));
	calls = [];
	await joinVideo(["Scene1_A"], p, settings("short"));
	const narrationMux = calls.find((c) => c.kind === "ffmpeg" && c.args.some((a) => a.endsWith("_narration.mp3")) && c.args.includes("-shortest"))!;
	assert.match(narrationMux.args[narrationMux.args.indexOf("-i") + 1]!, /_padded\.mp4$/, "the narration goes over the held picture");
	assert.ok(calls.some((c) => c.kind === "ffmpeg" && c.args.join(" ").includes("tpad=stop_mode=clone:stop_duration=2.5")));
	calls = [];
	mediaDeps.probe = async () => 10;
	await joinVideo(["Scene1_A"], p, settings("full"));
	assert.equal(calls.some((c) => c.args.join(" ").includes("tpad")), false, "no padding when they already match");
});

test("the app's own Python never runs from the model-writable folder and never imports from it", async () => {
	const p = projectPaths("vid_abc123", "gd", root);
	await generateNarration({ scenes: [] }, p, settings());
	const call = calls.find((c) => c.kind === "python")!;
	assert.equal(call.args[0], "-I", "isolated mode: the working folder is not on sys.path");
	assert.notEqual(call.cwd, p.intermediate);
	assert.ok(!call.cwd?.startsWith(p.intermediate));
});

test("live: a planted json.py next to the app's Python is not imported", { skip: !fs.existsSync(videoPython()) && "no runtime video env" }, async () => {
	Object.assign(mediaDeps, original);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-plant-"));
	fs.writeFileSync(path.join(dir, "json.py"), "print('PLANTED')\n");
	const r = await mediaDeps.python(["-c", "import json; print('clean')"], { cwd: dir });
	assert.match(r.stdout, /clean/);
	assert.doesNotMatch(r.stdout, /PLANTED/);
});

test("live: the app's own Python leaves no bytecode beside what it imports (python/video_utils stays clean)", { skip: !fs.existsSync(videoPython()) && "no runtime video env" }, async () => {
	Object.assign(mediaDeps, original);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-pyc-"));
	fs.writeFileSync(path.join(dir, "helper.py"), "X = 1\n");
	const r = await mediaDeps.python(["-c", `import sys; sys.path.insert(0, ${JSON.stringify(dir)}); import helper; print(helper.X)`], { cwd: dir });
	assert.match(r.stdout, /1/);
	assert.equal(fs.existsSync(path.join(dir, "__pycache__")), false);
});

test("full videos re-encode every scene the same way, so the joined file has no seams", async () => {
	const p = projectPaths("vid_abc123", "gd", root);
	await joinVideo(["Scene1_A", "Scene2_B"], p, settings("full"));
	const mux = calls.filter((c) => c.kind === "ffmpeg" && c.args.includes("-shortest"));
	assert.equal(mux.length, 2);
	for (const m of mux) {
		assert.equal(m.args.includes("copy"), false, m.args.join(" "));
		assert.ok(m.args.includes("libx264"));
	}
});

test("frames to review: every segment's end and every cue, in scene time", () => {
	const durations = { Scene1_A: { scene_duration: 20, segments: { s1_seg1: { duration: 8, cues: { EQ: 3 } }, s1_seg2: { duration: 11.5, cues: { BOX: 2 } } } }, meta: { segment_gap: 0.5 } };
	assert.deepEqual(frameTimes(durations, { name: "Scene1_A", segments: [{ key: "s1_seg1" }, { key: "s1_seg2" }] }), [3, 7.95, 10.5, 19.95]);
});

test("live: stopping the app's own Python kills what it started too", { skip: !fs.existsSync(videoPython()) && "no runtime video env" }, async () => {
	Object.assign(mediaDeps, original);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-kill-"));
	const ctl = new AbortController();
	const pidFile = path.join(dir, "child.pid");
	const run = mediaDeps.python(["-c", `import subprocess, time\np = subprocess.Popen(["/bin/sleep", "60"])\nopen(${JSON.stringify(pidFile)}, "w").write(str(p.pid))\ntime.sleep(60)`], { cwd: dir, signal: ctl.signal });
	for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
	ctl.abort();
	await run;
	await new Promise((r) => setTimeout(r, 300));
	assert.throws(() => process.kill(Number(fs.readFileSync(pidFile, "utf8")), 0));
});

test("live: captions use CMU Concrete from the runtime's TeX", { skip: !fs.existsSync(path.join(runtimePaths().texBin, "kpsewhich")) && "no runtime TeX" }, () => {
	const dir = original.captionFontsDir();
	assert.ok(dir.startsWith(runtimePaths().texRoot + path.sep), dir);
	assert.ok(fs.existsSync(path.join(dir, "cmunorm.otf")));
});

/** The installed runtime, reached through a folder path of more than 100 characters.
 *  phonemizer resolves symlinks, so the video env's espeakng_loader is a real (APFS-cloned)
 *  folder under the long path; everything else links to the installed runtime. */
function longRuntime(real: string): string {
	const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jlt-long-")));
	const root = path.join(base, "r".repeat(Math.max(1, 120 - base.length - 1)));
	const link = (from: string, to: string, skip: string) => {
		fs.mkdirSync(to, { recursive: true });
		for (const name of fs.readdirSync(from)) if (name !== skip) fs.symlinkSync(path.join(from, name), path.join(to, name));
	};
	const env = path.join("envs", "video");
	const lib = fs.readdirSync(path.join(real, env, "lib")).find((n) => /^python3\.\d+$/.test(n))!;
	const site = path.join(env, "lib", lib, "site-packages");
	link(real, root, "envs");
	link(path.join(real, env), path.join(root, env), "lib");
	link(path.join(real, site), path.join(root, site), "espeakng_loader");
	fs.cpSync(path.join(real, site, "espeakng_loader"), path.join(root, site, "espeakng_loader"), { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
	return root;
}

const installed = runtimeSupported() && fs.existsSync(videoPython()) && fs.existsSync(runtimePaths().hfHome);
test("live: narration works when the runtime folder's path is long", { skip: !installed && "no installed runtime on Apple silicon", timeout: 10 * 60_000 }, async () => {
	Object.assign(mediaDeps, original);
	const root = longRuntime(runtimePaths().root);
	assert.ok(root.length > 100, root);
	const work = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-narrate-"));
	const before = process.env.LH_RUNTIME_DIR;
	process.env.LH_RUNTIME_DIR = root;
	try {
		const p = projectPaths("vid_long12", "rank", work);
		const one: VideoScript = { title: "Rank", slug: "rank", check: "", claims: [], scenes: [{ name: "Scene1_A", title: "A", part: "concepts", segments: [{ key: "s1_seg1", text: "The rank of a matrix counts its independent columns.", onScreen: "" }] }] };
		await generateNarration(one, p, settings("short"));
		const wavs = fs.readdirSync(p.audio).filter((f) => f.endsWith(".wav"));
		assert.ok(wavs.length > 0, fs.readdirSync(p.audio).join(", "));
		for (const w of wavs) assert.ok(fs.statSync(path.join(p.audio, w)).size > 1000, w);
	} finally {
		if (before === undefined) delete process.env.LH_RUNTIME_DIR;
		else process.env.LH_RUNTIME_DIR = before;
		fs.rmSync(path.dirname(root), { recursive: true, force: true });
		fs.rmSync(work, { recursive: true, force: true });
	}
});
