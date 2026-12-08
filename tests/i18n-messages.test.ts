import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
	APP_LANGUAGES,
	DEFAULT_LANGUAGE_ID,
	ENGLISH_MESSAGES,
	getCoverage,
	type PartialMessages,
} from "../src/core/index.ts";
import { findMessageProblems, getPlaceholders } from "./helpers/i18n-message-checks.ts";

const MESSAGES_DIRECTORY = path.join(import.meta.dirname, "..", "messages");

function listShippedLanguageIds(): string[] {
	return fs
		.readdirSync(MESSAGES_DIRECTORY)
		.filter((name) => name.endsWith(".json"))
		.map((name) => path.basename(name, ".json"))
		.filter((id) => id !== DEFAULT_LANGUAGE_ID);
}

function readMessagesFile(languageId: string): PartialMessages {
	const text = fs.readFileSync(path.join(MESSAGES_DIRECTORY, `${languageId}.json`), "utf8");

	return JSON.parse(text);
}

const registeredIds: string[] = APP_LANGUAGES.map((language) => language.id as string).filter(
	(id) => id !== DEFAULT_LANGUAGE_ID,
);
const shippedIds = listShippedLanguageIds();

describe("getPlaceholders", () => {
	const cases: { name: string; message: string; expected: string[] }[] = [
		{ name: "plain text", message: "Restart", expected: [] },
		{ name: "one argument", message: "Version {version}", expected: ["version"] },
		{ name: "sorted and unique", message: "{b} {a} {b}", expected: ["a", "b"] },
		{
			name: "arguments inside plural branches",
			message: "{count, plural, one {{name} has # item} other {{name} has # items}}",
			expected: ["count", "name"],
		},
		{ name: "a formatted number", message: "{size, number} bytes", expected: ["size"] },
		{ name: "a rich text tag", message: "Read <link>the docs</link>", expected: ["link"] },
	];

	for (const { name, message, expected } of cases) {
		it(`lists the placeholders of ${name}`, () => {
			assert.deepEqual(getPlaceholders(message), expected);
		});
	}
});

describe("findMessageProblems", () => {
	const english: PartialMessages = {
		banner: { ready: "Version {version} is ready", restart: "Restart" },
		items: "{count, plural, one {# item} other {# items}}",
	};

	it("accepts English itself", () => {
		assert.deepEqual(findMessageProblems(english, english), []);
	});

	it("reports a key English does not have", () => {
		const candidate = { banner: { extra: "Extra" } };

		const problems = findMessageProblems(english, candidate);

		assert.equal(problems.length, 1);
		assert.equal(problems[0]?.kind, "unknown-key");
		assert.equal(problems[0]?.key, "banner.extra");
	});

	it("reports a message that is not valid ICU", () => {
		const candidate = { items: "{count, plural, one {x}" };

		const problems = findMessageProblems(english, candidate);

		assert.equal(problems.length, 1);
		assert.equal(problems[0]?.kind, "invalid-icu");
		assert.equal(problems[0]?.key, "items");
	});

	it("reports a placeholder that was renamed", () => {
		const candidate = { banner: { ready: "Versión {versoin} lista" } };

		const problems = findMessageProblems(english, candidate);

		assert.equal(problems.length, 1);
		assert.equal(problems[0]?.kind, "placeholder-mismatch");
		assert.equal(problems[0]?.key, "banner.ready");
	});

	it("reports a value that is not text", () => {
		const candidate = JSON.parse('{"banner": {"restart": 42, "ready": null}}') as PartialMessages;

		const problems = findMessageProblems(english, candidate);

		assert.deepEqual(
			problems.map(({ kind, key }) => ({ kind, key })),
			[
				{ kind: "invalid-value", key: "banner.restart" },
				{ kind: "invalid-value", key: "banner.ready" },
			],
		);
	});

	it("reports a subtree replaced by a value that is not an object", () => {
		const candidate = JSON.parse('{"banner": null}') as PartialMessages;

		const problems = findMessageProblems(english, candidate);

		assert.deepEqual(
			problems.map(({ kind, key }) => ({ kind, key })),
			[{ kind: "invalid-value", key: "banner" }],
		);
	});

	it("ignores a key the candidate has not translated yet", () => {
		const candidate = { banner: { restart: "Reiniciar" } };

		assert.deepEqual(findMessageProblems(english, candidate), []);
	});

	it("accepts plural branches that differ from English with the same argument", () => {
		const candidate = { items: "{count, plural, one {# a} few {# b} many {# c} other {# d}}" };

		assert.deepEqual(findMessageProblems(english, candidate), []);
	});
});

describe("message files", () => {
	it("has a file for every registered language", () => {
		for (const id of registeredIds) {
			assert.ok(shippedIds.includes(id), `messages/${id}.json is missing`);
		}
	});

	it("has a registry entry for every file", () => {
		for (const id of shippedIds) {
			assert.ok(registeredIds.includes(id), `${id} is not in APP_LANGUAGES`);
		}
	});

	it("keeps English valid", () => {
		assert.deepEqual(findMessageProblems(ENGLISH_MESSAGES, ENGLISH_MESSAGES), []);
	});

	for (const id of shippedIds) {
		it(`keeps ${id} valid`, () => {
			const messages = readMessagesFile(id);
			const percent = Math.round(getCoverage(ENGLISH_MESSAGES, messages) * 100);
			console.log(`${id} coverage: ${percent}%`);

			assert.deepEqual(findMessageProblems(ENGLISH_MESSAGES, messages), []);
		});
	}
});
