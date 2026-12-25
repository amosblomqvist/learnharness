/** Visible teaching before a teacher check: closed-network synthetic fixtures only. */
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentMessage, BeforeToolCallContext, ToolCallHooks } from "@earendil-works/pi-agent-core";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall, type AssistantMessage, type FauxResponseStep } from "@earendil-works/pi-ai";

// Set the data/auth seams before app modules load, so static imports cannot work.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-check-teaching-"));
const dataBefore = process.env.LH_DATA_DIR, authBefore = process.env.LH_AUTH_FILE;
const fetchBefore = globalThis.fetch;
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "absent-auth.json");
globalThis.fetch = async () => { throw new Error("Closed fixture: unexpected network request"); };
after(() => {
	if (dataBefore === undefined) delete process.env.LH_DATA_DIR; else process.env.LH_DATA_DIR = dataBefore;
	if (authBefore === undefined) delete process.env.LH_AUTH_FILE; else process.env.LH_AUTH_FILE = authBefore;
	globalThis.fetch = fetchBefore;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const { CHECK_TEACHING_BLOCK_REASON, teachingCheckGuard } = await import("../src/agent/check-teaching.ts");
const { bareQuestionTools, createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { sendToUserTool } = await import("../src/agent/tools/send-to-user.ts");
const { SEND_TO_USER_TOOL, asAgentMessages, danglingQuestionOf, newUserMessage } = await import("../src/core/native-messages.ts");
const { findPendingToolCall } = await import("../src/core/pending.ts");
const { projectView } = await import("../src/core/view.ts");
const { runPiTurn } = await import("../src/server/pi/ui-stream.ts");
const { persistTurn } = await import("../src/server/turn-service.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { SessionModel } = await import("../components/session-core.ts");

const quizInput = {
	type: "check", nodeId: "ray", question: "Which direction is down?",
	options: [{ label: "Negative vertical", value: "a" }, { label: "Positive vertical", value: "b" }],
	explanation: "Down has a negative vertical component.", correctAnswer: "a",
};
const explainInput = { type: "check", nodeId: "ray", question: "Why is down negative?", correctAnswer: "Because vertical points up." };
const quiz = (id = "q", type = "check") => fauxToolCall("quiz", { ...quizInput, type }, { id });
const explain = (id = "q", type = "check") => fauxToolCall("explain", { ...explainInput, type }, { id });
const output = (id = "out", message = "Visible teaching.") => fauxToolCall(SEND_TO_USER_TOOL, { message }, { id });
const assistant = (content: AssistantMessage["content"], stopReason = "toolUse") =>
	fauxAssistantMessage(content, { stopReason: stopReason as "toolUse" });
const user = { role: "user", content: "Teach me.", timestamp: 1 } as AgentMessage;
const result = (id: string, name: string, isError = false) => ({
	role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "Result" }],
	details: {}, isError, timestamp: 1,
}) as AgentMessage;
function call(messages: AgentMessage[], current = messages.at(-1)!, target = "q"): BeforeToolCallContext {
	assert.equal(current.role, "assistant");
	const toolCall = current.content.find((block) => block.type === "toolCall" && block.id === target)!;
	assert.equal(toolCall.type, "toolCall");
	return { assistantMessage: current, toolCall, args: toolCall.arguments, context: { messages, tools: [] } } as BeforeToolCallContext;
}
const check = async (messages: AgentMessage[], current?: AgentMessage, guard = teachingCheckGuard(), target = "q") =>
	guard.beforeToolCall!(call(messages, current, target));
const blocked = async (messages: AgentMessage[], current?: AgentMessage, guard = teachingCheckGuard(), target = "q") =>
	Boolean((await check(messages, current, guard, target))?.block);
async function complete(guard: ToolCallHooks, messages: AgentMessage[], current: AgentMessage, target = "out", isError = false) {
	await guard.afterToolCall!({
		...call(messages, current, target),
		result: { content: [], details: { ...(isError ? { isError: true } : {}) } },
		isError,
	} as never);
}

describe("teaching check delivery guard", () => {
	for (const [label, parts] of [
		["missing", []], ["whitespace", [fauxText(" \n\t")]], ["thinking only", [fauxThinking("Private teaching.")]],
	] as const) it(`blocks ${label} teaching`, async () => {
		const response = await check([user, assistant([...parts, quiz()])]);
		assert.deepEqual(response, { block: true, reason: CHECK_TEACHING_BLOCK_REASON });
	});
	it("requires prose before the check, not after it", async () => {
		assert.equal(await blocked([user, assistant([fauxText("Read this."), quiz()])]), false);
		assert.equal(await blocked([user, assistant([quiz(), fauxText("Too late.")])]), true);
	});
	it("keeps earlier step prose across tools and automatic markers", async () => {
		const earlier = assistant([fauxText("Read this."), fauxToolCall("visual", {}, { id: "v" })]);
		const marker = { role: "custom", customType: "subagent-steer", content: "Figure ready.", details: {}, display: true, timestamp: 1, id: "marker" } as AgentMessage;
		assert.equal(await blocked([user, earlier, result("v", "visual"), marker, assistant([quiz()])]), false);
	});
	it("does not reuse teaching from before the latest learner boundary", async () => {
		for (const boundary of [user, result("old-q", "quiz"), result("old-q", "explain"), result("old-q", "ask_user_question")]) {
			assert.equal(await blocked([assistant([fauxText("Old teaching.")]), boundary, assistant([quiz()])]), true);
		}
		const pluginAnswer = {
			...result("plugin-q", "plugin_code"),
			details: { kind: "plugin-question", questionId: "q1", pluginId: "fixture", typeId: "code", contractVersion: 1, answer: "yes", answeredAt: "2026-01-01T00:00:00Z" },
		} as AgentMessage;
		const pluginCancellation = {
			...result("plugin-q2", "plugin_code"),
			details: { kind: "plugin-question-cancelled", questionId: "q2", occurrence: { messageId: "m", contentIndex: 0, toolCallId: "plugin-q2", toolName: "plugin_code" }, reason: "dismissed" },
		} as AgentMessage;
		for (const boundary of [pluginAnswer, pluginCancellation]) {
			assert.equal(await blocked([assistant([fauxText("Old teaching.")]), boundary, assistant([quiz()])]), true);
		}
		assert.equal(await blocked([user, assistant([fauxText("This step.")]), result("old-q", "quiz", true), assistant([quiz()])]), false);
	});
	for (const stopReason of ["error", "aborted", "length"]) it(`ignores ${stopReason} generations`, async () => {
		assert.equal(await blocked([user, assistant([fauxText("Incomplete."), output()], stopReason), result("out", SEND_TO_USER_TOOL), assistant([quiz()])]), true);
	});
	it("requires a successful matching historical output result", async () => {
		const history = [user, assistant([output()])];
		for (const tail of [[], [result("out", SEND_TO_USER_TOOL, true)], [result("wrong", SEND_TO_USER_TOOL)], [result("out", "other")]]) {
			assert.equal(await blocked([...history, ...tail, assistant([quiz()])]), true);
		}
		assert.equal(await blocked([...history, result("out", SEND_TO_USER_TOOL), assistant([quiz()])]), false);
	});
	it("does not count blank output even after a successful result", async () => {
		const blank = output("out", " \n\t");
		assert.equal(await blocked([user, assistant([blank]), result("out", SEND_TO_USER_TOOL), assistant([quiz()])]), true);
	});
	it("tracks successful output in the same batch and preserves call order", async () => {
		const guard = teachingCheckGuard();
		const current = assistant([output(), quiz()]);
		assert.equal(await blocked([user, current], current, guard), true);
		await complete(guard, [user, current], current, "out", true);
		assert.equal(await blocked([user, current], current, guard), true);
		await complete(guard, [user, current], current);
		assert.equal(await blocked([user, current], current, guard), false);
		const reversed = assistant([quiz(), output()]);
		await complete(guard, [user, reversed], reversed);
		assert.equal(await blocked([user, reversed], reversed, guard), true);
	});
	it("does not share same-batch output authority across assistant identities", async () => {
		const guard = teachingCheckGuard();
		const earlier = assistant([output()]);
		await complete(guard, [user, earlier], earlier);
		const current = assistant([output(), quiz()]);
		assert.equal(await blocked([earlier, user, current], current, guard), true);
	});
	it("also gates explain checks and accepts the current message outside context", async () => {
		const empty = assistant([explain("q")]);
		assert.equal(await blocked([user, empty]), true);
		const taught = assistant([fauxText("Read this."), explain("q")]);
		assert.equal(await blocked([user, taught]), false);
		assert.equal(await blocked([user], assistant([quiz()])), true);
		assert.equal(await blocked([user], assistant([fauxText("Read this."), quiz()])), false);
	});
	it("does not gate predictions or unrelated tools", async () => {
		assert.equal(await blocked([user, assistant([quiz("q", "predict")])]), false);
		assert.equal(await blocked([user, assistant([explain("q", "predict")])]), false);
		const current = assistant([fauxToolCall("ask_user_question", { question: "Continue?" }, { id: "q" })]);
		assert.equal(await blocked([user, current]), false);
		const read = assistant([fauxToolCall("read", { path: "a" }, { id: "q" })]);
		assert.equal(await blocked([user, read]), false);
	});
});

function scripted(provider: string, id: string, steps: FauxResponseStep[]) {
	const faux = createFauxCore({ provider, models: [{ id }] });
	faux.setResponses(steps);
	return { faux, engine: { model: faux.getModel(), streamFn: faux.streamSimple } };
}

describe("offline teacher check recovery", () => {
	it("blocks thinking-only checks, streams repair, persists errors, and never opens the rejected check", async () => {
		const { engine, faux } = scripted("openrouter", "google/gemini-4-argon", [
			assistant([fauxThinking("Undelivered lesson."), quiz("bad")]),
			assistant([fauxText("The visible lesson."), quiz("fixed")]),
		]);
		const chat = chatStore.createChat("Synthetic empty-check recovery");
		const initial = { ...newUserMessage("Teach me."), id: "synthetic-user" };
		chatStore.saveMessages(chat.id, [initial]);
		const agent = createTeacherAgent(undefined, { engine, messages: asAgentMessages([initial]) });
		const handle = runPiTurn({
			agent, updateFlushMs: 0,
			onFinish: (messages, aborted) => { persistTurn(chatStore, chat.id, 1, messages, aborted); },
		});
		const wire = await new Response(handle.subscribe()).text();
		assert.ok(wire.endsWith("data: [DONE]\n\n"));
		assert.equal(faux.state.callCount, 2);
		const saved = chatStore.getChat(chat.id)!.messages;
		const rejection = saved.find((m) => m.role === "toolResult" && m.toolCallId === "bad");
		assert.ok(rejection?.role === "toolResult" && rejection.isError);
		assert.deepEqual(rejection.content, [{ type: "text", text: CHECK_TEACHING_BLOCK_REASON }]);
		assert.ok(!saved.some((m) => m.role === "toolResult" && m.toolCallId === "fixed"));
		const pending: Array<string | undefined> = [];
		const client = new SessionModel({
			chatId: chat.id, initialMessages: [initial] as never, fetch: globalThis.fetch,
			onChange: () => { pending.push(findPendingToolCall(client.getState().messages)?.toolCallId); },
		});
		await client.consumeStream(new Response(wire));
		assert.ok(pending.length > 0);
		assert.ok(!pending.includes("bad"), "the rejected question never reaches the live dock");
		assert.equal(findPendingToolCall(client.getState().messages)?.toolCallId, "fixed");
		const reloaded = JSON.parse(JSON.stringify(saved)) as typeof saved;
		assert.equal(danglingQuestionOf(reloaded)?.toolCallId, "fixed");
		const view = projectView(reloaded);
		assert.equal(findPendingToolCall(view)?.toolCallId, "fixed");
		assert.equal(view.flatMap((m) => m.parts).find((p) => p.toolCallId === "bad")?.state, "output-error");
		assert.deepEqual(view.filter((m) => m.role === "assistant").flatMap((m) => m.parts)
			.filter((p) => p.type === "text").map((p) => p.text), ["The visible lesson."]);
	});
	it("accepts text followed by a check", async () => {
		const { engine, faux } = scripted("openrouter", "z-ai/glm-5.3-flash", [
			assistant([fauxText("Down has a negative vertical component."), quiz("q")]),
		]);
		const agent = createTeacherAgent(undefined, { engine });
		await agent.prompt("Teach and check.");
		assert.equal(faux.state.callCount, 1);
		assert.ok(agent.state.messages.some((m) => m.role === "toolResult" && m.toolCallId === "q" && !m.isError));
	});
	it("keeps predictions valid before teaching", async () => {
		const { engine, faux } = scripted("openrouter", "z-ai/glm-5.3-flash", [
			assistant([fauxThinking("Hidden reasoning."), quiz("q", "predict")]),
		]);
		const agent = createTeacherAgent(undefined, { engine });
		await agent.prompt("Ask a prediction.");
		assert.equal(faux.state.callCount, 1);
		assert.ok(agent.state.messages.some((m) => m.role === "toolResult" && m.toolCallId === "q" && !m.isError));
	});
	it("does not reuse text from an already answered step", async () => {
		const oldAssistant = { ...assistant([fauxText("Old step teaching."), quiz("old-q")]), id: "old-assistant" } as AgentMessage;
		const oldResult = { ...result("old-q", "quiz"), id: "old-result" } as AgentMessage;
		const oldUser = { ...newUserMessage("Teach me."), id: "old-user" } as AgentMessage;
		const { engine, faux } = scripted("openrouter", "z-ai/glm-5.3-flash", [
			assistant([fauxThinking("No new teaching."), quiz("blocked-q")]),
			assistant([fauxText("New step teaching."), quiz("new-q")]),
		]);
		const agent = createTeacherAgent(undefined, { engine, messages: [oldUser, oldAssistant, oldResult] });
		await agent.continue();
		assert.equal(faux.state.callCount, 2);
		const blockedResult = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "blocked-q");
		assert.ok(blockedResult?.role === "toolResult" && blockedResult.isError);
		assert.deepEqual(blockedResult.content, [{ type: "text", text: CHECK_TEACHING_BLOCK_REASON }]);
		const accepted = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "new-q");
		assert.ok(accepted?.role === "toolResult" && !accepted.isError);
	});
	it("accepts a successful send_to_user before the check in the same batch", async () => {
		const { engine, faux } = scripted("openrouter", "google/gemini-4-argon", [
			assistant([fauxThinking("Private reasoning."), output("lesson", "Visible teaching via output."), quiz("q")]),
		]);
		const agent = createTeacherAgent(undefined, { engine });
		assert.ok(agent.state.tools.some((tool) => tool.name === SEND_TO_USER_TOOL), "Gemini receives the explicit output tool");
		await agent.prompt("Teach and check.");
		assert.equal(faux.state.callCount, 1);
		const delivered = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "lesson");
		assert.ok(delivered?.role === "toolResult" && !delivered.isError);
		const accepted = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "q");
		assert.ok(accepted?.role === "toolResult" && !accepted.isError);
	});
	it("blocks a check before send_to_user and after a failed send_to_user in one batch", async () => {
		const failedOutput = {
			...sendToUserTool,
			execute: async () => ({ content: [{ type: "text" as const, text: "Failed" }], details: {}, isError: true }),
		};
		const tools = { ...bareQuestionTools(), [SEND_TO_USER_TOOL]: failedOutput };
		const cases: Array<[string, AssistantMessage["content"]]> = [
			["check-first", [quiz("first"), output("lesson")]],
			["failed-output", [output("lesson"), quiz("first")]],
		];
		for (const [first, content] of cases) {
			const { engine, faux } = scripted("openrouter", "z-ai/glm-5.3-flash", [
				assistant(content),
				assistant([fauxText("Repaired teaching."), quiz("fixed")]),
			]);
			const agent = createTeacherAgent(undefined, { engine, tools });
			await agent.prompt(`Teach (${first}).`);
			assert.equal(faux.state.callCount, 2, first);
			const rejected = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "first");
			assert.ok(rejected?.role === "toolResult" && rejected.isError, first);
			const accepted = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "fixed");
			assert.ok(accepted?.role === "toolResult" && !accepted.isError, first);
		}
	});
});
