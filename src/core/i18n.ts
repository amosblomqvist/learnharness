/**
 * APP LOCALES (i18n wave): the languages the UI can render. Pure and
 * browser-safe — the settings sanitizer, the settings API parser, and the
 * next-intl request config all import from here, so the supported set has
 * ONE definition. Adding a locale = adding it here + a messages/<id>.json
 * file; delta semantics keep old records working (absent locale resolves
 * to the factory default).
 */

import en from "../../messages/en.json" with { type: "json" };

export const APP_LOCALES = ["en", "ru", "ar", "ko"] as const;
export type AppLocale = (typeof APP_LOCALES)[number];

/** The factory default: English, the app's original language. An absent or
 *  invalid stored locale resolves here (delta semantics). */
export const DEFAULT_APP_LOCALE: AppLocale = "en";

export function isAppLocale(value: unknown): value is AppLocale {
	return typeof value === "string" && (APP_LOCALES as readonly string[]).includes(value);
}

/** CLDR cardinal-plural category for an integer count. Pure and
 *  browser-safe so copy builders (the folder Delete dialog) can pick a
 *  localized word form. English has two categories; Russian has four
 *  (one/few/many/other); Arabic has six (zero/one/two/few/many/other).
 *  Uses Intl.PluralRules for locale-aware plural selection. */
export type PluralCategory = "zero" | "one" | "two" | "few" | "many" | "other";

/** Dot-path lookup + `{param}` interpolation over a messages catalog. Pure and
 *  browser-safe; the catalog is passed in (the server seam injects the
 *  learner's locale catalog), so translateEn and serverTranslate share ONE
 *  lookup definition. A missing key returns the raw key (loud, never a
 *  silent empty string). */
export function translateIn(messages: unknown, key: string, values?: Record<string, unknown>): string {
	let node: unknown = messages;
	for (const part of key.split(".")) {
		if (node === null || typeof node !== "object" || Array.isArray(node)) return key;
		node = (node as Record<string, unknown>)[part];
	}
	if (typeof node !== "string") return key;
	if (!values) return node;
	return node.replace(/\{(\w+)\}/g, (whole, name: string) => {
		const value = values[name];
		return value === undefined ? whole : String(value);
	});
}

/** The translation-function shape every seam shares (components' useT(),
 *  the pure helpers' optional translate parameter, the server's
 *  serverTranslate). One definition so the shapes can't drift apart. */
export type Translate = (key: string, values?: Record<string, unknown>) => string;

/** The no-provider default: an en.json lookup with {param} interpolation.
 *  Lives in core (not components) because src/core files — e.g. pending.ts —
 *  use it as a default parameter, and the plugin-SDK declaration build runs
 *  tsc without the "@/" path alias. components/i18n.ts re-exports it, so the
 *  public seam is unchanged. */
export function translateEn(key: string, values?: Record<string, unknown>): string {
	return translateIn(en, key, values);
}

export function pluralForm(locale: AppLocale, count: number): PluralCategory {
	// Use native Intl.PluralRules for CLDR-compliant plural category selection.
	// This handles English (2), Russian (4), and Arabic (6) categories correctly
	// without maintaining custom modulo tables per locale.
	const rules = new Intl.PluralRules(locale);
	return rules.select(count) as PluralCategory;
}