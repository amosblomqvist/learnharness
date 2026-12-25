import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	ENGLISH_MESSAGES,
	createAppTranslator,
	filterKnownMessages,
	flattenMessageKeys,
	getCoverage,
	mergeMessages,
	readMessage,
	type PartialMessages,
} from "../src/core/i18n-messages.ts";

const fourKeys: PartialMessages = { a: "1", b: { c: "2", d: "3" }, e: "4" };

describe("flattenMessageKeys", () => {
	it("lists nested leaves as dotted paths", () => {
		const keys = flattenMessageKeys({ a: { b: "x", c: { d: "y" } } });

		assert.deepEqual(keys, ["a.b", "a.c.d"]);
	});
});

describe("getCoverage", () => {
	it("is 0 for English against itself: a string identical to English counts as untranslated", () => {
		assert.equal(getCoverage(ENGLISH_MESSAGES, ENGLISH_MESSAGES), 0);
	});

	it("counts only the strings that differ from English", () => {
		const candidate = { a: "x", b: { c: "y", d: "3" }, e: "4" };

		assert.equal(getCoverage(fourKeys, candidate), 0.5);
	});

	it("is 0 when the only present key is identical to English and the rest are missing", () => {
		assert.equal(getCoverage(fourKeys, { a: "1" }), 0);
	});

	it("is 0 for an empty candidate", () => {
		assert.equal(getCoverage(ENGLISH_MESSAGES, {}), 0);
	});

	it("counts translated keys over English keys", () => {
		const candidate = { a: "x", b: { c: "y" } };

		assert.equal(getCoverage(fourKeys, candidate), 0.5);
	});

	const untranslated: Array<[string, PartialMessages]> = [
		["an empty string", { a: "" }],
		["an object where a string is expected", { a: { nested: "x" } }],
		["a key English does not have", { unknown: "x" }],
	];

	for (const [name, candidate] of untranslated) {
		it(`gives 0 for ${name}`, () => {
			assert.equal(getCoverage({ a: "1" }, candidate), 0);
		});
	}
});

describe("mergeMessages", () => {
	it("returns a copy equal to English when there are no overrides", () => {
		const merged = mergeMessages(ENGLISH_MESSAGES, null);

		assert.deepEqual(merged, ENGLISH_MESSAGES);
		assert.notEqual(merged, ENGLISH_MESSAGES);
	});

	it("does not mutate English", () => {
		const before = structuredClone(ENGLISH_MESSAGES);

		mergeMessages(ENGLISH_MESSAGES, { updateBanner: { restart: "Neustart" } });

		assert.deepEqual(ENGLISH_MESSAGES, before);
	});

	it("applies translated strings and keeps English for the rest", () => {
		const merged = mergeMessages(ENGLISH_MESSAGES, { updateBanner: { restart: "Neustart" } });

		assert.equal(merged.updateBanner.restart, "Neustart");
		assert.equal(merged.updateBanner.dismiss, ENGLISH_MESSAGES.updateBanner.dismiss);
	});

	const ignored: Array<[string, PartialMessages]> = [
		["an empty string", { updateBanner: { restart: "" } }],
		["an object where a string is expected", { updateBanner: { restart: { x: "y" } } }],
		["an unknown key", { unknown: "x" }],
	];

	for (const [name, overrides] of ignored) {
		it(`keeps English for ${name}`, () => {
			const merged = mergeMessages(ENGLISH_MESSAGES, overrides);

			assert.deepEqual(merged, ENGLISH_MESSAGES);
		});
	}
});

describe("createAppTranslator", () => {
	const translate = createAppTranslator({ languageId: "en", messages: ENGLISH_MESSAGES });

	it("translates a plain key", () => {
		assert.equal(translate("updateBanner.restart"), "Restart");
	});

	it("fills ICU arguments", () => {
		const text = translate("updateBanner.readyVersion", { version: "1.2.3" });

		assert.equal(text, "LearnHarness 1.2.3 is ready");
	});

	it("renders plurals", () => {
		const messages = {
			...ENGLISH_MESSAGES,
			updateBanner: {
				...ENGLISH_MESSAGES.updateBanner,
				restart: "{count, plural, one {# item} other {# items}}",
			},
		};
		const translatePlural = createAppTranslator({ languageId: "en", messages });

		assert.equal(translatePlural("updateBanner.restart", { count: 1 }), "1 item");
		assert.equal(translatePlural("updateBanner.restart", { count: 2 }), "2 items");
	});
});

describe("a language file with values that are not text", () => {
	const english: PartialMessages = {
		banner: { ready: "Ready", restart: "Restart" },
		title: "Title",
	};
	const hostile = JSON.parse(
		'{"banner": null, "title": 42, "__proto__": {"polluted": "yes"}, "extra": "x"}',
	) as PartialMessages;

	it("reads a path through a null subtree as absent", () => {
		assert.equal(readMessage(hostile, "banner.ready"), null);
	});

	it("reads a number where text belongs as absent", () => {
		assert.equal(readMessage(hostile, "title"), null);
	});

	it("counts nothing as translated", () => {
		assert.equal(getCoverage(english, hostile), 0);
	});

	it("merges to English unchanged", () => {
		assert.deepEqual(mergeMessages(ENGLISH_MESSAGES, hostile), ENGLISH_MESSAGES);
	});

	it("lists a value that is not text as a leaf key", () => {
		const messages = JSON.parse('{"a": {"b": "1"}, "c": 42, "d": null}') as PartialMessages;

		assert.deepEqual(flattenMessageKeys(messages), ["a.b", "c", "d"]);
	});
});

describe("filterKnownMessages", () => {
	const english: PartialMessages = {
		banner: { ready: "Ready", restart: "Restart" },
		title: "Title",
	};

	it("keeps only translated text at keys English has", () => {
		const candidate: unknown = JSON.parse(
			'{"banner": {"ready": "Listo", "restart": 42, "extra": "x"}, "title": "", "other": "y"}',
		);

		assert.deepEqual(filterKnownMessages(english, candidate), { banner: { ready: "Listo" } });
	});

	it("drops a prototype key", () => {
		const candidate: unknown = JSON.parse(
			'{"__proto__": {"polluted": "yes"}, "title": "Titulo"}',
		);

		const filtered = filterKnownMessages(english, candidate);

		assert.deepEqual(Object.keys(filtered), ["title"]);
		assert.equal(Object.getPrototypeOf(filtered), Object.prototype);
	});

	for (const [name, candidate] of [
		["null", null],
		["an array", []],
		["text", "x"],
	] as const) {
		it(`returns an empty tree for ${name}`, () => {
			assert.deepEqual(filterKnownMessages(english, candidate), {});
		});
	}
});

// Compile-time only: never called, so the missing key does not log at runtime.
export function rejectUnknownKeys(): void {
	const translate = createAppTranslator({ languageId: "en", messages: ENGLISH_MESSAGES });

	// @ts-expect-error the key does not exist in English
	translate("nope.missing");
}
