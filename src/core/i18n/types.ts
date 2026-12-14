/**
 * UI internationalization vocabulary and types.
 * Browser-safe: pure data + types only, no Node imports.
 *
 * Adding a new UI language:
 * 1. Add an entry to UI_LANGUAGES below.
 * 2. Create `src/core/i18n/locales/<code>.ts` typed as `MessageCatalog`.
 * 3. Register it in `CATALOGS` in `src/core/i18n/index.ts`.
 */

import type { en } from "./locales/en.ts";

export interface UiLanguageInfo {
	/** BCP 47 primary language tag used in settings.json and `<html lang>`. */
	readonly code: string;
	/** Language name in its own script, displayed in the language picker. */
	readonly nativeLabel: string;
	/** English language name used for accessibility and agent directives. */
	readonly englishName: string;
}

export const UI_LANGUAGES = [
	{ code: "en", nativeLabel: "English", englishName: "English" },
	{ code: "ko", nativeLabel: "한국어", englishName: "Korean" },
] as const satisfies readonly UiLanguageInfo[];

export type UiLanguage = (typeof UI_LANGUAGES)[number]["code"];

export const DEFAULT_UI_LANGUAGE: UiLanguage = "en";

export function isUiLanguage(value: unknown): value is UiLanguage {
	return typeof value === "string" && UI_LANGUAGES.some((lang) => lang.code === value);
}

export function getUiLanguageInfo(code: UiLanguage): (typeof UI_LANGUAGES)[number] {
	return UI_LANGUAGES.find((lang) => lang.code === code) ?? UI_LANGUAGES[0];
}

export type MessageKey = keyof typeof en;
export type MessageCatalog = Readonly<Record<MessageKey, string>>;
export type TranslateParams = Record<string, string | number>;
