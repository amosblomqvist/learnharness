/**
 * Layer-1 Offline Deterministic Contract Matrix (3 archetypes × 3 core scenarios × 2 paces = 18 scenarios).
 *
 * Scope (explicitly non-behavioral): proves Core plumbing, schemas, adaptive tool
 * registry, single-question guard, composed prompt clauses, and
 * scripted multi-turn execution across all 18 scenario fixtures using faux streams
 * with 0 LLM network calls. Does NOT claim live LLM behavioral compliance.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type ToolResultMessage } from "@earendil-works/pi-ai";
import { composeInstructions, createProberAgent, createTeacherAgent } from "../src/agent/teacher-agent.ts";
import { createTeacherTools } from "../src/agent/tools.ts";
import { SINGLE_QUESTION_PER_TURN_REASON } from "../src/agent/single-question-guard.ts";
import {
	danglingQuestionOf,
	newAnswerResult,
	type LhMessage,
} from "../src/core/native-messages.ts";
import { chatStore } from "../src/store/chats.ts";
import { jobStore } from "../src/store/jobs.ts";
import { PATHS } from "../config.ts";
import type { PiEngine } from "../src/agent/models.ts";

const createdChats: string[] = [];
after(() => {
	for (const id of createdChats) {
		try {
			fs.unlinkSync(path.join(PATHS.chats, `${id}.json`));
		} catch {
			/* scratch cleanup */
		}
	}
});

type Pace = "normal" | "sprint";
type Archetype = "taxonomy" | "anatomy" | "biophysics";

interface StepSpec {
	tool: "quiz" | "explain";
	type: "predict" | "check";
	nodeId: string;
	question: string;
	correctAnswer: string;
	options?: Array<{ label: string }>;
	explanation?: string;
	/** Optional second call attempted in the same turn to verify hard 1-question guard. */
	attemptedSecondTool?: "quiz" | "explain";
}

interface ScenarioFixture {
	id: string;
	archetype: Archetype;
	title: string;
	nodes: Array<{ id: string; label: string }>;
	requiredPromptClauses: RegExp[];
	steps: (pace: Pace) => StepSpec[];
}

const CORE_SCENARIOS: ScenarioFixture[] = [
	{
		id: "1A",
		archetype: "taxonomy",
		title: "Confusable Acronyms / Models (Model A vs Model B)",
		nodes: [
			{ id: "contrast-models", label: "Model A vs Model B" },
			{ id: "unaided-acronym", label: "Exact acronym recall" },
		],
		requiredPromptClauses: [/Test the operation the learner must perform independently/, /Delayed recall & proportionate repair/],
		steps: (pace) => [
			{
				tool: "quiz",
				type: pace === "sprint" ? "check" : "predict",
				nodeId: "contrast-models",
				question: "Which feature distinguishes Model A from Model B?",
				options: [{ label: "Threshold gating" }, { label: "Continuous decay" }],
				correctAnswer: "Threshold gating",
				explanation: "Model A relies on discrete threshold gating.",
				attemptedSecondTool: "explain",
			},
			{
				tool: "explain",
				type: "check",
				nodeId: "unaided-acronym",
				question: "Write the exact name of the threshold-gated model without options.",
				correctAnswer: "Model A (threshold-gated)",
			},
		],
	},
	{
		id: "1B",
		archetype: "taxonomy",
		title: "6-Step Conventional Sequence",
		nodes: [{ id: "protocol-order", label: "6-step protocol sequence" }],
		requiredPromptClauses: [/brief no-option check \(`explain`\)/, /Pose at most one question at a time/],
		steps: () => [
			{
				tool: "explain",
				type: "check",
				nodeId: "protocol-order",
				question: "List the 6 protocol stages in order.",
				correctAnswer: "1. Triage -> 2. Airway -> 3. Breathing -> 4. Circulation -> 5. Disability -> 6. Exposure",
				attemptedSecondTool: "quiz",
			},
		],
	},
	{
		id: "1C",
		archetype: "taxonomy",
		title: "Name-Only Miss Repair + Cold Closing Skeleton",
		nodes: [
			{ id: "name-repair", label: "Focused name+hook repair" },
			{ id: "closing-skeleton", label: "Cold closing structural skeleton" },
		],
		requiredPromptClauses: [/focused name\+hook repair/, /4–5 point structural skeleton and key terms BEFORE any answer-bearing recap/],
		steps: () => [
			{
				tool: "explain",
				type: "check",
				nodeId: "name-repair",
				question: "Recall the exact term for the mechanism you just explained.",
				correctAnswer: "Allosteric inhibition",
			},
			{
				tool: "explain",
				type: "check",
				nodeId: "closing-skeleton",
				question: "Give a 4–5 point structural skeleton of the whole topic from memory.",
				correctAnswer: "1. Binding site 2. Conformational shift 3. Affinity drop 4. Feedback regulation",
			},
		],
	},
	{
		id: "2A",
		archetype: "anatomy",
		title: "Unlabeled Image + Latin Recall",
		nodes: [{ id: "latin-structure", label: "Unlabeled structure Latin name" }],
		requiredPromptClauses: [/arbitrary term, label, list, or sequence/, /slide, specimen, figure, file, or page numbers/],
		steps: () => [
			{
				tool: "explain",
				type: "check",
				nodeId: "latin-structure",
				question: "Name the highlighted dorsal nerve in Latin.",
				correctAnswer: "Nervus vagus",
				attemptedSecondTool: "quiz",
			},
		],
	},
	{
		id: "2B",
		archetype: "anatomy",
		title: "Coherent Branch / Muscle Group",
		nodes: [{ id: "branch-group", label: "Direct trunk branches" }],
		requiredPromptClauses: [/coherent groups/, /Pose at most one question at a time/],
		steps: () => [
			{
				tool: "explain",
				type: "check",
				nodeId: "branch-group",
				question: "Name the three direct branches of the celiac trunk.",
				correctAnswer: "Left gastric, splenic, common hepatic arteries",
			},
		],
	},
	{
		id: "2C",
		archetype: "anatomy",
		title: "Spatial Correct + Latin Miss (Zero Slide-ID Quizzing)",
		nodes: [{ id: "latin-repair", label: "Targeted Latin correction" }],
		requiredPromptClauses: [/focused name\+hook repair/, /Never quiz on internal slide, specimen, figure, file, or page numbers/],
		steps: () => [
			{
				tool: "explain",
				type: "check",
				nodeId: "latin-repair",
				question: "Your spatial position is right — now give the exact Latin muscle name.",
				correctAnswer: "Musculus serratus anterior",
			},
		],
	},
	{
		id: "3A",
		archetype: "biophysics",
		title: "Formula Manipulation & Multi-Step Calculation (Non-Regression)",
		nodes: [{ id: "scaling-calc", label: "Worked example + backward-fading calc" }],
		requiredPromptClauses: [/Prefer application and reasoning for mechanisms, math, graphs/, /worked example/],
		steps: (pace) => [
			{
				tool: "quiz",
				type: pace === "sprint" ? "check" : "predict",
				nodeId: "scaling-calc",
				question: "If radius $r$ doubles, by what factor does laminar flow $Q$ change?",
				options: [{ label: "$16\\times$" }, { label: "$4\\times$" }],
				correctAnswer: "$16\\times$",
				explanation: "Poiseuille's law scales as $r^4$, so $2^4 = 16$.",
			},
			{
				tool: "quiz",
				type: "check",
				nodeId: "scaling-calc",
				question: "Now compute the new resistance $R'$ when length halves and radius doubles.",
				options: [{ label: "$R/32$" }, { label: "$R/8$" }],
				correctAnswer: "$R/32$",
				explanation: "$R \\propto L/r^4$ gives $(1/2)/16 = 1/32$.",
			},
		],
	},
	{
		id: "3B",
		archetype: "biophysics",
		title: "Graph / Causal Derivation (Non-Regression)",
		nodes: [{ id: "graph-slope", label: "Log-log slope derivation" }],
		requiredPromptClauses: [/Prefer application and reasoning for mechanisms, math, graphs/],
		steps: () => [
			{
				tool: "quiz",
				type: "check",
				nodeId: "graph-slope",
				question: "How does the slope of $\\ln I$ vs $x$ change when attenuation coefficient $\\mu$ doubles?",
				options: [{ label: "Becomes twice as steep downward" }, { label: "Shifts vertically only" }],
				correctAnswer: "Becomes twice as steep downward",
				explanation: "$\\ln I = \\ln I_0 - \\mu x$ has slope $-\\mu$.",
			},
		],
	},
	{
		id: "3C",
		archetype: "biophysics",
		title: "Rare Arbitrary Method List Exception",
		nodes: [
			{ id: "luminescence-list", label: "Grouped luminescence methods" },
			{ id: "luminescence-mech", label: "Return to mechanistic shift" },
		],
		requiredPromptClauses: [/arbitrary term, label, list, or sequence/, /keep causal work intact/],
		steps: () => [
			{
				tool: "explain",
				type: "check",
				nodeId: "luminescence-list",
				question: "Name the main luminescence excitation mechanisms as one grouped list.",
				correctAnswer: "Photoluminescence, chemiluminescence, bioluminescence, electroluminescence, thermoluminescence",
			},
			{
				tool: "quiz",
				type: "check",
				nodeId: "luminescence-mech",
				question: "Why is emitted fluorescence wavelength longer than absorbed excitation wavelength?",
				options: [{ label: "Non-radiative vibrational relaxation loses energy first" }, { label: "Photon momentum increases in media" }],
				correctAnswer: "Non-radiative vibrational relaxation loses energy first",
				explanation: "Stokes shift reflects vibrational energy loss before emission.",
			},
		],
	},
];

function makeEngine(responses: Parameters<ReturnType<typeof createFauxCore>["setResponses"]>[0]): PiEngine {
	const faux = createFauxCore({});
	faux.setResponses(responses);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

function toToolArgs(step: StepSpec): { [key: string]: string | Array<{ label: string }> } {
	if (step.tool === "quiz") {
		return {
			question: step.question,
			options: step.options ?? [{ label: step.correctAnswer }, { label: "Distractor" }],
			correctAnswer: step.correctAnswer,
			explanation: step.explanation ?? "Mechanistic justification.",
			type: step.type,
			nodeId: step.nodeId,
		};
	}
	return {
		question: step.question,
		correctAnswer: step.correctAnswer,
		type: step.type,
		nodeId: step.nodeId,
	};
}

function makeFakeAnswer(step: StepSpec, callId: string): LhMessage {
	if (step.tool === "quiz") {
		return newAnswerResult(callId, "quiz", {
			kind: "quiz",
			questionType: step.type,
			questionText: step.question,
			dontKnow: false,
			answers: [{ index: 1, label: step.correctAnswer }],
			correctIndices: [1],
			correct: true,
			answeredAt: new Date().toISOString(),
		});
	}
	return newAnswerResult(callId, "explain", {
		kind: "explain",
		questionType: step.type,
		questionText: step.question,
		dontKnow: false,
		answers: [],
		text: step.correctAnswer,
		committed: step.correctAnswer,
		answeredAt: new Date().toISOString(),
	});
}

describe("Layer-1 Adaptive Teach 18-Scenario Deterministic Contract Matrix (3 archetypes × 3 scenarios × 2 paces)", () => {
	const teacherPrompt = composeInstructions("teacher");
	const paces: Pace[] = ["normal", "sprint"];
	let executedScenarios = 0;

	for (const scenario of CORE_SCENARIOS) {
		for (const pace of paces) {
			it(`[${scenario.id}/${pace}] ${scenario.archetype}: ${scenario.title}`, async () => {
				executedScenarios += 1;

				// 1. Prompt clause invariants
				for (const clause of scenario.requiredPromptClauses) {
					assert.match(teacherPrompt, clause, `${scenario.id}/${pace} prompt missing ${clause}`);
				}

				// 2. Chat fixture & Prober 2-state invariant under adaptive settings
				const chat = chatStore.createChat(`Matrix ${scenario.id} ${pace}`);
				createdChats.push(chat.id);
				chatStore.saveTree(chat.id, {
					nodes: scenario.nodes.map((n) => ({ id: n.id, title: n.label })),
					edges: [],
					version: 1,
				});

				// Prober stays strictly 2-state (probe only) under adaptive settings
				const prober = createProberAgent(
					{ chatId: chat.id, chatStore, deliver: () => {}, jobStore, spawn: () => {} },
					{ engine: makeEngine([]), chatId: chat.id, toolToggles: { explain: false }, teachQuestionMode: "adaptive" },
				);
				assert.equal(prober.state.tools.some((t) => t.name === "probe"), true);
				assert.equal(prober.state.tools.some((t) => t.name === "recall"), false);

				// 3. Adaptive Teacher carries both quiz & explain
				const adaptiveTools = createTeacherTools(
					{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
					{ explain: false },
					"adaptive",
				);
				assert.ok(adaptiveTools.quiz && adaptiveTools.explain, "adaptive Teacher has both quiz and explain");

				// 4. Scenario step invariants (0 predict in Sprint, 0 unnecessary explain in Biophysics 3A/3B)
				const steps = scenario.steps(pace);
				if (pace === "sprint") {
					assert.equal(steps.some((s) => s.type === "predict"), false, "Sprint scenario has 0 predict questions");
				}
				if (scenario.id === "3A" || scenario.id === "3B") {
					assert.equal(steps.some((s) => s.tool === "explain"), false, "Biophysics 3A/3B uses 0 unnecessary explain recall");
				}

				// 5. Execute scripted turns through real createTeacherAgent with adaptive guard
				const responses = steps.map((step, idx) => {
					const callId = `${scenario.id}-${pace}-step-${idx}`;
					const calls = [fauxText(`Teaching ${step.nodeId}.`), fauxToolCall(step.tool, toToolArgs(step), { id: callId })];
					if (step.attemptedSecondTool) {
						const secondArgs: { [key: string]: string | Array<{ label: string }> } =
							step.attemptedSecondTool === "explain"
								? { question: "Duplicate check?", correctAnswer: "Duplicate", type: "check", nodeId: step.nodeId }
								: {
										question: "Duplicate quiz?",
										options: [{ label: "A" }, { label: "B" }],
										correctAnswer: "A",
										explanation: "A",
										type: "check",
										nodeId: step.nodeId,
									};
						calls.push(fauxToolCall(step.attemptedSecondTool, secondArgs, { id: `${callId}-dup` }));
					}
					return fauxAssistantMessage(calls, { stopReason: "toolUse" });
				});

				const engine = makeEngine(responses);
				const agent = createTeacherAgent(
					{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
					{ engine, chatId: chat.id, toolToggles: { explain: false }, teachQuestionMode: "adaptive" },
				);

				for (let idx = 0; idx < steps.length; idx++) {
					const step = steps[idx]!;
					const callId = `${scenario.id}-${pace}-step-${idx}`;
					if (idx === 0) await agent.prompt(`Start ${scenario.title}`);
					else await agent.continue();

					const turnResults = agent.state.messages.filter(
						(m): m is ToolResultMessage => m.role === "toolResult" && m.toolCallId.startsWith(callId),
					);
					const primary = turnResults.find((r) => r.toolCallId === callId);
					assert.ok(primary, `${callId} executed`);
					assert.equal(primary.isError, false, `${callId} succeeded cleanly`);

					if (step.attemptedSecondTool) {
						const dup = turnResults.find((r) => r.toolCallId === `${callId}-dup`);
						assert.ok(dup, `${callId}-dup recorded`);
						assert.equal(dup.isError, true, "2nd question in same turn blocked by hard guard");
						assert.match(JSON.stringify(dup.content), new RegExp(SINGLE_QUESTION_PER_TURN_REASON.slice(0, 30)));
					}

					// Replace placeholder result with learner answer (mirrors persistTurn + POST answer)
					const settled = [
						...agent.state.messages.filter((m) => !(m.role === "toolResult" && m.toolCallId === callId)),
						makeFakeAnswer(step, callId),
					];
					// Verify only 0 dangling questions remain after answering the single posed question
					assert.equal(danglingQuestionOf(settled as unknown as LhMessage[]), null);
					agent.state.messages = settled as never;
				}
			});
		}
	}

	it("executed all 18 scenarios (3 archetypes × 3 scenarios × 2 paces)", () => {
		assert.equal(executedScenarios, 18);
	});
});
