/**
 * Regression tests for GitHub issues #928 and #269:
 * background artifacts and research results must arrive before a question/check.
 *
 * Exercises the real server/agent pipeline (`handleChatRequest`, `createJobRunner`,
 * `deliverJobResult`, `abortJob`, `recoverStaleJobs`, `projectView`, and
 * `SubagentSteerCard`) with deterministic faux engines and fake headless SVG
 * rasterization.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type AssistantMessage, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { renderToStaticMarkup } from "react-dom/server";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-visual-before-question-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { stores } = await import("../src/server/stores.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { createTeacherTools } = await import("../src/agent/tools.ts");
const { createJobRunner, demoModelOverride, researchModelOverride, visualModelOverride } = await import("../src/agent/subagents/runner.ts");
const { headlessOverride } = await import("../src/agent/subagents/headless.ts");
const {
	abortJob,
	deliverJobResult,
	discardChatDeliveries,
	recoverStaleJobs,
	setTurnRunner,
	unregisterLiveAgent,
} = await import("../src/server/jobs.ts");
const { endTurn } = await import("../src/server/turn-liveness.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { hasUnresolvedQuestion, newAnswerResult, pendingPluginQuestionOf, pendingQuestionOf } = await import("../src/core/native-messages.ts");
const { buildSubagentSteer, steerDelivered } = await import("../src/core/contracts.ts");
const { subscribe } = await import("../src/core/events.ts");
const { projectView } = await import("../src/core/view.ts");
const { findPendingToolCall } = await import("../src/core/pending.ts");
const { preparePluginQuestionType } = await import("../src/core/plugin-questions.ts");
const { SubagentSteerCard } = await import("../components/artifacts/steer-card.tsx");
import type { PiEngine } from "../src/agent/models.ts";
import type { HeadlessApi } from "../src/agent/subagents/headless.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const SVG_TRIANGLE = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><polygon points="20,140 220,140 120,20" fill="none" stroke="black"/></svg>';
const SVG_SQUARE = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><rect x="20" y="20" width="120" height="120" fill="none" stroke="black"/></svg>';

function fakeHeadless(): HeadlessApi {
	return {
		available: () => true,
		unavailableReason: () => null,
		runDemo: async () => ({ consoleErrors: [], pageErrors: [], failedRequests: [], ok: true }),
		renderPdfPages: async () => { throw new Error("unexpected pdf render"); },
		async renderSvg() {
			const canvas = createCanvas(1, 1);
			canvas.getContext("2d").fillRect(0, 0, 1, 1);
			return canvas.toBuffer("image/png");
		},
	};
}

function fauxEngine(steps: FauxResponseStep[]): { engine: PiEngine; seenContexts: string[] } {
	const seenContexts: string[] = [];
	const wrapped = steps.map((step) => {
		if (typeof step === "function") return step;
		return (context: { messages: unknown[] }) => {
			seenContexts.push(JSON.stringify(context.messages));
			return step;
		};
	});
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(wrapped as FauxResponseStep[]);
	return { engine: { model: faux.getModel(), streamFn: faux.streamSimple }, seenContexts };
}

function scriptedVisualMaker(svg: string, notes: string, gate?: Promise<void>): PiEngine {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses([
		(async () => {
			if (gate) await gate;
			return fauxAssistantMessage(
				[fauxToolCall("write_svg", { svg }, { id: "vs_w1" })],
				{ stopReason: "toolUse" },
			);
		}) as unknown as FauxResponseStep,
		fauxAssistantMessage([fauxToolCall("render_svg", {}, { id: "vs_r1" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText(notes)]),
	]);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

function abortableVisualMaker(): PiEngine {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses([
		((_context: unknown, options: { signal?: AbortSignal } | undefined) =>
			new Promise<AssistantMessage>((resolve) => {
				const sig = options?.signal;
				if (sig?.aborted) {
					resolve(fauxAssistantMessage("aborted"));
					return;
				}
				sig?.addEventListener("abort", () => resolve(fauxAssistantMessage("aborted")), { once: true });
			})) as unknown as FauxResponseStep,
	]);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

function quizArgs(question = "What shape is shown in the figure above?") {
	return {
		type: "check" as const,
		nodeId: "geometry-basics",
		question,
		options: [
			{ label: "A triangle", value: "triangle" },
			{ label: "A circle", value: "circle" },
		],
		correctAnswer: "triangle",
		explanation: "The figure shows three sides.",
	};
}

function setupTeachingChat(title: string): string {
	const chat = stores.chatStore.createChat(title);
	createdChats.push(chat.id);
	stores.chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	stores.chatStore.saveTree(chat.id, {
		nodes: [{ id: "geometry-basics", title: "Geometry Basics" }],
		edges: [],
		version: 1,
	});
	// Seed a concluded probe so chat-handler constructs the teacher agent.
	stores.chatStore.saveMessages(chat.id, [
		{ id: "u0", role: "user", content: "Teach me geometry", timestamp: 1 } as LhMessage,
		{
			id: "a0",
			role: "assistant",
			content: [{ type: "toolCall", id: "pd_0", name: "probe_done", arguments: { assessment: { strands: [] } } as never }],
			api: "openai-completions",
			provider: "openrouter",
			model: "test",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: 2,
		} as LhMessage,
		{
			id: "r0",
			role: "toolResult",
			toolCallId: "pd_0",
			toolName: "probe_done",
			content: [{ type: "text", text: "Probe concluded." }],
			details: { ok: true },
			isError: false,
			timestamp: 3,
		} as LhMessage,
	]);
	return chat.id;
}

async function postAndDrainTurn(
	chatId: string,
	input: unknown,
	engine: PiEngine,
	runner: ReturnType<typeof createJobRunner>,
	extraOpts: Record<string, unknown> = {},
): Promise<string> {
	const req = new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input }),
	});
	const res = await handleChatRequest(req, (opts) =>
		createTeacherAgent(
			{
				chatId,
				chatStore: stores.chatStore,
				jobStore: stores.jobStore,
				spawn: (job, jobInput) => void runner.runJob(job.id, jobInput),
			},
			{
				...opts,
				...extraOpts,
				engine,
			},
		),
	);
	assert.equal(res.status, 200, `expected 200 ack, got ${res.status}`);
	const handle = runningTurn(chatId);
	if (!handle) return "";
	return new Response(handle.subscribe()).text();
}

function waitFor(cond: () => boolean, timeoutMs = 10_000, what = "condition"): Promise<void> {
	return new Promise((resolve, reject) => {
		const started = Date.now();
		const tick = () => {
			if (cond()) return resolve();
			if (Date.now() - started > timeoutMs) return reject(new Error(`timeout waiting for ${what}`));
			setTimeout(tick, 15);
		};
		tick();
	});
}

const createdChats: string[] = [];

afterEach(() => {
	visualModelOverride.current = undefined;
	demoModelOverride.current = undefined;
	researchModelOverride.current = undefined;
	headlessOverride.current = undefined;
	for (const id of createdChats.splice(0)) {
		unregisterLiveAgent(id);
		endTurn(id);
		discardChatDeliveries(id);
		stores.jobStore.deleteJobsForChat(id);
		stores.chatStore.deleteChat(id);
	}
	setTurnRunner(async () => 200);
});

after(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe("background artifacts and research before questions (#928, #269)", () => {
	it("waits for a same-batch visual job and surfaces the SVG steer BEFORE posing the quiz", async () => {
		const chatId = setupTeachingChat("Same-batch visual + quiz");
		headlessOverride.current = fakeHeadless();

		let releaseVisual!: () => void;
		const visualGate = new Promise<void>((resolve) => { releaseVisual = resolve; });
		visualModelOverride.current = scriptedVisualMaker(SVG_TRIANGLE, "Triangle ABC drawn.", visualGate);

		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		let wakes = 0;
		setTurnRunner(async (cid, input) => {
			wakes++;
			if (input.type === "steers") {
				const record = stores.chatStore.getChat(cid);
				if (record) stores.chatStore.saveMessages(cid, [...record.messages, ...input.steers.filter((s) => !steerDelivered(record.messages, s.id))]);
			}
			return 200;
		});

		const teacher = fauxEngine([
			fauxAssistantMessage(
				[
					fauxText("Let's inspect a triangle."),
					fauxToolCall("visual", { brief: "Draw triangle ABC" }, { id: "v_1" }),
					fauxToolCall("quiz", quizArgs(), { id: "q_1" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(
				[
					fauxText("Notice the three sides in the figure above."),
					fauxToolCall("quiz", quizArgs("Looking at the figure above, what shape is shown?"), { id: "q_2" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Correct!")]),
		]);

		// Release the visual maker after a short delay while the turn is running.
		const activities: string[] = [];
		const off = subscribe((event) => {
			if (event.type === "jobs-changed" && event.chatId === chatId) {
				const job = stores.jobStore.findJobByToolCallId(chatId, "v_1");
				if (job) activities.push(`${job.status}:${job.activity}`);
			}
		});
		setTimeout(() => releaseVisual(), 60);

		try {
			await postAndDrainTurn(chatId, { type: "text", text: "Show me a triangle and quiz me" }, teacher.engine, runner);
		} finally {
			off();
		}

		const job = stores.jobStore.findJobByToolCallId(chatId, "v_1");
		assert.ok(job, "visual job was created");
		assert.equal(job!.status, "done");
		assert.equal(job!.delivery?.status, "delivered", "visual steer delivery acknowledged at turn settle");

		const messages = stores.chatStore.getChat(chatId)!.messages;
		assert.equal(hasUnresolvedQuestion(messages), true, "the retry quiz is posed and waiting for learner answer");
		const pending = pendingQuestionOf(messages);
		assert.ok(pending, "pendingQuestionOf finds the posed quiz");
		assert.equal(pending!.toolCallId, "q_2", "the posed quiz is q_2 after the visual landed");

		// Verify ordering in persisted transcript: visual steer MUST precede q_2's assistant message.
		const steerIdx = messages.findIndex((m) => m.id === `steer_${job!.id}`);
		const q2MsgIdx = messages.findIndex((m) => m.id === pending!.messageId);
		assert.ok(steerIdx !== -1, "visual steer is persisted in the transcript");
		assert.ok(q2MsgIdx !== -1 && steerIdx < q2MsgIdx, "visual steer precedes the posed quiz in transcript order");

		// Verify UI projection & SubagentSteerCard rendering: SVG is visible while question is pending!
		const view = projectView(messages);
		const viewPending = findPendingToolCall(view, pending);
		assert.ok(viewPending, "question dock sees the pending quiz");
		const steerViewIdx = view.findIndex((m) => m.id === `steer_${job!.id}`);
		const quizViewIdx = view.findIndex((m) => m.id === pending!.messageId);
		assert.ok(steerViewIdx !== -1 && steerViewIdx < quizViewIdx, "figure view message precedes question message in UI");
		const cardHtml = renderToStaticMarkup(React.createElement(SubagentSteerCard, { message: view[steerViewIdx]! }));
		assert.ok(cardHtml.includes(encodeURIComponent(SVG_TRIANGLE)), "rendered UI card contains the actual SVG figure");

		// Verify live progress updates were emitted while running.
		assert.ok(activities.some((a) => a.startsWith("running:")), "live progress activity preserved while running");

		// Verify no duplicate steers and stale-job recovery does not re-deliver.
		assert.equal(messages.filter((m) => m.id === `steer_${job!.id}`).length, 1, "exactly one steer in transcript");
		const g = globalThis as { __lhWakePipeline?: { lastSweepAt: number } };
		if (g.__lhWakePipeline) g.__lhWakePipeline.lastSweepAt = 0;
		recoverStaleJobs();
		await new Promise((r) => setTimeout(r, 50));
		assert.equal(wakes, 0, "no duplicate wake turn fired");

		// Teacher context on q_2 actually received the visual steer text.
		assert.ok(teacher.seenContexts[1]?.includes("Triangle ABC drawn."), "teacher saw the visual steer before posing q_2");

		// Answering q_2 works cleanly with adjacent toolResult!
		const answer = newAnswerResult(pending!.toolCallId, pending!.tool, { selected: "triangle", correct: true });
		await postAndDrainTurn(chatId, { type: "answer", toolCallId: pending!.toolCallId, toolName: pending!.tool, answer }, teacher.engine, runner);
		assert.equal(hasUnresolvedQuestion(stores.chatStore.getChat(chatId)!.messages), false);
	});

	it("handles quiz emitted BEFORE visual in the same assistant batch ([quiz, visual])", async () => {
		const chatId = setupTeachingChat("Quiz before visual in same batch");
		headlessOverride.current = fakeHeadless();
		visualModelOverride.current = scriptedVisualMaker(SVG_TRIANGLE, "Triangle ready.");

		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		const teacher = fauxEngine([
			fauxAssistantMessage(
				[
					fauxToolCall("quiz", quizArgs("Early quiz"), { id: "q_early" }),
					fauxToolCall("visual", { brief: "Draw triangle" }, { id: "v_after" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(
				[fauxToolCall("quiz", quizArgs("Now look at the triangle."), { id: "q_after" })],
				{ stopReason: "toolUse" },
			),
		]);

		await postAndDrainTurn(chatId, { type: "text", text: "Go" }, teacher.engine, runner);

		const job = stores.jobStore.findJobByToolCallId(chatId, "v_after");
		assert.ok(job, "visual still dispatched even though quiz appeared first in the batch");
		assert.equal(job!.status, "done");
		const messages = stores.chatStore.getChat(chatId)!.messages;
		const pending = pendingQuestionOf(messages);
		assert.equal(pending?.toolCallId, "q_after");
		const steerIdx = messages.findIndex((m) => m.id === `steer_${job!.id}`);
		const qIdx = messages.findIndex((m) => m.id === pending!.messageId);
		assert.ok(steerIdx !== -1 && steerIdx < qIdx);
	});

	it("waits when a visual job from an earlier step is still running or awaiting delivery", async () => {
		const chatId = setupTeachingChat("Later-step quiz while visual running");
		headlessOverride.current = fakeHeadless();

		let releaseVisual!: () => void;
		const gate = new Promise<void>((resolve) => { releaseVisual = resolve; });
		visualModelOverride.current = scriptedVisualMaker(SVG_TRIANGLE, "Step-1 figure.", gate);

		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		const teacher = fauxEngine([
			// Step 1: dispatches visual only.
			fauxAssistantMessage(
				[fauxText("Drawing a figure."), fauxToolCall("visual", { brief: "Draw triangle" }, { id: "v_step1" })],
				{ stopReason: "toolUse" },
			),
			// Step 2: emits quiz while v_step1 is still running.
			fauxAssistantMessage(
				[fauxToolCall("quiz", quizArgs("Premature step-2 check"), { id: "q_step2" })],
				{ stopReason: "toolUse" },
			),
			// Step 3: after steer arrives, poses final quiz.
			fauxAssistantMessage(
				[fauxToolCall("quiz", quizArgs("Final step-3 check"), { id: "q_step3" })],
				{ stopReason: "toolUse" },
			),
		]);

		setTimeout(() => releaseVisual(), 80);
		await postAndDrainTurn(chatId, { type: "text", text: "Teach me" }, teacher.engine, runner);

		const job = stores.jobStore.findJobByToolCallId(chatId, "v_step1")!;
		const messages = stores.chatStore.getChat(chatId)!.messages;
		const pending = pendingQuestionOf(messages);
		assert.equal(pending?.toolCallId, "q_step3");
		const steerIdx = messages.findIndex((m) => m.id === `steer_${job.id}`);
		const q3Idx = messages.findIndex((m) => m.id === pending!.messageId);
		assert.ok(steerIdx !== -1 && steerIdx < q3Idx);
	});

	it("waits for ALL parallel visual jobs before allowing a question", async () => {
		const chatId = setupTeachingChat("Parallel visuals");
		headlessOverride.current = fakeHeadless();

		let releaseFirst!: () => void;
		let releaseSecond!: () => void;
		const gate1 = new Promise<void>((resolve) => { releaseFirst = resolve; });
		const gate2 = new Promise<void>((resolve) => { releaseSecond = resolve; });

		let makerCount = 0;
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		faux.setResponses([
			(async () => {
				const which = ++makerCount;
				await (which === 1 ? gate1 : gate2);
				return fauxAssistantMessage([fauxToolCall("write_svg", { svg: which === 1 ? SVG_TRIANGLE : SVG_SQUARE }, { id: `w_${which}` })], { stopReason: "toolUse" });
			}) as unknown as FauxResponseStep,
			fauxAssistantMessage([fauxToolCall("render_svg", {}, { id: "r_p1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("First figure ready.")]),
			// Wait: createFauxCore pops responses per call across concurrent jobs, so drive deterministic spawns below.
		]);

		// Use custom spawn that runs two distinct scripted visual makers cleanly.
		const runner1 = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		const teacher = fauxEngine([
			fauxAssistantMessage(
				[
					fauxToolCall("visual", { brief: "Triangle" }, { id: "vp_1" }),
					fauxToolCall("visual", { brief: "Square" }, { id: "vp_2" }),
					fauxToolCall("quiz", quizArgs("Compare both figures"), { id: "qp_1" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(
				[fauxToolCall("quiz", quizArgs("Both figures are visible: which has 3 sides?"), { id: "qp_2" })],
				{ stopReason: "toolUse" },
			),
		]);

		const req = new Request("http://test/api/chat", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ chatId, input: { type: "text", text: "Compare shapes" } }),
		});
		const spawnPromises: Promise<void>[] = [];
		const res = await handleChatRequest(req, (opts) =>
			createTeacherAgent(
				{
					chatId,
					chatStore: stores.chatStore,
					jobStore: stores.jobStore,
					spawn: (job, jobInput) => {
						const p = (async () => {
							if (job.toolCallId === "vp_1") await gate1;
							else await gate2;
							const svg = job.toolCallId === "vp_1" ? SVG_TRIANGLE : SVG_SQUARE;
							const notes = job.toolCallId === "vp_1" ? "Triangle ready." : "Square ready.";
							const result = { svg, notes };
							stores.jobStore.updateJob(job.id, {
								result,
								status: "done",
								activity: "finished",
								delivery: { kind: "result", status: "pending" },
							});
							const { buildSubagentSteer } = await import("../src/core/contracts.ts");
							void deliverJobResult(buildSubagentSteer(job, result));
							void runner1;
							void jobInput;
						})();
						spawnPromises.push(p);
					},
				},
				{ ...opts, engine: teacher.engine },
			),
		);
		assert.equal(res.status, 200);
		setTimeout(() => releaseFirst(), 20);
		setTimeout(() => releaseSecond(), 90);
		const handle = runningTurn(chatId);
		if (handle) await new Response(handle.subscribe()).text();
		await Promise.all(spawnPromises);

		const j1 = stores.jobStore.findJobByToolCallId(chatId, "vp_1")!;
		const j2 = stores.jobStore.findJobByToolCallId(chatId, "vp_2")!;
		const messages = stores.chatStore.getChat(chatId)!.messages;
		const pending = pendingQuestionOf(messages)!;
		assert.equal(pending.toolCallId, "qp_2");
		const s1 = messages.findIndex((m) => m.id === `steer_${j1.id}`);
		const s2 = messages.findIndex((m) => m.id === `steer_${j2.id}`);
		const qIdx = messages.findIndex((m) => m.id === pending.messageId);
		assert.ok(s1 !== -1 && s2 !== -1 && s1 < qIdx && s2 < qIdx, "both parallel figures precede qp_2");
	});

	it("handles visual job failure cleanly without hanging and lets teacher see the failure before posing", async () => {
		const chatId = setupTeachingChat("Visual failure before quiz");
		headlessOverride.current = fakeHeadless();
		// Visual maker returns no SVG -> failure result { svg: "", notes: "FAILED: ..." }
		visualModelOverride.current = scriptedVisualMakerWithNoSvg();

		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		const teacher = fauxEngine([
			fauxAssistantMessage(
				[
					fauxToolCall("visual", { brief: "Impossible figure" }, { id: "vf_1" }),
					fauxToolCall("quiz", quizArgs("Look at the figure"), { id: "qf_1" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("The figure could not be made, so let me explain in prose instead.")]),
		]);

		await postAndDrainTurn(chatId, { type: "text", text: "Draw it" }, teacher.engine, runner);

		const job = stores.jobStore.findJobByToolCallId(chatId, "vf_1")!;
		assert.equal(job.status, "error");
		assert.equal(job.delivery?.status, "delivered");
		const messages = stores.chatStore.getChat(chatId)!.messages;
		assert.equal(hasUnresolvedQuestion(messages), false, "failed visual's blocked quiz did not get posed");
		assert.ok(teacher.seenContexts[1]?.includes("The figure could not be made"), "teacher learned of the visual failure");
	});

	it("unblocks cleanly when the learner aborts the visual job via abortJob", async () => {
		const chatId = setupTeachingChat("Abort visual job while waiting");
		headlessOverride.current = fakeHeadless();
		visualModelOverride.current = abortableVisualMaker();

		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		const teacher = fauxEngine([
			fauxAssistantMessage(
				[
					fauxToolCall("visual", { brief: "Slow figure" }, { id: "va_1" }),
					fauxToolCall("quiz", quizArgs("Look at the figure"), { id: "qa_1" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Understood — the figure was aborted, continuing without it.")]),
		]);

		const turnPromise = postAndDrainTurn(chatId, { type: "text", text: "Draw and quiz" }, teacher.engine, runner);
		await waitFor(() => Boolean(stores.jobStore.findJobByToolCallId(chatId, "va_1")), 5000, "visual job created");
		const job = stores.jobStore.findJobByToolCallId(chatId, "va_1")!;

		// Give the turn a tick to reach the waiting quiz call, then abort the visual job.
		await new Promise((r) => setTimeout(r, 40));
		const aborted = abortJob(job.id);
		assert.deepEqual(aborted, { ok: true });

		await turnPromise;

		const settledJob = stores.jobStore.getJob(job.id)!;
		assert.equal(settledJob.status, "error");
		assert.equal(settledJob.error, "Aborted by learner");
		assert.equal(settledJob.delivery?.status, "delivered");

		const messages = stores.chatStore.getChat(chatId)!.messages;
		assert.equal(messages.filter((m) => m.id === `steer_${job.id}`).length, 1, "single abort steer, no duplicates");
		assert.equal(hasUnresolvedQuestion(messages), false);
		assert.ok(teacher.seenContexts[1]?.includes("aborted by the learner"), "teacher received the abort steer");
	});

	it("unblocks cleanly when the learner aborts the foreground turn while waiting for visual", async () => {
		const chatId = setupTeachingChat("Abort foreground turn while waiting");
		headlessOverride.current = fakeHeadless();

		let releaseVisual!: () => void;
		const gate = new Promise<void>((resolve) => { releaseVisual = resolve; });
		visualModelOverride.current = scriptedVisualMaker(SVG_TRIANGLE, "Late figure.", gate);

		let wakes = 0;
		setTurnRunner(async (cid, input) => {
			wakes++;
			if (input.type === "steers") {
				const record = stores.chatStore.getChat(cid);
				if (record) stores.chatStore.saveMessages(cid, [...record.messages, ...input.steers.filter((s) => !steerDelivered(record.messages, s.id))]);
			}
			return 200;
		});

		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		const teacher = fauxEngine([
			fauxAssistantMessage(
				[
					fauxToolCall("visual", { brief: "Triangle" }, { id: "vt_1" }),
					fauxToolCall("quiz", quizArgs("Wait on this"), { id: "qt_1" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Should not run after abort")]),
		]);

		const req = new Request("http://test/api/chat", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ chatId, input: { type: "text", text: "Start" } }),
		});
		const ack = await handleChatRequest(req, (opts) =>
			createTeacherAgent(
				{
					chatId,
					chatStore: stores.chatStore,
					jobStore: stores.jobStore,
					spawn: (job, jobInput) => void runner.runJob(job.id, jobInput),
				},
				{ ...opts, engine: teacher.engine },
			),
		);
		assert.equal(ack.status, 200);
		await waitFor(() => Boolean(stores.jobStore.findJobByToolCallId(chatId, "vt_1")), 5000, "visual job started");
		const handle = runningTurn(chatId)!;
		assert.ok(handle);

		await new Promise((r) => setTimeout(r, 40));
		handle.abort();
		await new Response(handle.subscribe()).text();

		assert.equal(hasUnresolvedQuestion(stores.chatStore.getChat(chatId)!.messages), false, "aborted quiz does not leave unresolved question");

		// Now let the visual job finish in the background; idle wake should fire cleanly (no hang / no duplicate).
		releaseVisual();
		const job = stores.jobStore.findJobByToolCallId(chatId, "vt_1")!;
		await waitFor(() => stores.jobStore.getJob(job.id)?.status === "done", 5000, "visual finished");
		await waitFor(() => wakes > 0, 5000, "idle wake fired after foreground abort");
		assert.equal(wakes, 1);
	});

	it("waits for a same-batch research job and surfaces the brief BEFORE posing the quiz", async () => {
		const chatId = setupTeachingChat("Research before quiz");
		let releaseResearch!: () => void;
		const gate = new Promise<void>((resolve) => { releaseResearch = resolve; });
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		faux.setResponses([
			(async () => {
				await gate;
				return fauxAssistantMessage([fauxText("Research brief: current value is 42.")]);
			}) as unknown as FauxResponseStep,
		]);
		researchModelOverride.current = { model: faux.getModel(), streamFn: faux.streamSimple };

		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		const teacher = fauxEngine([
			fauxAssistantMessage(
				[
					fauxToolCall("research", { question: "Latest value?" }, { id: "res_1" }),
					fauxToolCall("quiz", quizArgs("Premature research check"), { id: "q_res_early" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(
				[fauxToolCall("quiz", quizArgs("Using the researched value, what is it?"), { id: "q_res_after" })],
				{ stopReason: "toolUse" },
			),
		]);

		void waitFor(() => Boolean(stores.jobStore.findJobByToolCallId(chatId, "res_1")), 5000, "research job created").then(() => releaseResearch());
		await postAndDrainTurn(chatId, { type: "text", text: "Research first, then quiz" }, teacher.engine, runner);

		const job = stores.jobStore.findJobByToolCallId(chatId, "res_1")!;
		assert.equal(job.status, "done");
		assert.equal(job.delivery?.status, "delivered");
		const messages = stores.chatStore.getChat(chatId)!.messages;
		const pending = pendingQuestionOf(messages);
		assert.equal(pending?.toolCallId, "q_res_after", "only the retry quiz posed after research landed");
		const steerIdx = messages.findIndex((m) => m.id === `steer_${job.id}`);
		const qIdx = messages.findIndex((m) => m.id === pending!.messageId);
		assert.ok(steerIdx !== -1 && steerIdx < qIdx, "research brief steer precedes the posed quiz");
		assert.ok(teacher.seenContexts[1]?.includes("current value is 42"), "teacher saw the brief before retrying the quiz");
	});

	it("waits for a same-batch demo job and surfaces the demo BEFORE posing the quiz", async () => {
		const chatId = setupTeachingChat("Demo before quiz");
		headlessOverride.current = fakeHeadless();
		let releaseDemo!: () => void;
		const gate = new Promise<void>((resolve) => { releaseDemo = resolve; });
		const html = "<!doctype html><html><body><canvas id=\"c\"></canvas></body></html>";
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		faux.setResponses([
			(async () => {
				await gate;
				return fauxAssistantMessage([fauxToolCall("write_demo", { html }, { id: "dw_1" })], { stopReason: "toolUse" });
			}) as unknown as FauxResponseStep,
			fauxAssistantMessage([fauxToolCall("run_demo", {}, { id: "dr_1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Demo ready to try.")]),
		]);
		demoModelOverride.current = { model: faux.getModel(), streamFn: faux.streamSimple };

		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		const teacher = fauxEngine([
			fauxAssistantMessage(
				[
					fauxToolCall("demo", { title: "Sweep", brief: "A sweepable demo" }, { id: "demo_1" }),
					fauxToolCall("quiz", quizArgs("Premature demo check"), { id: "q_demo_early" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(
				[fauxToolCall("quiz", quizArgs("Now that you tried the demo, what changed?"), { id: "q_demo_after" })],
				{ stopReason: "toolUse" },
			),
		]);

		void waitFor(() => Boolean(stores.jobStore.findJobByToolCallId(chatId, "demo_1")), 5000, "demo job created").then(() => releaseDemo());
		await postAndDrainTurn(chatId, { type: "text", text: "Build a demo then quiz me" }, teacher.engine, runner);

		const job = stores.jobStore.findJobByToolCallId(chatId, "demo_1")!;
		assert.equal(job.status, "done");
		assert.equal(job.delivery?.status, "delivered");
		const messages = stores.chatStore.getChat(chatId)!.messages;
		const pending = pendingQuestionOf(messages);
		assert.equal(pending?.toolCallId, "q_demo_after", "only the retry quiz posed after the demo landed");
		const steerIdx = messages.findIndex((m) => m.id === `steer_${job.id}`);
		const qIdx = messages.findIndex((m) => m.id === pending!.messageId);
		assert.ok(steerIdx !== -1 && steerIdx < qIdx, "demo steer precedes the posed quiz");
		assert.ok(teacher.seenContexts[1]?.includes("is built, headlessly tested"), "teacher saw the demo result before retrying the quiz");
	});

	it("waits for visual before posing a plugin question tool too", async () => {
		const chatId = setupTeachingChat("Plugin question waits for visual");
		headlessOverride.current = fakeHeadless();
		let releaseVisual!: () => void;
		const gate = new Promise<void>((resolve) => { releaseVisual = resolve; });
		visualModelOverride.current = scriptedVisualMaker(SVG_TRIANGLE, "Plugin figure ready.", gate);

		const definition = preparePluginQuestionType({
			id: "diagram_check",
			label: "Diagram check",
			contractVersion: 1,
			showThinking: false,
			questionSchema: Type.Object({}),
			answerSchema: Type.String(),
			teach: { toolName: "plugin_diagram_check", description: "Pose a diagram check." },
		});
		const contribution = {
			pluginId: "fixture",
			definition,
			variant: "teach" as const,
			signal: new AbortController().signal,
			requireActive() {},
		};

		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		const teacher = fauxEngine([
			fauxAssistantMessage(
				[
					fauxToolCall("visual", { brief: "Draw triangle" }, { id: "vp_plugin" }),
					fauxToolCall("plugin_diagram_check", {
						type: "check",
						nodeId: "geometry-basics",
						question: "Inspect the triangle.",
						payload: {},
					}, { id: "pq_1" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(
				[
					fauxToolCall("plugin_diagram_check", {
						type: "check",
						nodeId: "geometry-basics",
						question: "Now inspect the rendered triangle.",
						payload: {},
					}, { id: "pq_2" }),
				],
				{ stopReason: "toolUse" },
			),
		]);

		setTimeout(() => releaseVisual(), 60);
		await postAndDrainTurn(
			chatId,
			{ type: "text", text: "Plugin check" },
			teacher.engine,
			runner,
			{
				pluginContributions: () => ({
					instructions: [],
					tools: [],
					questionTypes: [contribution],
				}),
			},
		);

		const job = stores.jobStore.findJobByToolCallId(chatId, "vp_plugin")!;
		const messages = stores.chatStore.getChat(chatId)!.messages;
		const pending = pendingPluginQuestionOf(messages);
		assert.ok(pending, "plugin question posed after visual");
		assert.equal(pending!.occurrence.toolCallId, "pq_2");
		const steerIdx = messages.findIndex((m) => m.id === `steer_${job.id}`);
		const pqIdx = messages.findIndex((m) => m.id === pending!.occurrence.messageId);
		assert.ok(steerIdx !== -1 && steerIdx < pqIdx, "visual steer precedes posed plugin question");
	});

	it("blocks quiz when a visual job already finished (delivery pending) and steers it before retrying", async () => {
		const chatId = setupTeachingChat("Visual finished while step streaming");
		// Simulate a visual job that finishes WHILE step 0 is streaming from the model,
		// so its steer sits in the steering queue when step 0 emits quiz.
		const job = stores.jobStore.createJob({ kind: "visual", chatId, toolCallId: "v_pre" });
		const result = { svg: SVG_SQUARE, notes: "Square ready before quiz." };

		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		const teacher = fauxEngine([
			(() => {
				stores.jobStore.updateJob(job.id, {
					result,
					status: "done",
					activity: "finished",
					delivery: { kind: "result", status: "pending" },
				});
				void deliverJobResult(buildSubagentSteer(job, result));
				return fauxAssistantMessage(
					[fauxToolCall("quiz", quizArgs("Premature quiz while steer pending"), { id: "q_pending1" })],
					{ stopReason: "toolUse" },
				);
			}) as unknown as FauxResponseStep,
			fauxAssistantMessage(
				[fauxToolCall("quiz", quizArgs("Quiz after square arrived"), { id: "q_pending2" })],
				{ stopReason: "toolUse" },
			),
		]);

		await postAndDrainTurn(chatId, { type: "text", text: "Continue" }, teacher.engine, runner);

		const messages = stores.chatStore.getChat(chatId)!.messages;
		const pending = pendingQuestionOf(messages);
		assert.equal(pending?.toolCallId, "q_pending2");
		const steerIdx = messages.findIndex((m) => m.id === `steer_${job.id}`);
		const qIdx = messages.findIndex((m) => m.id === pending!.messageId);
		assert.ok(steerIdx !== -1 && steerIdx < qIdx, "pending visual steer landed before q_pending2");
		assert.equal(stores.jobStore.getJob(job.id)!.delivery?.status, "delivered");
	});

	it("blocks quiz when a demo job already finished (delivery pending) and steers it before retrying", async () => {
		const chatId = setupTeachingChat("Demo finished while step streaming");
		const job = stores.jobStore.createJob({ kind: "demo", chatId, toolCallId: "d_pre" });
		const result = { title: "Sweep", html: "<!doctype html><html><body><p>demo</p></body></html>", tested: true as const };

		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		const teacher = fauxEngine([
			(() => {
				stores.jobStore.updateJob(job.id, {
					result,
					status: "done",
					activity: "finished",
					delivery: { kind: "result", status: "pending" },
				});
				void deliverJobResult(buildSubagentSteer(job, result));
				return fauxAssistantMessage(
					[fauxToolCall("quiz", quizArgs("Premature quiz while demo pending"), { id: "q_demo_pending1" })],
					{ stopReason: "toolUse" },
				);
			}) as unknown as FauxResponseStep,
			fauxAssistantMessage(
				[fauxToolCall("quiz", quizArgs("Quiz after the demo arrived"), { id: "q_demo_pending2" })],
				{ stopReason: "toolUse" },
			),
		]);

		await postAndDrainTurn(chatId, { type: "text", text: "Continue" }, teacher.engine, runner);

		const messages = stores.chatStore.getChat(chatId)!.messages;
		const pending = pendingQuestionOf(messages);
		assert.equal(pending?.toolCallId, "q_demo_pending2");
		const steerIdx = messages.findIndex((m) => m.id === `steer_${job.id}`);
		const qIdx = messages.findIndex((m) => m.id === pending!.messageId);
		assert.ok(steerIdx !== -1 && steerIdx < qIdx, "pending demo steer landed before q_demo_pending2");
		assert.equal(stores.jobStore.getJob(job.id)!.delivery?.status, "delivered");
	});

	it("synchronizes ask_user_question and createTeacherAgent(undefined, { tools: createTeacherTools(...) })", async () => {
		const chatId = setupTeachingChat("ask_user_question with createTeacherTools");
		headlessOverride.current = fakeHeadless();
		let releaseVisual!: () => void;
		const gate = new Promise<void>((resolve) => { releaseVisual = resolve; });
		visualModelOverride.current = scriptedVisualMaker(SVG_TRIANGLE, "Triangle for ask.", gate);

		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		const teacher = fauxEngine([
			fauxAssistantMessage(
				[
					fauxToolCall("visual", { brief: "Draw triangle" }, { id: "v_ask" }),
					fauxToolCall("ask_user_question", { question: "What do you notice in the figure?" }, { id: "ask_1" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(
				[fauxToolCall("ask_user_question", { question: "Now that the figure is here, what do you notice?" }, { id: "ask_2" })],
				{ stopReason: "toolUse" },
			),
		]);

		const tools = createTeacherTools({
			chatId,
			chatStore: stores.chatStore,
			jobStore: stores.jobStore,
			spawn: (job, jobInput) => void runner.runJob(job.id, jobInput),
		});

		setTimeout(() => releaseVisual(), 60);
		const req = new Request("http://test/api/chat", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ chatId, input: { type: "text", text: "Ask me about a figure" } }),
		});
		const res = await handleChatRequest(req, (opts) =>
			createTeacherAgent(undefined, { engine: teacher.engine, tools, messages: opts.messages }),
		);
		assert.equal(res.status, 200);
		const handle = runningTurn(chatId);
		if (handle) await new Response(handle.subscribe()).text();

		const job = stores.jobStore.findJobByToolCallId(chatId, "v_ask")!;
		assert.equal(job.status, "done");
		const messages = stores.chatStore.getChat(chatId)!.messages;
		const pending = pendingQuestionOf(messages);
		assert.equal(pending?.toolCallId, "ask_2");
		const steerIdx = messages.findIndex((m) => m.id === `steer_${job.id}`);
		const askIdx = messages.findIndex((m) => m.id === pending!.messageId);
		assert.ok(steerIdx !== -1 && steerIdx < askIdx, "visual steer precedes ask_2");
	});

	it("blocks same-batch question if an earlier visual dispatch failed synchronously", async () => {
		const chatId = setupTeachingChat("Failed visual dispatch in same batch");
		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: deliverJobResult });
		const teacher = fauxEngine([
			fauxAssistantMessage(
				[
					fauxToolCall("visual", { brief: "Annotate missing", image: "/definitely-missing-image-928.png" }, { id: "v_bad" }),
					fauxToolCall("quiz", quizArgs("Look at the missing image"), { id: "q_bad_vis" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("That image path could not be opened, so I will continue without it.")]),
		]);

		await postAndDrainTurn(chatId, { type: "text", text: "Annotate image" }, teacher.engine, runner);

		assert.equal(stores.jobStore.findJobByToolCallId(chatId, "v_bad"), null, "no job created for bad visual path");
		assert.equal(hasUnresolvedQuestion(stores.chatStore.getChat(chatId)!.messages), false, "quiz in same batch did not pose");
		assert.ok(teacher.seenContexts[1]?.includes("visual` call in this response failed"), "teacher told visual failed");
	});
});

function scriptedVisualMakerWithNoSvg(): PiEngine {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses([fauxAssistantMessage([fauxText("Cannot draw this.")])]);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}
