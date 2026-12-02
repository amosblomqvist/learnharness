import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const css = fs.readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

test("clickable controls show the hand, and a control's own cursor class still wins", () => {
	// In the base layer: unlayered CSS would beat cursor-grab / cursor-not-allowed utilities.
	const block = css.match(/@layer base \{([^}]*)\{\s*cursor: pointer;\s*\}\s*\}/);
	assert.ok(block, "a base-layer cursor: pointer rule");
	for (const selector of ['button:not(:disabled):not([aria-disabled="true"])', '[role="button"]', '[role="menuitem"]', '[role="option"]', '[role="radio"]', '[role="checkbox"]', "summary"]) {
		assert.ok(block[1]!.includes(selector), selector);
	}
});
