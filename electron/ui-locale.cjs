"use strict";

// Locale seam for the Electron main process (i18n wave): the desktop shell
// translates ChatGPT error/handler strings AT WRITE TIME — it reads the
// learner's locale from the SAME settings record the web server reads
// (src/store/settings.ts) and looks keys up in the learner catalog bundled
// with the app (electron-builder.yml ships messages/**/*). Plain fs + path
// only: no TS imports, no electron imports — the real main, the vm-boot
// test (desktop-dev-startup), and pure tests can all load it. Re-reads per
// call (like automaticUpdatesEnabled), so saving the locale in Settings
// needs no shell restart.
const fs = require("node:fs");
const path = require("node:path");

// Mirror of src/core/i18n.ts APP_LOCALES/DEFAULT_APP_LOCALE: .cjs cannot
// import TS, so the locale set is duplicated here; the drift guard pins
// both copies together.
const APP_LOCALES = ["en", "ru", "ar", "ko"];
const DEFAULT_LOCALE = "en";

/** The learner's current UI language from <dataDir>/settings.json. An
 * absent/corrupt/invalid stored locale resolves to the default (EN) — the
 * same delta semantics as the server seam (serverLocale). */
function uiLocale(dataDir) {
	try {
		const settings = JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8"));
		const locale = settings?.general?.locale;
		return APP_LOCALES.includes(locale) ? locale : DEFAULT_LOCALE;
	} catch {
		return DEFAULT_LOCALE;
	}
}

/** Dot-path lookup in the bundled <locale> catalog. A missing key, a
 * non-string leaf, or an unreadable catalog yields undefined — callers
 * (makeChatGPTTranslate, handlerText) then fall back loudly to their EN
 * mirrors, never a raw key. Same miss→undefined mapping as the web adapter. */
function catalogLookup(locale, key) {
	try {
		let node = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "messages", `${locale}.json`), "utf8"));
		for (const part of key.split(".")) {
			if (node === null || typeof node !== "object" || Array.isArray(node)) return undefined;
			node = node[part];
		}
		return typeof node === "string" ? node : undefined;
	} catch {
		return undefined;
	}
}

// EN fallbacks for the two control-handler strings, which are direct catalog
// keys (not error codes) and therefore bypass makeChatGPTTranslate's
// code→key mapping. Byte-identical to messages/en.json — drift-guard pinned.
/** @type {Record<string, string>} */
const HANDLER_TEXT_EN = {
	"settings.chatgpt.untrustedRequest": "Untrusted desktop request.",
	"settings.chatgpt.privateServerRequired": "ChatGPT sign-in requires the desktop app's private server connection. Browser-only and externally launched development servers keep API-key connections.",
};

/** Resolve one of the handler strings above (full catalog keys) in the
 * learner's locale; an unreadable catalog falls back to the EN mirror. An
 * unknown key (a caller typo) stays loud: the raw key comes back. */
/** @param {string} dataDir @param {string} key @returns {string} */
function handlerText(dataDir, key) {
	const text = catalogLookup(uiLocale(dataDir), key);
	if (typeof text === "string") return text;
	return Object.hasOwn(HANDLER_TEXT_EN, key) ? HANDLER_TEXT_EN[key] : key;
}

module.exports = { APP_LOCALES, DEFAULT_LOCALE, uiLocale, catalogLookup, HANDLER_TEXT_EN, handlerText };