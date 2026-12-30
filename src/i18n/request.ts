/**
 * next-intl REQUEST CONFIG (i18n wave): the locale comes from the user's
 * settings record on disk — the same seam the theme boot reads
 * (src/server/theme-boot.ts). No URL routing: the language is a machine
 * preference stored in data/settings.json, not part of the address.
 *
 * getRequestConfig runs server-side per request (the layout awaits
 * connection() before any disk read, so a prerendered route can never bake
 * the BUILD machine's record). An absent or invalid stored locale resolves
 * to the factory default (delta semantics, core/settings.ts).
 */

import { getRequestConfig } from "next-intl/server";
import { DEFAULT_APP_LOCALE, isAppLocale } from "../core/i18n.ts";
import { readSettings } from "../store/settings.ts";
import en from "../../messages/en.json";
import ru from "../../messages/ru.json";

const MESSAGES: Record<string, Record<string, unknown>> = { en, ru };

export default getRequestConfig(async () => {
	const stored = readSettings()?.general?.locale;
	const locale = isAppLocale(stored) ? stored : DEFAULT_APP_LOCALE;
	return { locale, messages: MESSAGES[locale] };
});
