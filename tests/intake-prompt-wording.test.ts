/** Intake base prompt wording that follows the project decisions (P15, P21). */

import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";

const text = fs.readFileSync(new URL("../src/agent/prompts/intake/00-base.md", import.meta.url), "utf8");

describe("intake base prompt", () => {
	it("scopes earlier sessions to the project", () => {
		assert.ok(text.includes("earlier sessions in this project"));
	});

	it("does not offer Learning Preferences as a topic name (preferences go to the Profile)", () => {
		assert.ok(!text.includes("Learning Preferences"));
	});
});
