/**
 * Deterministic regression tests for Turn Pipeline state-machine fixes:
 *   TURN-2 — save-only parallel-question `answer` 409 guard + `questionCallsOf` stopping at `user`
 *   TURN-3 — pre-execution `toolCall.id` uniquification (no DeepSeek `call_0` job-dispatch collision)
 *   TURN-4 — turn-scoped `ProbeGate` + deferred `probe-handoff` strictly after `persistTurn`
 *   TURN-6 — side-chat `run.persisted` guard across `await closeLiveAcpSession`
 *   TURN-7 — universal per-turn owner fencing + aborting evicted handles on `MAX_TURN_MS` eviction
 *   TURN-8 — `record = refreshed` after `refreshConnectionCatalog` + synchronous `callPurpose.background` recompute after `beginTurn`
 *   TURN-9 — turn-scoped `PlanTreeCell` for `plan_init` + atomic `record.tree` commit inside `persistTurn`
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { Type } from "typebox";
import {
	createAssistantMessageEventStream,
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type AssistantMessage,
	type FauxResponseStep,
} from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { JobRecord, SteerMessage } from "../src/core/contracts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-turn-pipeline-fsm-"));
const originalEnv = process.env;
const originalFetch = globalThis.fetch;
process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	LH_DATA_DIR: path.join(scratch, "data"),
	LH_AUTH_FILE: path.join(scratch, "auth.json"),
	HOME: path.join(scratch, "home"),
	OPENROUTER_API_KEY: "test-key-presence-gate",
};
fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}");
globalThis.fetch = async () => {
	throw new Error("CLOSED: unexpected network request");
};
after(() => {
	process.env = originalEnv;
	globalThis.fetch = originalFetch;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { createProberAgent, createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { createSideChatService } = await import("../src/server/side-chat.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { beginTurn, endTurn, isTurnRunning } = await import("../src/server/turn-liveness.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { discardChatDeliveries, steerLiveChat } = await import("../src/server/jobs.ts");
const { persistTurn } = await import("../src/server/turn-service.ts");
const { piModels } = await import("../src/agent/models.ts");
const { NATIVE_SUBSCRIPTIONS } = await import("../src/core/contracts/subscriptions.ts");
const { buildSubagentSteer } = await import("../src/core/contracts.ts");
const { phaseAt3Lh } = await import("../src/core/phases.ts");
const { newCompactionMarker } = await import("../src/core/compaction.ts");
const { preparePluginQuestionType } = await import("../src/core/plugin-questions.ts");
const { modelFromAntigravityOffer } = await import("../src/agent/antigravity/catalog.ts");
const { createAssistantSnapshot } = await import("../src/agent/antigravity/acp-agent.ts");
const {
	danglingQuestionOf,
	hasProbeDone,
	hasUnresolvedQuestion,
	newAnswerResult,
	newPlanBlockMessage,
	newUserMessage,
	pendingPluginQuestionOf,
	questionCallsOf,
	toLlmMessages,
} = await import("../src/core/native-messages.ts");

function scripted(steps: FauxResponseStep[], provider = "openrouter", id = "z-ai/glm-5.3-flash") {
	const faux = createFauxCore({ provider, models: [{ id }] });
	faux.setResponses(steps);
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return { engine, faux };
}

function configuredChat(title: string) {
	const chat = chatStore.createChat(title);
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	return chat;
}

const QUIZ_Q = {
	question: "What is the limit of sin(x)/x as x -> 0?",
	options: [
		{ label: "1", value: "a" },
		{ label: "0", value: "b" },
	],
	correctAnswer: "a",
	explanation: "Standard trigonometric limit.",
};

const ASK_Q = {
	question: "Which example would you prefer?",
	options: [
		{ label: "Geometry", value: "geom" },
		{ label: "Physics", value: "phys" },
	],
};

const PROBE_ASSESSMENT = {
	strands: [
		{ strand: "limits", assessment: "Intuitive limit understanding; algebraic manipulation solid." },
	],
	summary: "Ready for formal derivative definition.",
};

const ANSWER_DATA = {
	kind: "quiz" as const,
	questionText: QUIZ_Q.question,
	dontKnow: false,
	answers: [{ index: 1, value: "a", label: "1" }],
	correct: true,
	answeredAt: "2026-10-20T00:00:00.000Z",
};

// ─── TURN-2 ──────────────────────────────────────────────────────────────────

describe("TURN-2: parallel-question answer 409 guard & user-message superseding", () => {
	it("rejects save-only parallel-question `answer` with 409 while another turn is running", async () => {
		const chat = configuredChat("TURN-2: concurrent answer 409");
		const batch: LhMessage = {
			...fauxAssistantMessage(
				[
					fauxToolCall("probe", QUIZ_Q, { id: "q1" }),
					fauxToolCall("ask_user_question", ASK_Q, { id: "q2" }),
				],
				{ stopReason: "toolUse" },
			),
			id: "m-batch",
		} as LhMessage;
		chatStore.saveMessages(chat.id, [newUserMessage("Start"), batch]);

		const owner = {};
		assert.equal(beginTurn(chat.id, owner), true);
		try {
			const res = await handleChatInput(chat.id, {
				type: "answer",
				toolCallId: "q1",
				answer: ANSWER_DATA,
			});
			assert.equal(res.status, 409, "concurrent answer must be rejected with 409 before save-only branch");
			assert.equal(chatStore.getChat(chat.id)!.messages.length, 2, "no toolResult may be written while a turn is running");
		} finally {
			endTurn(chat.id, owner);
		}
	});

	it("questionCallsOf stops walking backward at a non-neutral user message while preserving neutral markers", async () => {
		const u1 = newUserMessage("First");
		const batch: LhMessage = {
			...fauxAssistantMessage(
				[
					fauxToolCall("probe", QUIZ_Q, { id: "q1" }),
					fauxToolCall("ask_user_question", ASK_Q, { id: "q2" }),
				],
				{ stopReason: "toolUse" },
			),
			id: "m-batch",
		} as LhMessage;
		const a1 = newAnswerResult("q1", "probe", ANSWER_DATA);
		const planMarker = newPlanBlockMessage("plan-1", {
			kind: "full",
			at: "2026-10-20T00:00:00.000Z",
			current: null,
			nodes: [{ id: "n1", title: "N1", status: "upcoming" }],
			edges: [],
		});
		const compaction = newCompactionMarker("summary", {
			firstKeptMessageId: u1.id,
			tokensBefore: 100,
			at: "2026-10-20T00:00:00.000Z",
		});

		// Neutral markers + partial sibling answer still expose remaining pending sibling q2
		const withNeutral = [u1, batch, a1, planMarker, compaction];
		assert.deepEqual(questionCallsOf(withNeutral).map((c) => c.toolCallId), ["q2"]);
		assert.equal(danglingQuestionOf(withNeutral)?.toolCallId, "q2");
		assert.equal(hasUnresolvedQuestion(withNeutral), true);

		// A plain user message cleanly supersedes all earlier unresolved builtin questions
		const u2 = newUserMessage("Skip both questions, explain intuitively instead.");
		for (const superseded of [
			[u1, batch, u2],
			[u1, batch, a1, u2],
			[u1, batch, u2, compaction],
		]) {
			assert.deepEqual(questionCallsOf(superseded), []);
			assert.equal(danglingQuestionOf(superseded), null);
			assert.equal(hasUnresolvedQuestion(superseded), false);
		}

		// End-to-end: plain text after unresolved batch supersedes it, and late answer 400s
		// without ever appending a non-adjacent toolResult after user2.
		const chat = configuredChat("TURN-2: text supersedes batch");
		chatStore.saveMessages(chat.id, [u1, batch]);
		const { engine } = scripted([fauxAssistantMessage("Sure — let's do intuition first.")]);
		const ack = await handleChatInput(chat.id, { type: "text", text: "Skip those." }, (opts) =>
			createProberAgent({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }, { ...opts, engine }),
		);
		assert.equal(ack.status, 200);
		const handle = runningTurn(chat.id);
		if (handle) await new Response(handle.subscribe()).text();

		const late = await handleChatInput(chat.id, { type: "answer", toolCallId: "q1", answer: ANSWER_DATA });
		assert.equal(late.status, 400, "late answer after intervening user text must 400");

		const llm = toLlmMessages(chatStore.getChat(chat.id)!.messages);
		// Every toolResult in toLlmMessages must be adjacent to its owning assistant (no user in between)
		for (let i = 0; i < llm.length; i++) {
			if (llm[i]!.role === "toolResult") {
				assert.ok(i > 0 && (llm[i - 1]!.role === "assistant" || llm[i - 1]!.role === "toolResult"),
					`toolResult at index ${i} must immediately follow assistant or sibling toolResult`);
			}
		}
	});
});

// ─── TURN-3 ──────────────────────────────────────────────────────────────────

describe("TURN-3: pre-execution toolCall.id uniquification prevents resetting-ID job collisions", () => {
	it("remints colliding call_0 BEFORE jobTools.dispatch executes across turns and steps", async () => {
		const chat = configuredChat("TURN-3: resetting call_0 jobs");
		// Start in teaching phase so demo + research tools are both available
		const pdCall: LhMessage = {
			...fauxAssistantMessage([fauxToolCall("probe_done", { assessment: PROBE_ASSESSMENT }, { id: "pd-0" })], { stopReason: "toolUse" }),
			id: "m-pd",
		} as LhMessage;
		const pdRes: LhMessage = {
			id: "m-pd-res",
			role: "toolResult",
			toolCallId: "pd-0",
			toolName: "probe_done",
			content: [{ type: "text", text: "Concluded." }],
			details: { ok: true },
			isError: false,
			timestamp: Date.now(),
		};
		chatStore.saveMessages(chat.id, [newUserMessage("Teach me waves"), pdCall, pdRes]);

		const spawned: Array<{ job: JobRecord; input: unknown }> = [];
		const turn1 = scripted([
			fauxAssistantMessage([fauxToolCall("demo", { title: "Wave 1", brief: "Sine wave" }, { id: "call_0" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Started Wave 1 demo."),
		]);
		const turn2 = scripted([
			// Turn 2 step 1 resets to call_0, AND step 2 resets to call_0 again!
			fauxAssistantMessage([fauxToolCall("demo", { title: "Wave 2", brief: "Standing wave" }, { id: "call_0" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("research", { question: "Wave dispersion history" }, { id: "call_0" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Started Wave 2 demo and research."),
		]);

		async function runTeacherTurn(text: string, engine: PiEngine) {
			const res = await handleChatInput(chat.id, { type: "text", text }, (opts) =>
				createTeacherAgent(
					{
						chatId: chat.id,
						chatStore,
						jobStore,
						spawn: (job, input) => spawned.push({ job, input }),
					},
					{ ...opts, engine },
				),
			);
			assert.equal(res.status, 200);
			const handle = runningTurn(chat.id);
			return handle ? await new Response(handle.subscribe()).text() : "";
		}

		await runTeacherTurn("Build first demo", turn1.engine);
		assert.equal(spawned.length, 1);
		assert.equal(spawned[0]!.job.toolCallId, "call_0");

		const wire2 = await runTeacherTurn("Build second demo and research", turn2.engine);
		assert.equal(spawned.length, 3, "every resetting call_0 must create & spawn a distinct job");
		assert.deepEqual(
			spawned.map((s) => s.job.toolCallId),
			["call_0", "call_0~2", "call_0~3"],
			"jobStore records receive the exact pre-execution reminted toolCallIds",
		);
		assert.equal(new Set(spawned.map((s) => s.job.id)).size, 3, "three distinct job IDs created");

		// Verify wire events and persisted record agree on the exact reminted IDs and job IDs
		assert.match(wire2, /"toolCallId":"call_0~2"/);
		assert.match(wire2, /"toolCallId":"call_0~3"/);
		const saved = chatStore.getChat(chat.id)!.messages;
		const demoResults = saved.filter(
			(m): m is Extract<LhMessage, { role: "toolResult" }> => m.role === "toolResult" && (m.toolName === "demo" || m.toolName === "research"),
		);
		assert.deepEqual(demoResults.map((r) => r.toolCallId), ["call_0", "call_0~2", "call_0~3"]);
		assert.match(JSON.stringify(demoResults[1]!.content), new RegExp(spawned[1]!.job.id));
		assert.match(JSON.stringify(demoResults[2]!.content), new RegExp(spawned[2]!.job.id));
	});

	it("never double-mints (~2~2) when a real OpenRouter SSE parser mutates partial.content in place", async () => {
		const chat = configuredChat("TURN-3: real OpenRouter SSE single-mint");
		const pdCall: LhMessage = {
			...fauxAssistantMessage([fauxToolCall("probe_done", { assessment: PROBE_ASSESSMENT }, { id: "pd-sse" })], { stopReason: "toolUse" }),
			id: "m-pd-sse",
		} as LhMessage;
		const pdRes: LhMessage = {
			id: "m-pd-sse-res",
			role: "toolResult",
			toolCallId: "pd-sse",
			toolName: "probe_done",
			content: [{ type: "text", text: "Concluded." }],
			details: { ok: true },
			isError: false,
			timestamp: Date.now(),
		};
		chatStore.saveMessages(chat.id, [newUserMessage("Teach me optics"), pdCall, pdRes]);

		const { piEngineForSpec } = await import("../src/agent/models.ts");
		const realEngine = piEngineForSpec({ provider: "openrouter", id: "z-ai/glm-5.3-flash" });
		const spawned: JobRecord[] = [];
		const prevFetch = globalThis.fetch;
		let step = 0;
		globalThis.fetch = async () => {
			const call = ++step === 1
				? { name: "demo", args: { title: "Lens 1", brief: "Thin lens" } }
				: step === 3
					? { name: "demo", args: { title: "Lens 2", brief: "Double slit" } }
					: null;
			const delta = call
				? { tool_calls: [{ index: 0, id: "call_0", type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] }
				: { content: "Done." };
			const chunk = { id: "offline", object: "chat.completion.chunk", created: 1, model: realEngine.model.id };
			const events = [
				{ ...chunk, choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
				{ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } },
			];
			return new Response(
				`${events.map((v) => `data: ${JSON.stringify(v)}\n\n`).join("")}data: [DONE]\n\n`,
				{ headers: { "content-type": "text/event-stream" } },
			);
		};
		try {
			for (const text of ["First lens demo", "Second lens demo"]) {
				const res = await handleChatInput(chat.id, { type: "text", text }, (opts) =>
					createTeacherAgent(
						{ chatId: chat.id, chatStore, jobStore, spawn: (job) => spawned.push(job) },
						{ ...opts, engine: realEngine },
					),
				);
				assert.equal(res.status, 200);
				const handle = runningTurn(chat.id);
				const wire = handle ? await new Response(handle.subscribe()).text() : "";
				assert.doesNotMatch(wire, /call_0~2~2/, "SSE partial mutation must never trigger double-uniquification");
			}
			assert.deepEqual(spawned.map((j) => j.toolCallId), ["call_0", "call_0~2"]);
			const results = chatStore.getChat(chat.id)!.messages.filter(
				(m): m is Extract<LhMessage, { role: "toolResult" }> => m.role === "toolResult" && m.toolName === "demo",
			);
			assert.deepEqual(results.map((r) => r.toolCallId), ["call_0", "call_0~2"]);
		} finally {
			globalThis.fetch = prevFetch;
		}
	});
});

// ─── TURN-4 ──────────────────────────────────────────────────────────────────

describe("TURN-4: turn-scoped ProbeGate & deferred probe-handoff after persistTurn", () => {
	it("rejects same-turn [probe, probe_done], [probe_done, probe], and [probe_done, probe_done] batches", async () => {
		// 1) [probe, probe_done] -> probe succeeds, probe_done refused, no handoff
		{
			const chat = configuredChat("TURN-4: [probe, probe_done]");
			const delivered: SteerMessage[] = [];
			const { engine } = scripted([
				fauxAssistantMessage(
					[
						fauxToolCall("probe", QUIZ_Q, { id: "p-1" }),
						fauxToolCall("probe_done", { assessment: PROBE_ASSESSMENT }, { id: "pd-1" }),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("Should not run second call."),
			]);
			const res = await handleChatInput(chat.id, { type: "text", text: "Start" }, (opts) =>
				createProberAgent({ chatId: chat.id, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { ...opts, engine }),
			);
			assert.equal(res.status, 200);
			const h = runningTurn(chat.id);
			if (h) await new Response(h.subscribe()).text();
			const saved = chatStore.getChat(chat.id)!.messages;
			assert.equal(hasUnresolvedQuestion(saved), true, "probe remains open");
			assert.equal(hasProbeDone(saved), false, "probe_done was refused by ProbeGate");
			assert.equal(phaseAt3Lh(saved), "probe");
			const pdRes = saved.find((m) => m.role === "toolResult" && m.toolCallId === "pd-1");
			assert.ok(pdRes && pdRes.role === "toolResult" && (pdRes.details as { ok?: unknown })?.ok === false);
			assert.equal(delivered.length, 0, "no handoff queued when probe_done refused");
		}

		// 2) [probe_done, probe] -> probe_done succeeds, probe rejected with isError, single handoff
		{
			const chat = configuredChat("TURN-4: [probe_done, probe]");
			const delivered: SteerMessage[] = [];
			const { engine } = scripted([
				fauxAssistantMessage(
					[
						fauxToolCall("probe_done", { assessment: PROBE_ASSESSMENT }, { id: "pd-2" }),
						fauxToolCall("probe", QUIZ_Q, { id: "p-2" }),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("Should not run second call."),
			]);
			const res = await handleChatInput(chat.id, { type: "text", text: "Start" }, (opts) =>
				createProberAgent({ chatId: chat.id, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { ...opts, engine }),
			);
			assert.equal(res.status, 200);
			const h = runningTurn(chat.id);
			if (h) await new Response(h.subscribe()).text();
			const saved = chatStore.getChat(chat.id)!.messages;
			assert.equal(hasProbeDone(saved), true);
			assert.equal(hasUnresolvedQuestion(saved), false, "late probe rejected so no dangling question coexists with plan phase");
			assert.equal(phaseAt3Lh(saved), "plan");
			const probeRes = saved.find((m) => m.role === "toolResult" && m.toolCallId === "p-2");
			assert.ok(probeRes && probeRes.role === "toolResult" && probeRes.isError === true);
			assert.equal(delivered.length, 1);
		}

		// 3) [probe_done, probe_done] -> first succeeds, second refused, single handoff
		{
			const chat = configuredChat("TURN-4: [probe_done, probe_done]");
			const delivered: SteerMessage[] = [];
			const { engine } = scripted([
				fauxAssistantMessage(
					[
						fauxToolCall("probe_done", { assessment: PROBE_ASSESSMENT }, { id: "pd-a" }),
						fauxToolCall("probe_done", { assessment: PROBE_ASSESSMENT }, { id: "pd-b" }),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("Should not run second call."),
			]);
			const res = await handleChatInput(chat.id, { type: "text", text: "Start" }, (opts) =>
				createProberAgent({ chatId: chat.id, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { ...opts, engine }),
			);
			assert.equal(res.status, 200);
			const h = runningTurn(chat.id);
			if (h) await new Response(h.subscribe()).text();
			const saved = chatStore.getChat(chat.id)!.messages;
			const pdA = saved.find((m) => m.role === "toolResult" && m.toolCallId === "pd-a");
			const pdB = saved.find((m) => m.role === "toolResult" && m.toolCallId === "pd-b");
			assert.ok(pdA && pdA.role === "toolResult" && (pdA.details as { ok?: unknown })?.ok === true);
			assert.ok(pdB && pdB.role === "toolResult" && (pdB.details as { ok?: unknown })?.ok === false);
			assert.equal(delivered.length, 1);
		}

		// 4) Parallel questions [probe, ask_user_question] without probe_done still both succeed
		{
			const chat = configuredChat("TURN-4: parallel questions allowed");
			const { engine } = scripted([
				fauxAssistantMessage(
					[
						fauxToolCall("probe", QUIZ_Q, { id: "par-1" }),
						fauxToolCall("ask_user_question", ASK_Q, { id: "par-2" }),
					],
					{ stopReason: "toolUse" },
				),
			]);
			const res = await handleChatInput(chat.id, { type: "text", text: "Start" }, (opts) =>
				createProberAgent({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }, { ...opts, engine }),
			);
			assert.equal(res.status, 200);
			const h = runningTurn(chat.id);
			if (h) await new Response(h.subscribe()).text();
			const saved = chatStore.getChat(chat.id)!.messages;
			assert.deepEqual(questionCallsOf(saved).map((c) => c.toolCallId), ["par-1", "par-2"]);
		}

		// 5) Plugin probe question + probe_done in same turn also shares ProbeGate
		{
			const chat = configuredChat("TURN-4: [plugin_probe, probe_done]");
			const delivered: SteerMessage[] = [];
			const definition = preparePluginQuestionType({
				id: "probe_code",
				label: "Probe code",
				contractVersion: 1,
				showThinking: false,
				questionSchema: Type.Object({ prompt: Type.String() }),
				answerSchema: Type.String(),
				probe: { toolName: "plugin_probe_q", description: "Pose a probe plugin question." },
			});
			const contribution = {
				pluginId: "fixture",
				definition,
				variant: "probe" as const,
				signal: new AbortController().signal,
				requireActive() {},
			};
			const { engine } = scripted([
				fauxAssistantMessage(
					[
						fauxToolCall("plugin_probe_q", { question: "Solve this", payload: { prompt: "x" } }, { id: "ppq-1" }),
						fauxToolCall("probe_done", { assessment: PROBE_ASSESSMENT }, { id: "pd-after-ppq" }),
					],
					{ stopReason: "toolUse" },
				),
			]);
			const res = await handleChatInput(chat.id, { type: "text", text: "Start" }, (opts) =>
				createProberAgent(
					{ chatId: chat.id, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} },
					{ ...opts, engine, pluginContributions: () => ({ instructions: [], tools: [], questionTypes: [contribution] }) },
				),
			);
			assert.equal(res.status, 200);
			const h = runningTurn(chat.id);
			if (h) await new Response(h.subscribe()).text();
			const saved = chatStore.getChat(chat.id)!.messages;
			assert.ok(pendingPluginQuestionOf(saved), "plugin probe question posed");
			assert.equal(hasProbeDone(saved), false, "probe_done refused because plugin question opened ProbeGate");
			assert.equal(delivered.length, 0);
		}
	});

	it("never queues probe-handoff when persistTurn fails, and only fires strictly after durable commit", async () => {
		const chat = configuredChat("TURN-4: persistTurn failure no handoff");
		const delivered: Array<{ steer: SteerMessage; durableAtDelivery: boolean }> = [];
		const factory = (engine: PiEngine): NonNullable<Parameters<typeof handleChatInput>[2]> => (opts) =>
			createProberAgent(
				{
					chatId: chat.id,
					chatStore,
					jobStore,
					deliver: (steer) => {
						const current = chatStore.getChat(chat.id)!;
						delivered.push({ steer, durableAtDelivery: hasProbeDone(current.messages) });
					},
					spawn: () => {},
				},
				{ ...opts, engine },
			);

		// First attempt: write-ahead succeeds, reply persistTurn throws
		const originalSave = chatStore.saveMessages;
		let saves = 0;
		chatStore.saveMessages = (id, messages, options) => {
			if (id === chat.id && ++saves === 2) throw new Error("synthetic persistTurn failure");
			return originalSave(id, messages, options);
		};
		try {
			const failTurn = scripted([
				fauxAssistantMessage([fauxToolCall("probe_done", { assessment: PROBE_ASSESSMENT }, { id: "pd-fail" })], { stopReason: "toolUse" }),
			]);
			const res = await handleChatInput(chat.id, { type: "text", text: "Assess me" }, factory(failTurn.engine));
			assert.equal(res.status, 200);
			const h = runningTurn(chat.id);
			if (h) await new Response(h.subscribe()).text();
			assert.equal(delivered.length, 0, "persistence failure must NEVER fire handoff");
			assert.equal(hasProbeDone(chatStore.getChat(chat.id)!.messages), false);
			assert.ok(!chatStore.getChat(chat.id)!.messages.some((m) => m.id === `steer_probe_${chat.id}`));
		} finally {
			chatStore.saveMessages = originalSave;
			discardChatDeliveries(chat.id);
		}

		// Second attempt: persists cleanly -> handoff fires strictly AFTER probe_done is durable on disk
		const okTurn = scripted([
			fauxAssistantMessage([fauxToolCall("probe_done", { assessment: PROBE_ASSESSMENT }, { id: "pd-ok" })], { stopReason: "toolUse" }),
		]);
		const res2 = await handleChatInput(chat.id, { type: "text", text: "Try again" }, factory(okTurn.engine));
		assert.equal(res2.status, 200);
		const h2 = runningTurn(chat.id);
		if (h2) await new Response(h2.subscribe()).text();
		assert.equal(delivered.length, 1);
		assert.equal(delivered[0]!.steer.id, `steer_probe_${chat.id}`);
		assert.equal(delivered[0]!.durableAtDelivery, true, "probe_done must already be persisted on disk when handoff queues");
	});
});

// ─── TURN-6 ──────────────────────────────────────────────────────────────────

describe("TURN-6: side-chat guards snapshot/list/stop once persisted during ACP retirement", () => {
	it("does not duplicate saved answers or allow re-abort while retiring closeLiveAcpSession is pending, yet keeps the 409 retiring lock", { timeout: 15_000 }, async () => {
		const chat = chatStore.createChat("TURN-6: side chat retirement");
		const engine: PiEngine = {
			model: modelFromAntigravityOffer({ id: "side-fixture", name: "Native side fixture" }),
			level: "off",
			streamFn: () => { throw new Error("Raw inference must not run"); },
		};
		const prose = {
			...createAssistantSnapshot(engine.model),
			id: "lesson-turn6",
			stopReason: "stop" as const,
			content: [{ type: "text" as const, text: "Lesson prose" }],
		};
		chatStore.saveMessages(chat.id, [newUserMessage("Teach me"), prose]);
		const anchor = { messageId: prose.id, partId: "lesson-turn6-t0", blockIndex: 0, blockText: "Lesson prose" };

		const runAcp: RunAcpBinary = (_args, options) => spawn(process.execPath, ["-e", `
const rl = require('node:readline').createInterface({ input: process.stdin });
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
rl.on('line', line => {
  const { id, method } = JSON.parse(line);
  const reply = result => send({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') reply({ protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.28' }, agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } } });
  else if (method === 'session/new' || method === 'session/resume') reply({ sessionId: 'turn6-session', configOptions: [{ id: 'model', type: 'select', currentValue: 'side-fixture', options: [{ value: 'side-fixture', name: 'Native side fixture' }] }] });
  else if (method === 'session/prompt') {
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'turn6-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Saved native answer' } } } });
    reply({ stopReason: 'end_turn', usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } });
  } else if (method === 'session/close') {
    reply({});
  }
});`], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });

		// Deterministically pause right at `await closeLiveAcpSession(nativeKey)` AFTER
		// `updateSideChats` has persisted the answer on disk, using the exact retiring-sessions
		// map that `closeLiveAcpSession` awaits.
		let releaseRetiring!: () => void;
		const retiringGate = new Promise<boolean>((resolve) => { releaseRetiring = () => resolve(true); });
		let heldNativeKey: string | undefined;
		let pausedAtRetire!: () => void;
		const atRetire = new Promise<void>((resolve) => { pausedAtRetire = resolve; });
		const candidatesMap = (globalThis as Record<symbol, Map<string, unknown> | undefined>)[Symbol.for("lh.antigravity.resume-candidates")];
		const retiringMap = (globalThis as Record<symbol, Map<string, Promise<boolean>> | undefined>)[Symbol.for("lh.antigravity.retiring-acp-sessions")];
		const storeProxy = {
			...chatStore,
			updateSideChats(id: string, update: Parameters<typeof chatStore.updateSideChats>[1], options?: Parameters<typeof chatStore.updateSideChats>[2]) {
				const result = chatStore.updateSideChats(id, update, options);
				if (id === chat.id && result?.[0]?.messages.length === 2 && !heldNativeKey) {
					const key = [...(candidatesMap?.keys() ?? [])].find((k) => k.includes(chat.id));
					if (key && retiringMap) {
						heldNativeKey = key;
						retiringMap.set(key, retiringGate);
						queueMicrotask(() => pausedAtRetire());
					}
				}
				return result;
			},
		};

		const svc = createSideChatService({
			chatStore: storeProxy,
			engineFor: async () => engine,
			cachedEngineFor: () => engine,
			instructions: () => "Side instructions",
			runAcp,
		});

		try {
			const askRes = await svc.ask(chat.id, { anchor, text: "Why does this hold?", quotes: [], requestId: "req-turn6" });
			assert.equal(askRes.status, 200);
			const streamDone = askRes.text();

			await atRetire;
			assert.ok(heldNativeKey, "captured retiring nativeKey right after answer persist");
			const threadId = chatStore.getChat(chat.id)!.sideChats![0]!.id;

			// Right inside the retirement window (answer durable on disk, closeLiveAcpSession still awaited):
			// 1) snapshot() must NOT append a second pending:true copy of the already-persisted answer
			const snap = svc.snapshot(chat.id);
			assert.equal(snap.length, 1);
			assert.equal(snap[0]!.messages.length, 2, "no duplicate pending copy in snapshot() during retirement");
			assert.equal(snap[0]!.messages[1]!.pending, undefined);
			assert.equal(snap[0]!.messages[1]!.text, "Saved native answer");

			// 2) list() must NOT report the thread as still answering
			const listed = svc.list(chat.id)!;
			assert.equal(listed.answering[threadId], undefined, "list().answering must omit already-persisted retiring run");

			// 3) stop() must return false for an already-persisted retiring run
			assert.equal(svc.stop(chat.id, threadId), false, "stop() must ignore already-persisted retiring run");

			// 4) watch() must treat an already-persisted retiring run as completed (no duplicate text frame, no stall)
			const watchRes = svc.watch(chat.id, threadId);
			assert.equal(watchRes.status, 200);
			const watchEvents = (await watchRes.text()).trim().split("\n").map((line) => JSON.parse(line) as { type: string });
			assert.deepEqual(watchEvents.map((e) => e.type), ["thread", "done"], "watch() must not emit duplicate text or stall on persisted retiring run");

			// 5) idempotent ask() re-attach with matching requestId must also complete immediately with no duplicate text frame
			const reattachRes = await svc.ask(chat.id, { threadId, text: "Why does this hold?", quotes: [], requestId: "req-turn6" });
			assert.equal(reattachRes.status, 200);
			const reattachEvents = (await reattachRes.text()).trim().split("\n").map((line) => JSON.parse(line) as { type: string });
			assert.deepEqual(reattachEvents.map((e) => e.type), ["thread", "done"], "idempotent ask() re-attach must not emit duplicate text or stall on persisted retiring run");

			// 6) retiring lock MUST remain in place so concurrent ask() still gets 409 until close finishes
			const racingAsk = await svc.ask(chat.id, { threadId, text: "Too early!", quotes: [] });
			assert.equal(racingAsk.status, 409, "retiring lock must reject concurrent ask until closeLiveAcpSession completes");

			// Release closeLiveAcpSession and confirm clean settlement
			if (heldNativeKey) retiringMap?.delete(heldNativeKey);
			releaseRetiring();
			await streamDone;
			await svc.settled(chat.id, threadId);
			assert.equal(svc.snapshot(chat.id)[0]!.messages.length, 2);
		} finally {
			if (heldNativeKey) retiringMap?.delete(heldNativeKey);
			releaseRetiring();
		}
	});
});

// ─── TURN-7 ──────────────────────────────────────────────────────────────────

describe("TURN-7: universal turn owner fencing & aborting evicted handles on MAX_TURN_MS TTL", () => {
	it("eviction aborts Turn 1's handle, and Turn 1's late settlement cannot clobber Turn 2's liveness, handle, or live agent", async () => {
		const chat = configuredChat("TURN-7: owner fencing on TTL eviction");
		const originalNow = Date.now;
		let now = originalNow();
		Date.now = () => now;

		const fauxModel = createFauxCore({ provider: "openrouter", models: [{ id: "z-ai/glm-5.3-flash" }] }).getModel();

		let turn1Signal: AbortSignal | undefined;
		let releaseTurn1!: () => void;
		const turn1Gate = new Promise<void>((r) => { releaseTurn1 = r; });

		let releaseTurn2!: () => void;
		const turn2Gate = new Promise<void>((r) => { releaseTurn2 = r; });

		const makeDeferredEngine = (gate: Promise<void>, replyText: string, onSignal?: (s?: AbortSignal) => void): PiEngine => ({
			model: fauxModel,
			streamFn: (_model, _context, options) => {
				onSignal?.(options?.signal);
				const stream = createAssistantMessageEventStream();
				void gate.then(() => {
					const msg: AssistantMessage = {
						role: "assistant",
						api: fauxModel.api,
						provider: fauxModel.provider,
						model: fauxModel.id,
						content: [{ type: "text", text: replyText }],
						usage: {
							input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
						},
						stopReason: "stop",
						timestamp: Date.now(),
					};
					stream.push({ type: "start", partial: msg });
					stream.push({ type: "done", reason: "stop", message: msg });
					stream.end();
				});
				return stream;
			},
		});

		const engine1 = makeDeferredEngine(turn1Gate, "Stale Turn 1 reply", (s) => { turn1Signal = s; });
		const engine2 = makeDeferredEngine(turn2Gate, "Fresh Turn 2 reply");

		try {
			// Start Turn 1 (ordinary turn — NOT a preparation turn!)
			const res1 = await handleChatInput(chat.id, { type: "text", text: "Turn 1 input" }, (opts) =>
				createProberAgent({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }, { ...opts, engine: engine1 }),
			);
			assert.equal(res1.status, 200);
			const handle1 = runningTurn(chat.id);
			assert.ok(handle1);
			// Wait one tick so streamFn captures Turn 1's AbortSignal
			await new Promise((r) => setTimeout(r, 15));
			assert.ok(turn1Signal);
			assert.equal(turn1Signal.aborted, false);

			// Advance past 30-minute MAX_TURN_MS TTL and start Turn 2
			now += 31 * 60_000;
			const res2 = await handleChatInput(chat.id, { type: "text", text: "Turn 2 input" }, (opts) =>
				createProberAgent({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }, { ...opts, engine: engine2 }),
			);
			assert.equal(res2.status, 200, "Turn 2 admitted after Turn 1 TTL eviction");
			const handle2 = runningTurn(chat.id);
			assert.ok(handle2 && handle2 !== handle1, "Turn 2 installed its own handle");
			assert.equal(turn1Signal.aborted, true, "TTL eviction must abort Turn 1's evicted handle");

			// Let Turn 1 finish settling AFTER Turn 2 is live
			const turn1Stream = new Response(handle1.subscribe()).text();
			releaseTurn1();
			await turn1Stream;

			// Turn 2's ownership, handle, liveness, and live agent MUST all remain intact!
			assert.equal(isTurnRunning(chat.id), true, "Turn 1's late settle must not clear Turn 2's liveness");
			assert.equal(runningTurn(chat.id), handle2, "Turn 1's late settle must not unregister Turn 2's handle");
			assert.equal(beginTurn(chat.id, {}), false, "concurrent Turn 3 must still be blocked while Turn 2 runs");
			assert.equal(
				steerLiveChat(chat.id, { id: "steer_turn2_check", role: "user", content: "Steer into Turn 2", timestamp: Date.now() }),
				true,
				"Turn 1's late settle must not unregister Turn 2's live agent",
			);
			assert.doesNotMatch(
				JSON.stringify(chatStore.getChat(chat.id)!.messages),
				/Stale Turn 1 reply/,
				"evicted Turn 1 must not persist over Turn 2",
			);

			// Now release Turn 2 and confirm clean completion
			const turn2Stream = new Response(handle2.subscribe()).text();
			releaseTurn2();
			await turn2Stream;
			assert.equal(isTurnRunning(chat.id), false);
			assert.equal(runningTurn(chat.id), undefined);
			assert.match(JSON.stringify(chatStore.getChat(chat.id)!.messages), /Fresh Turn 2 reply/);
		} finally {
			Date.now = originalNow;
			releaseTurn1();
			releaseTurn2();
		}
	});

	it("eviction without a successor still cleans up the evicted turn's live agent on late settle", async () => {
		const chat = configuredChat("TURN-7: eviction without successor");
		const originalNow = Date.now;
		let now = originalNow();
		Date.now = () => now;

		const fauxModel = createFauxCore({ provider: "openrouter", models: [{ id: "z-ai/glm-5.3-flash" }] }).getModel();
		let release!: () => void;
		const gate = new Promise<void>((r) => { release = r; });
		let seenSignal: AbortSignal | undefined;
		const engine: PiEngine = {
			model: fauxModel,
			streamFn: (_m, _c, options) => {
				seenSignal = options?.signal;
				const stream = createAssistantMessageEventStream();
				void gate.then(() => {
					const msg: AssistantMessage = {
						role: "assistant",
						api: fauxModel.api,
						provider: fauxModel.provider,
						model: fauxModel.id,
						content: [],
						usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
						stopReason: "aborted",
						errorMessage: "Evicted",
						timestamp: Date.now(),
					};
					stream.push({ type: "error", reason: "aborted", error: msg });
					stream.end();
				});
				return stream;
			},
		};

		try {
			const res = await handleChatInput(chat.id, { type: "text", text: "Hanging turn" }, (opts) =>
				createProberAgent({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }, { ...opts, engine }),
			);
			assert.equal(res.status, 200);
			const handle = runningTurn(chat.id)!;
			await new Promise((r) => setTimeout(r, 15));
			assert.equal(seenSignal?.aborted, false);

			now += 31 * 60_000;
			assert.equal(isTurnRunning(chat.id), false, "read lazily evicts expired turn");
			assert.equal(seenSignal?.aborted, true, "eviction aborts the handle");
			assert.equal(runningTurn(chat.id), undefined, "eviction unregisters the handle");

			const done = new Response(handle.subscribe()).text();
			release();
			await done;
			assert.equal(
				steerLiveChat(chat.id, { id: "dead_agent_probe", role: "user", content: "No live agent", timestamp: Date.now() }),
				false,
				"evicted turn's dead agent was unregistered on early exit",
			);
		} finally {
			Date.now = originalNow;
			release();
		}
	});
});

// ─── TURN-8 ──────────────────────────────────────────────────────────────────

describe("TURN-8: refresh record after catalog refresh & recompute callPurpose.background after beginTurn", () => {
	it("recomputes callPurpose.background synchronously from latest record when a background wake lands during preflight", async () => {
		const p = NATIVE_SUBSCRIPTIONS[0]!;
		const model = piModels().getModels(p.providerId)[0]!;
		const chat = chatStore.createChat("TURN-8: stale callPurpose.background");
		chatStore.saveSettings(chat.id, { model: { provider: p.logicalId, id: model.id } });

		// Initial record ends in a foreground learner-caused tool batch (reconstructRequestCause === "foreground")
		const u1 = newUserMessage("Explain derivatives");
		const a1: LhMessage = {
			...fauxAssistantMessage([fauxToolCall("demo", { title: "Slope", brief: "Slope" }, { id: "c1" })], { stopReason: "toolUse" }),
			id: "m-a1",
		} as LhMessage;
		const r1: LhMessage = {
			id: "m-r1",
			role: "toolResult",
			toolCallId: "c1",
			toolName: "demo",
			content: [{ type: "text", text: "Dispatched" }],
			details: {},
			isError: false,
			timestamp: Date.now(),
		};
		chatStore.saveMessages(chat.id, [u1, a1, r1]);

		const originalSend = Object.getOwnPropertyDescriptor(process, "send");
		const originalConnected = Object.getOwnPropertyDescriptor(process, "connected");
		const origServer = process.env.LH_DESKTOP_SERVER;
		const origSecret = process.env.LH_DESKTOP_API_SECRET;
		let rev = 100;
		const makeSnapshot = (allowBackgroundUse: boolean) => ({
			statuses: NATIVE_SUBSCRIPTIONS.map((sub) => ({
				providerId: sub.providerId,
				available: true,
				connected: true,
				pending: false,
				allowBackgroundUse: sub.providerId === p.providerId ? allowBackgroundUse : true,
				connectionId: `turn8-${sub.providerId}`,
				epoch: 1,
				authorityRevision: 1,
				revision: ++rev,
			})),
			models: Object.fromEntries(NATIVE_SUBSCRIPTIONS.map((sub) => [sub.providerId, piModels().getModels(sub.providerId)])),
		});

		process.env.LH_DESKTOP_SERVER = "1";
		process.env.LH_DESKTOP_API_SECRET = "e".repeat(64);
		Object.defineProperty(process, "connected", { configurable: true, value: true });

		// Seed initial connected state with background allowed
		(process.emit as (e: string, v: unknown) => boolean)("message", {
			channel: "lh:subscriptions",
			op: "changed",
			snapshot: makeSnapshot(true),
		});

		// Intercept refreshConnectionCatalog's IPC snapshot request: while handleChatInput awaits
		// refreshConnectionCatalog, simulate a racing background wake persisting a subagent-steer
		// and toggling allowBackgroundUse OFF!
		const job = jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "bg-job" });
		const bgSteer = buildSubagentSteer(job, { brief: "Background brief", sources: [] });
		let interceptedSnapshot = false;
		Object.defineProperty(process, "send", {
			configurable: true,
			value: (raw: { channel?: string; op?: string; id?: string }) => {
				if (raw?.channel === "lh:subscriptions" && raw.op === "snapshot" && raw.id) {
					interceptedSnapshot = true;
					// Racing background wake lands on disk during the await
					const latest = chatStore.getChat(chat.id)!;
					chatStore.saveMessages(chat.id, [...latest.messages, bgSteer]);
					queueMicrotask(() => {
						(process.emit as (e: string, v: unknown) => boolean)("message", {
							channel: "lh:subscriptions",
							op: "snapshot",
							id: raw.id,
							ok: true,
							value: makeSnapshot(false),
						});
					});
					return true;
				}
				return false;
			},
		});

		let observedPurpose: boolean | undefined;
		const { engine } = scripted([fauxAssistantMessage("Continued.")], p.logicalId, model.id);
		try {
			const res = await handleChatInput(chat.id, { type: "continue" }, (opts) => {
				observedPurpose = opts.callPurpose?.background;
				return createProberAgent({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }, { ...opts, engine });
			});
			assert.equal(res.status, 200);
			const h = runningTurn(chat.id);
			if (h) await new Response(h.subscribe()).text();
			assert.equal(interceptedSnapshot, true, "refreshConnectionCatalog IPC ran");
			assert.equal(
				observedPurpose,
				true,
				"callPurpose.background must reflect the refreshed/compacted record after beginTurn (background, not stale foreground)",
			);
		} finally {
			if (originalSend) Object.defineProperty(process, "send", originalSend);
			else delete process.send;
			if (originalConnected) Object.defineProperty(process, "connected", originalConnected);
			else delete (process as { connected?: boolean }).connected;
			if (origServer === undefined) delete process.env.LH_DESKTOP_SERVER;
			else process.env.LH_DESKTOP_SERVER = origServer;
			if (origSecret === undefined) delete process.env.LH_DESKTOP_API_SECRET;
			else process.env.LH_DESKTOP_API_SECRET = origSecret;
		}
	});

	it("recomputes callPurpose.background from compactedRecord even when the background wake lands AFTER catalog refresh", async () => {
		const chat = configuredChat("TURN-8: post-refresh background wake");
		const u1 = newUserMessage("Explain integrals");
		const a1: LhMessage = {
			...fauxAssistantMessage([fauxToolCall("demo", { title: "Area", brief: "Area" }, { id: "c2" })], { stopReason: "toolUse" }),
			id: "m-t8-a1",
		} as LhMessage;
		const r1: LhMessage = {
			id: "m-t8-r1",
			role: "toolResult",
			toolCallId: "c2",
			toolName: "demo",
			content: [{ type: "text", text: "Dispatched" }],
			details: {},
			isError: false,
			timestamp: Date.now(),
		};
		chatStore.saveMessages(chat.id, [u1, a1, r1]);

		const job = jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "bg-job-2" });
		const bgSteer = buildSubagentSteer(job, { brief: "Late background brief", sources: [] });

		// Simulate a background wake committing right before compactedRecord is read
		// (after initialRecord AND refreshed already observed foreground).
		const originalGetChat = chatStore.getChat;
		let reads = 0;
		chatStore.getChat = (id) => {
			const rec = originalGetChat(id);
			if (id === chat.id && rec) {
				reads++;
				// Read 1: initialRecord, Read 2: refreshed -> still foreground;
				// Read 3+: compactedRecord -> background wake has landed!
				if (reads === 3) {
					chatStore.saveMessages(chat.id, [...rec.messages, bgSteer]);
					return originalGetChat(id);
				}
			}
			return rec;
		};

		let observedPurpose: boolean | undefined;
		const { engine } = scripted([fauxAssistantMessage("Continued after wake.")]);
		try {
			const res = await handleChatInput(chat.id, { type: "continue" }, (opts) => {
				observedPurpose = opts.callPurpose?.background;
				return createProberAgent({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }, { ...opts, engine });
			});
			assert.equal(res.status, 200);
			const h = runningTurn(chat.id);
			if (h) await new Response(h.subscribe()).text();
			assert.ok(reads >= 3);
			assert.equal(
				observedPurpose,
				true,
				"callPurpose.background must recompute synchronously from compactedRecord.messages after beginTurn",
			);
		} finally {
			chatStore.getChat = originalGetChat;
		}
	});
});

// ─── TURN-9 ──────────────────────────────────────────────────────────────────

describe("TURN-9: turn-scoped PlanTreeCell & atomic record.tree commit inside persistTurn", () => {
	function teacherChat(title: string) {
		const chat = configuredChat(title);
		const pdCall: LhMessage = {
			...fauxAssistantMessage([fauxToolCall("probe_done", { assessment: PROBE_ASSESSMENT }, { id: "pd-t9" })], { stopReason: "toolUse" }),
			id: "m-pd-t9",
		} as LhMessage;
		const pdRes: LhMessage = {
			id: "m-pd-t9-res",
			role: "toolResult",
			toolCallId: "pd-t9",
			toolName: "probe_done",
			content: [{ type: "text", text: "Concluded." }],
			details: { ok: true },
			isError: false,
			timestamp: Date.now(),
		};
		chatStore.saveMessages(chat.id, [newUserMessage("Teach me calculus"), pdCall, pdRes]);
		return chat;
	}

	it("keeps plan_init in a turn-scoped cell mid-turn (consulted by quiz + PluginQuestionLedger) and commits record.tree atomically in persistTurn", async () => {
		const chat = teacherChat("TURN-9: atomic tree commit");
		let diskTreeAfterPlanInit: unknown = "unset";
		const { engine } = scripted([
			fauxAssistantMessage(
				[fauxToolCall("plan_init", { mermaid: "graph TD\n  secant[Secant slopes] --> tangent[Tangent slopes]\n" }, { id: "plan-1" })],
				{ stopReason: "toolUse" },
			),
			() => {
				// Mid-turn, AFTER plan_init succeeded, BEFORE persistTurn runs:
				diskTreeAfterPlanInit = chatStore.getChat(chat.id)!.tree;
				return fauxAssistantMessage(
					[fauxToolCall("quiz", { ...QUIZ_Q, type: "check", nodeId: "tangent" }, { id: "q-tangent" })],
					{ stopReason: "toolUse" },
				);
			},
			fauxAssistantMessage("Should not run after valid quiz."),
		]);

		const res = await handleChatInput(chat.id, { type: "text", text: "Show plan and quiz me" }, (opts) =>
			createTeacherAgent({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }, { ...opts, engine }),
		);
		assert.equal(res.status, 200);
		const h = runningTurn(chat.id);
		if (h) await new Response(h.subscribe()).text();

		assert.equal(diskTreeAfterPlanInit, undefined, "plan_init must NOT write record.tree to disk mid-turn");
		const saved = chatStore.getChat(chat.id)!;
		assert.deepEqual(saved.tree?.nodes.map((n) => n.id), ["secant", "tangent"], "persistTurn committed record.tree atomically");
		assert.equal(danglingQuestionOf(saved.messages)?.toolCallId, "q-tangent", "same-turn quiz validated against turn-scoped PlanTreeCell");
		assert.ok(saved.messages.some((m) => m.role === "custom" && m.customType === "plan-block"), "plan-block emitted using updated tree");
	});

	it("leaves record.tree untouched on disk when persistTurn fails (zero tree/transcript desync)", async () => {
		const chat = teacherChat("TURN-9: persist failure rollback");
		const initialTree = { nodes: [{ id: "old_node", title: "Old" }], edges: [], version: 1 as const };
		chatStore.saveTree(chat.id, initialTree);

		const { engine } = scripted([
			fauxAssistantMessage(
				[fauxToolCall("plan_init", { mermaid: "graph TD\n  brand_new[Brand New]\n" }, { id: "plan-fail" })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("Here is your new plan."),
		]);

		const originalSave = chatStore.saveMessages;
		let saves = 0;
		chatStore.saveMessages = (id, messages, options) => {
			if (id === chat.id && ++saves === 2) throw new Error("synthetic persistTurn failure");
			return originalSave(id, messages, options);
		};
		try {
			const res = await handleChatInput(chat.id, { type: "text", text: "Rewrite plan" }, (opts) =>
				createTeacherAgent({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }, { ...opts, engine }),
			);
			assert.equal(res.status, 200);
			const h = runningTurn(chat.id);
			if (h) await new Response(h.subscribe()).text();
		} finally {
			chatStore.saveMessages = originalSave;
		}

		const afterFail = chatStore.getChat(chat.id)!;
		assert.deepEqual(afterFail.tree, initialTree, "record.tree must remain unchanged when persistTurn fails");
		assert.ok(!afterFail.messages.some((m) => m.role === "toolResult" && m.toolCallId === "plan-fail"));
	});

	it("PluginQuestionLedger validates same-turn teach plugin questions against the turn-scoped PlanTreeCell", async () => {
		const chat = teacherChat("TURN-9: plugin question ledger");
		const definition = preparePluginQuestionType({
			id: "code_check",
			label: "Code check",
			contractVersion: 1,
			showThinking: false,
			questionSchema: Type.Object({ prompt: Type.String() }),
			answerSchema: Type.String(),
			teach: { toolName: "plugin_code_teach", description: "Pose a teach plugin question." },
		});
		const contribution = {
			pluginId: "fixture",
			definition,
			variant: "teach" as const,
			signal: new AbortController().signal,
			requireActive() {},
		};
		let diskTreeMidTurn: unknown = "unset";
		const { engine } = scripted([
			fauxAssistantMessage(
				[fauxToolCall("plan_init", { mermaid: "graph TD\n  node_x[Node X]\n" }, { id: "plan-pql" })],
				{ stopReason: "toolUse" },
			),
			() => {
				diskTreeMidTurn = chatStore.getChat(chat.id)!.tree;
				return fauxAssistantMessage(
					[fauxToolCall("plugin_code_teach", { type: "check", nodeId: "node_x", question: "Write X", payload: { prompt: "x" } }, { id: "pq-1" })],
					{ stopReason: "toolUse" },
				);
			},
			fauxAssistantMessage("Must not run after posed plugin question."),
		]);

		const res = await handleChatInput(chat.id, { type: "text", text: "Plan and pose" }, (opts) =>
			createTeacherAgent(
				{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
				{
					...opts,
					engine,
					pluginContributions: () => ({ instructions: [], tools: [], questionTypes: [contribution] }),
				},
			),
		);
		assert.equal(res.status, 200);
		const h = runningTurn(chat.id);
		if (h) await new Response(h.subscribe()).text();

		assert.equal(diskTreeMidTurn, undefined, "disk tree still absent mid-turn");
		const saved = chatStore.getChat(chat.id)!;
		assert.deepEqual(saved.tree?.nodes.map((n) => n.id), ["node_x"]);
		assert.equal(pendingPluginQuestionOf(saved.messages)?.occurrence.toolCallId, "pq-1");
	});
});
