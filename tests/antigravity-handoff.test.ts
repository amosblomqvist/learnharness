import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantMessage, ImageContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { renderAcpHistoryHandoff } from "../src/agent/antigravity/handoff.ts";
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
});
