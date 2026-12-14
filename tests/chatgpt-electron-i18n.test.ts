/** Electron locale seam + EN-mirror drift guards (i18n wave, chatgpt
 * increment). The .cjs modules load with plain fs/path only, so they are
 * required directly — no Electron boot. THE guarantees:
 *  1. the electron EN mirrors stay byte-identical to messages/en.json;
 *  2. the duplicated locale set stays in sync with src/core/i18n.ts;
 *  3. uiLocale/catalogLookup/handlerText resolve the learner's locale from
 *     the settings record and fall back loudly (EN mirror, never a raw key)
 *     when the settings record or the bundled catalog is unusable. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test, after } from "node:test";
import { APP_LOCALES, DEFAULT_APP_LOCALE, translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

const require = createRequire(import.meta.url);
const { APP_LOCALES: ELECTRON_LOCALES, DEFAULT_LOCALE, uiLocale, catalogLookup, HANDLER_TEXT_EN, handlerText } = require("../electron/ui-locale.cjs");
const { PUBLIC_ERROR_EN, REVOCATION_WARNING_EN, publicError, chatGPTErrorKey, makeChatGPTTranslate } = require("../electron/chatgpt.cjs");

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ui-locale-"));
after(() => { fs.rmSync(scratch, { recursive: true, force: true }); });
function dataDir(name: string, settings: unknown) {
	const dir = path.join(scratch, name);
	fs.mkdirSync(dir, { recursive: true });
	if (settings !== null) fs.writeFileSync(path.join(dir, "settings.json"), typeof settings === "string" ? settings : JSON.stringify(settings));
	return dir;
}
const ruDir = dataDir("ru", { version: 1, general: { locale: "ru" } });
const enDir = dataDir("en", { version: 1, general: { locale: "en" } });
const absentDir = dataDir("absent", null);
const invalidDir = dataDir("invalid", { version: 1, general: { locale: "de" } });
const corruptDir = dataDir("corrupt", "{ not json");

test("the duplicated locale set stays in sync with the ONE definition", () => {
	assert.deepEqual([...ELECTRON_LOCALES], [...APP_LOCALES]);
	assert.equal(DEFAULT_LOCALE, DEFAULT_APP_LOCALE);
});

test("the electron EN mirrors stay byte-identical to messages/en.json", () => {
	for (const [code, text] of Object.entries(PUBLIC_ERROR_EN)) {
		assert.equal(text, translateIn(en, `settings.chatgpt.errors.${code}`), `errors.${code} drifted`);
	}
	assert.equal(REVOCATION_WARNING_EN, translateIn(en, "settings.chatgpt.revocationWarning"));
	for (const [key, text] of Object.entries(HANDLER_TEXT_EN)) assert.equal(text, translateIn(en, key), `${key} drifted`);
	// The historical EN-only projection is derived from the mirror: unknown
	// codes land on the learner's "failed" entry, never a raw key.
	assert.equal(publicError({ code: "storage" }), PUBLIC_ERROR_EN.storage);
	assert.equal(publicError({ code: "revocation" }), PUBLIC_ERROR_EN.failed);
	assert.equal(publicError({}), PUBLIC_ERROR_EN.failed);
	assert.equal(publicError({ code: "brand-new-code" }), PUBLIC_ERROR_EN.failed);
});

test("uiLocale reads the settings record with the server seam's delta semantics", () => {
	assert.equal(uiLocale(ruDir), "ru");
	assert.equal(uiLocale(enDir), "en");
	assert.equal(uiLocale(absentDir), "en", "absent settings keep the default");
	assert.equal(uiLocale(invalidDir), "en", "invalid stored locale keeps the default");
	assert.equal(uiLocale(corruptDir), "en", "corrupt settings keep the default");
	assert.equal(uiLocale(path.join(scratch, "no-such-dir")), "en");
});

test("catalogLookup returns catalog values and undefined on every miss", () => {
	assert.equal(catalogLookup("ru", "settings.chatgpt.errors.network"), translateIn(ru, "settings.chatgpt.errors.network"));
	assert.equal(catalogLookup("en", "settings.chatgpt.revocationWarning"), REVOCATION_WARNING_EN);
	assert.equal(catalogLookup("en", "settings.chatgpt.brand"), "ChatGPT");
	assert.equal(catalogLookup("ru", "settings.chatgpt.nonexistent"), undefined, "missing key is a miss");
	assert.equal(catalogLookup("ru", "settings.chatgpt"), undefined, "non-string leaf is a miss");
	assert.equal(catalogLookup("zz", "settings.chatgpt.errors.network"), undefined, "unreadable catalog is a miss everywhere");
});

test("handlerText resolves the two handler strings in the learner's locale, loud on typos", () => {
	assert.equal(handlerText(ruDir, "settings.chatgpt.untrustedRequest"), translateIn(ru, "settings.chatgpt.untrustedRequest"));
	assert.equal(handlerText(ruDir, "settings.chatgpt.privateServerRequired"), translateIn(ru, "settings.chatgpt.privateServerRequired"));
	assert.equal(handlerText(enDir, "settings.chatgpt.untrustedRequest"), translateIn(en, "settings.chatgpt.untrustedRequest"));
	assert.equal(handlerText(absentDir, "settings.chatgpt.privateServerRequired"), HANDLER_TEXT_EN["settings.chatgpt.privateServerRequired"], "unusable settings fall back to the EN mirror");
	assert.equal(handlerText(invalidDir, "settings.chatgpt.untrustedRequest"), HANDLER_TEXT_EN["settings.chatgpt.untrustedRequest"]);
	assert.equal(handlerText(ruDir, "typo-key"), "typo-key", "an unknown key stays loud");
});

test("the shared factory never emits a raw key, in either locale", () => {
	const ruTranslate = makeChatGPTTranslate((key: string) => catalogLookup(uiLocale(ruDir), key));
	assert.equal(ruTranslate("network"), translateIn(ru, "settings.chatgpt.errors.network"));
	assert.equal(ruTranslate("revocation"), translateIn(ru, "settings.chatgpt.revocationWarning"));
	assert.equal(ruTranslate("unsupportedControl"), translateIn(ru, "settings.chatgpt.unsupportedControl"));
	assert.equal(ruTranslate("brand-new-code"), translateIn(ru, "settings.chatgpt.errors.failed"), "unknown code → the learner's failed entry");
	const broken = makeChatGPTTranslate((key: string) => catalogLookup("zz", key));
	assert.equal(broken("network"), PUBLIC_ERROR_EN.network);
	assert.equal(broken("revocation"), REVOCATION_WARNING_EN);
	assert.equal(broken("whatever"), PUBLIC_ERROR_EN.failed);
});

test("the code→key mapping stays the single definition both hosts share", () => {
	assert.equal(chatGPTErrorKey("revocation"), "settings.chatgpt.revocationWarning");
	assert.equal(chatGPTErrorKey("unsupportedControl"), "settings.chatgpt.unsupportedControl");
	assert.equal(chatGPTErrorKey("storage"), "settings.chatgpt.errors.storage");
	assert.equal(chatGPTErrorKey("anything"), "settings.chatgpt.errors.anything");
});