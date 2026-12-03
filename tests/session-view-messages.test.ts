import assert from "node:assert/strict";
import { test } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";
import { packSessionMessages, unpackSessionMessages } from "../src/core/session-view-messages.ts";

test("session transport shares matching images, keeps unmatched blocks, and leaves provider replay intact", () => {
	const answer = { type: "image" as const, mimeType: "image/png", data: "first-image-bytes" };
	const drawing = { ...answer, data: "second-image-bytes" };
	const unmatched = { ...answer, data: "other-image-bytes" };
	const result = {
		role: "toolResult" as const, id: "result", toolCallId: "call", toolName: "question", isError: false, timestamp: 1,
		content: [drawing, { type: "text" as const, text: "answer" }, answer, unmatched],
		details: { images: { answer: [answer], thinking: [drawing] } },
	};
	const assistant = { id: "message", role: "assistant", content: [{ type: "thinking", thinking: "visible", thinkingSignature: "provider-replay-only" }] } as Extract<LhMessage, {role: "assistant"}>;
	const persisted = [assistant, result];
	const encoded = JSON.stringify(packSessionMessages(persisted));
	for (const block of [answer, drawing, unmatched]) assert.equal(encoded.split(block.data).length, 2);
	assert.ok(!encoded.includes("provider-replay-only"));
	assert.deepEqual(unpackSessionMessages(JSON.parse(encoded)), [
		{ ...assistant, content: [{ type: "thinking", thinking: "visible" }] }, result,
	]);
	assert.ok(JSON.stringify(persisted).includes("provider-replay-only"));
	assert.deepEqual(unpackSessionMessages([result]), [result]);
});
