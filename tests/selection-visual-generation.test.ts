import assert from "node:assert/strict";
import { test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import { generateSelectionVisual } from "../src/agent/visualizations/generate.ts";
import type { VisualOutput } from "../src/core/selection-visuals.ts";
const output: VisualOutput = { renderer: "html", format: "html", source: "<p>visual</p>", content: "<p>visual</p>" };
function engine(steps: FauxResponseStep[]) { const fake = createFauxCore({ tokenSize: { min: 64, max: 64 } }); fake.setResponses(steps); return { model: fake.getModel(), streamFn: fake.streamSimple }; }
const call = (name: string, args = {}) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const base = { selection: "a circle", context: "A circle is round", chatId: "fixture", signal: new AbortController().signal, onActivity() {}, onUsage() {}, available: ["html" as const] };
test("model chooses a renderer, receives validation, and explicitly accepts a subsequent turn", async () => {
	let renders = 0;
	const result = await generateSelectionVisual({ ...base, engine: engine([call("render_visual", { renderer: "html", source: output.source }), call("finish_visual")]), render: async () => { renders++; return { output }; } });
	assert.deepEqual(result, output); assert.equal(renders, 1);
});
test("failed renders can be corrected but cannot become a successful artifact", async () => {
	let renders = 0;
	const result = await generateSelectionVisual({ ...base, engine: engine([call("render_visual", { renderer: "html", source: "broken" }), call("render_visual", { renderer: "html", source: output.source }), call("finish_visual")]), render: async () => { if (++renders === 1) throw new Error("invalid output"); return { output }; } });
	assert.equal(renders, 2); assert.equal(result.content, output.content);
	await assert.rejects(generateSelectionVisual({ ...base, engine: engine([fauxAssistantMessage([fauxText("Looks good")])]), render: async () => ({ output }) }), /did not finish/);
});
