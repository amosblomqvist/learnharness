import assert from "node:assert/strict";
import { test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { FatalToolError, LayoutCapError, codeScenes, coderSystem, sceneHeader, type CoderTools } from "../src/agent/video/coder.ts";
import { reviewScreenshots } from "../src/agent/video/reviewer.ts";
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
	assert.match(coderSystem("full"), /Motion Polish/);
	assert.doesNotMatch(coderSystem("full"), /Short mechanics/);
	assert.match(coderSystem("short"), /Short mechanics/);
	assert.match(coderSystem("full"), /sys\.path\.insert\(0, "<added for you>"\)/, "the app adds the path");
	assert.doesNotMatch(coderSystem("full"), /~\/tools/);
});

test("the fixed header: imports, sync helpers, vertical() for shorts only", () => {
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
