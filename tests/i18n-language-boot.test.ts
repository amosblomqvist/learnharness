import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import type { AppLanguage, AppLanguageSetting, PartialMessages } from "../src/core/index.ts";
import type { Catalog } from "../src/server/language-boot.ts";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-language-boot-"));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const { parseAcceptLanguage, readLanguageBoot, resolveLanguageBoot } = await import(
	"../src/server/language-boot.ts"
);

// Klingon: a valid tag the app will not ship, so these tests hold for any registry.
const NEVER_SHIPPED_LANGUAGE = "tlh";

after(() => fs.rmSync(directory, { recursive: true, force: true }));

describe("parseAcceptLanguage", () => {
	const cases: { name: string; header: string | null; expected: string[] }[] = [
		{ name: "a missing header", header: null, expected: [] },
		{ name: "an empty header", header: "", expected: [] },
		{ name: "a lone wildcard", header: "*", expected: [] },
		{
			name: "weighted tags",
			header: "es-MX,es;q=0.9,en;q=0.8",
			expected: ["es-MX", "es", "en"],
		},
	];

	for (const { name, header, expected } of cases) {
		it(`lists preferences for ${name}`, () => {
			assert.deepEqual(parseAcceptLanguage(header), expected);
		});
	}

	it("does not throw on a malformed header", () => {
		assert.doesNotThrow(() => parseAcceptLanguage("en;q=abc,,;;"));
	});
});

describe("readLanguageBoot", () => {
	it("boots English without messages when no settings record exists", async () => {
		const boot = await readLanguageBoot(null);

		assert.equal(boot.language.id, "en");
		assert.equal(boot.messages, null);
		assert.deepEqual(boot.languageOptions[0], { id: "en", label: "English", coverage: 1 });
	});

	it("falls back to English when the preferred language is not shipped", async () => {
		const boot = await readLanguageBoot(NEVER_SHIPPED_LANGUAGE);

		assert.equal(boot.language.id, "en");
	});

	it("still boots English when the stored language is not a shipped one", async () => {
		const settingsFile = path.join(directory, "data", "settings.json");
		fs.writeFileSync(settingsFile, JSON.stringify({ general: { language: "xx" } }));

		const boot = await readLanguageBoot(null);

		assert.equal(boot.language.id, "en");
		assert.equal(boot.messages, null);
	});
});

const ENGLISH: AppLanguage = { id: "en", label: "English", direction: "ltr" };
const SPANISH: AppLanguage = { id: "es", label: "Espanol", direction: "ltr" };
const SPANISH_MESSAGES: PartialMessages = { updateBanner: { restart: "Reiniciar" } };

function createCatalog(spanishCoverage: number | null): Catalog {
	const catalog: Catalog = { messagesById: new Map(), coverage: { en: 1 } };
	if (spanishCoverage !== null) {
		catalog.messagesById.set("es", SPANISH_MESSAGES);
		catalog.coverage.es = spanishCoverage;
	}

	return catalog;
}

describe("resolveLanguageBoot", () => {
	const cases: {
		name: string;
		setting: string;
		spanishCoverage: number | null;
		expectedId: string;
		expectedMessages: PartialMessages | null;
	}[] = [
		{
			name: "System boots Spanish at exactly the threshold",
			setting: "system",
			spanishCoverage: 0.65,
			expectedId: "es",
			expectedMessages: SPANISH_MESSAGES,
		},
		{
			name: "System boots English just under the threshold",
			setting: "system",
			spanishCoverage: 0.64,
			expectedId: "en",
			expectedMessages: null,
		},
		{
			name: "an explicit Spanish setting boots Spanish below the threshold",
			setting: "es",
			spanishCoverage: 0.1,
			expectedId: "es",
			expectedMessages: SPANISH_MESSAGES,
		},
		{
			name: "System boots English when Spanish failed to load",
			setting: "system",
			spanishCoverage: null,
			expectedId: "en",
			expectedMessages: null,
		},
		{
			name: "an explicit Spanish setting boots Spanish without messages when it failed to load",
			setting: "es",
			spanishCoverage: null,
			expectedId: "es",
			expectedMessages: null,
		},
	];

	for (const testCase of cases) {
		it(testCase.name, () => {
			const boot = resolveLanguageBoot({
				catalog: createCatalog(testCase.spanishCoverage),
				setting: testCase.setting as AppLanguageSetting,
				preferredLanguages: ["es", "en"],
				languages: [ENGLISH, SPANISH],
			});

			assert.equal(boot.language.id, testCase.expectedId);
			assert.deepEqual(boot.messages, testCase.expectedMessages);
		});
	}

	it("lists every language with its id, label and coverage", () => {
		const boot = resolveLanguageBoot({
			catalog: createCatalog(0.4),
			setting: "system" as AppLanguageSetting,
			preferredLanguages: [],
			languages: [ENGLISH, SPANISH],
		});

		assert.deepEqual(boot.languageOptions, [
			{ id: "en", label: "English", coverage: 1 },
			{ id: "es", label: "Espanol", coverage: 0.4 },
		]);
	});

	it("lists a language that failed to load with coverage 0", () => {
		const boot = resolveLanguageBoot({
			catalog: createCatalog(null),
			setting: "system" as AppLanguageSetting,
			preferredLanguages: ["es"],
			languages: [ENGLISH, SPANISH],
		});

		assert.deepEqual(boot.languageOptions, [
			{ id: "en", label: "English", coverage: 1 },
			{ id: "es", label: "Espanol", coverage: 0 },
		]);
	});
});
