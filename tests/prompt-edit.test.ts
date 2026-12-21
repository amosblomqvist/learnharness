import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, type ImageContent, type UserMessage } from "@earendil-works/pi-ai";
import type { LhMessage } from "../src/core/native-messages.ts";
import { ChatInputError, inputAppends, parseChatInput } from "../src/core/input-events.ts";
import {
	PROMPT_EDIT_MAX_CHARS,
	PromptEditError,
	editablePromptText,
	promptEditFingerprint,
	promptEditFingerprints,
	replacePromptText,
	truncateAfterPrompt,
} from "../src/core/prompt-edit.ts";
import { projectView } from "../src/core/view.ts";

const image: ImageContent = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" };

function user(content: UserMessage["content"], id = "u1"): LhMessage {
	return { id, role: "user", content, timestamp: 1_700_000_000_000 };
}

function assistant(id = "a1"): LhMessage {
	return { ...fauxAssistantMessage("reply"), id } as LhMessage;
}

function toolResult(id = "t1"): LhMessage {
	return { id, role: "toolResult", toolCallId: "call", toolName: "quiz", content: [{ type: "text", text: "result" }], isError: false, timestamp: 2 } as LhMessage;
}

function marker(id = "m1"): LhMessage {
	return { id, role: "custom", customType: "practice-next", content: "", display: false, details: {}, timestamp: 3 } as LhMessage;
}

test("string content: extract and replace preserve identity and every other field", () => {
	const original = user("first draft");
	assert.equal(editablePromptText(original), "first draft");
	const edited = replacePromptText(original, "corrected prompt");
	assert.equal(edited.content, "corrected prompt");
	assert.equal(edited.id, original.id);
	assert.equal(edited.role, "user");
	assert.equal(edited.timestamp, original.timestamp);
	assert.notEqual(edited, original);
	assert.equal(original.content, "first draft", "input is not mutated");
});

test("array content: text blocks concatenate; replacement keeps images and one text block at the first text position", () => {
	const secondImage: ImageContent = { ...image, data: "AAAA" };
	const original = user([
		{ type: "text", text: "describe" },
		image,
		{ type: "text", text: "this" },
		secondImage,
	]);
	assert.equal(editablePromptText(original), "describe\nthis");
	const edited = replacePromptText(original, "explain the diagram");
	assert.deepEqual(edited.content, [
		{ type: "text", text: "explain the diagram" },
		image,
		secondImage,
	]);
	assert.deepEqual(original.content, [
		{ type: "text", text: "describe" },
		image,
		{ type: "text", text: "this" },
		secondImage,
	], "input content array is not mutated");
});

test("array content: the text keeps its position relative to leading images", () => {
	const edited = replacePromptText(user([image, { type: "text", text: "old" }]), "new");
	assert.deepEqual(edited.content, [image, { type: "text", text: "new" }]);
});

test("image-only prompt: text is empty; empty replacement needs allowEmpty and inserts first", () => {
	const original = user([image]);
	assert.equal(editablePromptText(original), "");
	assert.throws(() => replacePromptText(original, ""), PromptEditError);
	assert.throws(() => replacePromptText(original, "   "), PromptEditError);
	const edited = replacePromptText(original, "what is this?", { allowEmpty: false });
	assert.deepEqual(edited.content, [{ type: "text", text: "what is this?" }, image]);
	const stripped = replacePromptText(user([{ type: "text", text: "keep the picture" }, image]), "", { allowEmpty: true });
	assert.deepEqual(stripped.content, [{ type: "text", text: "" }, image]);
});

test("markers, assistant and tool results are never editable prompts", () => {
	for (const message of [marker(), assistant(), toolResult()]) {
		assert.equal(editablePromptText(message), null);
		assert.throws(() => replacePromptText(message, "text"), PromptEditError);
		assert.throws(() => truncateAfterPrompt([message], message.id), PromptEditError);
		assert.equal(promptEditFingerprint([message], message.id), null);
	}
});

test("truncation keeps the target prompt inclusive and reports the removed tail", () => {
	const record = [user("one", "u1"), assistant("a1"), user("two", "u2"), assistant("a2"), user("three", "u3")];
	const result = truncateAfterPrompt(record, "u2");
	assert.deepEqual(result.messages.map((message) => message.id), ["u1", "a1", "u2"]);
	assert.equal(result.removedCount, 2);
	assert.equal(result.targetIndex, 2);
	assert.equal(record.length, 5, "input record is not mutated");
	// Target is the last message: nothing to discard.
	assert.deepEqual(truncateAfterPrompt(record, "u3"), { messages: record, removedCount: 0, targetIndex: 4 });
});

test("truncation rejects unknown ids and non-user targets", () => {
	assert.throws(() => truncateAfterPrompt([user("one", "u1")], "missing"), /no longer in this session/);
	assert.throws(() => truncateAfterPrompt([user("one", "u1"), assistant("a1")], "a1"), /ordinary learner prompt/);
});

test("replacement validates emptiness and length", () => {
	const original = user("prompt");
	assert.throws(() => replacePromptText(original, ""), PromptEditError);
	assert.throws(() => replacePromptText(original, " \n\t "), PromptEditError);
	assert.equal(replacePromptText(original, "", { allowEmpty: true }).content, "");
	assert.throws(() => replacePromptText(original, "x".repeat(PROMPT_EDIT_MAX_CHARS + 1)), /longer than/);
	assert.equal(replacePromptText(original, "x".repeat(PROMPT_EDIT_MAX_CHARS)).content.length, PROMPT_EDIT_MAX_CHARS);
	assert.equal(replacePromptText(original, "12345", { maxChars: 5 }).content, "12345");
	assert.throws(() => replacePromptText(original, "123456", { maxChars: 5 }), /longer than 5/);
});

test("fingerprint is stable for an unchanged record and moves with the tail", () => {
	const record = [user("one", "u1"), assistant("a1"), user("two", "u2"), assistant("a2")];
	const before = promptEditFingerprint(record, "u2")!;
	assert.equal(before.expectedText, "two");
	assert.equal(before.tailLength, 1);
	assert.equal(before.lastMessageId, "a2");
	assert.match(before.tailHash, /^[0-9a-f]{8}$/, "tailHash is 8 lowercase hex digits");
	assert.deepEqual(promptEditFingerprint(record, "u2"), before, "same record, same fingerprint");

	const appended = promptEditFingerprint([...record, user("three", "u3")], "u2")!;
	assert.equal(appended.expectedText, "two");
	assert.equal(appended.tailLength, 2);
	assert.equal(appended.lastMessageId, "u3");

	const truncated = promptEditFingerprint(record.slice(0, 3), "u2")!;
	assert.equal(truncated.expectedText, "two");
	assert.equal(truncated.tailLength, 0);
	assert.equal(truncated.lastMessageId, "u2");

	const edited = [...record.slice(0, 2), replacePromptText(record[2]!, "two, corrected"), record[3]!];
	assert.equal(promptEditFingerprint(edited, "u2")?.expectedText, "two, corrected");
});

test("tailHash catches an in-place tail edit that length and last id cannot", () => {
	const record = [user("one", "u1"), assistant("a1"), user("two", "u2"), assistant("a2")];
	const before = promptEditFingerprint(record, "u2")!;
	// Same target text, same tail length, same final id: only the inner tail
	// content (a2, the one message after u2) differs — the exact case the
	// pre-hash fingerprint missed.
	const rewritten = [record[0]!, record[1]!, record[2]!, { ...record[3]!, content: [{ type: "text", text: "different reply" }] } as LhMessage];
	const after = promptEditFingerprint(rewritten, "u2")!;
	assert.equal(after.expectedText, before.expectedText);
	assert.equal(after.tailLength, before.tailLength);
	assert.equal(after.lastMessageId, before.lastMessageId);
	assert.notEqual(after.tailHash, before.tailHash);
});

test("tailHash is deterministic, including for the empty tail", () => {
	// An empty tail hashes the documented exact input: JSON.stringify([]).
	const empty = promptEditFingerprint([user("only", "u1")], "u1")!;
	assert.equal(empty.tailHash, promptEditFingerprint([user("other", "u9")], "u9")!.tailHash);
	assert.equal(empty.tailHash, promptEditFingerprint([marker("m1"), user("x", "u2")], "u2")!.tailHash, "only the tail after the target is hashed");
});

test("promptEditFingerprints matches promptEditFingerprint for every editable message", () => {
	const record: LhMessage[] = [
		user("first", "u1"),
		assistant("a1"),
		user([{ type: "text", text: "look" }, image], "u2"),
		toolResult("t1"),
		marker("m1"),
		user([image], "u3"),
		assistant("a2"),
		user("last", "u4"),
	];
	const fingerprints = promptEditFingerprints(record);
	assert.deepEqual([...fingerprints.keys()].sort(), ["u1", "u2", "u3", "u4"], "exactly the editable ids");
	for (const message of record) {
		const single = promptEditFingerprint(record, message.id);
		if (single) assert.deepEqual(fingerprints.get(message.id), single, message.id);
		else assert.equal(fingerprints.has(message.id), false, `${message.id} is not editable`);
	}
});

test("promptEditFingerprints rehashes a mutated tail and keeps matching the single-message function", () => {
	const record = [user("one", "u1"), assistant("a1"), user("two", "u2"), user("three", "u3")];
	const before = promptEditFingerprints(record);
	const mutated = [...record.slice(0, 3), replacePromptText(record[3]!, "three, corrected")];
	const after = promptEditFingerprints(mutated);
	for (const id of ["u1", "u2", "u3"]) assert.deepEqual(after.get(id), promptEditFingerprint(mutated, id), id);
	assert.notEqual(after.get("u1")!.tailHash, before.get("u1")!.tailHash, "a tail edit moves every earlier prompt's hash");
	assert.notEqual(after.get("u2")!.tailHash, before.get("u2")!.tailHash);
	assert.equal(after.get("u3")!.expectedText, "three, corrected", "the edited prompt's own text moves");
	assert.equal(after.get("u3")!.tailHash, before.get("u3")!.tailHash, "its empty tail is unchanged");
});

test("promptEditFingerprints handles empty and single-message records", () => {
	assert.deepEqual(promptEditFingerprints([]), new Map());
	const only = user("only", "u1");
	assert.deepEqual(promptEditFingerprints([only]).get("u1"), promptEditFingerprint([only], "u1"));
	assert.equal(promptEditFingerprints([assistant("a1")]).size, 0, "no editable prompt, no entry");
});

test("promptEditFingerprints stays exact on a 400-message record", () => {
	const record: LhMessage[] = Array.from({ length: 400 }, (_, i) => {
		switch (i % 4) {
			case 0: return user(`prompt ${i}`, `u${i}`);
			case 1: return assistant(`a${i}`);
			case 2: return toolResult(`t${i}`);
			default: return marker(`m${i}`);
		}
	});
	const fingerprints = promptEditFingerprints(record);
	assert.equal(fingerprints.size, 100);
	for (const message of record) {
		const single = promptEditFingerprint(record, message.id);
		if (single) assert.deepEqual(fingerprints.get(message.id), single, message.id);
		else assert.equal(fingerprints.has(message.id), false, message.id);
	}
});

test("edit-prompt parses its target, text and fingerprint and is never an append", () => {
	const fingerprint = { expectedText: "one", tailLength: 0, lastMessageId: "u1", tailHash: "0f9e3a2b" };
	const raw = { type: "edit-prompt", messageId: "u1", text: "one, corrected", fingerprint };
	const input = parseChatInput(raw);
	assert.deepEqual(input, raw);
	assert.deepEqual(inputAppends({ messages: [user("one", "u1")] }, input), []);
});

test("edit-prompt validation rejects malformed targets, text and fingerprints", () => {
	const fingerprint = { expectedText: "one", tailLength: 0, lastMessageId: "u1", tailHash: "0f9e3a2b" };
	const valid = { type: "edit-prompt", messageId: "u1", text: "new", fingerprint };
	for (const patch of [
		{ messageId: "" }, { messageId: undefined }, { messageId: 7 },
		{ text: undefined }, { text: 7 }, { text: "x".repeat(PROMPT_EDIT_MAX_CHARS + 1) },
		{ fingerprint: undefined }, { fingerprint: null }, { fingerprint: [] }, { fingerprint: "f" },
		{ fingerprint: { ...fingerprint, expectedText: 1 } },
		{ fingerprint: { ...fingerprint, tailLength: -1 } },
		{ fingerprint: { ...fingerprint, tailLength: 1.5 } },
		{ fingerprint: { ...fingerprint, tailLength: "1" } },
		{ fingerprint: { ...fingerprint, lastMessageId: undefined } },
		{ fingerprint: { ...fingerprint, tailHash: undefined } },
	]) assert.throws(() => parseChatInput({ ...valid, ...patch }), ChatInputError, JSON.stringify(patch));
	assert.equal(parseChatInput({ ...valid, text: "x".repeat(PROMPT_EDIT_MAX_CHARS) }).type, "edit-prompt");
});

test("projectView attaches the edit fingerprint only to ordinary user messages", () => {
	const record = [user("hello", "u1"), assistant("a1"), marker("m1")];
	const view = projectView(record);
	assert.deepEqual(view.find((message) => message.id === "u1")!.promptEditFingerprint, promptEditFingerprint(record, "u1"));
	assert.equal(view.find((message) => message.id === "a1")!.promptEditFingerprint, undefined, "assistant groups carry no edit token");
	assert.equal(view.find((message) => message.id === "m1")!.promptEditFingerprint, undefined, "marker projections carry no edit token");
});

test("fingerprint is null for unknown ids and non-user messages", () => {
	assert.equal(promptEditFingerprint([user("one", "u1")], "missing"), null);
	assert.equal(promptEditFingerprint([assistant("a1")], "a1"), null);
});
