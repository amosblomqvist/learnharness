import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	APP_LANGUAGES,
	SYSTEM_COVERAGE_THRESHOLD,
	SYSTEM_LANGUAGE,
	getAppLanguage,
	isAppLanguageSetting,
	resolveAppLanguage,
	type AppLanguage,
	type AppLanguageSetting,
	type LanguageCoverage,
} from "../src/core/i18n-languages.ts";

const FIXTURE_LANGUAGES: readonly AppLanguage[] = [
	{ id: "en", label: "English", direction: "ltr" },
	{ id: "es", label: "Espanol", direction: "ltr" },
	{ id: "ar", label: "Arabic", direction: "rtl" },
];

interface ResolveCase {
	name: string;
	setting: string;
	preferredLanguages: string[];
	coverage: LanguageCoverage;
	expectedId: string;
}

const RESOLVE_CASES: ResolveCase[] = [
	{
		name: "matches a regional variant of a covered language",
		setting: SYSTEM_LANGUAGE,
		preferredLanguages: ["es-MX", "en"],
		coverage: { es: 0.9 },
		expectedId: "es",
	},
	{
		name: "skips a language just below the threshold",
		setting: SYSTEM_LANGUAGE,
		preferredLanguages: ["es"],
		coverage: { es: 0.64 },
		expectedId: "en",
	},
	{
		name: "accepts a language exactly at the threshold",
		setting: SYSTEM_LANGUAGE,
		preferredLanguages: ["es"],
		coverage: { es: SYSTEM_COVERAGE_THRESHOLD },
		expectedId: "es",
	},
	{
		name: "honors an explicit setting regardless of coverage",
		setting: "es",
		preferredLanguages: ["en"],
		coverage: { es: 0.1 },
		expectedId: "es",
	},
	{
		name: "falls back to English without preferences",
		setting: SYSTEM_LANGUAGE,
		preferredLanguages: [],
		coverage: { es: 1 },
		expectedId: "en",
	},
	{
		name: "falls back to English for unsupported preferences",
		setting: SYSTEM_LANGUAGE,
		preferredLanguages: ["fr", "de"],
		coverage: { es: 1 },
		expectedId: "en",
	},
	{
		name: "matches English variants",
		setting: SYSTEM_LANGUAGE,
		preferredLanguages: ["en-GB"],
		coverage: { es: 1 },
		expectedId: "en",
	},
	{
		name: "falls back to English for an invalid tag",
		setting: SYSTEM_LANGUAGE,
		preferredLanguages: ["not a tag!!"],
		coverage: { es: 1 },
		expectedId: "en",
	},
];

describe("resolveAppLanguage", () => {
	for (const testCase of RESOLVE_CASES) {
		it(testCase.name, () => {
			const language = resolveAppLanguage({
				setting: testCase.setting as AppLanguageSetting,
				preferredLanguages: testCase.preferredLanguages,
				coverage: testCase.coverage,
				languages: FIXTURE_LANGUAGES,
			});

			assert.equal(language.id, testCase.expectedId);
		});
	}

	it("resolves an explicit setting missing from the given languages to English", () => {
		const language = resolveAppLanguage({
			setting: "fr" as AppLanguageSetting,
			preferredLanguages: ["fr"],
			coverage: { fr: 1 },
			languages: FIXTURE_LANGUAGES,
		});

		assert.equal(language.id, "en");
	});

	it("returns the direction of a right-to-left language", () => {
		const language = resolveAppLanguage({
			setting: SYSTEM_LANGUAGE,
			preferredLanguages: ["ar"],
			coverage: { ar: 1 },
			languages: FIXTURE_LANGUAGES,
		});

		assert.equal(language.direction, "rtl");
	});
});

describe("isAppLanguageSetting", () => {
	it("accepts system and shipped language ids", () => {
		assert.equal(isAppLanguageSetting("system"), true);
		assert.equal(isAppLanguageSetting("en"), true);
	});

	for (const value of ["xx", "", 1, null]) {
		it(`rejects ${JSON.stringify(value)}`, () => {
			assert.equal(isAppLanguageSetting(value), false);
		});
	}
});

describe("APP_LANGUAGES", () => {
	it("uses ids that are valid locales", () => {
		for (const { id } of APP_LANGUAGES) {
			assert.doesNotThrow(() => new Intl.Locale(id), id);
		}
	});

	it("has unique ids", () => {
		const ids = APP_LANGUAGES.map(({ id }) => id);

		assert.equal(new Set(ids).size, ids.length);
	});

	it("accepts no right-to-left language yet", () => {
		const directions: string[] = APP_LANGUAGES.map(({ direction }) => direction);

		assert.equal(directions.includes("rtl"), false);
	});

	it("looks up a language by id", () => {
		assert.equal(getAppLanguage("en").label, "English");
	});
});
