/**
 * SERVER-SIDE i18n (i18n wave): the locale + catalog lookup for error messages
 * the SERVER generates (chat-handler Response.json errors, ChatInputError
 * throws) that the UI surfaces verbatim.
 *
 * THE SINGLE SOURCE OF TRUTH is the settings record: serverLocale() reads
 * general.locale exactly like theme-boot reads appearance — no client→server
 * plumbing. The lookup itself is the ONE pure definition (translateIn) shared
 * with the client seam, so EN stays byte-identical and a missing key is loud.
 *
 * Pure-call tests (prepare functions invoked without a locale) default to the
 * factory default (EN), keeping every substring/deepEqual pin green.
 */

import { DEFAULT_APP_LOCALE, isAppLocale, translateIn, type AppLocale, type Translate } from "../core/i18n.ts";
import { ChatInputError } from "../core/input-events.ts";
import { readSettings } from "../store/settings.ts";
import en from "../../messages/en.json";
import ru from "../../messages/ru.json";

/** The learner's current UI language, from the settings record. An absent or
 *  invalid stored locale resolves to the factory default (EN). */
export function serverLocale(): AppLocale {
	const locale = readSettings()?.general?.locale;
	return isAppLocale(locale) ? locale : DEFAULT_APP_LOCALE;
}

/** Look up a server message in the learner's catalog. `en` is the fallback for
 *  any locale without its own catalog file. */
export function serverTranslate(locale: AppLocale, key: string, values?: Record<string, unknown>): string {
	return translateIn(locale === "ru" ? ru : en, key, values);
}

/** A locale-bound `Translate` closure for pure generators that take a
 *  `translate` parameter (increment 4): same lookup as serverTranslate,
 *  curried on the locale so call sites read `modelsNotConfigured(slots, t)`.
 *
 *  The closure is MEMOIZED per locale (increment 10b): the claude-code stream
 *  cache keys instances by translate IDENTITY to keep the live-process `owner`
 *  stable across requests — a fresh closure per call would churn it. Same
 *  lookup, same results; only the identity is stable now. */
const translateByLocale = new Map<AppLocale, Translate>();

export function serverTranslateFor(locale: AppLocale): Translate {
	let translate = translateByLocale.get(locale);
	if (!translate) {
		translate = (key, values) => serverTranslate(locale, key, values);
		translateByLocale.set(locale, translate);
	}
	return translate;
}

/** Resolve the learner-facing text of a caught ChatInputError. When the throw
 *  carried a catalog key, look it up in the learner's locale (with its
 *  values); otherwise pass the EN message through untouched — keyless throws
 *  and throws already localized at throw time keep their message verbatim. */
export function chatInputErrorText(error: unknown, locale: AppLocale = DEFAULT_APP_LOCALE): string {
	if (error instanceof ChatInputError && error.catalogKey) {
		return serverTranslate(locale, error.catalogKey, error.catalogValues);
	}
	return error instanceof ChatInputError ? error.message : error instanceof Error ? error.message : serverTranslate(locale, "serverErrors.anErrorOccurred");
}