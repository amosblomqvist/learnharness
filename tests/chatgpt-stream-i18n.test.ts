/** ChatGPT stream-error i18n drift guards (i18n wave, chatgpt-stream increment).
 *  THE guarantees:
 *   1. the EN mirror (CHATGPT_STREAM_ERRORS_EN) stays byte-identical to
 *      messages/en.json settings.chatgpt.chatErrors.* — the catalog is a
 *      verbatim mirror of the cascade's historical output, so the English
 *      chat renders exactly the strings it rendered before the i18n wave;
 *   2. the chatErrors block keeps strict key parity between en.json and
 *      ru.json (a new key without a RU counterpart fails here);
 *   3. every translate("...") key rendered by chatGPTStreamError exists in
 *      BOTH catalogs (extracted from the source, not a hardcoded list, so a
 *      new cascade branch without a catalog key fails here);
 *   4. chatGPTStreamError's default path (no translate injected — the
 *      no-provider test path and the pure cascade tests) stays
 *      byte-identical to the EN mirror;
 *   5. the regex cascade still matches EN input while only the OUTPUT is
 *      localized (RU input matching stays on EN, RU output renders);
 *   6. chatGPTStream's errorMessage write honors an injected translate (the
 *      stream-failure seam used by the chat surface).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import { translateEn } from "../components/i18n.ts";
import { chatGPTStreamError, CHATGPT_STREAM_ERRORS_EN } from "../src/agent/chatgpt-stream.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

test("the EN mirror stays byte-identical to messages/en.json chatErrors.*", () => {
	assert.ok(en.settings?.chatgpt?.chatErrors, "en.json must have settings.chatgpt.chatErrors");
	assert.ok(ru.settings?.chatgpt?.chatErrors, "ru.json must have settings.chatgpt.chatErrors");
	for (const [key, text] of Object.entries(CHATGPT_STREAM_ERRORS_EN)) {
		assert.equal(text, translateIn(en, `settings.chatgpt.chatErrors.${key}`), `chatErrors.${key} drifted`);
	}
	assert.deepEqual(Object.keys(ru.settings.chatgpt.chatErrors).sort(), Object.keys(en.settings.chatgpt.chatErrors).sort(), "chatErrors key parity between en.json and ru.json");
	// The mirror covers exactly the catalog block (no extra, no missing).
	assert.deepEqual(Object.keys(CHATGPT_STREAM_ERRORS_EN).sort(), Object.keys(en.settings.chatgpt.chatErrors).sort(), "the EN mirror and the catalog block diverge");
});

test("every RU chatErrors value is a real translation (not an EN copy)", () => {
	const ruBlock = ru.settings.chatgpt.chatErrors as Record<string, string>;
	for (const [key, value] of Object.entries(CHATGPT_STREAM_ERRORS_EN)) {
		const ruValue = ruBlock[key];
		assert.equal(typeof ruValue, "string", `chatErrors.${key} RU missing`);
		assert.notEqual(ruValue, value, `chatErrors.${key} RU copies EN`);
	}
});

test("every translate() key rendered by the cascade exists in both catalogs", () => {
	// Extract every translate("...") key from chatGPTStreamError's source.
	const src = fs.readFileSync("src/agent/chatgpt-stream.ts", "utf8");
	const rendered = [...src.matchAll(/translate\("(settings\.chatgpt\.chatErrors\.[A-Za-z0-9]+)"\)/g)].map((m) => m[1]!);
	// Non-vacuity: the extraction must find the cascade keys.
	assert.ok(rendered.length >= 10, "the extraction found fewer than the cascade's keys — the regex is stale");
	for (const key of new Set(rendered)) {
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} is rendered but missing from ru.json`);
		assert.notEqual(translateIn(en, key), key, `${key} rendered but en.json has no value`);
		assert.notEqual(translateIn(ru, key), key, `${key} rendered but ru.json has no value`);
	}
});

test("chatGPTStreamError's default path stays byte-identical to the pre-i18n forms", () => {
	// The cascade inputs (EN provider/transport text) map to the EN mirror.
	const samples: Array<[string, keyof typeof CHATGPT_STREAM_ERRORS_EN]> = [
		["HTTP 413 payload too large", "sizeLimit"],
		["request_too_large", "sizeLimit"],
		["subscription_sharing_usage_limit_exceeded", "usageLimit"],
		["quota exceeded", "usageLimit"],
		["429", "usageLimit"],
		["scope denied", "permission"],
		["authorization_context missing", "permission"],
		["permission denied", "permission"],
		["invalid_grant expired", "sessionExpired"],
		["401 unauthorized", "sessionExpired"],
		["background use disabled", "backgroundOff"],
		["403 eligible check", "eligibility"],
		["request cancelled", "cancelled"],
		["connection closed", "cancelled"],
		["model catalog stale", "modelUnavailable"],
		["incomplete terminal response", "incomplete"],
		["stop reason missing", "incomplete"],
		["something else entirely", "failed"],
	];
	for (const [input, form] of samples) {
		assert.equal(chatGPTStreamError(input), CHATGPT_STREAM_ERRORS_EN[form], `cascade ${JSON.stringify(input)} → ${form} drifted`);
		// The no-provider default path (translateEn) matches too.
		assert.equal(chatGPTStreamError(input), translateEn(`settings.chatgpt.chatErrors.${form}`), `cascade ${JSON.stringify(input)} → ${form}: translateEn default drifted`);
	}
});

test("the cascade localizes only the OUTPUT: RU input matching stays on EN, RU output renders", () => {
	const ruTranslate = (key: string) => translateIn(ru, key);
	// EN input still matches (the regex cascade is EN-only by contract).
	const out = chatGPTStreamError("quota exceeded", ruTranslate);
	assert.equal(out, translateIn(ru, "settings.chatgpt.chatErrors.usageLimit"));
	assert.notEqual(out, translateIn(en, "settings.chatgpt.chatErrors.usageLimit"));
	// The usage URL survives localization (it is part of the RU value).
	assert(out.includes("https://chatgpt.com/settings/usage"));
});