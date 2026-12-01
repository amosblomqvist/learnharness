import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { buildAnswer, compactAnswerForModel, type QuestionData } from "../src/core/question-core.ts";

it("the prober explains the quick checks, caps them at 3 and offers a skip", () => {
	const prompt = readFileSync(new URL("../src/agent/prompts/prober/10-probe-doctrine.md", import.meta.url), "utf8");
	assert.ok(prompt.includes("Before we start, I'll ask up to 3 quick questions so I know where to begin. You can skip them and I'll start from the basics."));
	assert.ok(prompt.includes("Quick check 1 of 3:"));
	assert.ok(prompt.includes("Skip: start from the basics"));
});

it("a skipped quick check is ungraded and carries skipped:true", () => {
	const qd: QuestionData = {
		id: "c1", kind: "quiz", question: "Q?", mode: "single-select",
		options: [{ label: "A", value: "a" }, { label: "B", value: "b" }],
		correctIndices: [0], explanation: "because", createdAt: "now",
	};
	const ans = buildAnswer(qd, { skipped: true }, "probe");
	assert.equal(ans.skipped, true);
	assert.equal(ans.correct, undefined);
	assert.equal(ans.explanation, undefined);
	assert.equal(ans.correctIndices, undefined);
	assert.deepEqual(compactAnswerForModel(ans), { kind: "quiz", skipped: true });
});
