import assert from "node:assert/strict";
import { test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { clarityFeedback, claritySystem, reviewClarity } from "../src/agent/video/clarity.ts";
import { writerSystem } from "../src/agent/video/writer.ts";
import { SHORT_WORD_TARGET, type VideoScript } from "../src/core/videos.ts";

function fauxEngine(steps: FauxResponseStep[]): PiEngine {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}
const script: VideoScript = {
	title: "Step size", slug: "s", check: "", claims: [],
	scenes: [{ name: "Scene1_A", title: "A", part: "concepts", segments: [
		{ key: "s1_seg1", text: "Call that error x. Its cost is f of x equals two x squared.", onScreen: "" },
		{ key: "s1_seg2", text: "My own words.", onScreen: "", edited: true },
	] }],
};

test("the editor reads with the skill's top rule, word for word; shorts add the short's narration rules", () => {
	assert.match(claritySystem("full"), /Teach it the way 3Blue1Brown does\.\*\* Above everything else/);
	assert.match(claritySystem("full"), /would a friend with no background follow every sentence on first hearing/);
	assert.match(claritySystem("short"), /Narration: a clear story that scales up/);
});

test("the writer's prompt ends on the top rule, so it isn't buried under the visual rules", () => {
	for (const kind of ["full", "short"] as const) {
		const sys = writerSystem(kind);
		const last = sys.slice(sys.lastIndexOf("\n# "));
		assert.match(last, /it makes sense on first hearing/);
		assert.match(last, /Teach it the way 3Blue1Brown does\.\*\* Above everything else/);
	}
});

test("the editor names each hard sentence and skips the learner's own lines", async () => {
	let prompt = "";
	const engine = fauxEngine([(ctx) => {
		prompt = JSON.stringify(ctx.messages);
		return fauxAssistantMessage([fauxToolCall("submit_review", { problems: [{ key: "s1_seg1", sentence: "Its cost is f of x equals two x squared.", why: "A formula with no reason given; a friend wouldn't know why the cost is that.", fix: "Say what the cost means first, in words." }] }, { id: "r1" })], { stopReason: "toolUse" });
	}]);
	const out = await reviewClarity({ script, kind: "full", engine });
	assert.match(prompt, /s1_seg2 \(the learner's own words: skip\)/);
	assert.equal(out.length, 1);
	assert.equal(out[0]!.key, "s1_seg1");
	const feedback = clarityFeedback(out);
	assert.match(feedback, /s1_seg1: "Its cost is f of x equals two x squared\."/);
	assert.match(feedback, /Say what the cost means first/);
});

test("problems on edited lines or unknown keys are dropped", async () => {
	const engine = fauxEngine([fauxAssistantMessage([fauxToolCall("submit_review", { problems: [
		{ key: "s1_seg2", sentence: "My own words.", why: "x", fix: "y" },
		{ key: "nope", sentence: "z", why: "x", fix: "y" },
	] }, { id: "r1" })], { stopReason: "toolUse" })]);
	assert.deepEqual(await reviewClarity({ script, kind: "full", engine }), []);
});

test("shorts: clarity wins over math in the narration (owner), for the writer and the editor", () => {
	const writer = writerSystem("short");
	assert.match(writer, /never reads a symbol, a variable name or a formula aloud/);
	assert.match(writer, new RegExp(`About ${SHORT_WORD_TARGET} words`), "the prompt states the current short target");
	assert.match(writer, /At most one new technical term/, "one idea, one new term");
	assert.match(claritySystem("short"), /every technical term after the first one/);
	assert.match(claritySystem("full"), /a sentence over 25 words/);
	assert.doesNotMatch(writerSystem("full"), /never reads a symbol, a variable name or a formula aloud/);
	assert.match(claritySystem("short"), /never reads a symbol, a variable name or a formula aloud/, "the editor gets the short's narration rules");
	assert.match(claritySystem("short"), /any symbol, variable name or formula read aloud/);
});
