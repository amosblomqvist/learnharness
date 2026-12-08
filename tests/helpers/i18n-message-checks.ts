import { parse, TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser";

import { flattenMessageKeys, type PartialMessages } from "../../src/core/index.ts";
import { readMessage } from "../../src/core/i18n-messages.ts";

export type MessageProblemKind =
	| "unknown-key"
	| "invalid-value"
	| "invalid-icu"
	| "placeholder-mismatch";

export interface MessageProblem {
	kind: MessageProblemKind;
	key: string;
	detail: string;
}

/** Lists what is wrong with the candidate's messages; a missing key is never a problem. */
export function findMessageProblems(
	english: PartialMessages,
	candidate: PartialMessages,
): MessageProblem[] {
	const englishKeys = new Set(flattenMessageKeys(english));

	return flattenMessageKeys(candidate).flatMap((key) => {
		if (!englishKeys.has(key)) {
			return [findUnknownKeyProblem(english, key)];
		}

		const candidateMessage = readMessage(candidate, key);
		if (typeof candidateMessage !== "string") {
			return [{ kind: "invalid-value", key, detail: "a message must be text" }];
		}

		return findMessageProblem(key, toText(readMessage(english, key)), candidateMessage);
	});
}

/** Lists the argument and tag names a message uses, sorted and unique. */
export function getPlaceholders(message: string): string[] {
	const names = collectPlaceholders(parse(message));

	return [...new Set(names)].sort();
}

function findUnknownKeyProblem(english: PartialMessages, key: string): MessageProblem {
	const isEnglishGroup = readMessage(english, key) !== null;
	if (isEnglishGroup) {
		return { kind: "invalid-value", key, detail: "English has a group of messages here" };
	}

	return { kind: "unknown-key", key, detail: "English has no such key" };
}

function findMessageProblem(
	key: string,
	englishMessage: string,
	candidateMessage: string,
): MessageProblem[] {
	let candidatePlaceholders: string[];
	try {
		candidatePlaceholders = getPlaceholders(candidateMessage);
	} catch (error) {
		return [{ kind: "invalid-icu", key, detail: String(error) }];
	}

	const englishPlaceholders = getPlaceholders(englishMessage);
	if (englishPlaceholders.join(",") === candidatePlaceholders.join(",")) {
		return [];
	}

	return [
		{
			kind: "placeholder-mismatch",
			key,
			detail: `expected {${englishPlaceholders.join(", ")}}, found {${candidatePlaceholders.join(", ")}}`,
		},
	];
}

function collectPlaceholders(elements: MessageFormatElement[]): string[] {
	return elements.flatMap((element) => {
		switch (element.type) {
			case TYPE.literal:
			case TYPE.pound:
				return [];
			case TYPE.tag:
				return [element.value, ...collectPlaceholders(element.children)];
			case TYPE.plural:
			case TYPE.select:
				return [element.value, ...collectBranchPlaceholders(element.options)];
			default:
				return [element.value];
		}
	});
}

function collectBranchPlaceholders(
	options: Record<string, { value: MessageFormatElement[] }>,
): string[] {
	return Object.values(options).flatMap((branch) => collectPlaceholders(branch.value));
}

function toText(message: string | PartialMessages | null): string {
	return typeof message === "string" ? message : "";
}
