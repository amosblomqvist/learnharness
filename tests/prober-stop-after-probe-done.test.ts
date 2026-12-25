/**
 * Regression test for GitHub issue #461:
 * Prober must stop immediately after a clean `probe_done` (never running an
 * extra closing turn that repeats the summary via `send_to_user` or prose),
 * while still continuing to recover on refused (`details.ok === false`) or
 * errored (`isError: true`) `probe_done` results.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type FauxResponseStep,
} from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { SteerMessage } from "../src/core/contracts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { TurnInput } from "../src/core/input-events.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-probe-done-stop-"));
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

const { createPracticeAgent, createProberAgent, createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { probeDoneTool } = await import("../src/agent/tools/probe.ts");
const { SEND_TO_USER_TOOL, hasProbeDone, hasUnresolvedQuestion, endsInDismissal, newAnswerResult } = await import("../src/core/native-messages.ts");
const { HANDOFF_TEXT } = await import("../src/core/contracts.ts");
const { dismissAppends } = await import("../src/core/input-events.ts");
const { dismissedAnswer } = await import("../src/core/question-core.ts");
const { phaseAt3Lh } = await import("../src/core/phases.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { SessionModel } = await import("../components/session-core.ts");
const { deliverJobResult, discardChatDeliveries, listJobs, noteSteersDurable, recoverStaleJobs, registerLiveAgent, setTurnRunner, unregisterLiveAgent } = await import("../src/server/jobs.ts");
const { activityFeed } = await import("../src/server/observability.ts");
const { stores } = await import("../src/server/stores.ts");
const { projectView } = await import("../src/core/view.ts");
const { buildProbeHandoffSteer, buildSubagentSteer } = await import("../src/core/contracts.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { isTurnRunning } = await import("../src/server/turn-liveness.ts");

const ASSESSMENT = {
	strands: [
		{
			strand: "derivative as a limit",
			assessment: "Floor: slope of tangent intuition. Ceiling: epsilon-delta limits untested.",
		},
	],
	summary: "Start from secant-to-tangent limits.",
};

function scripted(provider: string, id: string, steps: FauxResponseStep[]) {
	const faux = createFauxCore({ provider, models: [{ id }] });
	faux.setResponses(steps);
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return { engine, faux };
}

const PROBE_QUESTION = {
	question: "What happens to the secant slope as h approaches 0?",
	options: [
		{ label: "Approaches tangent slope", value: "a" },
		{ label: "Always zero", value: "b" },
	],
	correctAnswer: "a",
	explanation: "The limit of the difference quotient is the tangent slope.",
};

function openProbeQuestionMessage(): LhMessage {
	return {
		...fauxAssistantMessage([
			fauxToolCall(
				"probe",
				PROBE_QUESTION,
				{ id: "open-probe-q" },
			),
		], { stopReason: "toolUse" }),
		id: "m-open-q",
	} as LhMessage;
}

function concludedProbePair(): [LhMessage, Extract<LhMessage, { role: "toolResult" }>] {
	const call = {
		...fauxAssistantMessage([fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd" })], { stopReason: "toolUse" }),
		id: "pd-call",
	} as LhMessage;
	const result: Extract<LhMessage, { role: "toolResult" }> = {
		role: "toolResult", id: "pd-result", toolCallId: "pd", toolName: "probe_done",
		content: [{ type: "text", text: "Concluded." }], isError: false, details: { ok: true }, timestamp: Date.now(),
	};
	return [call, result];
}

describe("issue #461: prober stops cleanly after probe_done", () => {
	for (const [provider, modelId, hasSendToUser] of [
		["anthropic", "claude-opus-5-5", true],
		["openrouter", "z-ai/glm-5.3-flash", false],
	] as const) {
		it(`${provider}/${modelId}: clean probe_done ends the prober turn in 1 model call`, async () => {
			const chatId = chatStore.createChat(`Clean probe_done (${provider})`).id;
			const delivered: SteerMessage[] = [];
			const { engine, faux } = scripted(provider, modelId, [
				fauxAssistantMessage(
					[fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-clean" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage(
					hasSendToUser
						? [
								fauxToolCall(SEND_TO_USER_TOOL, { message: "Duplicate closing summary." }, { id: "dup-send" }),
								fauxText("Trailing duplicate summary prose."),
							]
						: [fauxText("Trailing duplicate summary prose.")],
				),
			]);

			const agent = createProberAgent({ chatId, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { engine });
			assert.equal(
				agent.state.tools.some((t) => t.name === SEND_TO_USER_TOOL),
				hasSendToUser,
			);

			await agent.prompt("Here is my answer.");

			assert.equal(faux.state.callCount, 1, "prober must stop after 1 model call on clean probe_done");
			assert.equal(delivered.length, 1, "handoff steer queued once");
			const pdResult = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "pd-clean");
			assert.ok(pdResult && pdResult.role === "toolResult");
			assert.equal(pdResult.isError, false);
			assert.deepEqual(pdResult.details, { ok: true });
		});

		it(`${provider}/${modelId}: mixed batch (${hasSendToUser ? "send_to_user" : "text"} + clean probe_done) stops in 1 model call`, async () => {
			const chatId = chatStore.createChat(`Mixed probe_done (${provider})`).id;
			const delivered: SteerMessage[] = [];
			const turnOneContent = hasSendToUser
				? [
						fauxToolCall(SEND_TO_USER_TOOL, { message: "Got it — handing off to your lesson plan." }, { id: "send-1" }),
						fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-mixed" }),
					]
				: [
						fauxText("Got it — handing off to your lesson plan."),
						fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-mixed" }),
					];

			const { engine, faux } = scripted(provider, modelId, [
				fauxAssistantMessage(turnOneContent, { stopReason: "toolUse" }),
				fauxAssistantMessage(
					hasSendToUser
						? [
								fauxToolCall(SEND_TO_USER_TOOL, { message: "Extra repeated summary." }, { id: "dup-send-2" }),
								fauxText("Extra trailing prose."),
							]
						: [fauxText("Extra trailing prose.")],
				),
			]);

			const agent = createProberAgent({ chatId, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { engine });
			await agent.prompt("Ready to move on.");

			assert.equal(faux.state.callCount, 1, "mixed batch with clean probe_done must end in 1 model call");
			assert.equal(delivered.length, 1);
			const results = agent.state.messages.filter((m) => m.role === "toolResult");
			assert.equal(results.length, hasSendToUser ? 2 : 1);
			assert.ok(results.every((r) => r.role === "toolResult" && !r.isError));
		});

		it(`${provider}/${modelId}: refused probe_done (details.ok === false, isError: false) does NOT stop the turn`, async () => {
			const chatId = chatStore.createChat(`Refused probe_done (${provider})`).id;
			chatStore.saveMessages(chatId, [openProbeQuestionMessage()]);
			const delivered: SteerMessage[] = [];

			const { engine, faux } = scripted(provider, modelId, [
				fauxAssistantMessage(
					[fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-refused" })],
					{ stopReason: "toolUse" },
				),
				(context) => {
					const refused = context.messages.find((m) => m.role === "toolResult" && m.toolCallId === "pd-refused");
					assert.ok(refused && refused.role === "toolResult");
					assert.equal(refused.isError, false);
					assert.equal((refused.details as { ok?: unknown })?.ok, false);
					return fauxAssistantMessage([fauxText("Please answer the open question above first.")]);
				},
			]);

			const agent = createProberAgent({ chatId, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { engine });
			await agent.prompt("Wait, skip ahead.");

			assert.equal(faux.state.callCount, 2, "prober must continue to 2nd turn to recover after refused probe_done");
			assert.equal(delivered.length, 0, "handoff must not queue on refusal");
		});

		it(`${provider}/${modelId}: mixed clean question + refused probe_done still stops the turn`, async () => {
			const chatId = chatStore.createChat(`Mixed question + refused probe_done (${provider})`).id;
			chatStore.saveMessages(chatId, [openProbeQuestionMessage()]);
			const delivered: SteerMessage[] = [];

			const { engine, faux } = scripted(provider, modelId, [
				fauxAssistantMessage(
					[
						fauxToolCall(
							"probe",
							{
								question: "What happens as h approaches 0?",
								options: [
									{ label: "Secant approaches tangent", value: "a" },
									{ label: "Zero", value: "b" },
								],
								correctAnswer: "a",
								explanation: "The secant slope converges to the tangent slope.",
							},
							{ id: "q-clean-mixed" },
						),
						fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-refused-mixed" }),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("Must not run a 2nd turn while a clean question is open.")]),
			]);

			const agent = createProberAgent({ chatId, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { engine });
			await agent.prompt("Wait.");

			assert.equal(faux.state.callCount, 1, "clean question must still stop turn even when probe_done was refused");
			assert.equal(delivered.length, 0, "refused probe_done must not queue handoff");
			const pdResult = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "pd-refused-mixed");
			assert.ok(pdResult && pdResult.role === "toolResult");
			assert.equal((pdResult.details as { ok?: unknown })?.ok, false);
		});

		it(`${provider}/${modelId}: same-batch clean question + probe_done refuses probe_done without a pre-seeded question`, async () => {
			const chatId = chatStore.createChat(`Same-batch clean question + refused probe_done (${provider})`).id;
			const delivered: SteerMessage[] = [];

			const { engine, faux } = scripted(provider, modelId, [
				fauxAssistantMessage(
					[
						fauxToolCall("probe", PROBE_QUESTION, { id: "q-clean-same-batch" }),
						fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-same-batch" }),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("Must not run a 2nd turn while a clean question is open.")]),
			]);

			const agent = createProberAgent({ chatId, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { engine });
			await agent.prompt("Show me a question.");

			assert.equal(faux.state.callCount, 1, "clean same-batch question must end the turn in 1 model call");
			assert.equal(delivered.length, 0, "refused probe_done must not queue handoff");
			const pdResult = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "pd-same-batch");
			assert.ok(pdResult && pdResult.role === "toolResult");
			assert.equal(pdResult.isError, false);
			assert.equal((pdResult.details as { ok?: unknown })?.ok, false);
		});

		it(`${provider}/${modelId}: failed probe authoring does not block same-batch probe_done`, async () => {
			const chatId = chatStore.createChat(`Failed probe + accepted probe_done (${provider})`).id;
			const delivered: SteerMessage[] = [];

			const { engine, faux } = scripted(provider, modelId, [
				fauxAssistantMessage(
					[
						fauxToolCall("probe", { ...PROBE_QUESTION, correctAnswer: "not-an-option" }, { id: "q-failed-same-batch" }),
						fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-after-failed" }),
					],
					{ stopReason: "toolUse" },
				),
			]);

			const agent = createProberAgent({ chatId, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { engine });
			await agent.prompt("Show me a question.");

			assert.equal(faux.state.callCount, 1);
			const probeResult = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "q-failed-same-batch");
			assert.ok(probeResult && probeResult.role === "toolResult");
			assert.equal(probeResult.isError, true);
			const pdResult = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "pd-after-failed");
			assert.ok(pdResult && pdResult.role === "toolResult");
			assert.equal((pdResult.details as { ok?: unknown })?.ok, true);
			assert.equal(delivered.length, 1, "failed question pose must not set the gate");
		});

		it(`${provider}/${modelId}: errored probe_done (isError: true) does NOT stop the turn`, async () => {
			const chatId = chatStore.createChat(`Errored probe_done (${provider})`).id;
			const delivered: SteerMessage[] = [];

			const { engine, faux } = scripted(provider, modelId, [
				// Empty strands violates minItems: 1 in probeDoneInputSchema -> pi returns isError: true
				fauxAssistantMessage(
					[fauxToolCall("probe_done", { assessment: { strands: [] } }, { id: "pd-err" })],
					{ stopReason: "toolUse" },
				),
				(context) => {
					const errored = context.messages.find((m) => m.role === "toolResult" && m.toolCallId === "pd-err");
					assert.ok(errored && errored.role === "toolResult");
					assert.equal(errored.isError, true);
					return fauxAssistantMessage(
						[fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-retry-ok" })],
						{ stopReason: "toolUse" },
					);
				},
				fauxAssistantMessage([fauxText("Must not run a 3rd turn after recovery probe_done succeeds.")]),
			]);

			const agent = createProberAgent({ chatId, chatStore, jobStore, deliver: (s) => delivered.push(s), spawn: () => {} }, { engine });
			await agent.prompt("Assess me.");

			assert.equal(faux.state.callCount, 2, "errored probe_done continues to turn 2, then clean retry stops at turn 2");
			assert.equal(delivered.length, 1);
		});
	}

	for (const mode of ["live", "offline", "question", "restart", "mixed-restart", "job-recovery", "late-job"] as const) {
		const withQuestion = mode === "question";
		const hasJob = mode === "job-recovery" || mode === "late-job";
		const restarted = mode === "restart" || mode === "mixed-restart" || hasJob;
		const mixedBatch = !restarted || mode === "mixed-restart";
		const title = {
			live: "wakes the teacher's planning turn",
			offline: "wakes the teacher even without a mounted client",
			question: "holds the handoff behind question and dismissal gates",
			restart: "recovers the handoff on mount after losing the queue",
			"mixed-restart": "recovers the handoff after losing a mixed batch's queue",
			"job-recovery": "recovers the handoff before a pending job in the same wake",
			"late-job": "recovers the handoff before a newly finished job in the same wake",
		}[mode];
		it(`a successful conclusion ${title}`, { timeout: 15_000 }, async () => {
			const chatId = chatStore.createChat("Probe handoff integration").id;
			chatStore.saveSettings(chatId, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
			const prober = scripted("openrouter", "z-ai/glm-5.3-flash", [
				fauxAssistantMessage([
					fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd-ok" }),
					...(mixedBatch ? [fauxToolCall("probe_done", { assessment: { strands: [] } }, { id: "pd-invalid" })] : []),
					...(withQuestion ? [fauxToolCall("probe", PROBE_QUESTION, { id: "late-probe-q" })] : []),
				], { stopReason: "toolUse" }),
				fauxAssistantMessage("Unwanted second prober call."),
			]);
			const planningContexts: boolean[] = [];
			const jobContexts: boolean[] = [];
			const brief = "A recovered background research brief.";
			const teacher = scripted("openrouter", "z-ai/glm-5.3-flash", [
				...(withQuestion ? [fauxAssistantMessage("Understood, moving on.")] : []),
				...Array.from({ length: 2 }, (_, index): FauxResponseStep[] => [
					(context) => {
						planningContexts.push(context.messages.some((message) => message.role === "user" && JSON.stringify(message.content).includes(HANDOFF_TEXT)));
						jobContexts.push(context.messages.some(message => message.role === "user" && JSON.stringify(message.content).includes(brief)));
						return fauxAssistantMessage([
							fauxToolCall("plan_init", { mermaid: "graph TD\n  secant[Secant slopes] --> tangent[Tangent slopes]\n" }, { id: index === 0 ? "plan" : "duplicate-plan" }),
						], { stopReason: "toolUse" });
					},
					fauxAssistantMessage("Here is the plan."),
				]).flat(),
			]);
			const queued: SteerMessage[] = [];
			const selections: boolean[] = [];
			let delivered = false;
			let wakes = 0;
			let wakeFinished = false;
			let wakeStatus: number | undefined;
			const attemptedChats: string[] = [];
			let stale: { chatId: string; jobId: string; original: LhMessage[] } | undefined;
			const factory: NonNullable<Parameters<typeof handleChatInput>[2]> = (opts) => {
				selections.push(opts.teaching);
				const ctx = { chatId, chatStore, jobStore, spawn: () => assert.fail("unexpected background job") };
				return opts.teaching
					? createTeacherAgent(ctx, { ...opts, engine: teacher.engine })
					: createProberAgent({ ...ctx, deliver: (steer) => {
						queued.push(steer);
						// The restart case models loss of just the in-memory queue,
						// preserving the exact persisted prober result.
						if (!restarted) void deliverJobResult(steer).then(() => { delivered = true; });
					} }, { ...opts, engine: prober.engine });
			};
			async function turn(input: TurnInput) {
				const ack = await handleChatInput(chatId, input, factory);
				const handle = runningTurn(chatId);
				if (handle) await new Response(handle.subscribe()).text();
				return ack.status;
			}
			// Only replace the model/runner seam. Real chat admission, tool execution,
			// persistence, settlement, handoff queue, wake gates and planning tool.
			setTurnRunner(async (cid, input) => {
				attemptedChats.push(cid);
				assert.equal(cid, chatId);
				assert.equal(input.type, "steers");
				assert.deepEqual(input.steers.map(steer => steer.id), queued.map(steer => steer.id));
				assert.equal(isTurnRunning(chatId), false, "prober has settled before the wake");
				wakes++;
				wakeStatus = await turn(input);
				wakeFinished = true;
				return wakeStatus;
			});
			try {
				assert.equal(await turn({ type: "text", text: "Teach me calculus." }), 200);
				const concluded = chatStore.getChat(chatId)!;
				assert.equal(prober.faux.state.callCount, 1, "no closing call even with an errored sibling probe_done");
				assert.deepEqual(selections, [false]);
				assert.ok(hasProbeDone(concluded.messages));
				assert.equal(phaseAt3Lh(concluded.messages), "plan");
				if (mixedBatch) assert.ok(concluded.messages.some((m) => m.role === "toolResult" && m.toolCallId === "pd-invalid" && m.isError));
				if (mode === "mixed-restart") {
					const last = concluded.messages.at(-1);
					assert.ok(last?.role === "toolResult" && last.toolCallId === "pd-invalid", "the clean probe result is not the last sibling");
				}
				assert.equal(queued.length, 1);
				assert.equal(queued[0]!.customType, "probe-handoff");
				assert.equal(delivered, false);
				assert.ok(!concluded.messages.some((m) => m.id === queued[0]!.id), "the handoff did not ride the prober's live run");

				if (withQuestion) {
					assert.ok(hasUnresolvedQuestion(concluded.messages));
					const answer = newAnswerResult("late-probe-q", "probe", {
						kind: "quiz", questionText: PROBE_QUESTION.question, dontKnow: true, answers: [], answeredAt: new Date().toISOString(),
					});
					assert.equal(SessionModel.needsContinuation([...concluded.messages, answer]), true, "a later real sibling answer still owes a reaction");
					await delay(1600); // longer than the idle grace + poll interval
					assert.equal(wakes, 0, "an unanswered question holds the wake");
					assert.equal(delivered, false);
					// The canonical dismissal append resolves the question silently,
					// but the dismissal pause must keep the same marker queued.
					const dismissed = [...concluded.messages, ...dismissAppends(concluded, {
						type: "dismiss", toolCallId: "late-probe-q", answer: dismissedAnswer("quiz", PROBE_QUESTION.question),
					})];
					chatStore.saveMessages(chatId, dismissed);
					assert.ok(!hasUnresolvedQuestion(dismissed));
					assert.ok(endsInDismissal(dismissed));
					await delay(1600);
					assert.equal(wakes, 0, "a dismissal holds the wake even without an open question");
					assert.equal(delivered, false);
					assert.equal(await turn({ type: "text", text: "Let's move on." }), 200);
				} else if (mode !== "offline") {
					if (SessionModel.needsContinuation(concluded.messages)) {
						// The real mount/sync gate sees the settled record before jobs'
						// idle grace ends. Reproduce that client's automatic request.
						assert.equal(await turn({ type: "continue" }), 200);
					}
					if (restarted) assert.equal(wakes, 0, "no queue survived the restart");
					if (hasJob) {
						// No client mount: a real pending job (restored or just
						// finished) owes a wake. The handoff must come FIRST.
						const result = { brief, sources: [] };
						const pendingJob = (cid: string) => {
							const job = jobStore.createJob({ kind: "research", chatId: cid, toolCallId: "fixture-research" });
							return jobStore.updateJob(job.id, { status: "done", result, delivery: { kind: "result", status: "pending" } })!;
						};
						queued.push(buildSubagentSteer(pendingJob(chatId), result));
						if (mode === "job-recovery") {
							// An unopened chat has the same owed handoff, but its
							// job marker is already durable. The sweep may repair
							// bookkeeping there, but must not start inference.
							const other = chatStore.createChat("Unmounted probe with stale pending job metadata").id;
							chatStore.saveSettings(other, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
							const otherJob = pendingJob(other);
							const original = [buildSubagentSteer(otherJob, result), ...concluded.messages];
							chatStore.saveMessages(other, original);
							stale = { chatId: other, jobId: otherJob.id, original };
							recoverStaleJobs();
						} else void deliverJobResult(queued[1]!);
					} else {
						// Two mounts during idle grace: recovery must coalesce with
						// an already queued handoff, or recreate the lost queue once.
						listJobs(chatId);
						listJobs(chatId);
					}
				}

				for (let i = 0; i < 200 && !wakeFinished; i++) await delay(25);
				assert.ok(wakeFinished, "the queued handoff must wake a new planning turn");
				assert.equal(wakeStatus, 200);
				assert.equal(wakes, 1);
				if (!restarted) assert.equal(delivered, true);
				assert.deepEqual(selections, withQuestion ? [false, true, true] : [false, true]);
				assert.equal(prober.faux.state.callCount, 1);
				assert.equal(teacher.faux.state.callCount, withQuestion ? 3 : 2);
				const saved = chatStore.getChat(chatId)!;
				assert.equal(saved.messages.filter((m) => m.id === queued[0]!.id).length, 1);
				assert.deepEqual(saved.messages.slice(0, concluded.messages.length), concluded.messages, "the wake only appends to saved history");
				assert.ok(saved.messages.findIndex((m) => m.id === queued[0]!.id) > concluded.messages.length - 1);
				assert.deepEqual(planningContexts, [true], "the only planning request must contain the actual handoff instruction");
				assert.deepEqual(jobContexts, [hasJob]);
				if (hasJob) {
					assert.deepEqual(saved.messages.slice(concluded.messages.length, concluded.messages.length + 2).map(m => m.id), queued.map(m => m.id), "handoff precedes the recovered job result");
				}
				assert.equal(saved.messages.filter(m => m.role === "toolResult" && m.toolName === "plan_init").length, 1);
				assert.equal(saved.messages.filter(m => m.role === "custom" && m.customType === "plan-block").length, 1);
				assert.equal(projectView(saved.messages).flatMap(m => m.parts).filter(p => p.type === "data-probe-handoff").length, 1);
				listJobs(chatId);
				listJobs(chatId);
				await delay(1100);
				assert.equal(wakes, 1, "repeated mounts after delivery must not wake again");
				assert.deepEqual(attemptedChats, [chatId], "only the chat with a genuine pending wake starts a turn");
				if (stale) {
					assert.deepEqual(chatStore.getChat(stale.chatId)!.messages, stale.original, "the unopened chat is untouched");
					assert.equal(jobStore.getJob(stale.jobId)!.delivery?.status, "delivered", "only stale job bookkeeping is reconciled");
				}
				assert.ok(saved.messages.some((m) => m.role === "toolResult" && m.toolCallId === "plan" && !m.isError && (m.details as { ok?: boolean })?.ok));
				assert.deepEqual(saved.tree?.nodes.map((n) => n.id), ["secant", "tangent"]);
				assert.match(JSON.stringify(saved.messages), /Here is the plan/);
			} finally {
				discardChatDeliveries(chatId);
				if (stale) discardChatDeliveries(stale.chatId);
			}
		});
	}

	it("mount recovery does not replay non-terminal, refused, unmatched or already delivered probe conclusions", async () => {
		const [call, result] = concludedProbePair();
		const closing = { ...fauxAssistantMessage("The probe is complete."), id: "old-closing" } as LhMessage;
		const withSibling = {
			...fauxAssistantMessage([
				fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "pd" }),
				fauxToolCall("probe", PROBE_QUESTION, { id: "sibling" }),
			], { stopReason: "toolUse" }), id: "pd-and-sibling",
		} as LhMessage;
		const laterAnswer = newAnswerResult("sibling", "probe", {
			kind: "quiz", questionText: PROBE_QUESTION.question, dontKnow: true, answers: [], answeredAt: new Date().toISOString(),
		});
		const cases: Array<{ name: string; messages: (chatId: string) => LhMessage[]; continuation: boolean }> = [
			{ name: "old closing turn", messages: () => [call, result, closing], continuation: false },
			{ name: "already delivered", messages: id => [call, result, buildProbeHandoffSteer(id)], continuation: false },
			{ name: "later learner answer", messages: () => [withSibling, result, laterAnswer], continuation: true },
			{ name: "refused", messages: () => [call, { ...result, details: { ok: false } }], continuation: true },
			{ name: "errored", messages: () => [call, { ...result, isError: true }], continuation: true },
			{ name: "unmatched", messages: () => [call, { ...result, toolCallId: "other" }], continuation: false },
			{ name: "bare call", messages: () => [call], continuation: false },
		];
		let wakes = 0;
		setTurnRunner(async () => { wakes++; return 200; });
		const chats = cases.map(({ name, messages, continuation }) => {
			const { id } = chatStore.createChat(name);
			chatStore.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
			const original = messages(id);
			chatStore.saveMessages(id, original);
			assert.equal(SessionModel.needsContinuation(original), continuation, name);
			listJobs(id);
			listJobs(id);
			return { id, original };
		});
		try {
			await delay(1600);
			assert.equal(wakes, 0);
			for (const { id, original } of chats) assert.deepEqual(chatStore.getChat(id)!.messages, original);
		} finally {
			for (const { id } of chats) discardChatDeliveries(id);
		}
	});

	it("activityFeed() does not wake unopened chats or run per-chat getChat recovery", async () => {
		const chatId = chatStore.createChat("Unopened concluded probe").id;
		chatStore.saveSettings(chatId, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		chatStore.saveMessages(chatId, concludedProbePair());
		const originalGetChat = stores.chatStore.getChat;
		let getChatCalls = 0;
		let wakes = 0;
		stores.chatStore.getChat = (id) => {
			if (id === chatId) getChatCalls++;
			return originalGetChat(id);
		};
		setTurnRunner(async () => {
			wakes++;
			return 200;
		});
		try {
			activityFeed();
			await delay(1100);
			assert.equal(getChatCalls, 0, "activityFeed must not call stores.chatStore.getChat for unopened chats");
			assert.equal(wakes, 0, "activityFeed must not wake unopened chats");
		} finally {
			stores.chatStore.getChat = originalGetChat;
			setTurnRunner(async () => 500);
			discardChatDeliveries(chatId);
			chatStore.deleteChat(chatId);
		}
	});

	it("failed probe-handoff recovery stays quiet across repeated listJobs polls until foreground reset or pending job wake", { timeout: 30_000 }, async () => {
		const chatId = chatStore.createChat("Failed probe-handoff recovery").id;
		chatStore.saveSettings(chatId, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		chatStore.saveMessages(chatId, concludedProbePair());
		let wakes = 0;
		let nextStatus = 503;
		let capturedSteers: LhMessage[] = [];
		setTurnRunner(async (cid, input) => {
			wakes++;
			if (nextStatus === 200 && input.type === "steers") {
				capturedSteers = input.steers;
				const current = chatStore.getChat(cid)!;
				chatStore.saveMessages(cid, [...current.messages, ...input.steers]);
				noteSteersDurable(cid, input.steers);
			}
			return nextStatus;
		});
		const fakeAgent = { steer: () => {} } as unknown as Parameters<typeof registerLiveAgent>[1];
		const originalGetChat = stores.chatStore.getChat;
		try {
			listJobs(chatId);
			for (let i = 0; i < 200 && wakes < 1; i++) await delay(25);
			assert.equal(wakes, 1, "first mount poll attempts probe-handoff recovery once");
			await delay(50);

			let suppressedReads = 0;
			stores.chatStore.getChat = (id) => {
				if (id === chatId) suppressedReads++;
				return originalGetChat(id);
			};
			listJobs(chatId);
			listJobs(chatId);
			listJobs(chatId);
			stores.chatStore.getChat = originalGetChat;
			await delay(1100);
			assert.equal(wakes, 1, "repeated listJobs polls must not retry a failed handoff");
			assert.equal(suppressedReads, 0, "suppressed listJobs polls must skip reading the full transcript");

			// Background registration (allowDeferred = false) must NOT clear suppression.
			registerLiveAgent(chatId, fakeAgent, false);
			unregisterLiveAgent(chatId);
			listJobs(chatId);
			await delay(1100);
			assert.equal(wakes, 1, "non-foreground registerLiveAgent(..., false) must keep failed handoff suppressed");

			// Foreground registration (allowDeferred = true) resets suppression.
			registerLiveAgent(chatId, fakeAgent, true);
			unregisterLiveAgent(chatId);
			listJobs(chatId);
			for (let i = 0; i < 200 && wakes < 2; i++) await delay(25);
			assert.equal(wakes, 2, "foreground registerLiveAgent(..., true) resets failed handoff suppression");
			await delay(50);
			listJobs(chatId);
			await delay(1100);
			assert.equal(wakes, 2, "a second failure re-suppresses repeated listJobs polls");

			// A genuine pending job wake still prepends the owed handoff even while suppressed.
			nextStatus = 200;
			const result = { brief: "Late background research.", sources: [] };
			const job = jobStore.createJob({ kind: "research", chatId, toolCallId: "after-failed-handoff" });
			const doneJob = jobStore.updateJob(job.id, { status: "done", result, delivery: { kind: "result", status: "pending" } })!;
			const jobSteer = buildSubagentSteer(doneJob, result);
			await deliverJobResult(jobSteer);
			assert.equal(wakes, 3);
			assert.equal(capturedSteers.length, 2, "pending job wake must carry both handoff and job steer");
			assert.ok(
				capturedSteers[0]?.role === "custom" && capturedSteers[0].customType === "probe-handoff",
				"owed probe-handoff must precede the job steer",
			);
			assert.equal(capturedSteers[1]!.id, jobSteer.id);
		} finally {
			stores.chatStore.getChat = originalGetChat;
			setTurnRunner(async () => 500);
			unregisterLiveAgent(chatId);
			discardChatDeliveries(chatId);
			jobStore.deleteJobsForChat(chatId);
			chatStore.deleteChat(chatId);
		}
	});

	it("direct deliverJobResult(probe-handoff) still rejects on failure and suppresses listJobs retries", async () => {
		const chatId = chatStore.createChat("Direct probe-handoff failure").id;
		chatStore.saveSettings(chatId, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		chatStore.saveMessages(chatId, concludedProbePair());
		let wakes = 0;
		setTurnRunner(async () => {
			wakes++;
			return 503;
		});
		try {
			await assert.rejects(() => deliverJobResult(buildProbeHandoffSteer(chatId)), /status 503/);
			assert.equal(wakes, 1);
			listJobs(chatId);
			listJobs(chatId);
			await delay(1100);
			assert.equal(wakes, 1, "subsequent listJobs polls must not retry a failed direct handoff");
		} finally {
			setTurnRunner(async () => 500);
			discardChatDeliveries(chatId);
			chatStore.deleteChat(chatId);
		}
	});

	it("preserves teacher and practice agent stopping behavior unchanged", async () => {
		const quizInput = {
			type: "check",
			nodeId: "synthetic",
			question: "What is 2 + 2?",
			options: [{ label: "4", value: "4" }, { label: "5", value: "5" }],
			correctAnswer: "4",
			explanation: "Two plus two is four.",
		};

		// Teacher: send_to_user alone continues to turn 2
		{
			const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
				fauxAssistantMessage([fauxToolCall(SEND_TO_USER_TOOL, { message: "Part 1." }, { id: "t-send" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("Part 2.")]),
			]);
			const teacher = createTeacherAgent(undefined, { engine });
			await teacher.prompt("Teach me.");
			assert.equal(faux.state.callCount, 2);
		}

		// Teacher: quiz stops in 1 call; invalid quiz retries in turn 2
		{
			const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
				fauxAssistantMessage(
					[fauxToolCall("quiz", { ...quizInput, correctAnswer: "99" }, { id: "t-bad-q" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage(
					[fauxToolCall("quiz", quizInput, { id: "t-good-q" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("Must not run after clean quiz.")]),
			]);
			const teacher = createTeacherAgent(undefined, { engine });
			await teacher.prompt("Quiz me.");
			assert.equal(faux.state.callCount, 2);
		}

		// Teacher with caller-provided probe_done tool does NOT stop on probe_done (prober-only rule)
		{
			const chatId = chatStore.createChat("Teacher probe_done ignored").id;
			const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
				fauxAssistantMessage(
					[fauxToolCall("probe_done", { assessment: ASSESSMENT }, { id: "t-pd" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("Continued as expected.")]),
			]);
			const teacher = createTeacherAgent(undefined, {
				engine,
				tools: probeDoneTool({ chatId, chatStore, deliver: () => {} }),
			});
			await teacher.prompt("Continue.");
			assert.equal(faux.state.callCount, 2);
		}

		// Practice: valid problem stops in 1 call; invalid problem retries then stops
		{
			const chatId = chatStore.createChat("Practice stopper unchanged").id;
			const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
				fauxAssistantMessage(
					[fauxToolCall("problem", { statement: "Incomplete", mode: "recall" }, { id: "p-bad" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage(
					[fauxToolCall("problem", { statement: "Compute 2+2.", mode: "recall", modelSolution: "4" }, { id: "p-good" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("Must not run after clean problem.")]),
			]);
			const practice = createPracticeAgent({ chatId, chatStore }, { engine });
			await practice.prompt("Give me a problem.");
			assert.equal(faux.state.callCount, 2);
		}
	});
});
