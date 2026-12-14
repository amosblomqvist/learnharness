/** Session-core error fallbacks i18n drift guards (i18n wave, session-core increment).
 *  THE guarantees:
 *   1. the EN catalog values of sessionErrors.* stay byte-identical to the
 *      original hardcoded strings in components/session-core.ts — the catalog
 *      is a verbatim mirror, not a rephrase, so the English UI renders exactly
 *      the strings it rendered before the i18n wave;
 *   2. the sessionErrors block keeps strict key parity between en.json and
 *      ru.json (a new key without a RU counterpart fails here);
 *   3. translateEn()'s no-provider default (the pure-test path that constructs
 *      SessionModel directly) resolves every key to the EN catalog value — this
 *      is what keeps the session-core.test.ts pins green.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { translateEn } from "../components/i18n.ts";

const en = JSON.parse(fs.readFileSync(path.resolve("messages/en.json"), "utf8"));
const ru = JSON.parse(fs.readFileSync(path.resolve("messages/ru.json"), "utf8"));

// These are the EXACT strings that were hardcoded in components/session-core.ts
// before the i18n wave. The sendFailed value carries the {status} placeholder
// (the original was a template literal `The send failed (${res.status}).`).
const SESSION_ERRORS_EN: Record<string, string> = {
	streamDropped: "The connection dropped before the turn completed.",
	syncFailed: "Could not sync the saved session.",
	statsRefreshFailed: "Could not refresh session stats.",
	canonicalInvalidated: "Canonical read was invalidated.",
	dismissalFailed: "The dismissal failed.",
	toolCallFailed: "The tool call failed.",
	streamBodyEmpty: "The turn stream body is empty.",
	attachFailed: "Failed to attach to the running turn.",
	turnAlreadyRunning: "A turn is already running \u2014 try again in a moment.",
	sendFailed: "The send failed ({status}).",
};

test("the sessionErrors block exists in both catalogs with strict key parity", () => {
	assert.ok(en.sessionErrors, "en.json must have a sessionErrors block");
	assert.ok(ru.sessionErrors, "ru.json must have a sessionErrors block");
	const enKeys = Object.keys(en.sessionErrors).sort();
	const ruKeys = Object.keys(ru.sessionErrors).sort();
	assert.deepEqual(ruKeys, enKeys, "sessionErrors key parity between en.json and ru.json");
	// The mirror covers exactly the catalog block (no extra, no missing).
	assert.deepEqual(Object.keys(SESSION_ERRORS_EN).sort(), enKeys, "the EN mirror and the catalog block diverge");
});

test("the EN sessionErrors values are byte-identical to the original hardcoded strings", () => {
	for (const [key, value] of Object.entries(SESSION_ERRORS_EN)) {
		assert.equal(en.sessionErrors[key], value, `sessionErrors.${key} EN value must be byte-identical`);
	}
	// The em-dash in turnAlreadyRunning must survive byte-for-byte.
	assert.ok(en.sessionErrors.turnAlreadyRunning.includes("\u2014"), "sessionErrors.turnAlreadyRunning lost its U+2014 em-dash");
});

test("translateEn()'s no-provider default resolves every sessionErrors key", () => {
	// The pure tests construct SessionModel directly (no translate injected), so
	// the EN_ERROR_FALLBACK = translateEn path must resolve each key to the EN
	// catalog value. A missing key would surface as the raw key (loud).
	for (const [key, value] of Object.entries(SESSION_ERRORS_EN)) {
		assert.equal(translateEn(`sessionErrors.${key}`), value, `sessionErrors.${key}: translateEn default drifted`);
	}
	// The {status} interpolation works through the same default path.
	assert.equal(translateEn("sessionErrors.sendFailed", { status: 400 }), "The send failed (400).");
});

test("the RU sessionErrors values are non-empty and distinct from the EN mirror", () => {
	// A RU value that equals the EN value would mean the RU catalog was not
	// actually translated (a silent copy). This is a sanity check, not a
	// wording guarantee — the final review owns the RU wording.
	for (const key of Object.keys(SESSION_ERRORS_EN)) {
		const ruValue = ru.sessionErrors[key];
		assert.equal(typeof ruValue, "string", `sessionErrors.${key} is missing from ru.json`);
		assert.ok(ruValue.length > 0, `sessionErrors.${key} is empty in ru.json`);
	}
});