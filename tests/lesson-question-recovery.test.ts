import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
	createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall,
	type FauxResponseStep, type TranscriptContext,
} from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { definition as codingQuestion } from "../plugins/coding-questions/src/contract.ts";
import type { AgentBuildOptions } from "../src/agent/teacher-agent.ts";
import type { ChatInput } from "../src/core/input-events.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

assert.equal(process.env.NODE_ENV, "test");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-lesson-recovery-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "offline-test-presence-only";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { needsContinuation, newUserMessage, pendingPluginQuestionOf, pendingQuestionOf, userFacingTextOf } = await import("../src/core/native-messages.ts");
const { preparePluginQuestionType } = await import("../src/core/plugin-questions.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");

const lesson = "Doubling an integer produces an even number.";
const cue = "Finish the already delivered teaching turn.";
const args = {
	type: "check", nodeId: "parity", question: "Which number is even?",
	options: [{ label: "4", value: "four" }, { label: "5", value: "five" }],
	correctAnswer: "four", explanation: "Four is twice two.",
};
const nextQuestion = () => fauxToolCall("quiz", {
	type: "check", nodeId: "parity", question: "What happens when you double seven?",
	options: [{ label: "14", value: "fourteen" }, { label: "15", value: "fifteen" }],
	correctAnswer: "fourteen", explanation: "Seven plus seven is fourteen.",
}, { id: "next-check" });
const answer: ChatInput = {
	type: "answer", toolCallId: "previous-check",
	answer: { kind: "quiz", questionText: args.question, dontKnow: true, answers: [], answeredAt: "2026-01-01T00:00:00Z" },
};

function fixture(previousType: "check" | "predict" | null) {
	const chat = chatStore.createChat("Offline lesson continuation");
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	chatStore.saveTree(chat.id, { nodes: [{ id: "parity", title: "Parity" }], edges: [], version: 1 });
	const history: LhMessage[] = [
		newUserMessage("Teach me parity."),
		{ ...fauxAssistantMessage(fauxToolCall("probe_done", {}, { id: "probe" }), { stopReason: "toolUse" }), id: "probe-call" },
		{ id: "probe-result", role: "toolResult", toolCallId: "probe", toolName: "probe_done", content: [], details: { ok: true }, isError: false, timestamp: 1 },
	];
	if (previousType) history.push({
		...fauxAssistantMessage(fauxToolCall("quiz", { ...args, type: previousType }, { id: "previous-check" }), { stopReason: "toolUse" }),
		id: "previous-question",
	});
	chatStore.saveMessages(chat.id, history);
	return { chatId: chat.id, history };
}

async function submit(
	chatId: string,
	input: ChatInput,
	responses: FauxResponseStep[],
	options: {
		onAgent?: (agent: ReturnType<typeof createTeacherAgent>) => void;
		pluginContributions?: AgentBuildOptions["pluginContributions"];
	} = {},
) {
	const faux = createFauxCore({});
	const requests: TranscriptContext["messages"][] = [];
	faux.setResponses(responses);
	const response = await handleChatRequest(new Request("http://offline.test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input }),
	}), opts => {
		const agent = createTeacherAgent({ chatId, chatStore, jobStore, spawn: () => {} }, {
			...opts,
			pluginContributions: options.pluginContributions ?? opts.pluginContributions,
			engine: { model: faux.getModel(), streamFn: (model, context, streamOptions) => {
				requests.push(structuredClone(context.messages));
				return faux.streamSimple(model, context, streamOptions);
			} },
		});
		options.onAgent?.(agent);
		return agent;
	});
	assert.equal(response.status, 200);
	const turn = runningTurn(chatId);
	const wire = turn ? await new Response(turn.subscribe()).text() : "";
	return { requests, wire, messages: chatStore.getChat(chatId)!.messages };
}

const questionResponse = () => fauxAssistantMessage(nextQuestion(), { stopReason: "toolUse" });
const hasCue = (messages: TranscriptContext["messages"]) => getCurrentSystemPrompt(messages).includes(cue);
const prose = (messages: LhMessage[]) => messages.flatMap(message => message.role === "assistant" ? userFacingTextOf(message.content) : []);

test("a plain teaching response to a check appends one native question in the same turn", async () => {
	const { chatId, history } = fixture("check");
	const { messages, requests, wire } = await submit(chatId, answer, [fauxAssistantMessage(lesson), questionResponse()]);

	assert.equal(requests.length, 2);
	assert.equal(hasCue(requests[0]!), false);
	assert.equal(hasCue(requests[1]!), true);
	assert.ok(getCurrentTools(requests[0]!).some(tool => tool.name === "plan_init"));
	const recoveryTools = getCurrentTools(requests[1]!).map(tool => tool.name);
	assert.ok(recoveryTools.includes("quiz"));
	assert.ok(recoveryTools.every(name => ["quiz", "explain", "ask_user_question"].includes(name)));
	assert.match(JSON.stringify(requests[1]), /Doubling an integer produces an even number/);
	assert.match(wire, /"toolCallId":"next-check"/);
	assert.ok(wire.endsWith("data: [DONE]\n\n"));
	assert.ok(!wire.includes(cue));
	assert.deepEqual(messages.slice(0, history.length), history);
	assert.deepEqual(prose(messages), [lesson]);
	assert.equal(pendingQuestionOf(messages)?.toolCallId, "next-check");
	assert.ok(!messages.some(message => message.role === "toolResult" && message.toolCallId === "next-check"));
	assert.ok(!JSON.stringify(messages).includes(cue));
});

test("teaching after a prediction can pose the registered coding question", async () => {
	const { chatId } = fixture("predict");
	const codingCall = fauxToolCall("coding_question", {
		type: "check", nodeId: "parity", question: "Write a JavaScript function that doubles an integer.",
		payload: {
			language: "javascript",
			tests: { program: "node", args: ["-"], code: "process.exit(0);" },
			modelSolution: "```js\nconst double = n => 2 * n;\n```",
		},
	}, { id: "coding-check" });
	const { requests, messages, wire } = await submit(chatId, answer, [
		fauxAssistantMessage(lesson), fauxAssistantMessage(codingCall, { stopReason: "toolUse" }),
	], {
		pluginContributions: () => ({
			instructions: [], tools: [],
			questionTypes: [{
				pluginId: "coding-questions", definition: preparePluginQuestionType(codingQuestion), variant: "teach",
				signal: new AbortController().signal, requireActive() {},
			}],
		}),
	});

	assert.equal(requests.length, 2);
	assert.equal(hasCue(requests[1]!), true);
	assert.ok(getCurrentTools(requests[1]!).some(tool => tool.name === "coding_question"));
	const pending = pendingPluginQuestionOf(messages);
	assert.equal(pending?.occurrence.toolCallId, "coding-check");
	assert.equal(pending?.input.question, codingCall.arguments.question);
	assert.deepEqual(prose(messages), [lesson]);
	assert.ok(!messages.some(message => message.role === "toolResult" && message.toolCallId === "coding-check"));
	assert.doesNotMatch(wire, /"type":"tool_execution_end","toolCallId":"coding-check"/);
});

for (const [label, previousType, input, response, pendingId] of [
	["ordinary learner text", null, { type: "text", text: "Explain parity." }, fauxAssistantMessage(lesson), undefined],
	["a question already posed", "check", answer, questionResponse(), "next-check"],
	["a failed provider response", "check", answer, fauxAssistantMessage(lesson, { stopReason: "error", errorMessage: "Offline fixture disconnected" }), undefined],
	["an aborted provider response", "check", answer, fauxAssistantMessage(lesson, { stopReason: "aborted" }), undefined],
] satisfies [string, "check" | "predict" | null, ChatInput, FauxResponseStep, string | undefined][]) {
	test(`${label} does not schedule question recovery`, async () => {
		const { chatId } = fixture(previousType);
		const { requests, messages } = await submit(chatId, input, [response]);
		assert.equal(requests.length, 1);
		assert.equal(hasCue(requests[0]!), false);
		assert.equal(pendingQuestionOf(messages)?.toolCallId, pendingId);
	});
}

for (const [label, response] of [
	["NO_FOLLOW_UP", fauxAssistantMessage("NO_FOLLOW_UP")],
	["a second explanation", fauxAssistantMessage([fauxText("Undeliverable second explanation."), nextQuestion()], { stopReason: "toolUse" })],
	["an unrelated call", fauxAssistantMessage(fauxToolCall("plan_init", {}, { id: "unrelated-call" }), { stopReason: "toolUse" })],
	["two question calls", fauxAssistantMessage([nextQuestion(), fauxToolCall("quiz", args, { id: "second-question" })], { stopReason: "toolUse" })],
] as const) {
	test(`recovery discards ${label} and settles the original explanation`, async () => {
		const { chatId } = fixture("check");
		const { requests, messages, wire } = await submit(chatId, answer, [fauxAssistantMessage(lesson), response]);
		assert.equal(requests.length, 2);
		assert.equal(hasCue(requests[1]!), true);
		assert.equal(pendingQuestionOf(messages), null);
		assert.deepEqual(prose(messages), [lesson]);
		assert.equal(messages.filter(message => message.role === "assistant").length, 3);
		assert.doesNotMatch(wire, /NO_FOLLOW_UP|Undeliverable second explanation|next-check|unrelated-call|second-question/);
	});
}

test("an invalid recovery question never causes a third model request", async () => {
	const { chatId } = fixture("check");
	const invalid = fauxToolCall("quiz", { ...args, correctAnswer: "absent" }, { id: "invalid-check" });
	const { requests, messages, wire } = await submit(chatId, answer, [
		fauxAssistantMessage(lesson), fauxAssistantMessage(invalid, { stopReason: "toolUse" }),
	]);
	assert.equal(requests.length, 2);
	assert.equal(pendingQuestionOf(messages), null);
	assert.deepEqual(prose(messages), [lesson]);
	assert.ok(!wire.includes("invalid-check"));
	assert.ok(!JSON.stringify(messages).includes("invalid-check"));
	assert.equal(needsContinuation(messages), false, "reopening the chat must not retry the optional request");
});

test("cancelling an in-flight recovery preserves the explanation and leaves no pending question", async () => {
	const { chatId } = fixture("check");
	let cancelled = false;
	const { requests, messages, wire } = await submit(chatId, answer, [
		fauxAssistantMessage(lesson),
		() => {
			const turn = runningTurn(chatId);
			assert.ok(turn);
			turn.abort();
			cancelled = true;
			return questionResponse();
		},
	]);
	assert.equal(cancelled, true);
	assert.equal(requests.length, 2);
	assert.equal(pendingQuestionOf(messages), null);
	assert.deepEqual(prose(messages), [lesson]);
	assert.ok(!wire.includes("next-check"));
	assert.equal(needsContinuation(messages), false);
});

test("a queued learner steer gets an ordinary response without question recovery", async () => {
	const { chatId } = fixture("check");
	const steer = "Please stop here.";
	const { requests, messages } = await submit(chatId, answer, [fauxAssistantMessage(lesson), fauxAssistantMessage("We'll stop here.")], { onAgent: agent => {
		agent.subscribe(event => {
			if (event.type === "message_end" && event.message.role === "assistant" && userFacingTextOf(event.message.content).includes(lesson)) {
				agent.steer(newUserMessage(steer));
			}
		});
	} });
	assert.equal(requests.length, 2);
	assert.ok(requests.every(messages => !hasCue(messages)));
	assert.match(JSON.stringify(requests[1]), /Please stop here/);
	assert.deepEqual(prose(messages), [lesson, "We'll stop here."]);
});
