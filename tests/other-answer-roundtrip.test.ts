import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

// Set the temporary data root before loading the real chat store.
const data = mkdtempSync(join(tmpdir(), "lh-other-answer-"));
process.env.LH_DATA_DIR = data;
after(() => rmSync(data, { force: true, recursive: true }));

const { chatStore } = await import("../src/store/chats.ts");
const { inputAppends, parseChatInput } = await import("../src/core/input-events.ts");
const { newUserMessage, toLlmMessages } = await import("../src/core/native-messages.ts");
const { buildAnswer, normalizeOptions } = await import("../src/core/question-core.ts");
const { projectView } = await import("../src/core/view.ts");

test("a multiline Other answer survives saving, reopening and projection for the tutor", () => {
	const { id } = chatStore.createChat("Other answer round trip");
	const toolCallId = "ask-other";
	const toolName = "ask_user_question";
	const input = { question: "Which example should we use?", options: [{ label: "Alpha" }, { label: "Beta" }] };
	const posed = fauxAssistantMessage([fauxToolCall(toolName, input, { id: toolCallId })], { stopReason: "toolUse" });
	chatStore.saveMessages(id, [newUserMessage("Let's pick an example."), { ...posed, id: "pose-other" }]);
	const pending = chatStore.getChat(id);
	assert.ok(pending);

	const other = "Let's start with a triangle.\n\nThen compare a square.";
	const answer = buildAnswer({ id: toolCallId, kind: "ask", question: input.question, mode: "single-select",
		options: normalizeOptions(input.options), createdAt: pending.createdAt }, { other }, toolName);
	const request: unknown = JSON.parse(JSON.stringify({ type: "answer", toolCallId, answer }));
	chatStore.saveMessages(id, [...pending.messages, ...inputAppends(pending, parseChatInput(request))]);

	const reopened = chatStore.getChat(id);
	assert.ok(reopened);
	const card = projectView(reopened.messages).flatMap(message => message.parts).find(part => part.toolCallId === toolCallId);
	assert.equal(card?.state, "output-available");
	assert.deepEqual(card?.output, JSON.parse(JSON.stringify(answer)), "the reopened transcript receives the full answer with blank lines");

	// No provider call: inspect the same model projection the tutor consumes.
	const result = toLlmMessages(reopened.messages).find(message => message.role === "toolResult" && message.toolCallId === toolCallId);
	assert.ok(result?.role === "toolResult");
	const block = result.content[0];
	assert.ok(block?.type === "text");
	assert.deepEqual(JSON.parse(block.text), { kind: "ask", other });
});
