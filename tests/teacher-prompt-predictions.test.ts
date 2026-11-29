import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

it("the teacher phrases predictions as guesses with no label", () => {
	const prompt = readFileSync(new URL("../src/agent/prompts/teacher/28-predictions.md", import.meta.url), "utf8");
	assert.match(prompt, /open with "Why do you think…" or "What do you think…"/);
	assert.match(prompt, /Never add a label/);
});
