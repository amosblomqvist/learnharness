import { match } from "@formatjs/intl-localematcher";

/** The writing direction of a language. */
export type TextDirection = "ltr" | "rtl";

/** A language the app ships, with its own-language label. */
export interface AppLanguage {
	id: string;
	label: string;
	direction: TextDirection;
}

/** Every language the app ships; English is always first. */
export const APP_LANGUAGES = [
	{ id: "en", label: "English", direction: "ltr" },
] as const satisfies readonly AppLanguage[];

export type AppLanguageId = (typeof APP_LANGUAGES)[number]["id"];

/** The language used when nothing else applies; its messages ship in the client bundle. */
export const DEFAULT_LANGUAGE_ID: AppLanguageId = "en";

/** The setting value that follows the browser preferences. */
export const SYSTEM_LANGUAGE = "system";

export type AppLanguageSetting = typeof SYSTEM_LANGUAGE | AppLanguageId;

/** Minimum share of translated messages (inclusive) for System to pick a language. */
export const SYSTEM_COVERAGE_THRESHOLD = 0.65;

/** Share of English messages a language translates, per language id, from 0 to 1. */
export type LanguageCoverage = Record<string, number>;

/** One picker entry. `id` is a string so tests can pass languages not shipped yet. */
export interface LanguageOption {
	id: string;
	label: string;
	coverage: number;
}

/** Tells whether the value is the id of a shipped language. */
export function isAppLanguageId(value: unknown): value is AppLanguageId {
	return APP_LANGUAGES.some(({ id }) => id === value);
}

/** Tells whether the value is a valid language setting: System or a shipped id. */
export function isAppLanguageSetting(value: unknown): value is AppLanguageSetting {
	return value === SYSTEM_LANGUAGE || isAppLanguageId(value);
}

/** Returns the shipped language with the id; throws for an id outside the registry. */
export function getAppLanguage(id: AppLanguageId): AppLanguage {
	const language = APP_LANGUAGES.find((candidate) => candidate.id === id);
	if (language === undefined) {
		throw new Error(`unknown app language: ${id}`);
	}

	return language;
}

export interface ResolveLanguageInput {
	setting: AppLanguageSetting;
	// BCP 47 tags, most preferred first.
	preferredLanguages: readonly string[];
	coverage: LanguageCoverage;
	// APP_LANGUAGES in production.
	languages: readonly AppLanguage[];
}

/** Picks the language to show: an explicit setting wins, System matches the preferences. */
export function resolveAppLanguage(input: ResolveLanguageInput): AppLanguage {
	const fallback = getAppLanguage(DEFAULT_LANGUAGE_ID);

	if (input.setting !== SYSTEM_LANGUAGE) {
		return findLanguage(input.languages, input.setting) ?? fallback;
	}

	const candidates = input.languages.filter((language) =>
		isSystemCandidate(language, input.coverage),
	);
	const matchedId = match(
		input.preferredLanguages.filter(isValidLanguageTag),
		candidates.map((language) => language.id),
		DEFAULT_LANGUAGE_ID,
	);

	return findLanguage(candidates, matchedId) ?? fallback;
}

function findLanguage(languages: readonly AppLanguage[], id: string): AppLanguage | null {
	return languages.find((candidate) => candidate.id === id) ?? null;
}

function isSystemCandidate(language: AppLanguage, coverage: LanguageCoverage): boolean {
	const isDefault = language.id === DEFAULT_LANGUAGE_ID;
	const isCovered = (coverage[language.id] ?? 0) >= SYSTEM_COVERAGE_THRESHOLD;

	return isDefault || isCovered;
}

// match() throws on a malformed tag, and browsers can send arbitrary Accept-Language input.
function isValidLanguageTag(tag: string): boolean {
	try {
		new Intl.Locale(tag);
		return true;
	} catch {
		return false;
	}
}
