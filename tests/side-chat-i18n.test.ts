/** Side-chat server error i18n drift guards (i18n wave, side-chat increment).
 *  THE guarantees:
 *   1. the EN catalog values of sideChat.* stay byte-identical to the original
 *      hardcoded strings — the catalog is a verbatim mirror, not a rephrase,
 *      so the English UI renders exactly the strings it rendered before the
 *      i18n wave;
 *   2. the sideChat block keeps strict key parity between en.json and ru.json
 *      (a new key without a RU counterpart fails here);
 *   3. serverTranslate with the EN locale returns the EN catalog values, and
 *      the reused serverErrors.* keys still resolve (no accidental removal).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const en = JSON.parse(fs.readFileSync(path.resolve("messages/en.json"), "utf8"));
const ru = JSON.parse(fs.readFileSync(path.resolve("messages/ru.json"), "utf8"));

test("the sideChat block exists in both catalogs with strict key parity", () => {
	assert.ok(en.sideChat, "en.json must have a sideChat block");
	assert.ok(ru.sideChat, "ru.json must have a sideChat block");
	const enKeys = Object.keys(en.sideChat).sort();
	const ruKeys = Object.keys(ru.sideChat).sort();
	assert.deepEqual(ruKeys, enKeys, "sideChat key parity between en.json and ru.json");
});

test("the EN sideChat values are byte-identical to the original hardcoded strings", () => {
	// These are the EXACT strings that were hardcoded in src/server/side-chat.ts
	// and app/api/chats/[id]/side-chats/[threadId]/route.ts before the i18n wave.
	const expected: Record<string, string> = {
		unknownSideConversation: "Unknown side conversation",
		sessionGone: "The session is gone.",
		sourceNotTeachingSegment: "The source is not a teaching segment in this session",
		teachingSegmentOrThreadIdRequired: "A teaching segment or threadId is required",
		quoteSourcesMismatch: "Quote sources do not match the passages",
		quotedSourceNotInSegment: "The quoted source is not in this teaching segment",
		stillBeingAnswered: "This side conversation is still being answered",
		couldNotSavePreviousFailure: "Could not save the previous side answer's failure. Try again when storage is available.",
		nothingToRetry: "Nothing to retry",
		noSideQuestionToAnswer: "No side question to answer",
		contextWindowExceeded: "This side conversation and lesson exceed the selected model's context window. Select a model with a larger context window.",
		nativeSelectionChanged: "Native side model selection changed before dispatch",
		modelCallFailed: "The model call failed.",
		answerCouldNotBeSaved: "The side answer could not be saved.",
		conversationChangedOrRemoved: "The side conversation changed or was removed.",
		unknownSideThread: "Unknown side thread",
	};
	for (const [key, value] of Object.entries(expected)) {
		assert.equal(en.sideChat[key], value, `sideChat.${key} EN value must be byte-identical`);
	}
});

test("the reused serverErrors keys still resolve", () => {
	// side-chat.ts reuses these existing keys; they must not have been removed.
	assert.equal(en.serverErrors.unknownChat, "Unknown chat");
	assert.equal(en.serverErrors.modelUnavailable, "The selected model is unavailable.");
	assert.equal(ru.serverErrors.unknownChat, "Неизвестный чат");
	assert.equal(ru.serverErrors.modelUnavailable, "Выбранная модель недоступна.");
});

test("serverTranslate with EN locale returns the EN catalog values", async () => {
	// Dynamic import to avoid top-level side effects.
	const { serverTranslate } = await import("../src/server/i18n.ts");
	// With locale "en", serverTranslate should return the EN catalog value.
	assert.equal(serverTranslate("en", "sideChat.sessionGone"), "The session is gone.");
	assert.equal(serverTranslate("en", "sideChat.unknownSideConversation"), "Unknown side conversation");
	assert.equal(serverTranslate("en", "serverErrors.unknownChat"), "Unknown chat");
});

test("serverTranslate with RU locale returns the RU catalog values", async () => {
	const { serverTranslate } = await import("../src/server/i18n.ts");
	// With locale "ru", serverTranslate should return the RU catalog value.
	assert.equal(serverTranslate("ru", "sideChat.sessionGone"), "Сессия больше не существует.");
	assert.equal(serverTranslate("ru", "sideChat.unknownSideConversation"), "Неизвестный боковой разговор");
	assert.equal(serverTranslate("ru", "serverErrors.unknownChat"), "Неизвестный чат");
});