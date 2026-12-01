import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

it("the prober explains the quick checks, caps them at 3 and offers a skip", () => {
	const prompt = readFileSync(new URL("../src/agent/prompts/prober/10-probe-doctrine.md", import.meta.url), "utf8");
	assert.ok(prompt.includes("Before we start, I'll ask up to 3 quick questions so I know where to begin. You can skip them and I'll start from the basics."));
	assert.ok(prompt.includes("Quick check 1 of 3:"));
	assert.ok(prompt.includes("Skip: start from the basics"));
});
