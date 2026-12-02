import assert from "node:assert/strict";
import { test } from "node:test";
import { coderSystem } from "../src/agent/video/coder.ts";
import { writerSystem } from "../src/agent/video/writer.ts";
import { claritySystem } from "../src/agent/video/clarity.ts";
import { reviewerSystem } from "../src/agent/video/reviewer.ts";

test("every video role carries the comprehensibility rules: honest pictures, one name per thing, nothing unexplained", () => {
	for (const kind of ["full", "short"] as const) {
		const coder = coderSystem(kind);
		assert.match(coder, /Honest, readable pictures \(CRITICAL\)/, kind);
		assert.match(coder, /same unit on both axes/, kind);
		assert.match(coder, /Every number the narration says can be checked on screen/, kind);
		assert.match(coder, /Nothing unexplained/, kind);
		const writer = writerSystem(kind);
		assert.match(writer, /One name per thing/, kind);
		assert.match(writer, /Clear references/, kind);
		assert.match(writer, /Nothing unexplained on screen/, kind);
		assert.match(claritySystem(kind), /a thing called by two different names/, kind);
		const reviewer = reviewerSystem(kind);
		assert.match(reviewer, /axes with different units/, kind);
		assert.match(reviewer, /something on screen the narration never explains/, kind);
		assert.match(reviewer, /A label that uses a different word than the narration/, kind);
	}
});
