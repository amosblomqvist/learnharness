import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
	createFauxCore, fauxAssistantMessage as reply, fauxText, fauxToolCall,
	type FauxContentBlock, type FauxResponseStep, type TranscriptContext,
} from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import type { ChatInput } from "../src/core/input-events.ts";

assert.equal(process.env.NODE_ENV, "test");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-follow-up-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "offline-test-only";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const fetch0 = globalThis.fetch;
globalThis.fetch = async () => { throw Error("offline test"); };
after(() => {
	globalThis.fetch = fetch0;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { needsContinuation, newUserMessage, pendingQuestionOf, userFacingTextOf } = await import("../src/core/native-messages.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { POST: steer } = await import("../app/api/chats/[id]/steer/route.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");

const previous = {
	type: "check", nodeId: "parity", question: "Which number is even?",
	options: [{ label: "4", value: "four" }, { label: "5", value: "five" }],
	correctAnswer: "four", explanation: "Four is twice two.",
};
const input: ChatInput = {
	type: "answer", toolCallId: "previous",
	answer: { kind: "quiz", questionText: previous.question, dontKnow: true, answers: [], answeredAt: "2026-01-01T00:00:00Z" },
};
const feedback = "Doubling an integer produces an even number.";
const tools = (...blocks: FauxContentBlock[]) => reply(blocks, { stopReason: "toolUse" });
const question = (override = {}) => fauxToolCall("quiz", {
	type: "predict", nodeId: "parity", question: "What happens when you double seven?",
	options: [{ label: "14", value: "fourteen" }, { label: "15", value: "fifteen" }],
	correctAnswer: "fourteen", explanation: "Seven plus seven is fourteen.", ...override,
}, { id: "next-check" });

function fixture(type = "check", mode: "quiz" | "explain" = "quiz") {
	const { id } = chatStore.createChat("Offline lesson");
	chatStore.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	chatStore.saveTree(id, { nodes: [{ id: "parity", title: "Parity" }], edges: [], version: 1 });
	chatStore.saveMessages(id, [
		newUserMessage("Teach me parity."),
		{ ...tools(fauxToolCall("probe_done", {}, { id: "probe" })), id: "probe-call" },
		{ id: "probe-result", role: "toolResult", toolCallId: "probe", toolName: "probe_done", content: [], details: { ok: true }, isError: false, timestamp: 1 },
		{ ...tools(fauxToolCall(mode, mode === "quiz" ? { ...previous, type } : { type, nodeId: previous.nodeId, question: previous.question, correctAnswer: previous.explanation }, { id: "previous" })), id: "previous-question" },
	]);
	return id;
}

function post(body: unknown) {
	return new Request("http://offline.test/api/chat", {
		method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
	});
}

const names = (messages: TranscriptContext["messages"]) => getCurrentTools(messages).map(t => t.name);

async function submit(chatId: string, steps: FauxResponseStep[], provider = "openrouter", deadlineMs?: number, event: ChatInput = input) {
	const faux = createFauxCore({ provider });
	const requests: TranscriptContext["messages"][] = [];
	faux.setResponses(steps);
	const response = await handleChatRequest(post({ chatId, input: event }), opts =>
		createTeacherAgent({ chatId, chatStore, jobStore, spawn: () => {} }, {
			...opts,
			lessonAnswer: opts.lessonAnswer && { ...opts.lessonAnswer, deadlineMs },
			engine: { model: faux.getModel(), streamFn: (model, context, options) => {
				requests.push(structuredClone(context.messages));
				return faux.streamSimple(model, context, options);
			} },
		}));
	assert.equal(response.status, 200);
	const turn = runningTurn(chatId);
	const wire = turn ? await new Response(turn.subscribe()).text() : "";
	const saved = chatStore.getChat(chatId)!;
	const messages = saved.messages;
	assert.equal(messages.filter(m => m.role === "toolResult" && m.toolCallId === "previous").length, 1);
	assert.doesNotMatch(wire + JSON.stringify(messages), /NO_QUESTION|Your feedback is already visible/);
	assert.equal(needsContinuation(messages), false);
	return {
		requests, wire, messages, usageSteps: saved.turns?.at(-1)?.steps.length,
		pending: pendingQuestionOf(messages)?.toolCallId,
		prose: messages.flatMap(m => m.role === "assistant" ? userFacingTextOf(m.content) : []),
	};
}

for (const type of ["check", "predict"]) {
	test(`prose-only feedback after ${type} can deliver a real question without learner nudging`, async () => {
		const t = await submit(fixture(type), [reply(feedback), tools(question())]);
		assert.equal(t.requests.length, 2);
		assert.doesNotMatch(JSON.stringify(t.requests[0]), /next_question|NO_QUESTION/);
		assert.deepEqual(names(t.requests[1]!), ["quiz"]);
		assert.match(JSON.stringify(t.requests[1]), /NO_QUESTION/);
		assert.equal(t.usageSteps, 2);
		assert.deepEqual(t.prose, [feedback]);
		assert.equal(t.pending, "next-check");
		assert.match(t.wire, /"toolCallId":"next-check"/);
	});
}

for (const text of ["You finished the lesson.", "We can pause here.", "Let's repair that first.", "What would you try?"]) {
	test(`a declined check leaves only the original reply: ${text}`, async () => {
		const t = await submit(fixture(), [reply(text), reply("NO_QUESTION"), tools(question())]);
		assert.equal(t.requests.length, 2);
		assert.equal(t.usageSteps, 2);
		assert.deepEqual(t.prose, [text]);
		assert.equal(t.messages.length, 6);
		assert.equal(t.pending, undefined);
	});
}

test("Free Recall exposes only explain and accepts a check question", async () => {
	settingsStore.writeSettings({ version: 1, agent: { tools: { explain: true } } });
	try {
		const question = fauxToolCall("explain", {
			type: "check", nodeId: "parity", question: "Why is four even?", correctAnswer: "It is twice two.",
		}, { id: "explain-check" });
		const t = await submit(fixture("check", "explain"), [reply(feedback), tools(question)], "openrouter", undefined, {
			...input, answer: { ...input.answer, kind: "explain" },
		});
		assert.equal(t.requests.length, 2);
		assert.deepEqual(names(t.requests[1]!), ["explain"]);
		assert.equal(t.pending, "explain-check");
	} finally { settingsStore.writeSettings({ version: 1, agent: { tools: { explain: false } } }); }
});

test("ordinary feedback plus an actual question remains a single request", async () => {
	const t = await submit(fixture(), [tools(fauxText(feedback), question())]);
	assert.equal(t.requests.length, 1);
	assert.equal(t.pending, "next-check");
});

test("other transports keep their native tool contract", async () => {
	const t = await submit(fixture(), [reply(feedback), tools(question())], "other-provider");
	assert.equal(t.requests.length, 1);
	assert.equal(t.pending, undefined);
});

test("empty, truncated, failed and aborted feedback never start a second request", async () => {
	for (const first of [reply([]), reply("  "), reply(feedback, { stopReason: "length" }),
		reply(feedback, { stopReason: "error", errorMessage: "failed" }), reply(feedback, { stopReason: "aborted" })]) {
		const t = await submit(fixture(), [first, tools(question())]);
		assert.equal(t.requests.length, 1);
		assert.equal(t.pending, undefined);
	}
});

test("a normal validation retry consumes the opportunity; no third model request", async () => {
	const t = await submit(fixture(), [tools(question({ nodeId: "missing" })), reply(feedback), tools(question())]);
	assert.equal(t.requests.length, 2);
	assert.ok(names(t.requests[1]!).includes("plan_init"));
	assert.equal(t.pending, undefined);
});

test("reject optional prose, mutations, malformed or mismatched calls without a third request", async () => {
	for (const invalid of [
		reply("More feedback"), tools(question({ type: "other" })), tools(question({ nodeId: "other" })),
		tools(question({ question: " " })), tools(question({ options: [] })), tools(question(), question()),
		tools(fauxText("Another lesson"), question()), tools(fauxToolCall("plan_init", {})), reply([], { stopReason: "error", errorMessage: "failed" }),
	]) {
		const t = await submit(fixture(), [reply(feedback), invalid, tools(question())]);
		assert.equal(t.requests.length, 2);
		assert.equal(t.pending, undefined);
		assert.deepEqual(t.prose, [feedback]);
		assert.equal(t.messages.length, 6);
		assert.doesNotMatch(t.wire, /next-check|More feedback|Another lesson/);
	}
});

for (const during of [false, true]) {
	test(`a new steer wins ${during ? "during" : "before"} optional generation`, async () => {
		const id = fixture();
		let status = 0;
		const interrupt = async () => {
			status = (await steer(post({ input: { type: "steer", id: "later", text: "Stop now." } }), { params: Promise.resolve({ id }) })).status;
			return during ? tools(question()) : reply(feedback);
		};
		const t = await submit(id, [...(during ? [reply(feedback)] : []), interrupt, reply("Stopping.")]);
		assert.equal(status, 200);
		assert.equal(t.requests.length, during ? 3 : 2);
		assert.match(JSON.stringify(t.requests.at(-1)), /Stop now/);
		assert.ok(names(t.requests.at(-1)!).includes("plan_init"));
		assert.equal(t.pending, undefined);
		assert.doesNotMatch(t.wire, /next-check/);
		assert.deepEqual(t.prose, [feedback, "Stopping."]);
	});
}

test("abort or deadline retains feedback even if the provider ignores cancellation", { timeout: 5000 }, async () => {
	for (const abort of [true, false]) {
		const id = fixture();
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		try {
			const t = await submit(id, [reply(feedback), async () => {
				if (abort) runningTurn(id)?.abort();
				await gate;
				return tools(question());
			}], "openrouter", abort ? undefined : 40);
			assert.equal(t.requests.length, 2);
			assert.deepEqual(t.prose, [feedback]);
			assert.equal(t.pending, undefined);
			assert.equal(t.usageSteps, 1);
		} finally { release(); }
	}
});
