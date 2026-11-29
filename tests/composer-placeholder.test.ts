import assert from "node:assert/strict";
import { it } from "node:test";
import { composerPlaceholder } from "../components/composer-placeholder.ts";

it("the message box invites a message when idle and steering while the teacher writes", () => {
	assert.equal(composerPlaceholder(false), "Message the teacher");
	assert.equal(composerPlaceholder(true), "Steer this turn");
});
