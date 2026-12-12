/**
 * A tool call written as reply text (`[tool call quiz] {...}`), copied from
 * the Claude Code replay format, must never reach the learner as raw JSON.
 * With no real tool call, the turn surfaces as a retryable error.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type AssistantMessage } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

assert.equal(process.env.NODE_ENV, "test", "Run with NODE_ENV=test; these tests must not invoke real providers.");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-text-tool-call-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "test-key-presence-gate";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { endsInFailedTurn } = await import("../src/core/input-events.ts");
const { TEXT_TOOL_CALL_ERROR, hasTextToolCall, normalizeTextToolCallResponse } = await import("../src/agent/text-tool-call-guard.ts");

after(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

const PROSE = "Multiply by $y$ to finish.";
const WRITTEN_CALL = '[tool call quiz] {"type":"check","question":"What is $\\\\dfrac{dy}{dx}$?","correctAnswer":"a"}';

function message(content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
	return { ...fauxAssistantMessage([]), content, stopReason };
}

describe("normalizeTextToolCallResponse", () => {
	it("strips a written-out tool call and makes a call-less response a retryable error", () => {
		const out = normalizeTextToolCallResponse(message([{ type: "text", text: `${PROSE}\n\n${WRITTEN_CALL}` }]));
		assert.equal(out.stopReason, "error");
		assert.equal(out.errorMessage, TEXT_TOOL_CALL_ERROR);
		assert.deepEqual(out.content, [{ type: "text", text: PROSE }]);
	});

	it("drops a text block that held only the written-out call", () => {
		const out = normalizeTextToolCallResponse(message([{ type: "text", text: WRITTEN_CALL }]));
		assert.deepEqual(out.content, []);
		assert.equal(out.stopReason, "error");
	});

	it("keeps a response that also made a real tool call, minus the written-out copy", () => {
		const call = fauxToolCall("quiz", { question: "2+2?" });
		const out = normalizeTextToolCallResponse(message([{ type: "text", text: `${PROSE}\n${WRITTEN_CALL}` }, call], "toolUse"));
		assert.equal(out.stopReason, "toolUse");
		assert.deepEqual(out.content, [{ type: "text", text: PROSE }, call]);
	});

	it("leaves ordinary prose, mid-line mentions, errors and aborts untouched", () => {
		const prose = message([{ type: "text", text: "The log shows [tool call quiz] lines, which are history." }]);
		assert.equal(hasTextToolCall(prose), false);
		assert.equal(normalizeTextToolCallResponse(prose), prose);
		for (const stopReason of ["error", "aborted"] as const) {
			const failed = message([{ type: "text", text: WRITTEN_CALL }], stopReason);
			assert.equal(normalizeTextToolCallResponse(failed), failed);
		}
	});
});

describe("teacher turn that writes its question as text", () => {
	it("surfaces a retryable error without raw JSON, and Retry recovers", async () => {
		const faux = createFauxCore({});
		faux.setResponses([
			() => fauxAssistantMessage([fauxText(`${PROSE}\n\n${WRITTEN_CALL}`)]),
			() => fauxAssistantMessage([fauxText("Here is the question again.")]),
		]);
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const chat = chatStore.createChat("Test: written-out tool call");
		chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });

		const turn = async (input: unknown) => {
			const ack = await handleChatRequest(
				new Request("http://test/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: chat.id, input }) }),
				(opts) => createTeacherAgent(undefined, { ...opts, engine }),
			);
			assert.equal(ack.status, 200);
			const handle = runningTurn(chat.id);
			if (handle) await new Response(handle.subscribe()).text();
		};

		await turn({ type: "text", text: "quiz me" });
		const afterFirst = chatStore.getChat(chat.id)!.messages;
		const failed = afterFirst.at(-1);
		assert.equal(failed?.role, "assistant");
		assert.equal(failed.stopReason, "error");
		assert.equal(failed.errorMessage, TEXT_TOOL_CALL_ERROR);
		assert.doesNotMatch(JSON.stringify(failed.content), /\[tool call/);
		assert.match(JSON.stringify(failed.content), /Multiply by/);
		assert.equal(endsInFailedTurn(afterFirst), true);

		await turn({ type: "retry" });
		const afterRetry = chatStore.getChat(chat.id)!.messages;
		assert.equal(endsInFailedTurn(afterRetry), false);
		assert.match(JSON.stringify(afterRetry.at(-1)), /Here is the question again/);
	});
});
