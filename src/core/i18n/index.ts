/**
 * Zero-dependency, type-safe UI internationalization runtime.
 * Browser-safe: pure logic + static catalogs, no Node imports.
 */

import { en } from "./locales/en.ts";
import { ko } from "./locales/ko.ts";
import {
	DEFAULT_UI_LANGUAGE,
	getUiLanguageInfo,
	type MessageCatalog,
	type MessageKey,
	type TranslateParams,
	type UiLanguage,
} from "./types.ts";

export {
	DEFAULT_UI_LANGUAGE,
	UI_LANGUAGES,
	getUiLanguageInfo,
	isUiLanguage,
	type MessageCatalog,
	type MessageKey,
	type TranslateParams,
	type UiLanguage,
	type UiLanguageInfo,
} from "./types.ts";

export const MESSAGE_CATALOGS: Readonly<Record<UiLanguage, MessageCatalog>> = {
	en,
	ko,
};

/**
 * Look up a localized message and interpolate `{name}` placeholders.
 * Falls back to the English catalog when a key is absent or empty.
 */
export function translate(
	locale: UiLanguage,
	key: MessageKey,
	params?: TranslateParams,
): string {
	const catalog = MESSAGE_CATALOGS[locale] ?? MESSAGE_CATALOGS[DEFAULT_UI_LANGUAGE];
	const template = catalog[key] || MESSAGE_CATALOGS[DEFAULT_UI_LANGUAGE][key] || key;
	if (!params) return template;
	return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) =>
		Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
	);
}

/**
 * Create a bound translator for a fixed locale (useful in pure helpers & SSR).
 */
export function createTranslator(locale: UiLanguage) {
	return (key: MessageKey, params?: TranslateParams) => translate(locale, key, params);
}

/**
 * System-prompt directive for learner-facing agents when `general.matchAgentLanguage`
 * is enabled and the UI language is non-English. Returns null for English so default
 * prompts remain byte-for-byte unchanged.
 */
export function formatAgentLanguageDirective(locale: UiLanguage): string | null {
	if (locale === DEFAULT_UI_LANGUAGE) return null;
	const info = getUiLanguageInfo(locale);
	return [
		"## Response Language",
		"",
		`Conduct the session in ${info.englishName} (${info.nativeLabel}) by default — explanations, questions, feedback, plans, and side answers. Keep code, mathematical notation, and standard technical terms in their conventional form where natural. If the learner explicitly asks for or writes in another language, follow the learner's language.`,
	].join("\n");
}
