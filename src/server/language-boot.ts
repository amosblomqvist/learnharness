/**
 * THE FIRST-PAINT LANGUAGE: what app/layout.tsx puts on <html lang dir>
 * and hands to the client — the resolved language, only that language's
 * messages (English ships in the client bundle) and the picker options.
 */

import Negotiator from "negotiator";

import {
	APP_LANGUAGES,
	DEFAULT_LANGUAGE_ID,
	ENGLISH_MESSAGES,
	filterKnownMessages,
	getCoverage,
	isMessageTree,
	resolveAppLanguage,
	resolveSettings,
	type AppLanguage,
	type AppLanguageSetting,
	type LanguageCoverage,
	type LanguageOption,
	type PartialMessages,
} from "../core/index.ts";
import { readSettings } from "../store/settings.ts";

const ACCEPT_LANGUAGE_WILDCARD = "*";

/** What the layout needs to render the active language. */
export interface LanguageBoot {
	language: AppLanguage;
	/** Null when the active language is English: the client already bundles it. */
	messages: PartialMessages | null;
	languageOptions: LanguageOption[];
}

/** Lists the language tags of an Accept-Language header, most preferred first. */
export function parseAcceptLanguage(header: string | null): string[] {
	if (header === null) {
		return [];
	}

	const negotiator = new Negotiator({ headers: { "accept-language": header } });

	return negotiator.languages().filter((tag) => tag !== ACCEPT_LANGUAGE_WILDCARD);
}

/** Resolves the language for a request and loads only its messages. */
export async function readLanguageBoot(acceptLanguage: string | null): Promise<LanguageBoot> {
	const setting = resolveSettings(readSettings()).general.language;
	const catalog = await loadCatalog();

	return resolveLanguageBoot({
		catalog,
		setting,
		preferredLanguages: parseAcceptLanguage(acceptLanguage),
		languages: APP_LANGUAGES,
	});
}

export interface ResolveLanguageBootInput {
	catalog: Catalog;
	setting: AppLanguageSetting;
	// BCP 47 tags, most preferred first.
	preferredLanguages: readonly string[];
	// APP_LANGUAGES in production.
	languages: readonly AppLanguage[];
}

/** Picks the language to boot from an already-loaded catalog; does no I/O. */
export function resolveLanguageBoot(input: ResolveLanguageBootInput): LanguageBoot {
	const { catalog, languages } = input;

	const language = resolveAppLanguage({
		setting: input.setting,
		preferredLanguages: input.preferredLanguages,
		coverage: catalog.coverage,
		languages,
	});

	return {
		language,
		messages: catalog.messagesById.get(language.id) ?? null,
		languageOptions: toLanguageOptions(languages, catalog.coverage),
	};
}

/** Every loaded language file; a language that failed to load has no entry. */
export interface Catalog {
	messagesById: Map<string, PartialMessages>;
	coverage: LanguageCoverage;
}

let catalogPromise: Promise<Catalog> | null = null;

function loadCatalog(): Promise<Catalog> {
	catalogPromise ??= loadAllMessages();

	return catalogPromise;
}

async function loadAllMessages(): Promise<Catalog> {
	const messagesById = new Map<string, PartialMessages>();
	const coverage: LanguageCoverage = { [DEFAULT_LANGUAGE_ID]: 1 };
	const translated = APP_LANGUAGES.filter((language) => language.id !== DEFAULT_LANGUAGE_ID);

	for (const language of translated) {
		const messages = await loadMessages(language.id);
		if (messages !== null) {
			messagesById.set(language.id, messages);
			coverage[language.id] = getCoverage(ENGLISH_MESSAGES, messages);
		}
	}

	return { messagesById, coverage };
}

async function loadMessages(languageId: string): Promise<PartialMessages | null> {
	try {
		const file = await import(`../../messages/${languageId}.json`);
		if (!isMessageTree(file.default)) {
			throw new Error("messages file is not a JSON object");
		}

		return filterKnownMessages(ENGLISH_MESSAGES, file.default);
	} catch (error) {
		console.error(`[i18n] messages for "${languageId}" failed to load:`, error);

		return null;
	}
}

function toLanguageOptions(
	languages: readonly AppLanguage[],
	coverage: LanguageCoverage,
): LanguageOption[] {
	return languages.map((language) => ({
		id: language.id,
		label: language.label,
		coverage: coverage[language.id] ?? 0,
	}));
}
