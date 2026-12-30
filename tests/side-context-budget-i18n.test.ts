/** Side-context-budget error i18n drift guards (i18n wave, side-context-budget increment).
 *  THE guarantees:
 *   1. the EN catalog values of sideContextBudget.* stay byte-identical to
 *      the exported EN anchor constants in src/server/side-context-budget.ts —
 *      the identity discriminator (isLocalSideBudgetFailure /
 *      sideBudgetRetryDrops) recognizes saved messages by catalog text, so a
 *      catalog drift would silently break Retry recognition of legacy EN
 *      messages;
 *   2. the sideContextBudget block keeps strict key parity between en.json
 *      and ru.json (a new key without a RU counterpart fails here);
 *   3. SIDE_BUDGET_FAILURE_TEXTS recognizes the failure text in EVERY
 *      supported locale — a message saved in RU (after a language switch) is
 *      still recognized, and the EN anchor constant is in the set.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ANTIGRAVITY_SIDE_CONTEXT_BUDGET_ERROR, SIDE_BUDGET_FAILURE_TEXTS, SIDE_CONTEXT_BUDGET_ERROR } from "../src/server/side-context-budget.ts";

const en = JSON.parse(fs.readFileSync(path.resolve("messages/en.json"), "utf8"));
const ru = JSON.parse(fs.readFileSync(path.resolve("messages/ru.json"), "utf8"));

test("the sideContextBudget block exists in both catalogs with strict key parity", () => {
	assert.ok(en.sideContextBudget, "en.json must have a sideContextBudget block");
	assert.ok(ru.sideContextBudget, "ru.json must have a sideContextBudget block");
	assert.deepEqual(Object.keys(ru.sideContextBudget).sort(), Object.keys(en.sideContextBudget).sort(), "sideContextBudget key parity between en.json and ru.json");
	assert.deepEqual(Object.keys(en.sideContextBudget).sort(), ["antigravityBudget", "modelBudget"], "the sideContextBudget block diverges from its expected keys");
});

test("the EN catalog values are byte-identical to the exported EN anchor constants", () => {
	// The discriminator compares saved messages against catalog texts; the EN
	// anchor constants must equal the EN catalog values so legacy EN messages
	// (written before the i18n wave) stay recognized.
	assert.equal(en.sideContextBudget.antigravityBudget, ANTIGRAVITY_SIDE_CONTEXT_BUDGET_ERROR, "sideContextBudget.antigravityBudget must equal the EN anchor constant");
	assert.equal(en.sideContextBudget.modelBudget, SIDE_CONTEXT_BUDGET_ERROR, "sideContextBudget.modelBudget must equal the EN anchor constant");
});

test("SIDE_BUDGET_FAILURE_TEXTS recognizes the failure in every supported locale", () => {
	assert.ok(SIDE_BUDGET_FAILURE_TEXTS.has(SIDE_CONTEXT_BUDGET_ERROR), "the EN anchor constant must be recognized (legacy saved messages)");
	assert.ok(SIDE_BUDGET_FAILURE_TEXTS.has(en.sideContextBudget.modelBudget), "the EN catalog text must be recognized");
	assert.ok(SIDE_BUDGET_FAILURE_TEXTS.has(ru.sideContextBudget.modelBudget), "the RU text must be recognized (messages saved in RU)");
	// The Antigravity message is write-site-only (not an identity discriminator),
	// but it must still resolve through the same catalog block.
	assert.ok(ANTIGRAVITY_SIDE_CONTEXT_BUDGET_ERROR.length > 0, "the Antigravity anchor must not be empty");
});

test("the RU sideContextBudget values are non-empty and distinct from the EN anchors", () => {
	// A RU value that equals the EN value would mean the RU catalog was not
	// actually translated (a silent copy). This is a sanity check, not a
	// wording guarantee — the final review owns the RU wording.
	assert.equal(typeof ru.sideContextBudget.antigravityBudget, "string", "sideContextBudget.antigravityBudget is missing from ru.json");
	assert.ok(ru.sideContextBudget.antigravityBudget.length > 0, "sideContextBudget.antigravityBudget is empty in ru.json");
	assert.notEqual(ru.sideContextBudget.antigravityBudget, en.sideContextBudget.antigravityBudget, "sideContextBudget.antigravityBudget RU value silently copies the EN value");
	assert.equal(typeof ru.sideContextBudget.modelBudget, "string", "sideContextBudget.modelBudget is missing from ru.json");
	assert.ok(ru.sideContextBudget.modelBudget.length > 0, "sideContextBudget.modelBudget is empty in ru.json");
	assert.notEqual(ru.sideContextBudget.modelBudget, en.sideContextBudget.modelBudget, "sideContextBudget.modelBudget RU value silently copies the EN value");
});