import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
	BATCH_DICTATION_LANGUAGES, DICTATION_ENGINES, DICTATION_LANGUAGES, DICTATION_SWITCH_MODES, batchDictationLanguageHint, deepgramListenUrl,
	dictationLanguageName, dictationLanguageTag, dictationSwitchPair, isDictationLanguage, isDictationSwitchMode, isSameDictationLanguage,
} from "../src/core/dictation.ts";
import { sanitizeDictationSettings, sanitizeUserSettings } from "../src/core/settings.ts";
import { resolveSettings } from "../src/core/settings-resolution.ts";
import { parseDictationSettingsBody } from "../src/server/settings-body.ts";

describe("Nova-3 dictation language contract", () => {
	it("offers monolingual languages/locales and a distinct multilingual mode", () => {
		assert.equal(DICTATION_LANGUAGES[0]?.code, "multi");
		assert.equal(new Set(DICTATION_LANGUAGES.map((item) => item.code)).size, DICTATION_LANGUAGES.length);
		for (const code of ["en", "fr", "ru", "sv", "pl", "en-GB", "pt-BR", "zh-Hant", "ar-EG", "multi"]) {
			assert.ok(isDictationLanguage(code), code);
		}
		// Xhosa and Zulu are documented for multi, not monolingual Nova-3.
		for (const code of ["xh", "zu", "en-CA", "auto", "xx", "pl&model=other", null, 3]) {
			assert.equal(isDictationLanguage(code), false, String(code));
		}
		const labels = DICTATION_LANGUAGES.slice(1).map((item) => item.label);
		assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b, "en")));
	});

	it("only language varies in the streaming URL; all tuned parameters survive", () => {
		for (const { code: language } of DICTATION_LANGUAGES) {
			const url = new URL(deepgramListenUrl(language));
			assert.equal(url.origin + url.pathname, "wss://api.deepgram.com/v1/listen");
			assert.deepEqual(Object.fromEntries(url.searchParams), {
				model: "nova-3", encoding: "linear16", sample_rate: "16000", channels: "1",
				smart_format: "true", punctuate: "true", endpointing: "300", language,
			});
		}
	});

	it("old records default to English and explicit preferences resolve without a migration", () => {
		assert.equal(resolveSettings(null).dictation.language, "en");
		assert.equal(resolveSettings({ version: 1 }).dictation.language, "en");
		for (const language of ["pl", "multi", "en-GB"] as const) {
			const record = sanitizeUserSettings({ version: 1, dictation: { language } });
			assert.equal(record?.version, 1);
			assert.equal(resolveSettings(record).dictation.language, language);
		}
	});

	it("rejects invalid API values and drops invalid stored preferences", () => {
		assert.deepEqual(parseDictationSettingsBody({}), { ok: true, settings: {} });
		assert.deepEqual(parseDictationSettingsBody({ language: "multi" }), { ok: true, settings: { language: "multi" } });
		for (const value of [null, [], "pl", { language: "xx" }, { language: null }, { language: 3 }]) {
			assert.equal(parseDictationSettingsBody(value).ok, false);
		}
		for (const dictation of [null, [], "pl", { language: "xx" }, { language: 3 }]) {
			const record = sanitizeUserSettings({ version: 1, dictation, general: { autoUpdate: false } });
			assert.equal(resolveSettings(record).dictation.language, "en");
			assert.equal(record?.general?.autoUpdate, false);
		}
	});
});

describe("Batch language hint contract", () => {
	it("offers only generic base-language hints and automatic detection", () => {
		assert.deepEqual(BATCH_DICTATION_LANGUAGES[0], { code: "multi", label: "Automatic (detect language)" });
		const hints = BATCH_DICTATION_LANGUAGES.slice(1);
		assert.equal(new Set(hints.map(item => item.code)).size, hints.length);
		assert.ok(hints.every(item => /^[a-z]{2}$/.test(item.code)));
		assert.deepEqual(hints.find(item => item.code === "zh"), { code: "zh", label: "Chinese" });
		assert.equal(batchDictationLanguageHint("multi"), undefined);
		for (const { code } of DICTATION_LANGUAGES.slice(1)) {
			const hint = batchDictationLanguageHint(code);
			assert.equal(hint, code.split("-")[0]);
			assert.ok(hints.some(item => item.code === hint), `saved locale ${code} maps to a displayed hint`);
		}
	});

	it("resolving an engine switch never rewrites the persisted language alias", () => {
		for (const engine of ["deepgram", "parakeet", "openai", "groq", "custom"] as const) {
			const raw = { version: 1, dictation: { engine, language: "zh-HK" } };
			const record = sanitizeUserSettings(raw);
			assert.deepEqual(record, raw);
			assert.equal(resolveSettings(record).dictation.language, "zh-HK");
		}
	});
});

const testData = mkdtempSync(path.join(tmpdir(), "lh-dictation-settings-"));
process.env.LH_DATA_DIR = testData;
after(() => { rmSync(testData, { recursive: true, force: true }); });
const { readSettings, writeSettings } = await import("../src/store/settings.ts");

it("the section route persists language independently and rejects unsupported values without writing", async () => {
	const { PUT } = await import("../app/api/settings/[section]/route.ts");
	writeSettings({ version: 1, general: { autoUpdate: false } });
	const put = (language: string) => PUT(new Request("http://localhost/api/settings/dictation", {
		method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ language }),
	}), { params: Promise.resolve({ section: "dictation" }) });
	assert.equal((await put("pl")).status, 200);
	const saved = { version: 1, dictation: { language: "pl" }, general: { autoUpdate: false } };
	assert.deepEqual(readSettings(), saved);
	assert.equal((await put("unsupported")).status, 400);
	assert.deepEqual(readSettings(), saved);
	const general = await PUT(new Request("http://localhost/api/settings/general", {
		method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ autoUpdate: true }),
	}), { params: Promise.resolve({ section: "general" }) });
	assert.equal(general.status, 200);
	assert.deepEqual(readSettings(), { ...saved, general: { autoUpdate: true } }, "auto-update cannot erase dictation language");
});

describe("Language switch settings", () => {
	it("the sanitizer keeps a valid second language", () => {
		assert.deepEqual(sanitizeDictationSettings({ language: "en", secondLanguage: "zh" }), { language: "en", secondLanguage: "zh" });
		assert.deepEqual(sanitizeDictationSettings({ language: "pl", secondLanguage: "en-GB" }), { language: "pl", secondLanguage: "en-GB" });
	});

	it("drops multi, invalid values, and a second language equal to the first (absent first = en)", () => {
		for (const secondLanguage of ["multi", "xx", 3, [], {}, undefined, null]) {
			assert.deepEqual(sanitizeDictationSettings({ language: "pl", secondLanguage }), { language: "pl" }, String(secondLanguage));
		}
		assert.deepEqual(sanitizeDictationSettings({ language: "zh", secondLanguage: "zh" }), { language: "zh" });
		assert.deepEqual(sanitizeDictationSettings({ secondLanguage: "en" }), {});
		assert.deepEqual(sanitizeDictationSettings({ secondLanguage: "zh" }), { secondLanguage: "zh" });
	});

	it("keeps the second language when the first is multi", () => {
		assert.deepEqual(sanitizeDictationSettings({ language: "multi", secondLanguage: "zh" }), { language: "multi", secondLanguage: "zh" });
		const record = sanitizeUserSettings({ version: 1, dictation: { language: "multi", secondLanguage: "ar" } });
		assert.equal(resolveSettings(record).dictation.secondLanguage, "ar");
	});

	it("switchMode accepts only press and hold", () => {
		assert.deepEqual(DICTATION_SWITCH_MODES.map(mode => [mode.id, mode.label]), [["press", "Press to switch"], ["hold", "Hold to speak"]]);
		for (const switchMode of ["press", "hold"]) {
			assert.ok(isDictationSwitchMode(switchMode));
			assert.deepEqual(sanitizeDictationSettings({ switchMode }), { switchMode });
		}
		for (const switchMode of ["toggle", "", null, 1, undefined]) {
			assert.equal(isDictationSwitchMode(switchMode), false);
			assert.deepEqual(sanitizeDictationSettings({ switchMode }), {});
		}
	});

	it("new fields default to None and press", () => {
		assert.equal(resolveSettings(null).dictation.secondLanguage, null);
		assert.equal(resolveSettings(null).dictation.switchMode, "press");
	});

	it("the body parser returns 400 for bad values and accepts null as None", () => {
		for (const body of [{ secondLanguage: "multi" }, { secondLanguage: "xx" }, { secondLanguage: 3 }, { switchMode: "toggle" }, { switchMode: null }]) {
			assert.equal(parseDictationSettingsBody(body).ok, false, JSON.stringify(body));
		}
		assert.deepEqual(parseDictationSettingsBody({ secondLanguage: null }), { ok: true, settings: {} });
		assert.deepEqual(parseDictationSettingsBody({ secondLanguage: "zh", switchMode: "hold" }), { ok: true, settings: { secondLanguage: "zh", switchMode: "hold" } });
	});

	it("dictationSwitchPair is null for every non-Deepgram engine, for a multi first language, and for None", () => {
		const config = { engine: "deepgram", language: "en", secondLanguage: "zh" } as const;
		assert.deepEqual(dictationSwitchPair(config), { first: "en", second: "zh" });
		for (const { id: engine } of DICTATION_ENGINES.filter(item => item.id !== "deepgram")) {
			assert.equal(dictationSwitchPair({ ...config, engine }), null, engine);
		}
		assert.equal(dictationSwitchPair({ ...config, language: "multi" }), null);
		assert.equal(dictationSwitchPair({ ...config, secondLanguage: null }), null);
	});

	it("a second language that is an alias of the first counts as the same language", () => {
		for (const [language, secondLanguage] of [["en", "en-US"], ["en-GB", "en"], ["zh", "zh-CN"], ["zh-Hans", "zh"], ["pt-BR", "pt-PT"]] as const) {
			assert.deepEqual(sanitizeDictationSettings({ language, secondLanguage }), { language }, `${language} + ${secondLanguage}`);
			assert.deepEqual(parseDictationSettingsBody({ language, secondLanguage }), { ok: true, settings: { language } });
			assert.equal(dictationSwitchPair({ engine: "deepgram", language, secondLanguage }), null);
		}
		assert.deepEqual(sanitizeDictationSettings({ secondLanguage: "en-US" }), {}, "absent first = en");
	});

	it("isSameDictationLanguage matches codes of one catalogue entry only", () => {
		assert.equal(isSameDictationLanguage("en", "en"), true);
		assert.equal(isSameDictationLanguage("en", "en-NZ"), true);
		assert.equal(isSameDictationLanguage("zh-Hans", "zh-CN"), true);
		assert.equal(isSameDictationLanguage("zh", "zh-HK"), false);
		assert.equal(isSameDictationLanguage("zh-Hant", "zh"), false);
		assert.equal(isSameDictationLanguage("de", "de-CH"), false);
		assert.equal(isSameDictationLanguage("multi", "en"), false);
	});

	it("different catalogue entries that share a base code stay a valid pair", () => {
		for (const [language, secondLanguage] of [["zh", "zh-HK"], ["zh-TW", "zh"], ["de", "de-CH"], ["nl", "nl-BE"]] as const) {
			assert.deepEqual(sanitizeDictationSettings({ language, secondLanguage }), { language, secondLanguage });
			assert.deepEqual(dictationSwitchPair({ engine: "deepgram", language, secondLanguage }), { first: language, second: secondLanguage });
		}
	});

	it("tag and name: zh gives ZH and Chinese", () => {
		assert.equal(dictationLanguageTag("zh"), "ZH");
		assert.equal(dictationLanguageName("zh"), "Chinese");
		assert.equal(dictationLanguageTag("zh-HK"), "ZH");
		assert.equal(dictationLanguageName("zh-HK"), "Chinese");
		assert.equal(dictationLanguageTag("en-GB"), "EN");
		assert.equal(dictationLanguageName("en-GB"), "English");
		assert.equal(dictationLanguageName("ar-EG"), "Arabic");
	});

	it("the route round-trips both fields", async () => {
		const { PUT } = await import("../app/api/settings/[section]/route.ts");
		writeSettings({ version: 1 });
		const put = (body: unknown) => PUT(new Request("http://localhost/api/settings/dictation", {
			method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
		}), { params: Promise.resolve({ section: "dictation" }) });
		const response = await put({ language: "en", secondLanguage: "zh", switchMode: "hold" });
		assert.equal(response.status, 200);
		const dictation = { language: "en", secondLanguage: "zh", switchMode: "hold" };
		assert.deepEqual(((await response.json()) as { settings: { dictation: unknown } }).settings.dictation, dictation);
		assert.deepEqual(readSettings(), { version: 1, dictation });
		assert.equal((await put({ secondLanguage: "multi" })).status, 400);
		assert.deepEqual(readSettings(), { version: 1, dictation });
	});
});
