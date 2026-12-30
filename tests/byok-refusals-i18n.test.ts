/** BYOK refusal i18n drift guards (i18n wave, BYOK envelopes increment).
 *  THE guarantees:
 *   1. the EN catalog values of byokRefusals.* stay byte-identical to the
 *      exported EN anchor constants in src/core/settings.ts — the job-record
 *      matchers (isModelsRefusal / isProviderKeyRefusal) recognize saved
 *      messages by catalog text, so a catalog drift would silently break
 *      recognition of legacy EN job records;
 *   2. the byokRefusals block keeps strict key parity between en.json and
 *      ru.json (a new key without a RU counterpart fails here);
 *   3. the matchers recognize the refusal text in EVERY supported locale — a
 *      job record saved in RU (after a language switch) is still recognized,
 *      and the EN anchors + the legacy EN tail stay in the recognition set;
 *   4. the RU values are non-empty and distinct from the EN anchors (a RU
 *      value that silently copies EN means the RU catalog was not actually
 *      translated — the final review owns the RU wording).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
	ANTIGRAVITY_UNAVAILABLE,
	CLAUDE_CODE_UNAVAILABLE,
	isModelsRefusal,
	isProviderKeyRefusal,
	LEGACY_PROVIDER_KEY_MISSING_TAIL,
	MODELS_NOT_CONFIGURED_ERROR,
	PROVIDER_KEY_MISSING_RU_TAIL,
	PROVIDER_KEY_MISSING_TAIL,
} from "../src/core/settings.ts";

const en = JSON.parse(fs.readFileSync(path.resolve("messages/en.json"), "utf8"));
const ru = JSON.parse(fs.readFileSync(path.resolve("messages/ru.json"), "utf8"));

test("the byokRefusals block exists in both catalogs with strict key parity", () => {
	assert.ok(en.byokRefusals, "en.json must have a byokRefusals block");
	assert.ok(ru.byokRefusals, "ru.json must have a byokRefusals block");
	assert.deepEqual(Object.keys(ru.byokRefusals).sort(), Object.keys(en.byokRefusals).sort(), "byokRefusals key parity between en.json and ru.json");
	assert.deepEqual(Object.keys(en.byokRefusals).sort(), ["antigravityUnavailable", "claudeCodeUnavailable", "modelsNotConfigured", "providerKeyMissing"], "the byokRefusals block diverges from its expected keys");
});

test("the EN catalog values are byte-identical to the exported EN anchor constants", () => {
	// The matchers compare saved job records against catalog texts; the EN
	// anchor constants must equal the EN catalog values so legacy EN records
	// (written before the i18n wave) stay recognized.
	assert.equal(en.byokRefusals.modelsNotConfigured, MODELS_NOT_CONFIGURED_ERROR, "byokRefusals.modelsNotConfigured must equal the EN anchor constant");
	assert.equal(en.byokRefusals.claudeCodeUnavailable, CLAUDE_CODE_UNAVAILABLE, "byokRefusals.claudeCodeUnavailable must equal the EN anchor constant");
	assert.equal(en.byokRefusals.antigravityUnavailable, ANTIGRAVITY_UNAVAILABLE, "byokRefusals.antigravityUnavailable must equal the EN anchor constant");
	// The regular wording carries a per-provider {label}; the matcher keys on
	// the invariant tail — the catalog template must compose around it.
	assert.equal(en.byokRefusals.providerKeyMissing, `No {label} ${PROVIDER_KEY_MISSING_TAIL}`, "byokRefusals.providerKeyMissing must compose around the EN invariant tail");
});

test("the matchers recognize the refusal in every supported locale", () => {
	// Models refusal: the matcher uses startsWith (job records carry a
	// " (missing: tier)" suffix), in every locale.
	assert.ok(isModelsRefusal(MODELS_NOT_CONFIGURED_ERROR), "the EN anchor must be recognized (legacy job records)");
	assert.ok(isModelsRefusal(`${en.byokRefusals.modelsNotConfigured} (missing: strong)`), "the EN catalog text with its suffix must be recognized");
	assert.ok(isModelsRefusal(ru.byokRefusals.modelsNotConfigured), "the RU text must be recognized (job records saved in RU)");
	assert.ok(isModelsRefusal(`${ru.byokRefusals.modelsNotConfigured} (missing: strong)`), "the RU text with its suffix must be recognized");
	// Provider-key refusal: the regular wording keys on the invariant tails
	// (EN + RU + legacy EN); Claude/Antigravity match exactly, in every locale.
	assert.ok(isProviderKeyRefusal(en.byokRefusals.providerKeyMissing.replace("{label}", "OpenAI")), "the EN regular wording must be recognized");
	assert.ok(isProviderKeyRefusal(ru.byokRefusals.providerKeyMissing.replace("{label}", "OpenAI")), "the RU regular wording must be recognized");
	assert.ok(ru.byokRefusals.providerKeyMissing.endsWith(PROVIDER_KEY_MISSING_RU_TAIL), "the RU catalog value must end with the RU invariant tail the matcher keys on");
	assert.ok(isProviderKeyRefusal(`No OpenAI ${LEGACY_PROVIDER_KEY_MISSING_TAIL}`), "the legacy EN tail must stay recognized (job records saved before the section rename)");
	assert.ok(isProviderKeyRefusal(CLAUDE_CODE_UNAVAILABLE), "the EN Claude Code string must be recognized");
	assert.ok(isProviderKeyRefusal(ANTIGRAVITY_UNAVAILABLE), "the EN Antigravity string must be recognized");
	assert.ok(isProviderKeyRefusal(ru.byokRefusals.claudeCodeUnavailable), "the RU Claude Code string must be recognized");
	assert.ok(isProviderKeyRefusal(ru.byokRefusals.antigravityUnavailable), "the RU Antigravity string must be recognized");
});

test("the RU byokRefusals values are non-empty and distinct from the EN anchors", () => {
	// A RU value that equals the EN value would mean the RU catalog was not
	// actually translated (a silent copy). This is a sanity check, not a
	// wording guarantee — the final review owns the RU wording.
	assert.equal(typeof ru.byokRefusals.modelsNotConfigured, "string", "byokRefusals.modelsNotConfigured is missing from ru.json");
	assert.ok(ru.byokRefusals.modelsNotConfigured.length > 0, "byokRefusals.modelsNotConfigured is empty in ru.json");
	assert.notEqual(ru.byokRefusals.modelsNotConfigured, en.byokRefusals.modelsNotConfigured, "byokRefusals.modelsNotConfigured RU value silently copies the EN value");
	assert.equal(typeof ru.byokRefusals.providerKeyMissing, "string", "byokRefusals.providerKeyMissing is missing from ru.json");
	assert.ok(ru.byokRefusals.providerKeyMissing.length > 0, "byokRefusals.providerKeyMissing is empty in ru.json");
	assert.notEqual(ru.byokRefusals.providerKeyMissing, en.byokRefusals.providerKeyMissing, "byokRefusals.providerKeyMissing RU value silently copies the EN value");
	assert.equal(typeof ru.byokRefusals.claudeCodeUnavailable, "string", "byokRefusals.claudeCodeUnavailable is missing from ru.json");
	assert.ok(ru.byokRefusals.claudeCodeUnavailable.length > 0, "byokRefusals.claudeCodeUnavailable is empty in ru.json");
	assert.notEqual(ru.byokRefusals.claudeCodeUnavailable, en.byokRefusals.claudeCodeUnavailable, "byokRefusals.claudeCodeUnavailable RU value silently copies the EN value");
	assert.equal(typeof ru.byokRefusals.antigravityUnavailable, "string", "byokRefusals.antigravityUnavailable is missing from ru.json");
	assert.ok(ru.byokRefusals.antigravityUnavailable.length > 0, "byokRefusals.antigravityUnavailable is empty in ru.json");
	assert.notEqual(ru.byokRefusals.antigravityUnavailable, en.byokRefusals.antigravityUnavailable, "byokRefusals.antigravityUnavailable RU value silently copies the EN value");
});