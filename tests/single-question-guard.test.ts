/**
 * Hard 1-question-per-turn guard tests (adaptive Teach mode):
 * - Direct unit tests of `makeSingleQuestionGuard` (WeakSet message scoping,
 *   errored-first retry, non-question passthrough).
 * - Real `createTeacherAgent` / `createTeacherTools(..., "adaptive")` integration
 *   tests covering all edge cases:
 *   [quiz, explain], [explain, quiz], [quiz, ask_user_question],
 *   [quiz, pluginQuestion], [pluginQuestion, quiz], [invalidQuiz, validExplain],
 *   [schemaInvalidQuiz, validQuiz], [read, quiz, explain], multi-turn reset,
 *   composed narrationGuard + singleQuestionGuard afterToolCall (Claude model),
 *   and Prober / legacy non-adaptive Teacher isolation.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type AssistantMessage,
	type ToolResultMessage,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { makeSingleQuestionGuard, SINGLE_QUESTION_PER_TURN_REASON } from "../src/agent/single-question-guard.ts";
import { createProberAgent, createTeacherAgent } from "../src/agent/teacher-agent.ts";
import { pluginQuestionLedgerFor, type NativePluginQuestionContribution } from "../src/agent/plugin-question-tools.ts";
import { preparePluginQuestionType } from "../src/core/plugin-questions.ts";
import { QUESTION_TOOLS } from "../src/core/pending.ts";
import { newAnswerResult } from "../src/core/native-messages.ts";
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

function createPlannedChat(title: string) {
	const chat = chatStore.createChat(title);
	createdChats.push(chat.id);
	chatStore.saveTree(chat.id, {
		nodes: [
			{ id: "node-a", title: "Node A" },
			{ id: "node-b", title: "Node B" },
		],
		edges: [{ from: "node-a", to: "node-b" }],
		version: 1,
	});
	return chat;
}

const VALID_QUIZ = {
	question: "Which mechanism raises pressure?",
	options: [{ label: "Vasoconstriction" }, { label: "Vasodilation" }],
	correctAnswer: "Vasoconstriction",
	explanation: "Narrowing the vessel increases resistance.",
	type: "check" as const,
	nodeId: "node-a",
};

const VALID_EXPLAIN = {
	question: "Name the cranial nerve carrying parasympathetic fibers to the heart.",
	correctAnswer: "Vagus nerve (CN X)",
	type: "check" as const,
	nodeId: "node-b",
};

const VALID_ASK = {
	question: "Would you like another example?",
	options: [{ label: "Yes" }, { label: "Move on" }],
};

function makeEngine(responses: Parameters<ReturnType<typeof createFauxCore>["setResponses"]>[0], modelOverride?: { provider?: string; id?: string }): PiEngine {
	const faux = createFauxCore({});
	faux.setResponses(responses);
	const baseModel = faux.getModel();
	const model = modelOverride ? { ...baseModel, ...modelOverride } : baseModel;
	return { model, streamFn: faux.streamSimple };
}

function makePluginContribution(): NativePluginQuestionContribution {
	const ac = new AbortController();
	return {
		pluginId: "custom-card",
		variant: "teach",
		signal: ac.signal,
		requireActive: () => {},
		definition: preparePluginQuestionType({
			id: "order-list",
			label: "Order List",
			contractVersion: 1,
			showThinking: true,
			questionSchema: Type.Object({ prompt: Type.String() }),
			answerSchema: Type.Object({ order: Type.Array(Type.String()) }),
			teach: {
				toolName: "custom_order_question",
				description: "Pose a custom ordering card.",
			},
		}),
	};
}

describe("makeSingleQuestionGuard (unit)", () => {
	const isQ = (name: string) => (QUESTION_TOOLS as readonly string[]).includes(name) || name === "custom_order_question";
	const msg = () => ({ role: "assistant", content: [] }) as unknown as AssistantMessage;

	it("allows the first question, blocks any second question in the same AssistantMessage, and ignores non-question tools", async () => {
		const guard = makeSingleQuestionGuard(isQ);
		const m1 = msg();

		// Non-question tool does not arm or get blocked
		assert.equal(await guard.beforeToolCall!({ assistantMessage: m1, toolCall: { id: "r1", name: "read", arguments: {} } } as never), undefined);
		await guard.afterToolCall!({ assistantMessage: m1, toolCall: { id: "r1", name: "read", arguments: {} }, result: { content: [] }, isError: false } as never);

		// First question allowed
		assert.equal(await guard.beforeToolCall!({ assistantMessage: m1, toolCall: { id: "q1", name: "quiz", arguments: {} } } as never), undefined);
		await guard.afterToolCall!({ assistantMessage: m1, toolCall: { id: "q1", name: "quiz", arguments: {} }, result: { content: [] }, isError: false } as never);

		// Non-question tool still allowed even after question
		assert.equal(await guard.beforeToolCall!({ assistantMessage: m1, toolCall: { id: "r2", name: "read", arguments: {} } } as never), undefined);

		// Any 2nd question tool in same message is blocked
		for (const second of ["explain", "quiz", "ask_user_question", "custom_order_question"]) {
			const blocked = await guard.beforeToolCall!({ assistantMessage: m1, toolCall: { id: "q2", name: second, arguments: {} } } as never);
			assert.deepEqual(blocked, { block: true, reason: SINGLE_QUESTION_PER_TURN_REASON }, `${second} must be blocked`);
		}
	});

	it("does NOT arm when the first question errored (isError or result.isError)", async () => {
		const guard = makeSingleQuestionGuard(isQ);
		for (const [isError, resultError] of [[true, false], [false, true], [true, true]] as const) {
			const m = msg();
			await guard.afterToolCall!({
				assistantMessage: m,
				toolCall: { id: "q1", name: "quiz", arguments: {} },
				result: { content: [], isError: resultError },
				isError,
			} as never);
			const next = await guard.beforeToolCall!({ assistantMessage: m, toolCall: { id: "q2", name: "explain", arguments: {} } } as never);
			assert.equal(next, undefined, `errored 1st call (${isError}/${resultError}) must allow retry/fallback`);
		}
	});

	it("resets automatically across distinct AssistantMessage objects (no cross-turn leak)", async () => {
		const guard = makeSingleQuestionGuard(isQ);
		const m1 = msg();
		const m2 = msg();
		await guard.afterToolCall!({ assistantMessage: m1, toolCall: { id: "q1", name: "quiz", arguments: {} }, result: { content: [] }, isError: false } as never);
		assert.equal((await guard.beforeToolCall!({ assistantMessage: m1, toolCall: { id: "q2", name: "explain", arguments: {} } } as never))?.block, true);
		assert.equal(await guard.beforeToolCall!({ assistantMessage: m2, toolCall: { id: "q3", name: "explain", arguments: {} } } as never), undefined);
	});
});

describe("createTeacherAgent adaptive single-question guard (integration)", () => {
	it("[quiz (valid), explain (valid)] blocks explain and ends turn with only quiz posed", async () => {
		const chat = createPlannedChat("Adaptive: quiz then explain");
		const engine = makeEngine([
			fauxAssistantMessage([
				fauxText("Let's check this step."),
				fauxToolCall("quiz", VALID_QUIZ, { id: "c-quiz" }),
				fauxToolCall("explain", VALID_EXPLAIN, { id: "c-explain" }),
			], { stopReason: "toolUse" }),
		]);
		const agent = createTeacherAgent(
			{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
			{ engine, chatId: chat.id, toolToggles: { explain: false }, teachQuestionMode: "adaptive" },
		);
		await agent.prompt("Teach me");
		const results = agent.state.messages.filter((m) => m.role === "toolResult");
		assert.equal(results.length, 2);
		const quizRes = results.find((r) => r.toolCallId === "c-quiz")!;
		const explainRes = results.find((r) => r.toolCallId === "c-explain")!;
		assert.equal(quizRes.isError, false);
		assert.equal(explainRes.isError, true);
		assert.match(JSON.stringify(explainRes.content), new RegExp(SINGLE_QUESTION_PER_TURN_REASON.slice(0, 35)));
	});

	it("[explain (valid), quiz (valid)] blocks quiz and ends turn with only explain posed", async () => {
		const chat = createPlannedChat("Adaptive: explain then quiz");
		const engine = makeEngine([
			fauxAssistantMessage([
				fauxText("Name it without options."),
				fauxToolCall("explain", VALID_EXPLAIN, { id: "c-explain" }),
				fauxToolCall("quiz", VALID_QUIZ, { id: "c-quiz" }),
			], { stopReason: "toolUse" }),
		]);
		const agent = createTeacherAgent(
			{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
			{ engine, chatId: chat.id, toolToggles: { explain: false }, teachQuestionMode: "adaptive" },
		);
		await agent.prompt("Teach me");
		const results = agent.state.messages.filter((m) => m.role === "toolResult");
		assert.equal(results.find((r) => r.toolCallId === "c-explain")?.isError, false);
		assert.equal(results.find((r) => r.toolCallId === "c-quiz")?.isError, true);
	});

	it("[quiz (valid), ask_user_question (valid)] blocks ask_user_question", async () => {
		const chat = createPlannedChat("Adaptive: quiz then ask");
		const engine = makeEngine([
			fauxAssistantMessage([
				fauxToolCall("quiz", VALID_QUIZ, { id: "c-quiz" }),
				fauxToolCall("ask_user_question", VALID_ASK, { id: "c-ask" }),
			], { stopReason: "toolUse" }),
		]);
		const agent = createTeacherAgent(
			{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
			{ engine, chatId: chat.id, toolToggles: { explain: false }, teachQuestionMode: "adaptive" },
		);
		await agent.prompt("Teach me");
		const results = agent.state.messages.filter((m) => m.role === "toolResult");
		assert.equal(results.find((r) => r.toolCallId === "c-quiz")?.isError, false);
		assert.equal(results.find((r) => r.toolCallId === "c-ask")?.isError, true);
	});

	it("[quiz (invalid nodeId), explain (valid)] allows explain after errored first call", async () => {
		const chat = createPlannedChat("Adaptive: invalid quiz then valid explain");
		const engine = makeEngine([
			fauxAssistantMessage([
				fauxToolCall("quiz", { ...VALID_QUIZ, nodeId: "nonexistent-node" }, { id: "c-bad-quiz" }),
				fauxToolCall("explain", VALID_EXPLAIN, { id: "c-explain" }),
			], { stopReason: "toolUse" }),
		]);
		const agent = createTeacherAgent(
			{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
			{ engine, chatId: chat.id, toolToggles: { explain: false }, teachQuestionMode: "adaptive" },
		);
		await agent.prompt("Teach me");
		const results = agent.state.messages.filter((m) => m.role === "toolResult");
		assert.equal(results.find((r) => r.toolCallId === "c-bad-quiz")?.isError, true);
		assert.equal(results.find((r) => r.toolCallId === "c-explain")?.isError, false);
	});

	it("[quiz (schema invalid), quiz (valid)] allows second valid quiz", async () => {
		const chat = createPlannedChat("Adaptive: schema invalid then valid");
		const engine = makeEngine([
			fauxAssistantMessage([
				fauxToolCall("quiz", { question: "Missing fields" }, { id: "c-schema-bad" }),
				fauxToolCall("quiz", VALID_QUIZ, { id: "c-good-quiz" }),
			], { stopReason: "toolUse" }),
		]);
		const agent = createTeacherAgent(
			{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
			{ engine, chatId: chat.id, toolToggles: { explain: false }, teachQuestionMode: "adaptive" },
		);
		await agent.prompt("Teach me");
		const results = agent.state.messages.filter((m) => m.role === "toolResult");
		assert.equal(results.find((r) => r.toolCallId === "c-schema-bad")?.isError, true);
		assert.equal(results.find((r) => r.toolCallId === "c-good-quiz")?.isError, false);
	});

	it("[read, quiz (valid), explain (valid)] preserves read and quiz, blocks explain", async () => {
		const chat = createPlannedChat("Adaptive: read + quiz + explain");
		const engine = makeEngine([
			fauxAssistantMessage([
				fauxToolCall("read", { path: path.join(PATHS.root, "package.json"), limit: 1 }, { id: "c-read" }),
				fauxToolCall("quiz", VALID_QUIZ, { id: "c-quiz" }),
				fauxToolCall("explain", VALID_EXPLAIN, { id: "c-explain" }),
			], { stopReason: "toolUse" }),
		]);
		const agent = createTeacherAgent(
			{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
			{ engine, chatId: chat.id, toolToggles: { explain: false }, teachQuestionMode: "adaptive" },
		);
		await agent.prompt("Check package and ask");
		const results = agent.state.messages.filter((m) => m.role === "toolResult");
		assert.equal(results.find((r) => r.toolCallId === "c-read")?.isError, false);
		assert.equal(results.find((r) => r.toolCallId === "c-quiz")?.isError, false);
		assert.equal(results.find((r) => r.toolCallId === "c-explain")?.isError, true);
	});

	it("[quiz, pluginQuestion] and [pluginQuestion, quiz] block the second without orphaned plugin poses", async () => {
		for (const first of ["quiz", "plugin"] as const) {
			const chat = createPlannedChat(`Adaptive: ${first} first with plugin`);
			const pluginCall = fauxToolCall(
				"custom_order_question",
				{ question: "Order A, B, C", payload: { prompt: "Order A, B, C" }, nodeId: "node-b", type: "check" },
				{ id: "c-plugin" },
			);
			const quizCall = fauxToolCall("quiz", VALID_QUIZ, { id: "c-quiz" });
			const engine = makeEngine([
				fauxAssistantMessage(first === "quiz" ? [quizCall, pluginCall] : [pluginCall, quizCall], { stopReason: "toolUse" }),
			]);
			const agent = createTeacherAgent(
				{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
				{
					engine,
					chatId: chat.id,
					toolToggles: { explain: false },
					teachQuestionMode: "adaptive",
					pluginContributions: () => ({
						instructions: [],
						tools: [],
						questionTypes: [makePluginContribution()],
					}),
				},
			);
			const ledger = pluginQuestionLedgerFor(agent);
			assert.ok(ledger, "plugin question ledger bound");
			assert.equal(ledger.hasTool("custom_order_question"), true, "ledger exposes plugin question tool via hasTool");
			await agent.prompt("Go");
			const results = agent.state.messages.filter((m) => m.role === "toolResult");
			const quizRes = results.find((r) => r.toolCallId === "c-quiz")!;
			const pluginRes = results.find((r) => r.toolCallId === "c-plugin")!;
			if (first === "quiz") {
				assert.equal(quizRes.isError, false);
				assert.equal(pluginRes.isError, true);
				assert.equal(ledger.isAcknowledgment(pluginRes), false, "blocked plugin question never acknowledges");
			} else {
				assert.equal(pluginRes.isError, false);
				assert.equal(ledger.isAcknowledgment(pluginRes), true);
				assert.equal(quizRes.isError, true);
			}
		}
	});

	it("resets across turns: Turn 1 quiz -> learner answer -> Turn 2 explain succeeds", async () => {
		const chat = createPlannedChat("Adaptive: multi-turn reset");
		const engine = makeEngine([
			fauxAssistantMessage([fauxToolCall("quiz", VALID_QUIZ, { id: "c-turn1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("explain", VALID_EXPLAIN, { id: "c-turn2" })], { stopReason: "toolUse" }),
		]);
		const agent = createTeacherAgent(
			{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
			{ engine, chatId: chat.id, toolToggles: { explain: false }, teachQuestionMode: "adaptive" },
		);
		await agent.prompt("Start");
		const res1 = agent.state.messages.filter((m) => m.role === "toolResult");
		assert.equal(res1.find((r) => r.toolCallId === "c-turn1")?.isError, false);

		// Replace placeholder with learner answer and continue turn 2
		const nextMessages = [
			...agent.state.messages.filter((m) => !(m.role === "toolResult" && m.toolCallId === "c-turn1")),
			newAnswerResult("c-turn1", "quiz", {
				kind: "quiz",
				questionType: "check",
				questionText: VALID_QUIZ.question,
				dontKnow: false,
				answers: [{ index: 1, label: "Vasoconstriction" }],
				correctIndices: [1],
				correct: true,
				answeredAt: new Date().toISOString(),
			}),
		];
		agent.state.messages = nextMessages as never;
		await agent.continue();
		const res2 = agent.state.messages.filter(
			(m): m is ToolResultMessage => m.role === "toolResult" && m.toolCallId === "c-turn2",
		);
		assert.equal(res2.length, 1);
		assert.equal(res2[0]!.isError, false, "Turn 2 explain must succeed cleanly");
	});

	it("composes narrationHooks.afterToolCall and singleQuestionHooks.afterToolCall on Claude models", async () => {
		const chat = createPlannedChat("Adaptive: Claude hook composition");
		const narrationSig = Buffer.from("\x08\x04\x12\x10\n\x11\x08\x13\x18\x028\x01B\tnarration\x12\x0cpayload").toString("base64");
		const engine = makeEngine(
			[
				fauxAssistantMessage([
					{ type: "thinking", thinking: "", thinkingSignature: narrationSig },
					fauxToolCall("send_to_user", { message: "Here is the complete explanation before the check." }, { id: "c-send" }),
					fauxToolCall("quiz", VALID_QUIZ, { id: "c-quiz" }),
					fauxToolCall("explain", VALID_EXPLAIN, { id: "c-explain" }),
				], { stopReason: "toolUse" }),
			],
			{ provider: "anthropic", id: "claude-sonnet-5-5" },
		);
		const agent = createTeacherAgent(
			{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
			{ engine, chatId: chat.id, toolToggles: { explain: false }, teachQuestionMode: "adaptive" },
		);
		await agent.prompt("Teach me");
		const results = agent.state.messages.filter((m) => m.role === "toolResult");
		// send_to_user succeeds -> narrationHooks.afterToolCall records delivery -> quiz passes narrationGuard!
		assert.equal(results.find((r) => r.toolCallId === "c-send")?.isError, false);
		assert.equal(results.find((r) => r.toolCallId === "c-quiz")?.isError, false, "narrationHooks.afterToolCall must remain intact");
		// quiz succeeds -> singleQuestionHooks.afterToolCall arms -> explain blocked!
		assert.equal(results.find((r) => r.toolCallId === "c-explain")?.isError, true, "singleQuestionHooks must still block 2nd question");
	});

	it("leaves Prober strictly 2-state and legacy non-adaptive bare Teacher unaffected", async () => {
		const chat = createPlannedChat("Isolation check");
		const proberEngine = makeEngine([fauxAssistantMessage([fauxText("Probing.")])]);
		const prober = createProberAgent(
			{ chatId: chat.id, chatStore, deliver: () => {}, jobStore, spawn: () => {} },
			{ engine: proberEngine, chatId: chat.id, toolToggles: { explain: false }, teachQuestionMode: "adaptive" },
		);
		const proberToolNames = prober.state.tools.map((t) => t.name);
		assert.equal(proberToolNames.includes("probe"), true);
		assert.equal(proberToolNames.includes("recall"), false);
		assert.equal(proberToolNames.includes("explain"), false);

		// Legacy non-adaptive bare Teacher keeps parallel [quiz, ask_user_question] unblocked
		const legacyEngine = makeEngine([
			fauxAssistantMessage([
				fauxToolCall("quiz", VALID_QUIZ, { id: "c-legacy-quiz" }),
				fauxToolCall("ask_user_question", VALID_ASK, { id: "c-legacy-ask" }),
			], { stopReason: "toolUse" }),
		]);
		const legacyTeacher = createTeacherAgent(undefined, { engine: legacyEngine });
		await legacyTeacher.prompt("Two questions");
		const results = legacyTeacher.state.messages.filter((m) => m.role === "toolResult");
		assert.equal(results.find((r) => r.toolCallId === "c-legacy-quiz")?.isError, false);
		assert.equal(results.find((r) => r.toolCallId === "c-legacy-ask")?.isError, false);
	});

	it("computes enforceSingleQuestion against filtered phaseTools when a plugin teaching kind narrows tools", async () => {
		const chat = createPlannedChat("Plugin teaching kind narrows explain");
		// Kind disables explain even though teachQuestionMode is adaptive -> only quiz + ask_user_question survive in phaseTools
		const narrowedEngine = makeEngine([
			fauxAssistantMessage([
				fauxToolCall("quiz", VALID_QUIZ, { id: "c-kind-quiz" }),
				fauxToolCall("ask_user_question", VALID_ASK, { id: "c-kind-ask" }),
			], { stopReason: "toolUse" }),
		]);
		const narrowed = createTeacherAgent(
			{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
			{
				engine: narrowedEngine,
				chatId: chat.id,
				teachQuestionMode: "adaptive",
				sessionKind: { id: "fixture:quiz-only", tools: { teacher: { explain: false } } },
			},
		);
		const narrowedToolNames = narrowed.state.tools.map((t) => t.name);
		assert.equal(narrowedToolNames.includes("quiz"), true);
		assert.equal(narrowedToolNames.includes("explain"), false);
		await narrowed.prompt("Narrowed kind");
		const narrowedResults = narrowed.state.messages.filter((m) => m.role === "toolResult");
		assert.equal(narrowedResults.find((r) => r.toolCallId === "c-kind-quiz")?.isError, false);
		assert.equal(narrowedResults.find((r) => r.toolCallId === "c-kind-ask")?.isError, false);

		// Kind narrows an unrelated tool (grep: false) -> both quiz & explain survive in phaseTools -> single-question guard stays active
		const activeEngine = makeEngine([
			fauxAssistantMessage([
				fauxToolCall("quiz", VALID_QUIZ, { id: "c-kind2-quiz" }),
				fauxToolCall("explain", VALID_EXPLAIN, { id: "c-kind2-explain" }),
			], { stopReason: "toolUse" }),
		]);
		const active = createTeacherAgent(
			{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
			{
				engine: activeEngine,
				chatId: chat.id,
				teachQuestionMode: "adaptive",
				sessionKind: { id: "fixture:no-grep", tools: { teacher: { grep: false } } },
			},
		);
		await active.prompt("Both quiz and explain kept");
		const activeResults = active.state.messages.filter((m) => m.role === "toolResult");
		assert.equal(activeResults.find((r) => r.toolCallId === "c-kind2-quiz")?.isError, false);
		assert.equal(activeResults.find((r) => r.toolCallId === "c-kind2-explain")?.isError, true);
	});
});
