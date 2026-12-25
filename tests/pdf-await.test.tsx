/**
 * Regression tests for GitHub issue #1315:
 * "Teaching material can be delivered before dispatched PDF reading agents finish."
 *
 * Verifies that `pdf` tool calls await completion of the PDF reader sub-agent
 * and supply the brief (or failure/abort notice) directly in the tool result
 * before teaching continues, across teacher, prober, and practice agents,
 * while preserving live job progress visibility, parallel PDF calls, abort
 * handling, and avoiding duplicate steer / recovery replay.
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type AssistantMessage, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { JobRecord, PdfResult, SteerMessage } from "../src/core/contracts.ts";
import type { SteerInput } from "../src/core/input-events.ts";
import type { PiEngine } from "../src/agent/models.ts";
import { projectView } from "../src/core/view.ts";

// Isolate storage before importing server/store modules.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pdf-await-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const { stores } = await import("../src/server/stores.ts");
const { chatStore, jobStore } = stores;
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
const {
	abortJob,
	discardChatDeliveries,
	noteSteersDurable,
	recoverStaleJobs,
	registerLiveAgent,
	setJobRespawn,
	setTurnRunner: setRawTurnRunner,
	unregisterLiveAgent,
} = await import("../src/server/jobs.ts");
const { activityFeed } = await import("../src/server/observability.ts");
const { createJobRunner, pdfModelOverride } = await import("../src/agent/subagents/runner.ts");
const { isJobLive, unregisterJobAbort } = await import("../src/agent/subagents/aborts.ts");
const { toolTimeoutMs } = await import("../src/agent/tool-execute.ts");
const { createProberAgent, createTeacherAgent, createPracticeAgent, composeInstructions } = await import("../src/agent/teacher-agent.ts");
const { createProberTools, createTeacherTools } = await import("../src/agent/tools.ts");
const { practiceTools } = await import("../src/agent/tools/practice.ts");
const { PdfJobCard } = await import("../components/artifacts/job-card.tsx");
const { ToolPartRenderer, transcriptToolPresentation } = await import("../components/plugin-renderers.tsx");
const { JobsContext } = await import("../components/jobs-context.ts");

const PDF_FIXTURE = path.join(import.meta.dirname, "fixtures", "sample-3page.pdf");
const BAD_PDF_FIXTURE = path.join(import.meta.dirname, "fixtures", "not-a-pdf.txt");

const createdChats: string[] = [];
const createdJobs: string[] = [];

function fauxEngine(steps: FauxResponseStep[]): PiEngine {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

function abortableStep(): FauxResponseStep {
	return ((_context: unknown, options: { signal?: AbortSignal } | undefined) =>
		new Promise<AssistantMessage>((resolve) => {
			const sig = options?.signal;
			if (sig?.aborted) {
				resolve(fauxAssistantMessage("aborted"));
				return;
			}
			sig?.addEventListener("abort", () => resolve(fauxAssistantMessage("aborted")), { once: true });
		})) as unknown as FauxResponseStep;
}

function post(chatId: string, input: unknown): Request {
	return new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input }),
	});
}

async function drainTurn(req: Request, factory: Parameters<typeof handleChatRequest>[1]): Promise<string> {
	const cloned = req.clone();
	const ack = await handleChatRequest(req, factory);
	if (ack.status !== 200) {
		assert.fail(`expected 200 ack, got ${ack.status}: ${await ack.text()}`);
	}
	const { chatId } = (await cloned.json()) as { chatId: string };
	const handle = runningTurn(chatId);
	if (!handle) return "";
	return new Response(handle.subscribe()).text();
}

function waitFor(cond: () => boolean, timeoutMs = 15_000, what = "condition"): Promise<void> {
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

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function createChat(kind: "lesson" | "practice" = "lesson", concludedProbe = true): string {
	const chat = chatStore.createChat("Test: pdf await", kind === "practice" ? "practice" : undefined);
	createdChats.push(chat.id);
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	if (kind === "lesson" && concludedProbe) {
		chatStore.saveMessages(chat.id, [
			{ id: "u0", role: "user", content: "teach me from my pdf", timestamp: 1 } as never,
			{
				id: "a0",
				role: "assistant",
				content: [{ type: "toolCall", id: "call-pd", name: "probe_done", arguments: { summary: "ready" } as never }],
				api: "openai-completions",
				provider: "openrouter",
				model: "test",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				stopReason: "toolUse",
				timestamp: 1,
			} as never,
			{
				id: "r0",
				role: "toolResult",
				toolCallId: "call-pd",
				toolName: "probe_done",
				content: [{ type: "text", text: "Probe complete." }],
				details: { ok: true },
				isError: false,
				timestamp: 1,
			} as never,
		]);
	}
	return chat.id;
}

afterEach(() => {
	toolTimeoutMs.current = 30_000;
	pdfModelOverride.current = undefined;
	for (const id of createdJobs.splice(0)) {
		try {
			const job = jobStore.getJob(id);
			if (job && job.status === "running") {
				jobStore.updateJob(id, { status: "done", activity: "settled (fence)" });
			}
			unregisterJobAbort(id);
		} catch {
			/* ignore */
		}
	}
	for (const id of createdChats.splice(0)) {
		unregisterLiveAgent(id);
		discardChatDeliveries(id);
		jobStore.deleteJobsForChat(id);
		chatStore.deleteChat(id);
	}
	setJobRespawn(() => {});
	setRawTurnRunner(async () => 200);
});

after(() => {
	fs.rmSync(directory, { recursive: true, force: true });
});

describe("issue #1315: awaited PDF reading agents", () => {
	it("teacher awaits the pdf reader and sees the full brief before outputting learning material, with no duplicate steer", async () => {
		const chatId = createChat("lesson", true);
		const steers: SteerMessage[] = [];
		let wakeCalls = 0;
		setRawTurnRunner(async (_cid, input) => {
			if (input.type === "steers") wakeCalls++;
			return 200;
		});

		const runner = createJobRunner({
			chatStore,
			jobStore,
			deliver: async (steer) => {
				steers.push(steer);
			},
		});

		let readerFinished = false;
		const seenToolResults: string[] = [];
		let readerFinishedBeforeTeacherResumed = false;

		pdfModelOverride.current = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_info", {}, { id: "pi1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "1-2" }, { id: "pe1" })], { stopReason: "toolUse" }),
			(async () => {
				await delay(60);
				readerFinished = true;
				return fauxAssistantMessage([fauxText("The integral of x dx is x^2/2 + C (p. 1). Pages consulted: 1, 2")]);
			}) as unknown as FauxResponseStep,
		]);

		const teacherEngine = fauxEngine([
			fauxAssistantMessage(
				[fauxToolCall("pdf", { path: PDF_FIXTURE, question: "What is the integral formula?" }, { id: "call-pdf-1" })],
				{ stopReason: "toolUse" },
			),
			((context: { messages: Array<{ role: string; content: unknown }> }) => {
				readerFinishedBeforeTeacherResumed = readerFinished;
				for (const m of context.messages) {
					if (m.role === "toolResult") seenToolResults.push(JSON.stringify(m.content));
				}
				return fauxAssistantMessage([
					fauxText("Grounded in your PDF (p. 1): the integral of x dx is x^2/2 + C."),
				]);
			}) as unknown as FauxResponseStep,
		]);

		const tools = createTeacherTools({
			chatId,
			chatStore,
			jobStore,
			spawn: (job, input, opts) => {
				createdJobs.push(job.id);
				return runner.runJob(job.id, input, opts);
			},
		});

		const body = await drainTurn(
			post(chatId, { type: "text", text: "Teach me the formula in the PDF" }),
			(opts) => createTeacherAgent(undefined, { engine: teacherEngine, tools, messages: opts.messages }),
		);

		assert.equal(readerFinishedBeforeTeacherResumed, true, "PDF reader finished BEFORE teacher resumed to write material");
		assert.ok(seenToolResults.some((t) => t.includes("x^2/2 + C (p. 1)")), "teacher saw the PDF brief in the tool result");
		assert.ok(!seenToolResults.some((t) => t.includes("fire-and-forget")), "tool result is not a fire-and-forget ack");
		assert.ok(body.includes("Grounded in your PDF (p. 1)"), "teaching output is grounded in the PDF brief");

		const job = jobStore.findJobByToolCallId(chatId, "call-pdf-1")!;
		assert.ok(job, "job record created");
		assert.equal(job.status, "done");
		assert.equal(job.activity, "finished");
		assert.deepEqual(job.delivery, { kind: "result", status: "delivered" });
		assert.ok((job.usage?.steps ?? 0) >= 3, "reader step usage tracked");

		// No duplicate steer or recovery replay
		assert.equal(steers.length, 0, "no duplicate steer emitted for inline pdf tool");
		const persisted = chatStore.getChat(chatId)!.messages;
		assert.equal(persisted.some((m) => m.role === "custom" && m.customType === "subagent-steer"), false, "no subagent-steer marker in transcript");

		// Registering a subsequent live agent or running stale-job sweep must not replay a steer
		const handed: SteerMessage[] = [];
		registerLiveAgent(chatId, { steer: (m: SteerMessage) => handed.push(m) } as never);
		unregisterLiveAgent(chatId);
		const g = globalThis as { __lhWakePipeline?: { lastSweepAt: number } };
		if (g.__lhWakePipeline) g.__lhWakePipeline.lastSweepAt = 0;
		recoverStaleJobs();
		await delay(50);
		assert.equal(handed.length, 0, "no pending steer handed to next live agent");
		assert.equal(wakeCalls, 0, "no wake turn fired");
	});

	it("prober and practice agents also await pdf reader completion before continuing", async () => {
		for (const mode of ["prober", "practice"] as const) {
			const chatId = createChat(mode === "practice" ? "practice" : "lesson", false);
			const steers: SteerMessage[] = [];
			const runner = createJobRunner({
				chatStore,
				jobStore,
				deliver: async (s) => { steers.push(s); },
			});
			pdfModelOverride.current = fauxEngine([
				fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "1" }, { id: "pe" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("Page 1 defines integration by parts (p. 1).")]),
			]);

			let sawBrief = false;
			const agentEngine = fauxEngine([
				fauxAssistantMessage(
					[fauxToolCall("pdf", { path: PDF_FIXTURE, question: "What is on page 1?" }, { id: `call-${mode}` })],
					{ stopReason: "toolUse" },
				),
				((context: { messages: Array<{ role: string; content: unknown }> }) => {
					sawBrief = context.messages.some(
						(m) => m.role === "toolResult" && JSON.stringify(m.content).includes("integration by parts (p. 1)"),
					);
					return fauxAssistantMessage([fauxText(`Checked ${mode} brief.`)]);
				}) as unknown as FauxResponseStep,
			]);

			const factory: Parameters<typeof handleChatRequest>[1] = (opts) => {
				if (mode === "prober") {
					return createProberAgent({
						chatId,
						chatStore,
						deliver: () => {},
						jobStore,
						spawn: (job, input, spawnOpts) => {
							createdJobs.push(job.id);
							return runner.runJob(job.id, input, spawnOpts);
						},
					}, { engine: agentEngine, messages: opts.messages });
				}
				const tools = practiceTools({
					chatId,
					chatStore,
					jobs: {
						chatId,
						jobStore,
						spawn: (job, input, spawnOpts) => {
							createdJobs.push(job.id);
							return runner.runJob(job.id, input, spawnOpts);
						},
					},
				});
				return createPracticeAgent({ chatId, chatStore }, { engine: agentEngine, tools, messages: opts.messages });
			};

			await drainTurn(post(chatId, { type: "text", text: "check my pdf" }), factory);
			assert.equal(sawBrief, true, `${mode} saw the PDF brief before continuing`);
			assert.equal(steers.length, 0, `${mode} did not emit a duplicate steer`);
		}
	});

	it("parallel pdf tool calls execute concurrently and all finish before teacher continues", async () => {
		const chatId = createChat("lesson", true);
		const steers: SteerMessage[] = [];
		const runner = createJobRunner({
			chatStore,
			jobStore,
			deliver: async (s) => { steers.push(s); },
		});

		let startedCount = 0;
		let bothRunningConcurrently = false;
		let resolveGate!: () => void;
		const bothStarted = new Promise<void>((r) => { resolveGate = r; });

		// Two sequential engines: each pdf call gets one pdf_extract + one brief.
		// Using one shared fauxEngine queue is order-dependent under concurrency, so
		// use a custom streamFn that tracks concurrent readers.
		let readerIdx = 0;
		const customStreamFn = (model: unknown, context: { messages: Array<{ role: string }> }) => {
			// Distinguish first model turn (has 1 user message) vs second (after pdf_extract toolResult)
			const hasToolResult = context.messages.some((m) => m.role === "toolResult");
			if (!hasToolResult) {
				const myIdx = ++readerIdx;
				if (myIdx === 2) {
					bothRunningConcurrently = startedCount === 1;
					resolveGate();
				}
				startedCount++;
				const faux = createFauxCore({});
				faux.setResponses([
					fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: `${myIdx}` }, { id: `ex-${myIdx}` })], { stopReason: "toolUse" }),
				]);
				return faux.streamSimple(model as never, context as never);
			}
			// Second turn: wait until BOTH readers started so concurrency is proven!
			const faux = createFauxCore({});
			faux.setResponses([
				(async () => {
					await bothStarted;
					const text = JSON.stringify(context.messages);
					const page = text.includes("Page 1") && !text.includes("Page 2") ? "1" : "2";
					return fauxAssistantMessage([fauxText(`Brief for section ${page} (p. ${page}).`)]);
				}) as unknown as FauxResponseStep,
			]);
			return faux.streamSimple(model as never, context as never);
		};
		const baseFaux = createFauxCore({});
		pdfModelOverride.current = { model: baseFaux.getModel(), streamFn: customStreamFn as never };

		let sawBothBriefs = false;
		const teacherEngine = fauxEngine([
			fauxAssistantMessage(
				[
					fauxToolCall("pdf", { path: PDF_FIXTURE, question: "Question A" }, { id: "call-p1" }),
					fauxToolCall("pdf", { path: PDF_FIXTURE, question: "Question B" }, { id: "call-p2" }),
				],
				{ stopReason: "toolUse" },
			),
			((context: { messages: Array<{ role: string; toolName?: string; content: unknown }> }) => {
				const pdfResults = context.messages.filter((m) => m.role === "toolResult" && m.toolName === "pdf");
				const toolTexts = pdfResults.map((m) => JSON.stringify(m.content)).join("\n");
				sawBothBriefs = pdfResults.length === 2 && toolTexts.includes("Brief for section 1") && toolTexts.includes("Brief for section 2");
				return fauxAssistantMessage([fauxText("Synthesized both PDF sections.")]);
			}) as unknown as FauxResponseStep,
		]);

		const tools = createTeacherTools({
			chatId,
			chatStore,
			jobStore,
			spawn: (job, input, opts) => {
				createdJobs.push(job.id);
				return runner.runJob(job.id, input, opts);
			},
		});

		const body = await drainTurn(
			post(chatId, { type: "text", text: "Read both parts" }),
			(opts) => createTeacherAgent(undefined, { engine: teacherEngine, tools, messages: opts.messages }),
		);

		assert.equal(bothRunningConcurrently, true, "both pdf readers ran concurrently");
		assert.equal(sawBothBriefs, true, "teacher received both briefs before continuing");
		assert.ok(body.includes("Synthesized both PDF sections."));
		assert.equal(steers.length, 0);
	});

	it("preserves live job progress visibility and activity feed while pdf reader runs", async () => {
		const chatId = createChat("lesson", true);
		const runner = createJobRunner({ chatStore, jobStore, deliver: async () => {} });

		let releaseReader!: () => void;
		const holdReader = new Promise<void>((r) => { releaseReader = r; });
		const seenActivities: string[] = [];

		pdfModelOverride.current = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_info", {}, { id: "pi" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "1" }, { id: "pe" })], { stopReason: "toolUse" }),
			(async () => {
				const job = jobStore.findJobByToolCallId(chatId, "call-vis")!;
				seenActivities.push(job.activity);
				assert.equal(job.status, "running");
				assert.ok(activityFeed().jobs.some((j) => j.id === job.id), "running pdf job appears in activityFeed");
				await holdReader;
				return fauxAssistantMessage([fauxText("Page 1 summary (p. 1).")]);
			}) as unknown as FauxResponseStep,
		]);

		const teacherEngine = fauxEngine([
			fauxAssistantMessage(
				[fauxToolCall("pdf", { path: PDF_FIXTURE, question: "Summarize" }, { id: "call-vis" })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Done teaching.")]),
		]);

		const tools = createTeacherTools({
			chatId,
			chatStore,
			jobStore,
			spawn: (job, input, opts) => {
				createdJobs.push(job.id);
				return runner.runJob(job.id, input, opts);
			},
		});

		const turnPromise = drainTurn(
			post(chatId, { type: "text", text: "Read pdf" }),
			(opts) => createTeacherAgent(undefined, { engine: teacherEngine, tools, messages: opts.messages }),
		);

		await waitFor(() => {
			const j = jobStore.findJobByToolCallId(chatId, "call-vis");
			return Boolean(j && j.status === "running" && j.activity.startsWith("pdf_extract:"));
		}, 8000, "live pdf_extract activity update");

		const runningJob = jobStore.findJobByToolCallId(chatId, "call-vis")!;
		assert.ok((runningJob.usage?.steps ?? 0) >= 2, "usage steps update live during run");
		releaseReader();
		await turnPromise;

		assert.ok(seenActivities.some((a) => a.startsWith("pdf_extract:")));
		assert.equal(jobStore.getJob(runningJob.id)!.status, "done");
	});

	it("returns clear failure message on reader failure or BYOK missing model without hanging or steering", async () => {
		// 1. Reader failure (unreadable file)
		const chat1 = createChat("lesson", true);
		const steers1: SteerMessage[] = [];
		const runner1 = createJobRunner({ chatStore, jobStore, deliver: async (s) => { steers1.push(s); } });
		pdfModelOverride.current = fauxEngine([]);

		let seenFailure = "";
		const teacher1 = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf", { path: BAD_PDF_FIXTURE, question: "q" }, { id: "call-fail" })], { stopReason: "toolUse" }),
			((ctx: { messages: Array<{ role: string; content: unknown }> }) => {
				seenFailure = JSON.stringify(ctx.messages.filter((m) => m.role === "toolResult").map((m) => m.content));
				return fauxAssistantMessage([fauxText("Could not read that file.")]);
			}) as unknown as FauxResponseStep,
		]);
		const tools1 = createTeacherTools({
			chatId: chat1,
			chatStore,
			jobStore,
			spawn: (job, input, opts) => {
				createdJobs.push(job.id);
				return runner1.runJob(job.id, input, opts);
			},
		});
		await drainTurn(
			post(chat1, { type: "text", text: "read bad pdf" }),
			(opts) => createTeacherAgent(undefined, { engine: teacher1, tools: tools1, messages: opts.messages }),
		);
		assert.match(seenFailure, /PDF failed:/);
		assert.equal(steers1.length, 0);
		assert.equal(jobStore.findJobByToolCallId(chat1, "call-fail")!.status, "error");
		assert.equal(jobStore.findJobByToolCallId(chat1, "call-fail")!.delivery?.status, "delivered");

		// 2. BYOK missing model refusal
		pdfModelOverride.current = undefined;
		const chat2 = createChat("lesson", true);
		const steers2: SteerMessage[] = [];
		const runner2 = createJobRunner({ chatStore, jobStore, deliver: async (s) => { steers2.push(s); } });
		let seenByok = "";
		const teacher2 = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf", { path: PDF_FIXTURE, question: "q" }, { id: "call-byok" })], { stopReason: "toolUse" }),
			((ctx: { messages: Array<{ role: string; content: unknown }> }) => {
				seenByok = JSON.stringify(ctx.messages.filter((m) => m.role === "toolResult").map((m) => m.content));
				return fauxAssistantMessage([fauxText("Models not configured.")]);
			}) as unknown as FauxResponseStep,
		]);
		const tools2 = createTeacherTools({
			chatId: chat2,
			chatStore,
			jobStore,
			spawn: (job, input, opts) => {
				createdJobs.push(job.id);
				return runner2.runJob(job.id, input, opts);
			},
		});
		await drainTurn(
			post(chat2, { type: "text", text: "read pdf" }),
			(opts) => createTeacherAgent(undefined, { engine: teacher2, tools: tools2, messages: opts.messages }),
		);
		assert.match(seenByok, /No model configured/);
		assert.equal(steers2.length, 0);
		assert.equal(jobStore.findJobByToolCallId(chat2, "call-byok")!.status, "error");
		assert.equal(jobStore.findJobByToolCallId(chat2, "call-byok")!.delivery?.status, "delivered");
	});

	it("abortJob during awaited pdf resolves the tool cleanly with an abort notice and sends no duplicate abort steer", async () => {
		const chatId = createChat("lesson", true);
		const steers: SteerMessage[] = [];
		let wakeCalls = 0;
		setRawTurnRunner(async () => { wakeCalls++; return 200; });

		const runner = createJobRunner({
			chatStore,
			jobStore,
			deliver: async (s) => { steers.push(s); },
		});

		pdfModelOverride.current = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_info", {}, { id: "pi" })], { stopReason: "toolUse" }),
			abortableStep(),
		]);

		let seenAbortNotice = "";
		const teacherEngine = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf", { path: PDF_FIXTURE, question: "Read" }, { id: "call-abort-job" })], { stopReason: "toolUse" }),
			((ctx: { messages: Array<{ role: string; content: unknown }> }) => {
				seenAbortNotice = JSON.stringify(ctx.messages.filter((m) => m.role === "toolResult").map((m) => m.content));
				return fauxAssistantMessage([fauxText("Understood, I stopped reading the PDF.")]);
			}) as unknown as FauxResponseStep,
		]);

		const tools = createTeacherTools({
			chatId,
			chatStore,
			jobStore,
			spawn: (job, input, opts) => {
				createdJobs.push(job.id);
				return runner.runJob(job.id, input, opts);
			},
		});

		const turnPromise = drainTurn(
			post(chatId, { type: "text", text: "Read this" }),
			(opts) => createTeacherAgent(undefined, { engine: teacherEngine, tools, messages: opts.messages }),
		);

		await waitFor(() => {
			const j = jobStore.findJobByToolCallId(chatId, "call-abort-job");
			return Boolean(j && j.status === "running" && (j.usage?.steps ?? 0) >= 1 && isJobLive(j.id));
		}, 8000, "pdf job running with 1 step");

		const job = jobStore.findJobByToolCallId(chatId, "call-abort-job")!;
		const outcome = abortJob(job.id);
		assert.deepEqual(outcome, { ok: true });

		const body = await turnPromise;
		assert.ok(body.includes("Understood, I stopped reading the PDF."));
		assert.match(seenAbortNotice, /aborted by the learner/i);

		const abortedJob = jobStore.getJob(job.id)!;
		assert.equal(abortedJob.status, "error");
		assert.equal(abortedJob.error, "Aborted by learner");
		assert.equal(abortedJob.activity, "aborted");
		assert.equal(abortedJob.usage?.steps, 1, "completed step usage survived abort");
		assert.equal(abortedJob.delivery?.status, "delivered");
		assert.equal(steers.length, 0);
		assert.equal(wakeCalls, 0, "no duplicate abort wake turn");
	});

	it("aborting the foreground turn aborts the in-flight awaited pdf job and leaves no orphan", async () => {
		const chatId = createChat("lesson", true);
		let wakeCalls = 0;
		setRawTurnRunner(async () => { wakeCalls++; return 200; });

		const runner = createJobRunner({
			chatStore,
			jobStore,
			deliver: async () => { assert.fail("aborted turn must not deliver steer"); },
		});

		pdfModelOverride.current = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_info", {}, { id: "pi" })], { stopReason: "toolUse" }),
			abortableStep(),
		]);

		const teacherEngine = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf", { path: PDF_FIXTURE, question: "Read" }, { id: "call-abort-turn" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("never reached")]),
		]);

		const tools = createTeacherTools({
			chatId,
			chatStore,
			jobStore,
			spawn: (job, input, opts) => {
				createdJobs.push(job.id);
				return runner.runJob(job.id, input, opts);
			},
		});

		const turnPromise = drainTurn(
			post(chatId, { type: "text", text: "Read this" }),
			(opts) => createTeacherAgent(undefined, { engine: teacherEngine, tools, messages: opts.messages }),
		);

		await waitFor(() => {
			const j = jobStore.findJobByToolCallId(chatId, "call-abort-turn");
			return Boolean(j && j.status === "running" && isJobLive(j.id));
		}, 8000, "pdf job live inside turn");

		const job = jobStore.findJobByToolCallId(chatId, "call-abort-turn")!;
		const handle = runningTurn(chatId);
		assert.ok(handle, "turn handle active");
		handle.abort();

		await turnPromise;
		await waitFor(() => !isTurnRunning(chatId) && !isJobLive(job.id), 8000, "turn and job settled");

		const settled = jobStore.getJob(job.id)!;
		assert.equal(settled.status, "error");
		assert.equal(settled.delivery?.status, "delivered");

		// Stale sweep must not respawn an aborted inline job
		let respawned = false;
		setJobRespawn(() => { respawned = true; });
		const g = globalThis as { __lhWakePipeline?: { lastSweepAt: number } };
		if (g.__lhWakePipeline) g.__lhWakePipeline.lastSweepAt = 0;
		recoverStaleJobs();
		await delay(50);
		assert.equal(respawned, false);
		assert.equal(wakeCalls, 0);
	});

	it("prompts describe awaited pdf behavior instead of fire-and-forget", () => {
		const teacherPrompt = composeInstructions("teacher");
		const start = teacherPrompt.indexOf("## Learner source files");
		const end = teacherPrompt.indexOf("\n---", start);
		const pdfSection = teacherPrompt.slice(start, end === -1 ? undefined : end);
		assert.ok(!/fire-and-forget/i.test(pdfSection), "teacher 40-jobs PDF section no longer instructs fire-and-forget");
		assert.match(pdfSection, /waits to return a brief with page citations/i);
	});

	it("UI renders live activity during input-streaming and inline brief/failure/abort once settled", () => {
		const runningJob: JobRecord = {
			id: "jp_live",
			kind: "pdf",
			chatId: "c1",
			toolCallId: "call-ui-1",
			status: "running",
			activity: "pdf_extract: 1-2",
			createdAt: new Date(Date.now() - 2000).toISOString(),
			updatedAt: new Date().toISOString(),
		};

		const liveHtml = renderToStaticMarkup(
			<JobsContext.Provider value={[runningJob]}>
				<ToolPartRenderer part={{ type: "tool-pdf", state: "input-streaming", toolCallId: "call-ui-1", input: { path: "doc.pdf", question: "q" } }} />
			</JobsContext.Provider>,
		);
		assert.match(liveHtml, /PDF reader/);
		assert.match(liveHtml, /pdf_extract: 1-2/);

		const pdfResult: PdfResult = {
			path: "/tmp/doc.pdf",
			question: "q",
			brief: "The key theorem is on page 2 (p. 2).",
			pagesRead: [2],
			pagesConsulted: [1, 2],
		};
		const doneHtml = renderToStaticMarkup(
			<JobsContext.Provider value={[{ ...runningJob, status: "done" }]}>
				<PdfJobCard part={{ type: "tool-pdf", state: "output-available", toolCallId: "call-ui-1", input: {}, output: pdfResult }} />
			</JobsContext.Provider>,
		);
		assert.match(doneHtml, /pdf-complete-badge/);
		assert.match(doneHtml, /read 1 page/);
		assert.match(doneHtml, /key theorem is on page 2/);

		const failResult: PdfResult = {
			path: "/tmp/doc.pdf",
			question: "q",
			brief: "PDF failed: unreadable",
			pagesRead: [],
			pagesConsulted: [],
		};
		const failHtml = renderToStaticMarkup(
			<JobsContext.Provider value={[{ ...runningJob, status: "error", error: "unreadable" }]}>
				<PdfJobCard part={{ type: "tool-pdf", state: "output-available", toolCallId: "call-ui-1", input: {}, output: failResult }} />
			</JobsContext.Provider>,
		);
		assert.match(failHtml, /pdf-brief-card/);
		assert.match(failHtml, /failed/);

		const abortedHtml = renderToStaticMarkup(
			<JobsContext.Provider value={[{ ...runningJob, status: "error", error: "Aborted by learner" }]}>
				<PdfJobCard part={{ type: "tool-pdf", state: "output-available", toolCallId: "call-ui-1", input: {}, output: { aborted: true } }} />
			</JobsContext.Provider>,
		);
		assert.match(abortedHtml, /job-aborted-badge/);
		assert.match(abortedHtml, /aborted by the learner/);

		// Pressing Stop mid-read settles the part as output-error ("Operation aborted");
		// PdfJobCard still renders AbortedBadge both live and after reload.
		const stopErrorHtml = renderToStaticMarkup(
			<JobsContext.Provider value={[{ ...runningJob, status: "error", error: "Aborted by learner" }]}>
				<PdfJobCard part={{ type: "tool-pdf", state: "output-error", toolCallId: "call-ui-1", input: {}, errorText: "Operation aborted" }} />
			</JobsContext.Provider>,
		);
		assert.match(stopErrorHtml, /job-aborted-badge/);
		assert.match(stopErrorHtml, /aborted by the learner/);
		// The transcript renders tool parts through ToolPartRenderer, which must
		// not hide the settled aborted call.
		const stopErrorTranscriptHtml = renderToStaticMarkup(
			<JobsContext.Provider value={[{ ...runningJob, status: "error", error: "Aborted by learner" }]}>
				<ToolPartRenderer part={{ type: "tool-pdf", state: "output-error", toolCallId: "call-ui-1", input: {}, errorText: "Operation aborted" }} />
			</JobsContext.Provider>,
		);
		assert.match(stopErrorTranscriptHtml, /job-aborted-badge/);
		assert.equal(transcriptToolPresentation({ type: "tool-pdf", state: "output-error", toolCallId: "call-ui-1", input: {}, errorText: "Operation aborted" }).visibility, "work");
		assert.equal(transcriptToolPresentation({ type: "tool-pdf", state: "output-error", toolCallId: "call-ui-missing", input: {}, errorText: "Cannot open PDF /gone.pdf: no such file" }).visibility, null);

		// Admission path error (not an abort) does not falsely render AbortedBadge.
		const admissionErrorHtml = renderToStaticMarkup(
			<JobsContext.Provider value={[]}>
				<PdfJobCard part={{ type: "tool-pdf", state: "output-error", toolCallId: "call-ui-missing", input: {}, errorText: "Cannot open PDF /gone.pdf: no such file" }} />
			</JobsContext.Provider>,
		);
		assert.equal(admissionErrorHtml, "");

		const byokResult: PdfResult = {
			path: "/tmp/doc.pdf",
			question: "q",
			brief: "PDF failed: No model configured — set up your models first (missing: vision)",
			pagesRead: [],
			pagesConsulted: [],
		};
		const byokHtml = renderToStaticMarkup(
			<JobsContext.Provider value={[{ ...runningJob, status: "error", error: "No model configured — set up your models first (missing: vision)" }]}>
				<PdfJobCard part={{ type: "tool-pdf", state: "output-available", toolCallId: "call-ui-1", input: {}, output: byokResult }} />
			</JobsContext.Provider>,
		);
		assert.match(byokHtml, /dispatch-refused/);
		assert.match(byokHtml, /needs model setup/);
	});

	it("awaited pdf does not hit the 30s per-call toolTimeoutMs guard", async () => {
		toolTimeoutMs.current = 20;
		const chatId = createChat("lesson", true);
		const runner = createJobRunner({ chatStore, jobStore, deliver: async () => {} });
		pdfModelOverride.current = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "1" }, { id: "pe" })], { stopReason: "toolUse" }),
			(async () => {
				await delay(60);
				return fauxAssistantMessage([fauxText("Completed past toolTimeoutMs (p. 1).")]);
			}) as unknown as FauxResponseStep,
		]);
		const tools = createTeacherTools({
			chatId,
			chatStore,
			jobStore,
			spawn: (job, input, opts) => {
				createdJobs.push(job.id);
				return runner.runJob(job.id, input, opts);
			},
		});
		const result = await tools.pdf!.execute!("call-no-timeout", { path: PDF_FIXTURE, question: "q" });
		assert.equal(result.isError, undefined);
		assert.match((result.content[0] as { text: string }).text, /Completed past toolTimeoutMs \(p\. 1\)\./);
	});

	it("reused tool-call ids never return an earlier PDF or research brief", async () => {
		const chatId = createChat("lesson", true);
		const runner = createJobRunner({ chatStore, jobStore, deliver: async () => {} });
		// Seed a prior research job using the same raw provider id "call_0".
		const researchJob = jobStore.createJob({
			kind: "research",
			chatId,
			toolCallId: "call_0",
			input: { question: "unrelated research" },
		});
		createdJobs.push(researchJob.id);
		jobStore.updateJob(researchJob.id, {
			status: "done",
			activity: "finished",
			result: { brief: "RESEARCH-BRIEF: unrelated", sources: [] },
			delivery: { kind: "result", status: "delivered" },
		});

		const tools = createTeacherTools({
			chatId,
			chatStore,
			jobStore,
			spawn: (job, input, opts) => {
				createdJobs.push(job.id);
				return runner.runJob(job.id, input, opts);
			},
		});
		let seen = "";
		const ask = async (question: string, brief: string) => {
			pdfModelOverride.current = fauxEngine([
				fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "1" }, { id: "pe" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText(brief)]),
			]);
			// Some providers restart ids every response, so both turns send call_0.
			const teacher = fauxEngine([
				fauxAssistantMessage([fauxToolCall("pdf", { path: PDF_FIXTURE, question }, { id: "call_0" })], { stopReason: "toolUse" }),
				((context: { messages: Array<{ role: string; content: unknown }> }) => {
					seen = JSON.stringify([...context.messages].reverse().find((m) => m.role === "toolResult")?.content);
					return fauxAssistantMessage([fauxText("ok")]);
				}) as unknown as FauxResponseStep,
			]);
			await drainTurn(post(chatId, { type: "text", text: question }), (opts) =>
				createTeacherAgent(undefined, { engine: teacher, tools, messages: opts.messages }));
		};
		await ask("What is chapter 1 about?", "BRIEF-A: limits (p. 1).");
		assert.ok(seen.includes("BRIEF-A"), `first question should see BRIEF-A, got: ${seen.slice(0, 200)}`);
		assert.ok(!seen.includes("RESEARCH-BRIEF"), `first question leaked research brief: ${seen.slice(0, 200)}`);

		await ask("What is chapter 3 about?", "BRIEF-B: integrals (p. 3).");
		assert.ok(seen.includes("BRIEF-B"), `second question should see BRIEF-B, got: ${seen.slice(0, 200)}`);
		assert.ok(!seen.includes("BRIEF-A"), `second question got the first brief: ${seen.slice(0, 200)}`);
	});

	it("finished briefs stay owed when the turn dies unsaved", async () => {
		const chatId = createChat("lesson", true);
		const runner = createJobRunner({ chatStore, jobStore, deliver: async () => {} });
		const tools = createTeacherTools({
			chatId,
			chatStore,
			jobStore,
			spawn: (job, input, opts) => {
				createdJobs.push(job.id);
				return runner.runJob(job.id, input, opts);
			},
		});
		pdfModelOverride.current = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "1" }, { id: "pe" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("BRIEF-F1: integral of x is x^2/2 (p. 1).")]),
		]);
		// The turn that made this call dies before it saves its messages.
		await tools.pdf!.execute!("call-f1", { path: PDF_FIXTURE, question: "integral" }, undefined);
		const job = jobStore.findJobByToolCallId(chatId, "call-f1")!;
		await waitFor(() => jobStore.getJob(job.id)!.status !== "running" && !isJobLive(job.id), 8000, "reader settled");
		// Restart: in-memory queues are gone, then the chat mounts again.
		discardChatDeliveries(chatId);
		const g = globalThis as { __lhWakePipeline?: { lastSweepAt: number } };
		if (g.__lhWakePipeline) g.__lhWakePipeline.lastSweepAt = 0;
		recoverStaleJobs();
		const handed: SteerMessage[] = [];
		registerLiveAgent(chatId, { steer: (m: SteerMessage) => handed.push(m) } as never);
		await delay(20);
		assert.ok(
			handed.some((m) => JSON.stringify(m).includes("BRIEF-F1")),
			`brief lost; delivery=${JSON.stringify(jobStore.getJob(job.id)?.delivery)}`,
		);
	});
});
