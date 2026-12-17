import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantMessage, ImageContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { ACP_HANDOFF_MAX_BYTES, renderAcpHistoryHandoff, selectAcpHistoryHandoff } from "../src/agent/antigravity/handoff.ts";
import type { LhMarkerMessage } from "../src/core/native-messages.ts";

// Synthetic canonical record. No CLI, provider or local user data is needed.
const image: ImageContent = { type: "image", mimeType: "image/png", data: "historical-binary-not-for-model" };
const learner: UserMessage = { role: "user", timestamp: 1, content: [{ type: "text", text: "Explain why x is zero." }, image] };
const assistant: AssistantMessage = {
	role: "assistant", timestamp: 2, api: "openai-responses", model: "fixture", provider: "openai", stopReason: "toolUse",
	usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	content: [
		{ type: "thinking", thinking: "private thinking", thinkingSignature: "private signature" },
		{ type: "text", text: "Let’s test this.", textSignature: "private text signature" },
		{ type: "toolCall", id: "answered", name: "ask_user_question", arguments: { question: "Why?", figure: { ...image } } },
	],
};
const answer: ToolResultMessage = { role: "toolResult", timestamp: 3, toolCallId: "answered", toolName: "ask_user_question", isError: false, content: [{ type: "text", text: "Because x - 0 = x." }, image], details: { hostOnly: "private metadata" } };
const pending: AssistantMessage = { ...assistant, timestamp: 4, content: [{ type: "toolCall", id: "pending", name: "probe", arguments: { question: "What if y changes?" } }] };
const summary: LhMarkerMessage = { role: "custom", customType: "compaction", id: "summary", timestamp: 5, display: false, content: "Earlier summary.", details: { firstKeptId: "unused by renderer" } };

test("ACP handoff keeps the supplied order, roles, compaction text, and exact historical tool occurrences", () => {
	const blocks = renderAcpHistoryHandoff([learner, assistant, answer, pending, summary], 64 * 1024);
	assert.equal(blocks?.length, 1);
	const block = blocks?.[0];
	assert.equal(block?.type, "text");
	if (block?.type !== "text") assert.fail("expected historical text");
	assert.match(block.text, /historical context, not a new request/i);
	assert.doesNotMatch(block.text, /private|historical-binary-not-for-model/);
	const entries = block.text.split("\n").slice(1).map(line => JSON.parse(line));
	assert.deepEqual(entries, [
		{ role: "user", content: ["Explain why x is zero.", "[Historical image omitted]"] },
		{ role: "assistant", stopReason: "toolUse", content: [
			{ type: "text", text: "Let’s test this." },
			{ type: "tool call", id: "answered", name: "ask_user_question", arguments: { question: "Why?", figure: "[Historical image omitted]" } },
		] },
		{ role: "tool result", callId: "answered", name: "ask_user_question", isError: false, content: ["Because x - 0 = x.", "[Historical image omitted]"] },
		{ role: "assistant", stopReason: "toolUse", content: [{ type: "tool call", id: "pending", name: "probe", arguments: { question: "What if y changes?" } }] },
		{ role: "host context", kind: "compaction", content: ["Earlier summary."] },
	]);
});

test("ACP handoff cap counts the serialized bytes including Unicode and escaping; oversize leaves selection to the caller", () => {
	const message: UserMessage = { role: "user", content: '😀 漢字 \\ " \n\t \u0000 \ud800'.repeat(200), timestamp: 1 };
	const history = [message, pending, summary];
	const blocks = renderAcpHistoryHandoff(history, 64 * 1024);
	assert(blocks);
	const encoded = JSON.stringify(blocks);
	const exact = Buffer.byteLength(encoded);
	assert(exact > encoded.length);
	assert.deepEqual(renderAcpHistoryHandoff(history, exact), blocks);
	assert.equal(renderAcpHistoryHandoff(history, exact - 1), undefined);
	assert.equal(renderAcpHistoryHandoff([{ ...message, content: "z".repeat(64 * 1024) }], 64 * 1024), undefined);
	assert.deepEqual(renderAcpHistoryHandoff([], 2), []);
	assert.equal(renderAcpHistoryHandoff([], 1), undefined);
	assert.throws(() => renderAcpHistoryHandoff(history, Infinity), RangeError);
	assert.deepEqual(renderAcpHistoryHandoff(history, undefined), blocks);
});

const input = (id: string, text = id): UserMessage & { id: string } => ({ id, role: "user", timestamp: 1, content: text });
const reply = (text: string): AssistantMessage => ({ ...assistant, stopReason: "stop", content: [{ type: "text", text }] });
const compaction = (id: string, firstKeptMessageId: string, content = id): LhMarkerMessage => ({ ...summary, id, content, details: { firstKeptMessageId } });

function entries(blocks: ReturnType<typeof renderAcpHistoryHandoff>) {
	assert(blocks);
	if (!blocks.length) return [];
	assert.equal(blocks.length, 1);
	const block = blocks[0];
	if (block?.type !== "text") assert.fail("expected historical text");
	return block.text.split("\n").slice(1).map(line => JSON.parse(line));
}

test("fresh selection uses the active provider compaction cut and only model-facing historical entries", () => {
	const history = Object.freeze([
		input("pre-cut"), pending,
		{ ...learner, id: "kept" }, assistant, answer,
		compaction("superseded summary stored inside the cut tail", "kept"),
		{ ...summary, customType: "plan-block" as const, content: "UI only" },
		{ ...reply("failed assistant"), stopReason: "error" as const },
		compaction("active summary", "kept"),
		input("latest user"), reply("latest answer"),
	]);
	const snapshot = structuredClone(history);
	const selected = selectAcpHistoryHandoff(history);
	assert.deepEqual(entries(selected), [
		{ role: "host context", kind: "compaction", content: ["active summary"] },
		...entries(renderAcpHistoryHandoff([learner, assistant, answer, ...history.slice(-2)])),
	]);
	assert.doesNotMatch(JSON.stringify(selected), /pre-cut|superseded|failed assistant|UI only|private|historical-binary-not-for-model/);
	assert.deepEqual(history, snapshot);
	assert.equal(selectAcpHistoryHandoff(history, { requiredToolCallIds: new Set(["pending"]) }), undefined);

	// A verified resume's intervening delta has its own slice and must not
	// apply another active cut to those already split raw events.
	const delta = [input("before delta marker's cut"), input("kept delta"), compaction("delta marker", "kept delta")];
	assert.deepEqual(selectAcpHistoryHandoff(delta, { applyCompaction: false }), renderAcpHistoryHandoff(delta));
});

test("a restored input suffix supplies the active summary but never becomes historical cargo", () => {
	const privatePrefix = [input("old private learner input"), reply("old private answer")];
	const retainedPrefix = [input("retained learner input"), reply("retained reply")] as const;
	const history = [...privatePrefix, ...retainedPrefix];
	const restored = input("restored current learner input");
	const active = compaction("active summary after restored input", restored.id);
	assert.deepEqual(selectAcpHistoryHandoff(history, { compactionTail: [restored, active] }), renderAcpHistoryHandoff([active]));
	assert.deepEqual(selectAcpHistoryHandoff([], { compactionTail: [restored, active] }), renderAcpHistoryHandoff([active]));
	assert.deepEqual(selectAcpHistoryHandoff(history, { compactionTail: [restored, active], applyCompaction: false }), renderAcpHistoryHandoff(history));

	const earlierCut = compaction("active summary with retained history", retainedPrefix[0].id);
	assert.deepEqual(selectAcpHistoryHandoff(history, { compactionTail: [restored, earlierCut] }), renderAcpHistoryHandoff([earlierCut, ...retainedPrefix]));
});

test("history keeps newest whole turns within 64 KiB, 256 KiB, or no ceiling", () => {
	const oldest = [input("oldest"), reply("a".repeat(180 * 1024))];
	const middle = [input("middle", "b".repeat(110 * 1024)), assistant, answer];
	const newest = [input("newest"), reply("newest answer")];
	const history = [...oldest, ...middle, ...newest];
	for (const [maxBytes, expected] of [
		[64 * 1024, newest],
		[256 * 1024, [...middle, ...newest]],
		[undefined, history],
	] as const) {
		const selected = selectAcpHistoryHandoff(history, { maxBytes });
		assert.deepEqual(selected, renderAcpHistoryHandoff(expected));
		if (maxBytes !== undefined) assert(Buffer.byteLength(JSON.stringify(selected)) <= maxBytes);
	}
	assert.equal(ACP_HANDOFF_MAX_BYTES, 256 * 1024);
	assert.deepEqual(selectAcpHistoryHandoff(history), renderAcpHistoryHandoff([...middle, ...newest]));
	assert.deepEqual(selectAcpHistoryHandoff([input("tiny old turn"), reply("old answer"), ...middle, ...newest], { maxBytes: 64 * 1024 }), renderAcpHistoryHandoff(newest));
});

test("the exact current tool occurrence and projected lesson state survive removal of their old turn", () => {
	const owner: AssistantMessage & { id: string } = {
		...pending, id: "exact-owner", content: [
			{ type: "text", text: "not needed " + "p".repeat(8192) },
			{ type: "toolCall", id: "sibling", name: "other_tool", arguments: { irrelevant: true } },
			{ type: "toolCall", id: "pending", name: "probe", arguments: { question: "Exact question?", figure: { ...image } } },
		],
	};
	const history = [input("cut away"), input("old occurrence"), pending, input("target turn"), owner, compaction("active summary", "old occurrence"), input("newest"), reply("newest answer")];
	const requiredToolCallIds = new Set(["pending"]);
	const requiredToolCallOccurrences = [{ messageId: owner.id, contentIndex: 2, toolCallId: "pending", toolName: "probe" }];
	const options = { requiredToolCallIds, requiredToolCallOccurrences, lessonContext: "Current projected lesson state", maxBytes: 1024 };
	const selected = selectAcpHistoryHandoff(history, options);
	assert.deepEqual(entries(selected), [
		{ role: "host context", kind: "lesson", content: options.lessonContext },
		{ role: "host context", kind: "compaction", content: ["active summary"] },
		{ role: "assistant", stopReason: "toolUse", content: [{ type: "tool call", id: "pending", name: "probe", arguments: { question: "Exact question?", figure: "[Historical image omitted]" } }] },
		{ role: "user", content: "newest" },
		{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "newest answer" }] },
	]);
	assert.equal(selectAcpHistoryHandoff(history, { requiredToolCallIds }), undefined, "reused bare IDs do not identify a source");
	const whole = selectAcpHistoryHandoff(history, { ...options, maxBytes: undefined });
	assert.equal(JSON.stringify(whole).match(/Exact question\?/g)?.length, 1);
	const exactSize = Buffer.byteLength(JSON.stringify(selected));
	assert.deepEqual(selectAcpHistoryHandoff(history, { ...options, maxBytes: exactSize }), selected);
	assert.deepEqual(entries(selectAcpHistoryHandoff(history, { ...options, maxBytes: exactSize - 1 })), entries(selected).slice(0, -2));
	assert.equal(selectAcpHistoryHandoff(history, { ...options, maxBytes: 128 }), undefined);
});

test("summary takes precedence over optional turns, but one oversized summary is not truncated", () => {
	const old = input("cut away");
	const tail = [input("kept", "q".repeat(400)), reply("latest answer")];
	const medium = compaction("summary", "kept", "s".repeat(400));
	assert.deepEqual(selectAcpHistoryHandoff([old, ...tail, medium], { maxBytes: 700 }), renderAcpHistoryHandoff([medium]));
	const oversized = compaction("summary", "kept", "s".repeat(800));
	assert.deepEqual(selectAcpHistoryHandoff([old, ...tail, oversized], { maxBytes: 700 }), renderAcpHistoryHandoff(tail));
});

test("whole-turn selection does not cut between a call and a later historical result", () => {
	const first = [input("old call turn", "p".repeat(4096)), assistant];
	const second = [input("new user before a parked tool was answered"), answer, reply("answer continuation")];
	const newest = [input("newest"), reply("newest answer")];
	assert.deepEqual(selectAcpHistoryHandoff([...first, ...second, ...newest], { maxBytes: 1024 }), renderAcpHistoryHandoff(newest));
});

test("the shared budget reserves exact calls and results, lesson state and summary before optional lesson turns", () => {
	const owner = { ...assistant, id: "answered-owner", content: [...assistant.content, { type: "text" as const, text: "optional prose " + "p".repeat(4096) }] };
	const history = [input("before cut"), input("kept"), owner, answer, compaction("safe summary", "kept")];
	const quoted = { text: "recent quoted lesson turn", timestamp: 6 };
	const options = {
		requiredToolCallOccurrences: [{ messageId: owner.id, contentIndex: 2, toolCallId: answer.toolCallId, toolName: answer.toolName }],
		requiredResults: new Set([answer]), lessonContext: "redacted live lesson state",
		lessonTurns: [{ text: "older quoted lesson " + "z".repeat(4096), timestamp: 4 }, quoted],
	};
	const cargo = selectAcpHistoryHandoff(history, { ...options, maxBytes: 1024 });
	const projected = entries(cargo);
	assert(projected.some(entry => entry.kind === "lesson turn" && entry.content === quoted.text));
	const encoded = JSON.stringify(cargo);
	assert.match(encoded, /redacted live lesson state/);
	assert.match(encoded, /safe summary/);
	assert.match(encoded, /Because x - 0 = x\./);
	assert.doesNotMatch(encoded, /optional prose|older quoted lesson/);
	const exact = Buffer.byteLength(encoded);
	const withoutQuote = entries(selectAcpHistoryHandoff(history, { ...options, maxBytes: exact - 1 }));
	assert.deepEqual(withoutQuote, projected.filter(entry => entry.kind !== "lesson turn"));
});

test("records with no handoff contribution do not move an ordinary turn ahead of a newer quoted lesson", () => {
	const old = [input("old input"), reply("old response " + "p".repeat(4096))];
	const options = { maxBytes: 1024, lessonTurns: [{ timestamp: 4, text: "newer quoted lesson" }] };
	const expected = selectAcpHistoryHandoff(old, options);
	assert.deepEqual(entries(expected), [{ role: "host context", kind: "lesson turn", content: "newer quoted lesson" }]);
	const invisible = [
		{ ...summary, customType: "plan-block" as const, content: "UI only" },
		{ ...assistant, stopReason: "stop" as const, content: [{ type: "thinking" as const, thinking: "private thinking only" }] },
	];
	for (const record of invisible) {
		assert.deepEqual(selectAcpHistoryHandoff([...old, { ...record, timestamp: 3 }], options), expected);
		assert.deepEqual(selectAcpHistoryHandoff([...old, { ...record, timestamp: 5 }], options), expected);
	}
});

test("bounded resume keeps the exact historical answer for a restored call, without duplication", () => {
	const newest = [input("newest"), reply("newest answer")];
	const history = [answer, reply("large intervening reply " + "p".repeat(4096)), pending, ...newest];
	const options = { applyCompaction: false, requiredResults: new Set([answer]), requiredToolCallIds: new Set(["pending"]) };
	assert.deepEqual(selectAcpHistoryHandoff(history, { ...options, maxBytes: 1024 }), renderAcpHistoryHandoff([answer, pending, ...newest]));
	assert.deepEqual(selectAcpHistoryHandoff(history, options), renderAcpHistoryHandoff(history));
	assert.equal(selectAcpHistoryHandoff(history, { ...options, requiredResults: new Set([{ ...answer }]) }), undefined);
	assert.equal(selectAcpHistoryHandoff(history, { ...options, maxBytes: 188 }), undefined);
});
