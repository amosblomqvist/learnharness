import assert from "node:assert/strict";
import { test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { FatalToolError, LayoutCapError, codeScenes, coderPrompt, coderSystem, sceneHeader, type CoderTools } from "../src/agent/video/coder.ts";
import { reviewScreenshots, reviewerSystem } from "../src/agent/video/reviewer.ts";
import type { VideoRecord } from "../src/core/videos.ts";
import type { ProjectPaths } from "../src/store/videos.ts";

function fauxEngine(steps: FauxResponseStep[]): PiEngine {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}
const call = (name: string, args: Record<string, unknown>, id: string) => fauxAssistantMessage([fauxToolCall(name, args as never, { id })], { stopReason: "toolUse" });

const paths: ProjectPaths = {
	root: "/v", intermediate: "/v/intermediate", src: "/v/intermediate/src", assets: "/v/intermediate/src/assets/gd", audio: "/v/intermediate/audio/video_gd",
	review: "/v/intermediate/review/video_gd", output: "/v/intermediate/output", final: "/v/final", sceneFile: "/v/intermediate/src/video_gd.py", durations: "/v/intermediate/audio/video_gd/durations.json",
};
const record = (kind: "full" | "short" = "full"): VideoRecord => ({
	version: 1, id: "vid_abc123", title: "GD", kind, createdAt: "", updatedAt: "", status: "making", step: "code", steps: {}, usage: {},
	settings: { kind, sources: [], minutes: 5, voice: "am_puck", review: false, concept: "" },
	script: { title: "GD", slug: "gd", check: "x1 = 1.8", claims: [], scenes: [{ name: "Scene1_Why", title: "Why", part: "concepts", segments: [{ key: "s1_seg1", text: "Here's {EQ} the idea.", onScreen: "the curve" }] }] },
});
const durations = { Scene1_Why: { scene_duration: 12.5, segments: { s1_seg1: { duration: 12.5, cues: { EQ: 3.2 }, sentences: [] } } }, segments: { s1_seg1: 12.5 } };

function fakeTools(validations: number[]): CoderTools & { written: string[]; screenshotsTaken: number } {
	const t = {
		written: [] as string[],
		screenshotsTaken: 0,
		writeSceneFile: async (code: string) => { t.written.push(code); },
		readSceneFile: async () => t.written.at(-1) ?? null,
		listAssets: async () => ["assets/sources/f_1/pictures/slide2_1.png"],
		cropPdfFigure: async () => "assets/gd/fig1.png",
		validate: async () => { const n = validations.shift() ?? 0; return { issues: n, report: n ? `TOTAL: ${n} issues across 1 scenes` : "✓ No issues found" }; },
		screenshots: async () => { t.screenshotsTaken++; return "No problems."; },
		renderCheck: async () => ({ ok: true }),
		loadCheck: async () => null as string | null,
	};
	return t;
}

test("prompts carry the skill's Manim rules; shorts add the short format", () => {
	assert.match(coderSystem("full"), /Anti-overlap rules \(CRITICAL\)/);
	assert.match(coderSystem("full"), /^#+ Motion \(3b1b timing\)$/m);
	assert.doesNotMatch(coderSystem("full"), /Short mechanics/);
	assert.match(coderSystem("short"), /Short mechanics/);
	assert.match(coderSystem("full"), /sys\.path\.insert\(0, "<added for you>"\)/, "the app adds the path");
	assert.doesNotMatch(coderSystem("full"), /~\/tools/);
});

test("the fixed header: imports, the beat API, sync helpers, the legend, vertical() for shorts only", () => {
	assert.equal(sceneHeader({ toolsRoot: "/repo/python", durations: "/v/durations.json", kind: "full" }), [
		"import sys, os",
		'sys.path.insert(0, "/repo/python")',
		"from pathlib import Path",
		"from video_utils.manim_helpers import *",
		"from video_utils.manim_helpers import make_sync_helpers",
		"from video_utils.beats import *",
		"",
		'DURATIONS_FILE = Path("/v/durations.json")',
		"seg_dur, cue_t, until, sync, fill = make_sync_helpers(DURATIONS_FILE)",
		"use_durations(DURATIONS_FILE)",
		'LEGEND = load_legend(DURATIONS_FILE.with_name("legend.json"))',
		"",
		"",
	].join("\n"));
	assert.match(sceneHeader({ toolsRoot: "/t", durations: "/d", kind: "short" }), /^from video_utils\.beats import \*\nvertical\(\)\n\nDURATIONS_FILE/m, "vertical() right after the beats import");
	const full = sceneHeader({ toolsRoot: "/repo/python", durations: paths.durations, kind: "full" });
	assert.match(full, /sys\.path\.insert\(0, "\/repo\/python"\)/);
	assert.match(full, /from video_utils\.manim_helpers import \*/);
	assert.match(full, /DURATIONS_FILE = Path\("\/v\/intermediate\/audio\/video_gd\/durations\.json"\)/);
	assert.match(full, /seg_dur, cue_t, until, sync, fill = make_sync_helpers\(DURATIONS_FILE\)/);
	assert.doesNotMatch(full, /vertical\(\)/);
	assert.match(sceneHeader({ toolsRoot: "/t", durations: "/d", kind: "short" }), /^vertical\(\)$/m);
});

test("submit needs a clean check; the written file starts with the header; cue times reach the prompt", async () => {
	let firstPrompt = "";
	let afterEarlySubmit = "";
	const engine = fauxEngine([
		(ctx) => { firstPrompt = JSON.stringify(ctx.messages); return call("write_scene_file", { code: "class Scene1_Why(Scene):\n    def construct(self): pass" }, "w1"); },
		call("submit", {}, "s0"),
		(ctx) => { afterEarlySubmit = JSON.stringify(ctx.messages.at(-1)); return call("validate", {}, "v1"); },
		call("validate", {}, "v2"),
		call("screenshots", {}, "p1"),
		call("submit", {}, "s1"),
	]);
	const tools = fakeTools([2, 0]);
	const out = await codeScenes({ record: record(), paths, durations, tools, engine, toolsRoot: "/repo/python" });
	assert.match(firstPrompt, /EQ at 3\.2 s/);
	assert.match(firstPrompt, /Scene1_Why/);
	assert.match(afterEarlySubmit, /validate\(\) has not reported 0 issues/);
	assert.ok(tools.written[0]!.startsWith(sceneHeader({ toolsRoot: "/repo/python", durations: paths.durations, kind: "full" })));
	assert.equal(out.rounds, 1, "one failing check before the clean one");
	assert.equal(tools.screenshotsTaken, 1);
});

test("edit_scene_file changes only the matched text, keeps the header, and refuses an ambiguous edit", async () => {
	const results: string[] = [];
	const engine = fauxEngine([
		call("write_scene_file", { code: "class Scene1_Why(Scene):\n    def construct(self):\n        a = 1\n        b = 1" }, "w1"),
		call("edit_scene_file", { edits: [{ old: "= 1", new: "= 2" }] }, "e1"),
		(ctx) => { results.push(JSON.stringify(ctx.messages.at(-1))); return call("edit_scene_file", { edits: [{ old: "a = 1", new: "a = 3" }, { old: "b = 1", new: "b = 4" }] }, "e2"); },
		(ctx) => { results.push(JSON.stringify(ctx.messages.at(-1))); return call("validate", {}, "v1"); },
		call("screenshots", {}, "p1"),
		call("submit", {}, "s1"),
	]);
	const tools = fakeTools([0]);
	await codeScenes({ record: record(), paths, durations, tools, engine, toolsRoot: "/repo/python" });
	assert.match(results[0]!, /occurs 2 times/, "an edit that matches twice changes nothing");
	assert.equal(tools.written.length, 2, "the ambiguous edit wrote nothing");
	const header = sceneHeader({ toolsRoot: "/repo/python", durations: paths.durations, kind: "full" });
	assert.equal(tools.written[1], `${header}class Scene1_Why(Scene):\n    def construct(self):\n        a = 3\n        b = 4\n`);
});

test("two screenshot reviews at most: after them a change needs only a clean validate()", async () => {
	let third = "";
	const engine = fauxEngine([
		call("write_scene_file", { code: "class Scene1_Why(Scene): pass" }, "w1"),
		call("validate", {}, "v1"), call("screenshots", {}, "p1"),
		call("edit_scene_file", { edits: [{ old: "pass", new: "x = 1" }] }, "e1"),
		call("validate", {}, "v2"), call("screenshots", {}, "p2"),
		call("edit_scene_file", { edits: [{ old: "x = 1", new: "x = 2" }] }, "e2"),
		call("screenshots", {}, "p3"),
		(ctx) => { third = JSON.stringify(ctx.messages.at(-1)); return call("validate", {}, "v3"); },
		call("submit", {}, "s1"),
	]);
	const tools = fakeTools([0, 0, 0]);
	await codeScenes({ record: record(), paths, durations, tools, engine, toolsRoot: "/repo/python" });
	assert.equal(tools.screenshotsTaken, 2, "the third request doesn't run a review");
	assert.match(third, /reviews are used up/);
});

const beatRecord = (kind: "full" | "short" = "full"): VideoRecord => ({
	...record(kind),
	script: {
		title: "GD", slug: "gd", check: "x1 = 1.8", claims: [],
		legend: [{ name: "x", color: "BLUE", meaning: "the guess" }, { name: "the slope", color: "ORANGE", meaning: "how steep" }],
		scenes: [
			{ name: "Scene1_Ask", title: "Which way?", part: "question", visual: "a ball on a hill", segments: [
				{ key: "s1_seg1", text: "Here's {HILL} a hill. Which way does it roll? {PAUSE} It rolls {ROLL} down.", beats: [
					{ cue: "HILL", show: "the hill draws in, the ball on top" }, { cue: "PAUSE", show: "hold: the ball waits" }, { cue: "ROLL", show: "the ball rolls left" },
				] },
				{ key: "s1_seg2", text: "My own {NEW} words.", edited: true, beats: [{ cue: "GONE", show: "an old arrow" }] },
			] },
			{ name: "Scene2_Old", title: "Older", part: "concepts", segments: [{ key: "s2_seg1", text: "Old {EQ} line.", onScreen: "the old way" }] },
		],
	},
});
const beatDurations = {
	Scene1_Ask: { scene_duration: 20, segments: { s1_seg1: { duration: 12, cues: { HILL: 0.4, PAUSE: 4.25, ROLL: 7.8 } }, s1_seg2: { duration: 7.5, cues: { NEW: 1.1 } } } },
	Scene2_Old: { scene_duration: 5, segments: { s2_seg1: { duration: 5, cues: { EQ: 1.5 } } } },
};

test("the coder's prompt: each scene's visual, each beat at its cue time, the pause as a hold, the legend", () => {
	const p = coderPrompt({ record: beatRecord(), durations: beatDurations });
	assert.match(p, /THE COLOUR LEGEND \(use LEGEND\["x"\] and so on: each keeps its colour for the whole video\)\nx: BLUE \(the guess\)\nthe slope: ORANGE \(how steep\)/);
	assert.match(p, /class Scene1_Ask — "Which way\?" \(question, 20 s\)\n  visual: a ball on a hill/);
	assert.ok(p.includes([
		"  s1_seg1 (12 s)",
		"    narration: Here's {HILL} a hill. Which way does it roll? {PAUSE} It rolls {ROLL} down.",
		"    {HILL} at 0.4 s: the hill draws in, the ball on top",
		"    {PAUSE} at 4.25 s (a silent hold of 3 s): hold: the ball waits",
		"    {ROLL} at 7.8 s: the ball rolls left",
	].join("\n")), p);
	assert.ok(p.includes([
		"  s1_seg2 (7.5 s)",
		"    narration: My own {NEW} words.",
		"    {NEW} at 1.1 s: (no planned beat: the learner added this cue; show what the narration names there)",
		"    {GONE} (cue removed by the learner's edit — skip)",
	].join("\n")), p);
	assert.ok(p.includes("  s2_seg1 (5 s; EQ at 1.5 s)\n    narration: Old {EQ} line.\n    on screen: the old way"), "an older script's segment reads as before");
	assert.match(p, /class Scene2_Old — "Older" \(concepts, 5 s\)\n/);
	assert.doesNotMatch(p, /Scene2_Old[^\n]*\n  visual:/);
	assert.match(p, /THE PYTHON CHECK \(use exactly these numbers on screen\)\nx1 = 1\.8/);
	assert.ok(p.indexOf("THE COLOUR LEGEND") < p.indexOf("THE SCRIPT"));
	const repair = coderPrompt({ record: beatRecord(), durations: beatDurations, repair: { scene: "Scene1_Ask", error: "boom" } });
	assert.match(repair, /REPAIR: Scene1_Ask failed to render\. Fix it \(and only what it needs\), validate, then submit\.\nboom/);
	const noLegend = beatRecord();
	delete noLegend.script!.legend;
	assert.doesNotMatch(coderPrompt({ record: noLegend, durations: beatDurations }), /THE COLOUR LEGEND/);
	assert.match(coderPrompt({ record: beatRecord(), durations: {} }), /\{HILL\}: the hill draws in/, "no narration yet: no times");
});

test("six failing checks stop the coder with a layout cap", async () => {
	const engine = fauxEngine(Array.from({ length: 8 }, (_, i) => call("validate", {}, `v${i}`)));
	await assert.rejects(codeScenes({ record: record(), paths, durations, tools: fakeTools([3, 3, 3, 3, 3, 3, 3, 3]), engine, toolsRoot: "/t" }), LayoutCapError);
});

test("a repair run names the scene and its render error", async () => {
	let prompt = "";
	const engine = fauxEngine([
		(ctx) => { prompt = JSON.stringify(ctx.messages); return call("validate", {}, "v1"); },
		call("submit", {}, "s1"),
	]);
	await codeScenes({ record: record(), paths, durations, tools: fakeTools([0]), engine, toolsRoot: "/t", repair: { scene: "Scene1_Why", error: "NameError: name 'Arow' is not defined" } });
	assert.match(prompt, /Scene1_Why/);
	assert.match(prompt, /NameError: name 'Arow' is not defined/);
});

test("the screenshot reviewer returns its findings as text", async () => {
	let sawImages = 0;
	const engine = fauxEngine([(ctx) => {
		sawImages = JSON.stringify(ctx.messages).split('"type":"image"').length - 1;
		return fauxAssistantMessage([fauxText("Scene1_Why_seg_01: the title overlaps the equation.")]);
	}]);
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-review-"));
	const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
	fs.writeFileSync(path.join(dir, "Scene1_Why_seg_01.png"), png);
	const text = await reviewScreenshots([path.join(dir, "Scene1_Why_seg_01.png")], { engine, kind: "full" });
	assert.equal(sawImages, 1);
	assert.match(text, /overlaps the equation/);
});

test("the reviewer reads each frame after its file name and note; the legend reaches its rules", async () => {
	let messages = "";
	const engine = fauxEngine([(ctx) => { messages = JSON.stringify(ctx.messages); return fauxAssistantMessage([fauxText("No problems.")]); }]);
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-review-"));
	const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
	for (const n of ["a.png", "b.png"]) fs.writeFileSync(path.join(dir, n), png);
	const legend = [{ name: "x", color: "BLUE" as const, meaning: "the guess" }];
	const text = await reviewScreenshots([{ png: path.join(dir, "a.png"), note: 's1_seg1 {HILL} (0.4–4.3 s). Narration: "Here\'s a hill.". Planned: the hill' }, path.join(dir, "b.png")], { engine, kind: "full", legend });
	assert.equal(text, "No problems.");
	const all = JSON.parse(messages) as { role: string; content: unknown }[];
	const system = String(all.find((m) => m.role === "system")?.content ?? "");
	const parts = all.find((m) => m.role === "user")!.content as { type: string; text?: string }[];
	assert.deepEqual(parts.map((c) => c.type), ["text", "image", "text", "image"]);
	assert.equal(parts[0]!.text, 'a.png\ns1_seg1 {HILL} (0.4–4.3 s). Narration: "Here\'s a hill.". Planned: the hill');
	assert.equal(parts[2]!.text, "b.png", "a frame without a note: just its name");
	assert.match(system, /x: blue #58C4DD \(the guess\)/);
});

test("the reviewer's rules: layout, plus sync and clarity; slide headers only for full videos", () => {
	const full = reviewerSystem("full", [{ name: "t", color: "TEAL", meaning: "time" }]);
	for (const rule of [
		/overlapping or colliding text/,
		/The thing the narration names in that window is not visible, or is not the focus/,
		/number, label or count on screen doesn't match the words/,
		/narration is duplicated on screen as sentences/,
		/colour legend is not followed, or yellow is used for anything but a brief "look here" highlight/,
		/objects the narration doesn't refer to/,
		/slide-style header or title\. Only labels, formulas and a posed question belong on screen/,
		/doesn't change from the previous beat's frame although the narration says something changed/,
		/t: teal #5CD0B3 \(time\)/,
		/bottom 10 %/,
	]) assert.match(full, rule);
	assert.match(full, /If nothing is wrong, answer exactly: No problems\.$/);
	const short = reviewerSystem("short");
	assert.doesNotMatch(short, /slide-style header/, "a short's header tracks each step");
	assert.match(short, /top 14 %/);
	assert.match(short, /This video has no legend: check only the yellow rule/);
});

test("submit also needs the screenshot review of the latest code (the skill's step 4b)", async () => {
	let afterSubmit = "";
	const engine = fauxEngine([
		call("write_scene_file", { code: "class Scene1_Why(Scene): pass" }, "w1"),
		call("validate", {}, "v1"),
		call("submit", {}, "s0"),
		(ctx) => { afterSubmit = JSON.stringify(ctx.messages.at(-1)); return call("screenshots", {}, "p1"); },
		call("submit", {}, "s1"),
	]);
	await codeScenes({ record: record(), paths, durations, tools: fakeTools([0]), engine, toolsRoot: "/t" });
	assert.match(afterSubmit, /screenshots\(\) hasn't reviewed/);
});

test("a sandbox denial stops the coder at once with the blocked path, instead of using up the layout rounds", async () => {
	const engine = fauxEngine(Array.from({ length: 8 }, (_, i) => call("validate", {}, `v${i}`)));
	const tools = fakeTools([1]);
	tools.validate = async () => { throw new FatalToolError("the sandbox blocked /Library/Fonts/Weird.ttf"); };
	await assert.rejects(codeScenes({ record: record(), paths, durations, tools, engine, toolsRoot: "/t" }), (e: Error) => !(e instanceof LayoutCapError) && /sandbox blocked \/Library\/Fonts\/Weird\.ttf/.test(e.message));
});

test("the scene header must load before the model is called; a failed load stops the run with the Python error", async () => {
	let modelCalls = 0;
	const engine = fauxEngine([() => { modelCalls++; return call("submit", {}, "s1"); }]);
	const tools = fakeTools([0]);
	tools.loadCheck = async () => "ModuleNotFoundError: No module named 'video_utils'";
	await assert.rejects(
		codeScenes({ record: record(), paths, durations, tools, engine, toolsRoot: "/t" }),
		(e: Error) => e instanceof FatalToolError && e.message === "The video tools can't load in the sandbox: ModuleNotFoundError: No module named 'video_utils'",
	);
	assert.equal(modelCalls, 0);
	await assert.rejects(codeScenes({ record: record(), paths, durations, tools, engine, toolsRoot: "/t", repair: { scene: "Scene1_Why", error: "x" } }), FatalToolError);
	assert.equal(modelCalls, 0, "the repair path checks too");
});

test("a coder that stops without submitting fails with the first paragraph of what it said", async () => {
	const engine = fauxEngine([fauxAssistantMessage([fauxText("I couldn't check the scene: the import fails.\n\nMore detail here.")])]);
	await assert.rejects(
		codeScenes({ record: record(), paths, durations, tools: fakeTools([0]), engine, toolsRoot: "/t" }),
		(e: Error) => e.message === "The scene coder stopped without submitting: I couldn't check the scene: the import fails.",
	);
	const silent = fauxEngine([fauxAssistantMessage([fauxText("  ")])]);
	await assert.rejects(codeScenes({ record: record(), paths, durations, tools: fakeTools([0]), engine: silent, toolsRoot: "/t" }), (e: Error) => e.message === "The scene coder never submitted.");
});
