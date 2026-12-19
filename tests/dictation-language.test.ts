import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { BATCH_DICTATION_LANGUAGES, DICTATION_LANGUAGES, batchDictationLanguageHint, deepgramListenUrl, isDictationLanguage } from "../src/core/dictation.ts";
import { FACTORY_SETTINGS, sanitizeUserSettings } from "../src/core/settings.ts";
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

describe("Dictate button visibility contract", () => {
	it("defaults to showing the button and drops invalid stored showButton values", () => {
		assert.equal(FACTORY_SETTINGS.dictation.showButton, true);
		assert.equal(resolveSettings(null).dictation.showButton, true);
		assert.equal(resolveSettings({ version: 1 }).dictation.showButton, true);
		assert.equal(resolveSettings({ version: 1, dictation: {} }).dictation.showButton, true);
		for (const showButton of [true, false]) {
			const record = sanitizeUserSettings({ version: 1, dictation: { showButton } });
			assert.deepEqual(record, { version: 1, dictation: { showButton } });
			assert.equal(resolveSettings(record).dictation.showButton, showButton);
		}
		for (const showButton of ["false", 0, null, {}, []]) {
			const record = sanitizeUserSettings({ version: 1, dictation: { showButton, language: "pl" } });
			assert.deepEqual(record, { version: 1, dictation: { language: "pl" } });
			assert.equal(resolveSettings(record).dictation.showButton, true);
		}
	});

	it("validates showButton in the dictation settings body", () => {
		assert.deepEqual(parseDictationSettingsBody({ showButton: false }), { ok: true, settings: { showButton: false } });
		assert.deepEqual(parseDictationSettingsBody({ showButton: true, language: "pl" }), { ok: true, settings: { showButton: true, language: "pl" } });
		for (const showButton of ["false", 0, null, {}, []]) {
			assert.equal(parseDictationSettingsBody({ showButton }).ok, false, String(showButton));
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
