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
};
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
const { SEND_TO_USER_TOOL } = await import("../src/core/native-messages.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");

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

function openProbeQuestionMessage(): LhMessage {
	return {
		...fauxAssistantMessage([
			fauxToolCall(
				"probe",
				{
					question: "What happens to the secant slope as h approaches 0?",
					options: [
						{ label: "Approaches tangent slope", value: "a" },
						{ label: "Always zero", value: "b" },
					],
					correctAnswer: "a",
					explanation: "The limit of the difference quotient is the tangent slope.",
				},
				{ id: "open-probe-q" },
			),
		], { stopReason: "toolUse" }),
		id: "m-open-q",
	} as LhMessage;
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
