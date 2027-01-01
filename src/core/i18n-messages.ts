import { createFormatter, createTranslator } from "use-intl/core";

import english from "../../messages/en.json";

/** The English message catalog shape; every language is a subset of it. */
export type Messages = typeof english;

/** A possibly incomplete message tree of nested strings. */
export type PartialMessages = { [key: string]: string | PartialMessages };

export const ENGLISH_MESSAGES: Messages = english;

/** Looks up and formats a message by its dotted key. */
export type AppTranslator = ReturnType<typeof createTranslator<Messages>>;

/** Formats numbers, dates and lists for one language. */
export type AppFormatter = ReturnType<typeof createFormatter>;

export interface AppTranslatorInput {
	languageId: string;
	messages: Messages;
}

/** Lists every leaf key as a dotted path, in document order. */
export function flattenMessageKeys(messages: PartialMessages): string[] {
	return Object.entries(messages).flatMap(([key, value]) =>
		isMessageTree(value)
			? flattenMessageKeys(value).map((childKey) => `${key}.${childKey}`)
			: [key],
	);
}

/** Tells whether the value is a plain object, the only shape a message subtree may have. */
export function isMessageTree(value: unknown): value is PartialMessages {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Copies the candidate's translated strings at keys English has into a fresh tree.
 * Everything else in the candidate is dropped, whatever its shape.
 */
export function filterKnownMessages(
	englishMessages: PartialMessages,
	candidate: unknown,
): PartialMessages {
	const known: PartialMessages = {};
	if (!isMessageTree(candidate)) {
		return known;
	}

	for (const key of flattenMessageKeys(englishMessages)) {
		const message = readMessage(candidate, key);
		if (typeof message === "string" && isTranslated(englishMessages, candidate, key)) {
			setMessage(known, key, message);
		}
	}

	return known;
}

/**
 * Share of English messages the candidate translates, from 0 to 1.
 * A string identical to English counts as untranslated.
 */
export function getCoverage(
	englishMessages: PartialMessages,
	candidate: PartialMessages,
): number {
	const englishKeys = flattenMessageKeys(englishMessages);
	if (englishKeys.length === 0) {
		return 0;
	}

	const translatedKeys = englishKeys.filter((key) =>
		isTranslated(englishMessages, candidate, key) &&
		readMessage(candidate, key) !== readMessage(englishMessages, key),
	);

	return translatedKeys.length / englishKeys.length;
}

/** Overlays the candidate's translated strings onto a copy of English. */
export function mergeMessages(
	englishMessages: Messages,
	overrides: PartialMessages | null,
): Messages {
	const merged = structuredClone(englishMessages);
	if (overrides === null) {
		return merged;
	}

	for (const key of flattenMessageKeys(englishMessages)) {
		const override = readMessage(overrides, key);
		if (typeof override === "string" && isTranslated(englishMessages, overrides, key)) {
			setMessage(merged, key, override);
		}
	}

	return merged;
}

/** Builds a translator whose keys are checked against the English message shape. */
export function createAppTranslator(input: AppTranslatorInput): AppTranslator {
	return createTranslator<Messages>({
		locale: input.languageId,
		messages: input.messages,
	});
}

/** Builds a formatter for the given language id. */
export function createAppFormatter(languageId: string): AppFormatter {
	return createFormatter({ locale: languageId });
}

function isTranslated(
	englishMessages: PartialMessages,
	candidate: PartialMessages,
	key: string,
): boolean {
	const englishValue = readMessage(englishMessages, key);
	const candidateValue = readMessage(candidate, key);

	return (
		typeof englishValue === "string" &&
		typeof candidateValue === "string" &&
		candidateValue !== ""
	);
}

/** Reads the string or subtree at a dotted key, or null when the path holds neither. */
export function readMessage(
	messages: PartialMessages,
	key: string,
): string | PartialMessages | null {
	let current: unknown = messages;
	for (const segment of key.split(".")) {
		if (!isMessageTree(current) || !Object.hasOwn(current, segment)) {
			return null;
		}

		current = current[segment];
	}

	if (typeof current === "string" || isMessageTree(current)) {
		return current;
	}

	return null;
}

function setMessage(messages: PartialMessages, key: string, value: string): void {
	const segments = key.split(".");
	const leaf = segments.pop() ?? key;
	let current = messages;
	for (const segment of segments) {
		current = getOrCreateSubtree(current, segment);
	}
	current[leaf] = value;
}

function getOrCreateSubtree(messages: PartialMessages, segment: string): PartialMessages {
	const existing = Object.hasOwn(messages, segment) ? messages[segment] : null;
	if (isMessageTree(existing)) {
		return existing;
	}

	const created: PartialMessages = {};
	messages[segment] = created;

	return created;
}
