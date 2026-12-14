/** Component EN-mirror drift guards (i18n wave, chatgpt increment). THE
 *  guarantees:
 *   1. every CHATGPT_UI_EN mirror entry stays byte-identical to
 *      messages/en.json at the same catalog key;
 *   2. the script-pinned standalone constants (CHATGPT_NOTICE,
 *      CHATGPT_BACKGROUND_HINT, CHATGPT_DISCONNECT_COPY) match the catalog;
 *   3. every settings.chatgpt.* key the component renders through t() has a
 *      mirror entry (no render-site key drifts silently out of the mirror);
 *   4. chatGPTNotice()'s no-provider default stays byte-identical to
 *      CHATGPT_NOTICE (web-subscription-client.test.tsx pins this). */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import { CHATGPT_NOTICE, CHATGPT_BACKGROUND_HINT, CHATGPT_DISCONNECT_COPY, CHATGPT_UI_EN, chatGPTNotice } from "../components/settings/chatgpt-connection.tsx";

test("the component EN mirror stays byte-identical to messages/en.json", () => {
	for (const [key, text] of Object.entries(CHATGPT_UI_EN)) {
		assert.equal(text, translateIn(en, key), `${key} drifted`);
	}
});

test("the script-pinned standalone constants match the catalog", () => {
	assert.equal(CHATGPT_NOTICE, translateIn(en, "settings.chatgpt.privacyNotice"));
	assert.equal(CHATGPT_BACKGROUND_HINT, translateIn(en, "settings.chatgpt.backgroundHint"));
	assert.equal(CHATGPT_DISCONNECT_COPY.title, translateIn(en, "settings.chatgpt.disconnectTitle"));
	assert.equal(CHATGPT_DISCONNECT_COPY.body, translateIn(en, "settings.chatgpt.disconnectBody"));
});

test("every settings.chatgpt.* render-site key has a mirror entry and a catalog value", () => {
	const src = fs.readFileSync("components/settings/chatgpt-connection.tsx", "utf8");
	const rendered = [...src.matchAll(/t\("(settings\.chatgpt\.[A-Za-z0-9.]+)"\)/g)].map((m) => m[1]!);
	assert(rendered.length > 0, "no render-site keys found — the regex is stale");
	for (const key of new Set(rendered)) {
		assert.equal(typeof CHATGPT_UI_EN[key], "string", `${key} is rendered but has no mirror entry`);
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
	}
});

test("chatGPTNotice()'s default path stays byte-identical to CHATGPT_NOTICE", () => {
	assert.equal(chatGPTNotice(), CHATGPT_NOTICE);
	assert(CHATGPT_NOTICE.includes("on this device"));
	assert(chatGPTNotice(true).includes("on the machine running LearnHarness"));
	assert(chatGPTNotice(true).endsWith("Complete ChatGPT sign-in in a browser on that same machine."));
});