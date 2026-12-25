import type { AppLocale } from "../core/settings.ts";
import { enChat, ruChat } from "./chat.ts";
import { enCommon, ruCommon } from "./common.ts";
import { enGraph, ruGraph } from "./graph.ts";
import { enNavigation, ruNavigation } from "./navigation.ts";
import { enSettings, ruSettings } from "./settings.ts";

export const en = {
	...enCommon,
	...enNavigation,
	...enChat,
	...enGraph,
	...enSettings,
} as const;

export type TranslationKey = keyof typeof en;
export type I18nKey = TranslationKey;

export const ru: Record<TranslationKey, string> = {
	...ruCommon,
	...ruNavigation,
	...ruChat,
	...ruGraph,
	...ruSettings,
};

export const dictionaries: Record<AppLocale, Record<TranslationKey, string>> = { en, ru };

export const DEFAULT_LOCALE: AppLocale = "en";

export function translateKey(locale: AppLocale, key: string, values?: Record<string, string | number>): string {
	const result = (locale === "ru" ? (ru as Record<string, string | undefined>)[key] : undefined)
		?? (en as Record<string, string | undefined>)[key]
		?? key;
	if (!values) return result;
	return Object.entries(values).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, () => String(value)), result);
}

export function translate(locale: AppLocale, key: TranslationKey, values?: Record<string, string | number>): string {
	return translateKey(locale, key, values);
}

export function formatDate(value: Date | number | string, locale: AppLocale, options?: Intl.DateTimeFormatOptions): string {
	return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", options).format(new Date(value));
}

export function formatNumber(value: number, locale: AppLocale, options?: Intl.NumberFormatOptions): string {
	return new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US", options).format(value);
}

export function plural(locale: AppLocale, count: number, forms: { one: string; few?: string; many?: string; other: string }): string {
	const category = new Intl.PluralRules(locale === "ru" ? "ru-RU" : "en-US").select(count);
	return forms[category as keyof typeof forms] ?? forms.other;
}
