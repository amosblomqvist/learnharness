"use client";

/**
 * THE TRANSLATION SEAM (i18n wave): UI components translate through useT()
 * instead of next-intl's useTranslations directly.
 *
 * In the app the layout's NextIntlClientProvider backs it. In unit tests
 * (tsx --test + linkedom: no Next runtime, no provider) useTranslations
 * throws — the throw IS the provider probe. The hook count stays one
 * either way (useContext inside useTranslations runs before the throw), so
 * the fallback path adds no hooks and render order never shifts.
 *
 * The fallback is a direct lookup in messages/en.json, whose strings match
 * the pre-i18n UI VERBATIM — that is what keeps the text-query assertions
 * green without a provider. A missing key surfaces as the raw key (loud,
 * never a silent empty string).
 *
 * Pure helpers (event emitters, status-text functions) use translateEn
 * directly — same lookup, no hook.
 */

import { useLocale, useTranslations } from "next-intl";
import { DEFAULT_APP_LOCALE, isAppLocale, translateEn, translateIn, type AppLocale, type Translate } from "@/src/core";
import en from "@/messages/en.json";
import ru from "@/messages/ru.json";

export { translateEn };
export type { Translate };

/** The current UI language as the DOM sees it: the server-rendered <html lang>
 *  attribute (app/layout.tsx). Guarded for SSR / no-DOM; an absent or
 *  unsupported value resolves to the factory default. Language switching
 *  reloads the page (the locale lives in data/settings.json, never client
 *  state), so this always reflects the learner's stored language. */
export function domLocale(): AppLocale {
	if (typeof document === "undefined") return DEFAULT_APP_LOCALE;
	const lang = document.documentElement?.lang;
	return isAppLocale(lang) ? lang : DEFAULT_APP_LOCALE;
}

/** Locale-aware lookup for CLIENT code that runs OUTSIDE React — the
 *  notes-import queue singleton and the transport error throws. Reads the
 *  current language from the DOM per call; the ru catalog is bundled
 *  client-side for this (the only client import of ru.json). A missing key
 *  returns the raw key (loud), matching translateEn. */
export function clientTranslate(key: string, values?: Record<string, unknown>): string {
	return translateIn(domLocale() === "ru" ? ru : en, key, values);
}

/** The component seam. See the file header for the probe mechanism. */
export function useT(): Translate {
	try {
		return useTranslations() as Translate;
	} catch {
		return translateEn;
	}
}

/** The current locale, for locale-aware pure helpers (plural selection).
 *  Same probe as useT: useLocale runs one useContext before the throw, so
 *  the hook count stays one either way; the no-provider fallback is the
 *  factory default. */
export function useAppLocale(): AppLocale {
	try {
		const locale = useLocale();
		return isAppLocale(locale) ? locale : DEFAULT_APP_LOCALE;
	} catch {
		return DEFAULT_APP_LOCALE;
	}
}
