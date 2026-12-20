/**
 * Post-plan first-teaching-check recovery (`firstTeachingCheckRecovery` in
 * src/agent/teacher-agent.ts). Verifies pure eligibility/prose helpers and
 * end-to-end turn continuation, escape-hatch empty stop (non-subscription and
 * subscription requestCycle paths), plan revision, in-flight async jobs,
 * send_to_user delivery, plugin question tools, and provider/role boundaries.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxThinking,
	fauxToolCall,
	type FauxResponseStep,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { AgentBuildOptions, TeachingAgent } from "../src/agent/teacher-agent.ts";
import type { PiEngine } from "../src/agent/models.ts";
import type { LhMarkerMessage, LhMessage } from "../src/core/native-messages.ts";
import type { JobRecord } from "../src/core/contracts.ts";
import type { QuestionData } from "../src/core/question-core.ts";
import type { NativePluginQuestionContribution } from "../src/agent/plugin-question-tools.ts";

// Set storage/auth seams BEFORE any config-loading imports.
assert.equal(process.env.NODE_ENV, "test", "Run with NODE_ENV=test; these tests must not invoke real providers.");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-first-teaching-check-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "test-key-presence-gate";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const teacherAgentMod = await import("../src/agent/teacher-agent.ts");
const { createTeacherAgent } = teacherAgentMod;
const { SubscriptionRequestCycle } = await import("../src/agent/subscription-request-cycle.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { buildAnswer, normalizeOptions, resolveCorrect } = await import("../src/core/question-core.ts");
const { endsInFailedTurn } = await import("../src/core/input-events.ts");
const {
	answeredQuestionType,
	asAgentMessages,
	hasUnresolvedQuestion,
	newAnswerResult,
	newUserMessage,
	pendingPluginQuestionOf,
} = await import("../src/core/native-messages.ts");
const { buildSubagentSteer } = await import("../src/core/contracts.ts");
const { newCompactionMarker } = await import("../src/core/compaction.ts");
const { preparePluginQuestionType } = await import("../src/core/plugin-questions.ts");
const { preparePluginQuestionAnswer } = await import("../src/server/plugin-questions.ts");

after(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

const PLAN_MERMAID = [
	"graph TD",
	"  orbits[Inner planet order] --> periods[Orbital periods]",
].join("\n");

const REVISED_PLAN_MERMAID = [
	"graph TD",
	"  orbits[Inner planet order] --> temperature[Surface temperatures] --> periods[Orbital periods]",
].join("\n");

const QUIZ_INPUT = {
	question: "Which planet sits closest to the Sun?",
	options: [{ label: "Venus" }, { label: "Mercury" }],
	correctAnswer: "Mercury",
	explanation: "Mercury orbits closest to the Sun.",
	type: "check",
	nodeId: "orbits",
};

const SUBSTANTIAL_PROSE =
	"Starting from the Sun and moving outward, the four rocky inner planets sit in a fixed order: Mercury, Venus, Earth, and Mars. " +
	"Mercury orbits tightest to the Sun, so it sweeps around in the shortest year while experiencing extreme swings between sunlit heat and nightside cold.";
assert.ok(SUBSTANTIAL_PROSE.length >= 200, "fixture prose must exceed FIRST_TEACHING_CHECK_MIN_CHARS");

const CLARIFYING_QUESTION_260 =
	"Before we jump into the first step on inner planet order, do you want to focus mainly on how orbital distance sets each planet's year length, " +
	"or should we also compare their surface atmospheres and temperatures right away as we move through the map?";
assert.ok(
	CLARIFYING_QUESTION_260.length >= 200 && CLARIFYING_QUESTION_260.length < 400,
	"fixture clarifying question must sit in [200, 400) chars",
);

const LONG_PROSE_WITH_QUESTION =
	SUBSTANTIAL_PROSE +
	" Venus sits just outside Mercury, yet its dense carbon dioxide blanket traps heat so efficiently that its surface stays hotter than Mercury's noon side. " +
	"Earth follows in the temperate band where liquid water persists, and Mars sits beyond it with a thin atmosphere. Notice how distance alone does not dictate surface temperature?";
assert.ok(LONG_PROSE_WITH_QUESTION.length >= 400, "fixture long prose with trailing '?' must be >= 400 chars");

function scripted(steps: FauxResponseStep[], fauxOptions: Parameters<typeof createFauxCore>[0] = {}) {
	const histories: string[] = [];
	let dispatchCount = 0;
	const faux = createFauxCore(fauxOptions);
	faux.setResponses(steps);
	const engine: PiEngine = {
		model: faux.getModel(),
		streamFn: (model, context, options) => {
			dispatchCount++;
			histories.push(JSON.stringify(context.messages));
			return faux.streamSimple(model, context, options);
		},
	};
	return {
		engine,
		histories,
		faux,
		get dispatchCount() {
			return dispatchCount;
		},
	};
}

function post(chatId: string, input: unknown): Request {
	return new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input }),
	});
}

type AgentFactory = (opts: AgentBuildOptions & { teaching: boolean }) => TeachingAgent;

async function turn(engine: PiEngine, chatId: string, input: unknown, buildAgent?: AgentFactory): Promise<Response> {
	const ack = await handleChatRequest(
		post(chatId, input),
		buildAgent ??
			((opts) =>
				createTeacherAgent(
					{ chatId, chatStore, jobStore, spawn: () => {} },
					{ ...opts, engine },
				)),
	);
	if (ack.status === 200) {
		const handle = runningTurn(chatId);
		if (handle) await new Response(handle.subscribe()).text();
	}
	return ack;
}

function createConfiguredChat(title: string) {
	const chat = chatStore.createChat(title);
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	return chat;
}

function gradedAnswer(toolCallId = "chk-1") {
	const options = normalizeOptions(QUIZ_INPUT.options);
	const qd: QuestionData = {
		id: toolCallId,
		kind: "quiz",
		question: QUIZ_INPUT.question,
		mode: "single-select",
		options,
		correctIndices: resolveCorrect(QUIZ_INPUT.correctAnswer, options).indices,
		explanation: QUIZ_INPUT.explanation,
		createdAt: new Date().toISOString(),
	};
	return buildAnswer(qd, { values: ["Mercury"], thinking: "Mercury is innermost", confidence: 90 });
}

function teacherFactory(
	engine: PiEngine,
	chatId: string,
	spawn: (job: JobRecord, agent: TeachingAgent) => void = () => {},
	extraOpts?: Partial<AgentBuildOptions>,
): AgentFactory {
	return (opts) => {
		let agent!: TeachingAgent;
		agent = createTeacherAgent(
			{ chatId, chatStore, jobStore, spawn: (job) => spawn(job, agent) },
			{ ...opts, ...extraOpts, engine },
		);
		return agent;
	};
}

function planInitSteps(mermaid = PLAN_MERMAID, callId = "plan-1"): FauxResponseStep[] {
	return [
		() => fauxAssistantMessage([fauxToolCall("plan_init", { mermaid }, { id: callId })], { stopReason: "toolUse" }),
		() => fauxAssistantMessage("Here is the two-step plan for inner planet order and orbital periods. Ready to begin?"),
	];
}

function sideMarker(customType: "side-question" | "side-question-told", id: string): LhMarkerMessage {
	return {
		id,
		role: "custom",
		customType,
		content: "Recorded learner–helper conversation update",
		display: false,
		details: { threadId: "side_1" },
		timestamp: Date.now(),
	};
}

function planInitResult(ok: boolean, isError = false, id = "tr-plan"): LhMessage {
	return {
		id,
		role: "toolResult",
		toolCallId: "plan-1",
		toolName: "plan_init",
		content: [{ type: "text", text: JSON.stringify({ ok }) }],
		details: ok ? { ok: true, tree: { nodes: [{ id: "orbits", title: "Orbits" }], edges: [], version: 1 } } : { ok: false },
		isError,
		timestamp: Date.now(),
	};
}

describe("firstTeachingCheckRecovery — pure helpers (unit)", () => {
	it("1. returns true after clean plan_init + clean plan presentation + user message (including trailing side-question markers)", () => {
		const isAwaiting = (teacherAgentMod as Record<string, unknown>).isAwaitingFirstTeachingCheck as (
			messages: readonly unknown[],
		) => boolean;
		assert.equal(typeof isAwaiting, "function", "isAwaitingFirstTeachingCheck must be exported");

		const planCall: LhMessage = {
			...fauxAssistantMessage([fauxToolCall("plan_init", { mermaid: PLAN_MERMAID }, { id: "plan-1" })], { stopReason: "toolUse" }),
			id: "a-plan-call",
		};
		const planPresent: LhMessage = {
			...fauxAssistantMessage("Here is our plan. Let me know if you want to start."),
			id: "a-plan-present",
		};
		const approval = newUserMessage("Looks great, let's start.");

		assert.equal(
			isAwaiting(asAgentMessages([newUserMessage("teach me"), planCall, planInitResult(true), planPresent, approval])),
			true,
		);
		assert.equal(
			isAwaiting(
				asAgentMessages([
					newUserMessage("teach me"),
					planCall,
					planInitResult(true),
					planPresent,
					approval,
					sideMarker("side-question", "sq-1"),
					sideMarker("side-question-told", "sq-2"),
				]),
			),
			true,
			"trailing side-question markers are ignored",
		);
	});

	it("2. returns false when plan_init is absent/unclean, tail is not user, or no clean assistant presented the plan", () => {
		const isAwaiting = (teacherAgentMod as Record<string, unknown>).isAwaitingFirstTeachingCheck as (
			messages: readonly unknown[],
		) => boolean;
		assert.equal(typeof isAwaiting, "function");

		const planPresent: LhMessage = { ...fauxAssistantMessage("Here is the plan."), id: "a-present" };
		const errPresent: LhMessage = {
			...fauxAssistantMessage("", { stopReason: "error", errorMessage: "failed" }),
			id: "a-err",
		};
		const abortedPresent: LhMessage = {
			...fauxAssistantMessage("partial", { stopReason: "aborted" }),
			id: "a-abort",
		};

		// No plan_init
		assert.equal(isAwaiting(asAgentMessages([newUserMessage("hi"), planPresent, newUserMessage("go")])), false);
		// Errored plan_init
		assert.equal(isAwaiting(asAgentMessages([planInitResult(true, true), planPresent, newUserMessage("go")])), false);
		// details.ok !== true
		assert.equal(isAwaiting(asAgentMessages([planInitResult(false, false), planPresent, newUserMessage("go")])), false);
		// Tail is toolResult, not user
		assert.equal(
			isAwaiting(asAgentMessages([planInitResult(true), planPresent, newAnswerResult("chk-1", "quiz", gradedAnswer())])),
			false,
		);
		// No clean assistant presentation between plan_init and user approval
		assert.equal(isAwaiting(asAgentMessages([planInitResult(true), newUserMessage("go")])), false);
		assert.equal(isAwaiting(asAgentMessages([planInitResult(true), errPresent, newUserMessage("go")])), false);
		assert.equal(isAwaiting(asAgentMessages([planInitResult(true), abortedPresent, newUserMessage("go")])), false);
	});

	it("3. returns false across a compaction boundary", () => {
		const isAwaiting = (teacherAgentMod as Record<string, unknown>).isAwaitingFirstTeachingCheck as (
			messages: readonly unknown[],
		) => boolean;
		assert.equal(typeof isAwaiting, "function");

		const planPresent: LhMessage = { ...fauxAssistantMessage("Here is the plan."), id: "a-present" };
		const compact = newCompactionMarker("summary", {
			firstKeptMessageId: "a-present",
			tokensBefore: 1000,
			model: "fixture",
			at: "2026-01-01T00:00:00Z",
		});
		assert.equal(
			isAwaiting(asAgentMessages([planInitResult(true), compact, planPresent, newUserMessage("continue")])),
			false,
			"must never cross a compaction marker looking for plan_init",
		);
	});

	it("4. returns false once any clean built-in question was posed after plan_init, but ignores errored question calls", () => {
		const isAwaiting = (teacherAgentMod as Record<string, unknown>).isAwaitingFirstTeachingCheck as (
			messages: readonly unknown[],
		) => boolean;
		assert.equal(typeof isAwaiting, "function");

		const planPresent: LhMessage = { ...fauxAssistantMessage("Here is the plan."), id: "a-present" };

		for (const toolName of ["quiz", "explain", "ask_user_question"] as const) {
			const posed: LhMessage = {
				...fauxAssistantMessage([fauxToolCall(toolName, { question: "Q?" }, { id: "q-1" })], { stopReason: "toolUse" }),
				id: `a-${toolName}`,
			};
			const answered: LhMessage = {
				id: `tr-${toolName}`,
				role: "toolResult",
				toolCallId: "q-1",
				toolName,
				content: [{ type: "text", text: "Answer" }],
				details: {},
				isError: false,
				timestamp: Date.now(),
			};
			assert.equal(
				isAwaiting(asAgentMessages([planInitResult(true), planPresent, posed, answered, newUserMessage("next")])),
				false,
				`answered ${toolName} after plan_init clears first-teaching-check eligibility`,
			);
		}

		// Errored question call (validation rejection) must NOT clear eligibility
		const badPose: LhMessage = {
			...fauxAssistantMessage([fauxToolCall("quiz", { question: "bad" }, { id: "q-bad" })], { stopReason: "toolUse" }),
			id: "a-bad-pose",
		};
		const badResult: LhMessage = {
			id: "tr-bad",
			role: "toolResult",
			toolCallId: "q-bad",
			toolName: "quiz",
			content: [{ type: "text", text: "Invalid input" }],
			details: {},
			isError: true,
			timestamp: Date.now(),
		};
		assert.equal(
			isAwaiting(asAgentMessages([planInitResult(true), badPose, badResult, planPresent, newUserMessage("start")])),
			true,
			"errored built-in question call does not count as a posed check",
		);
	});

	it("5. returns false when a plugin question has status === 'posed' (even after answered), but keeps true for failed 'attempt'", () => {
		const isAwaiting = (teacherAgentMod as Record<string, unknown>).isAwaitingFirstTeachingCheck as (
			messages: readonly unknown[],
		) => boolean;
		assert.equal(typeof isAwaiting, "function");

		const planPresent: LhMessage = { ...fauxAssistantMessage("Here is the plan."), id: "a-present" };
		const pluginDef = preparePluginQuestionType({
			id: "rank",
			label: "Rank check",
			contractVersion: 1,
			showThinking: false,
			questionSchema: Type.Object({ prompt: Type.String() }),
			answerSchema: Type.String(),
			teach: { toolName: "plugin_rank", description: "Pose a ranking check." },
		});

		const posedPluginMsg: LhMessage = {
			...fauxAssistantMessage(
				[fauxToolCall("plugin_rank", { question: "Order them", type: "check", nodeId: "orbits", payload: { prompt: "order" } }, { id: "pq-1" })],
				{ stopReason: "toolUse" },
			),
			id: "a-pq-posed",
			lhQuestions: {
				"0": {
					protocolVersion: 1,
					pluginId: "fixture",
					typeId: "rank",
					label: "Rank check",
					variant: "teach",
					questionId: "qid-1",
					occurrence: { messageId: "a-pq-posed", contentIndex: 0, toolCallId: "pq-1", toolName: "plugin_rank" },
					contractVersion: 1,
					input: { question: "Order them", type: "check", nodeId: "orbits", payload: { prompt: "order" } },
					questionSchema: pluginDef.questionSchema,
					answerSchema: pluginDef.answerSchema,
					showThinking: false,
					requiresAnswerRefinement: false,
				},
			},
		};
		const answeredPluginResult: LhMessage = {
			id: "tr-pq-1",
			role: "toolResult",
			toolCallId: "pq-1",
			toolName: "plugin_rank",
			content: [{ type: "text", text: "Mercury" }],
			details: {
				kind: "plugin-question",
				questionId: "qid-1",
				pluginId: "fixture",
				typeId: "rank",
				contractVersion: 1,
				answer: "Mercury",
				answeredAt: new Date().toISOString(),
			},
			isError: false,
			timestamp: Date.now(),
		};
		assert.equal(
			isAwaiting(asAgentMessages([planInitResult(true), planPresent, posedPluginMsg, answeredPluginResult, newUserMessage("next")])),
			false,
			"answered posed plugin question clears first-teaching-check eligibility via readPluginQuestionMessageAnnotation",
		);

		// Failed plugin question attempt (status === "attempt") must stay eligible
		const attemptPluginMsg: LhMessage = {
			...fauxAssistantMessage([fauxToolCall("plugin_rank", { question: "bad" }, { id: "pq-bad" })], { stopReason: "toolUse" }),
			id: "a-pq-attempt",
			lhQuestions: {
				"0": {
					protocolVersion: 1,
					pluginId: "fixture",
					typeId: "rank",
					label: "Rank check",
					variant: "teach",
					// attempt only (no snapshot fields)
				},
			},
		};
		assert.equal(
			isAwaiting(asAgentMessages([planInitResult(true), planPresent, attemptPluginMsg, newUserMessage("start")])),
			true,
			"failed plugin question attempt does not clear eligibility",
		);
	});

	it("6. isSubstantialTeachingProse enforces 200-char minimum and <400-char trailing-question exclusion", () => {
		const isSubstantial = (teacherAgentMod as Record<string, unknown>).isSubstantialTeachingProse as (
			text: string,
		) => boolean;
		assert.equal(typeof isSubstantial, "function", "isSubstantialTeachingProse must be exported");

		assert.equal(isSubstantial("a".repeat(199)), false, "199 chars is too short");
		assert.equal(isSubstantial(`   ${"a".repeat(190)}   `), false, "whitespace padding does not count");
		assert.equal(isSubstantial("a".repeat(200)), true, "200-char statement is substantial");
		assert.equal(isSubstantial(`${"a".repeat(250)}?`), false, "251-char trailing '?' is clarifying question");
		assert.equal(isSubstantial(`${"a".repeat(250)}？`), false, "fullwidth '？' is clarifying question");
		assert.equal(isSubstantial(`${"a".repeat(250)}?"`), false, "closing quote after '?' still matches");
		assert.equal(isSubstantial(`${"a".repeat(250)}?)`), false, "closing paren after '?' still matches");
		assert.equal(isSubstantial(`${"a".repeat(250)}?*`), false, "markdown emphasis after '?' still matches");
		assert.equal(isSubstantial(`${"a".repeat(398)}?`), false, "399 chars ending with '?' is still < 400");
		assert.equal(isSubstantial(`${"a".repeat(399)}?`), true, "400 chars ending with '?' counts as substantial teaching prose");
		assert.equal(isSubstantial(SUBSTANTIAL_PROSE), true);
		assert.equal(isSubstantial(CLARIFYING_QUESTION_260), false);
		assert.equal(isSubstantial(LONG_PROSE_WITH_QUESTION), true);
	});
});

describe("firstTeachingCheckRecovery — integration", () => {
	it("1. substantial prose without check after plan approval gets one continuation that poses the opening check, and does not re-trigger on later user turns", async () => {
		const { engine, histories } = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage("Correct — Mercury sits closest to the Sun. Ready for orbital periods."),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat = createConfiguredChat("Test: first teaching check recovery");
		const factory = teacherFactory(engine, chat.id);

		// Turn 1: plan_init + plan presentation
		await turn(engine, chat.id, { type: "text", text: "Teach me inner planet order." }, factory);
		assert.equal(histories.length, 2, "plan_init + plan presentation");

		// Turn 2: learner approves plan; model delivers substantial prose without check -> recovery fires once
		await turn(engine, chat.id, { type: "text", text: "Looks good, let's start." }, factory);
		const saved = chatStore.getChat(chat.id)!;
		assert.equal(histories.length, 4, "plan_init, presentation, prose-only teaching, one recovery continuation");
		assert.match(histories[3]!, /delivered the opening teaching step after the plan, but your turn ended without a check/);
		assert.doesNotMatch(JSON.stringify(saved.messages), /delivered the opening teaching step after the plan/, "hidden system reminder never persists");
		assert.match(JSON.stringify(saved.messages.at(-1)), /chk-1/, "recovery posed the opening step check");
		assert.equal(hasUnresolvedQuestion(saved.messages), true);
		assert.equal(endsInFailedTurn(saved.messages), false);
		assert.equal(saved.turns?.at(-1)?.steps.length, 2, "both provider requests stay inside one application turn");

		// Turn 3: answer the check cleanly
		await turn(engine, chat.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, factory);
		assert.equal(histories.length, 5);

		// Turn 4: later user message -> substantial prose without check must NOT re-trigger firstTeachingCheckRecovery
		await turn(engine, chat.id, { type: "text", text: "Can you summarize that again?" }, factory);
		assert.equal(histories.length, 6, "no recovery after first check was already posed");
		assert.doesNotMatch(histories[5]!, /delivered the opening teaching step after the plan/);
	});

	it("2. empty escape-hatch stop on continuation ends cleanly on both non-subscription and subscription (requestCycle) paths", async () => {
		// 2a. Non-subscription path (no requestCycle — guardThinkingOnlyEmptyStream active)
		const { engine, histories } = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage(""),
		]);
		const chat = createConfiguredChat("Test: escape hatch non-subscription");
		const factory = teacherFactory(engine, chat.id);
		await turn(engine, chat.id, { type: "text", text: "Teach me inner planets." }, factory);
		await turn(engine, chat.id, { type: "text", text: "Wait, can we discuss the order of topics first?" }, factory);
		const saved = chatStore.getChat(chat.id)!;
		assert.equal(histories.length, 4, "plan_init, presentation, prose, one escape-hatch empty stop (no extra empty retry)");
		assert.equal(endsInFailedTurn(saved.messages), false);
		const lastMsg = saved.messages.at(-1);
		assert.equal(lastMsg?.role === "assistant" && lastMsg.stopReason, "stop");
		assert.equal(isTurnRunning(chat.id), false);

		// 2b. Subscription path (requestCycle active — thinkingRecovery must NOT hijack the escape-hatch empty stop)
		const planCall: LhMessage = {
			...fauxAssistantMessage([fauxToolCall("plan_init", { mermaid: PLAN_MERMAID }, { id: "plan-1" })], { stopReason: "toolUse" }),
			id: "sub-plan-call",
		};
		const planPresent: LhMessage = {
			...fauxAssistantMessage("Here is the plan. Ready?"),
			id: "sub-plan-present",
		};
		const approval = newUserMessage("Wait, can we talk about the topic order first?");
		const initialMessages = asAgentMessages([planCall, planInitResult(true, false, "sub-tr-plan"), planPresent, approval]);
		const purpose = { background: false };
		const scope = { accountId: "acc-1", epoch: 1, authorityRevision: 1, selectedModelId: "gpt-6.2-sol" };
		const cycle = new SubscriptionRequestCycle({
			initialMessages,
			foregroundOwed: true,
			purpose,
			scopeCurrent: () => true,
			restoreAutomatic: () => {},
		});
		const subFaux = createFauxCore({ provider: "chatgpt", models: [{ id: "gpt-6.2-sol" }] });
		const subHistories: string[] = [];
		subFaux.setResponses([
			(context) => {
				subHistories.push(JSON.stringify(context.messages));
				return fauxAssistantMessage(SUBSTANTIAL_PROSE);
			},
			(context) => {
				subHistories.push(JSON.stringify(context.messages));
				return fauxAssistantMessage("");
			},
		]);
		const agent = createTeacherAgent(undefined, {
			engine: {
				model: subFaux.getModel(),
				streamFn: (model, context, options) => {
					cycle.captured(scope);
					cycle.beforeDispatch(scope);
					return subFaux.streamSimple(model, context, options);
				},
			},
			messages: initialMessages,
			requestCycle: cycle,
			callPurpose: purpose,
		});
		agent.subscribe((event) => {
			cycle.hold(event);
		});
		await agent.continue();
		assert.equal(subHistories.length, 2, "subscription escape hatch stops in 2 dispatches without thinkingRecovery retry");
		assert.match(subHistories[1]!, /end with an empty response/);
		const subLast = agent.state.messages.at(-1);
		assert.equal(subLast?.role === "assistant" && subLast.stopReason, "stop");
	});

	it("3. second prose-only response after continuation stands cleanly with at most one automatic continuation", async () => {
		const { engine, histories } = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage("Let me add one more clarifying note before you jump in."),
		]);
		const chat = createConfiguredChat("Test: bounded single continuation");
		const factory = teacherFactory(engine, chat.id);
		await turn(engine, chat.id, { type: "text", text: "Teach me inner planets." }, factory);
		await turn(engine, chat.id, { type: "text", text: "Start please." }, factory);
		const saved = chatStore.getChat(chat.id)!;
		assert.equal(histories.length, 4, "bounded to exactly one continuation");
		assert.equal(endsInFailedTurn(saved.messages), false);
		const last = saved.messages.at(-1);
		assert.equal(last?.role === "assistant" && last.stopReason, "stop");
	});

	it("4. short reply (<200 chars) and short clarifying question (<400 chars ending in '?') do NOT trigger continuation", async () => {
		// Short reply
		const shortRun = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage("Sure, we can pause right here until you are ready."),
		]);
		const chat1 = createConfiguredChat("Test: short reply no continuation");
		const f1 = teacherFactory(shortRun.engine, chat1.id);
		await turn(shortRun.engine, chat1.id, { type: "text", text: "Teach me." }, f1);
		await turn(shortRun.engine, chat1.id, { type: "text", text: "Hold on a second." }, f1);
		assert.equal(shortRun.histories.length, 3, "short reply does not trigger continuation");

		// Short clarifying question (200..399 chars ending with '?')
		const qRun = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage(CLARIFYING_QUESTION_260),
		]);
		const chat2 = createConfiguredChat("Test: clarifying question no continuation");
		const f2 = teacherFactory(qRun.engine, chat2.id);
		await turn(qRun.engine, chat2.id, { type: "text", text: "Teach me." }, f2);
		await turn(qRun.engine, chat2.id, { type: "text", text: "Actually, quick question about the plan." }, f2);
		assert.equal(qRun.histories.length, 3, "short clarifying question (<400 chars ending in '?') does not trigger continuation");
	});

	it("5. plan revision (plan_init called again in the same turn) suppresses continuation", async () => {
		const run = scripted([
			...planInitSteps(PLAN_MERMAID, "plan-1"),
			() => fauxAssistantMessage([fauxToolCall("plan_init", { mermaid: REVISED_PLAN_MERMAID }, { id: "plan-2" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat = createConfiguredChat("Test: plan revision suppresses recovery");
		const factory = teacherFactory(run.engine, chat.id);
		await turn(run.engine, chat.id, { type: "text", text: "Teach me inner planets." }, factory);
		await turn(run.engine, chat.id, { type: "text", text: "Please add surface temperatures to the plan." }, factory);
		const saved = chatStore.getChat(chat.id)!;
		assert.equal(run.dispatchCount, 4, "exact provider dispatch count catches any unscripted recovery attempt");
		assert.equal(run.histories.length, 4, "plan_init + present, then revised plan_init + prose; no check reminder");
		assert.equal(saved.turns?.at(-1)?.steps.length, 2, "plan revision turn has exactly 2 steps (plan_init + prose), never a 3rd recovery step");
		assert.ok(run.histories.every((h) => !/delivered the opening teaching step after the plan/.test(h)));
		assert.equal(endsInFailedTurn(saved.messages), false);
	});

	it("6. in-flight async visual job defers continuation, and in-run subagent-steer completion re-arms it", async () => {
		const visualCall = (id: string) => fauxToolCall("visual", { brief: "Diagram the inner solar system orbits." }, { id });

		// 6a. Stays in-flight -> defers continuation
		const deferred = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([visualCall("vis-1")], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
		]);
		const chat1 = createConfiguredChat("Test: in-flight visual defers first check recovery");
		const f1 = teacherFactory(deferred.engine, chat1.id);
		await turn(deferred.engine, chat1.id, { type: "text", text: "Teach me." }, f1);
		await turn(deferred.engine, chat1.id, { type: "text", text: "Let's start." }, f1);
		assert.equal(deferred.histories.length, 4, "plan_init, present, visual dispatch, prose; deferred while job in-flight");
		assert.ok(deferred.histories.every((h) => !/delivered the opening teaching step after the plan/.test(h)));
		assert.equal(hasUnresolvedQuestion(chatStore.getChat(chat1.id)!.messages), false);

		// 6b. In-run subagent-steer completes the job -> re-arms continuation and poses check
		const rearmed = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([visualCall("vis-2")], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-2" })], { stopReason: "toolUse" }),
		]);
		const chat2 = createConfiguredChat("Test: in-run steer re-arms first check recovery");
		const f2 = teacherFactory(rearmed.engine, chat2.id, (job, agent) => {
			agent.steer(buildSubagentSteer(job, { svg: "<svg/>", notes: "Inner orbit diagram" }));
		});
		await turn(rearmed.engine, chat2.id, { type: "text", text: "Teach me." }, f2);
		await turn(rearmed.engine, chat2.id, { type: "text", text: "Let's start." }, f2);
		assert.equal(rearmed.histories.length, 5, "plan_init, present, visual dispatch, prose after steer, check recovery");
		assert.match(rearmed.histories[4]!, /delivered the opening teaching step after the plan/);
		assert.match(JSON.stringify(chatStore.getChat(chat2.id)!.messages.at(-1)), /chk-2/);
		assert.equal(hasUnresolvedQuestion(chatStore.getChat(chat2.id)!.messages), true);
	});

	it("7. send_to_user delivery on Claude model counts toward substantial prose and triggers check recovery", async () => {
		const { engine, histories } = scripted(
			[
				() => fauxAssistantMessage([fauxToolCall("plan_init", { mermaid: PLAN_MERMAID }, { id: "plan-1" })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage([fauxToolCall("send_to_user", { message: "Here is the plan. Ready?" }, { id: "say-plan" })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage(""),
				() => fauxAssistantMessage([fauxToolCall("send_to_user", { message: SUBSTANTIAL_PROSE }, { id: "say-teach" })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage(""),
				() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-claude" })], { stopReason: "toolUse" }),
			],
			{ models: [{ id: "claude-faux" }] },
		);
		const chat = createConfiguredChat("Test: send_to_user first check recovery");
		const factory = teacherFactory(engine, chat.id);
		await turn(engine, chat.id, { type: "text", text: "Teach me." }, factory);
		await turn(engine, chat.id, { type: "text", text: "Start!" }, factory);
		const saved = chatStore.getChat(chat.id)!;
		assert.equal(histories.length, 6, "plan_init, send_to_user(plan), empty close, send_to_user(prose), empty close, check recovery");
		assert.match(histories[5]!, /delivered the opening teaching step after the plan/);
		assert.match(JSON.stringify(saved.messages.at(-1)), /chk-claude/);
		assert.equal(hasUnresolvedQuestion(saved.messages), true);
		assert.equal(endsInFailedTurn(saved.messages), false);
	});

	it("8. plugin check tool arms recovery, ends cleanly when posed, and does not re-trigger after answered; no check tools disables recovery", async () => {
		const pluginDef = preparePluginQuestionType({
			id: "order-check",
			label: "Order check",
			contractVersion: 1,
			showThinking: false,
			questionSchema: Type.Object({ prompt: Type.String() }),
			answerSchema: Type.String(),
			teach: { toolName: "plugin_order_check", description: "Pose a plugin order check." },
		});
		const contribution: NativePluginQuestionContribution = {
			pluginId: "fixture",
			definition: pluginDef,
			variant: "teach",
			signal: new AbortController().signal,
			requireActive() {},
		};

		const { engine, histories } = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() =>
				fauxAssistantMessage(
					[
						fauxToolCall(
							"plugin_order_check",
							{ question: "Name the innermost planet.", type: "check", nodeId: "orbits", payload: { prompt: "innermost" } },
							{ id: "pq-1" },
						),
					],
					{ stopReason: "toolUse" },
				),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat = createConfiguredChat("Test: plugin check tool recovery");
		const factory = teacherFactory(engine, chat.id, () => {}, {
			pluginContributions: () => ({ instructions: [], tools: [], questionTypes: [contribution] }),
		});
		await turn(engine, chat.id, { type: "text", text: "Teach me." }, factory);
		await turn(engine, chat.id, { type: "text", text: "Let's go." }, factory);
		const afterPose = chatStore.getChat(chat.id)!;
		assert.equal(histories.length, 4, "plan_init, present, prose, recovery posing plugin check");
		assert.match(histories[3]!, /delivered the opening teaching step after the plan/);
		const snapshot = pendingPluginQuestionOf(afterPose.messages);
		assert.ok(snapshot, "plugin question snapshot is pending on the saved transcript");

		// Persist the learner's plugin question answer directly and run a subsequent user turn
		const answered = preparePluginQuestionAnswer(
			{ id: chat.id, messages: afterPose.messages },
			{
				type: "plugin-question-answer",
				questionId: snapshot.questionId,
				occurrence: snapshot.occurrence,
				answer: "Mercury",
			},
			() => ({
				status: "available" as const,
				definition: pluginDef,
				signal: contribution.signal,
				requireActive() {},
			}),
		);
		chatStore.saveMessages(chat.id, [...afterPose.messages, ...answered]);
		await turn(engine, chat.id, { type: "text", text: "Recap that please." }, factory);
		assert.equal(histories.length, 5, "answered plugin question (status === 'posed') prevents re-triggering recovery");
		assert.doesNotMatch(histories[4]!, /delivered the opening teaching step after the plan/);

		// No check tools at all (explicit tools: {}, no plugin question types) -> hasCheckTool === false -> disabled
		const noToolsRun = scripted([() => fauxAssistantMessage(SUBSTANTIAL_PROSE)]);
		const chat2 = createConfiguredChat("Test: no check tools disables recovery");
		chatStore.saveMessages(chat2.id, [
			newUserMessage("Teach me."),
			{
				...fauxAssistantMessage([fauxToolCall("plan_init", { mermaid: PLAN_MERMAID }, { id: "plan-1" })], { stopReason: "toolUse" }),
				id: "nt-plan",
			},
			planInitResult(true, false, "nt-tr"),
			{ ...fauxAssistantMessage("Here is the plan."), id: "nt-present" },
		]);
		await turn(
			noToolsRun.engine,
			chat2.id,
			{ type: "text", text: "Let's start." },
			(opts) => createTeacherAgent(undefined, { ...opts, engine: noToolsRun.engine, tools: {} }),
		);
		assert.equal(noToolsRun.histories.length, 1, "disabled when no check tool is available");
	});

	it("9. claude-code provider skips recovery, and prediction answers are left out of check recovery scope", async () => {
		// 9a. claude-code provider cannot receive system reminders
		const ccRun = scripted([() => fauxAssistantMessage(SUBSTANTIAL_PROSE)], { provider: "claude-code" });
		const chat1 = createConfiguredChat("Test: claude-code skips first check recovery");
		chatStore.saveMessages(chat1.id, [
			newUserMessage("Teach me."),
			{
				...fauxAssistantMessage([fauxToolCall("plan_init", { mermaid: PLAN_MERMAID }, { id: "plan-1" })], { stopReason: "toolUse" }),
				id: "cc-plan",
			},
			planInitResult(true, false, "cc-tr"),
			{ ...fauxAssistantMessage("Here is the plan."), id: "cc-present" },
		]);
		await turn(ccRun.engine, chat1.id, { type: "text", text: "Let's start." }, teacherFactory(ccRun.engine, chat1.id));
		assert.equal(ccRun.histories.length, 1, "claude-code keeps normal stop without reminder");

		// 9b. A prediction answer (type: "predict") does not trigger mid-plan check recovery
		const predRun = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", { ...QUIZ_INPUT, type: "predict" }, { id: "pred-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat2 = createConfiguredChat("Test: prediction answer does not trigger check recovery");
		const f2 = teacherFactory(predRun.engine, chat2.id);
		await turn(predRun.engine, chat2.id, { type: "text", text: "Teach me." }, f2);
		await turn(predRun.engine, chat2.id, { type: "text", text: "Let's start." }, f2);
		await turn(predRun.engine, chat2.id, { type: "answer", toolCallId: "pred-1", answer: gradedAnswer("pred-1") }, f2);
		assert.equal(predRun.histories.length, 4, "no check-recovery continuation after type: predict");
		assert.ok(predRun.histories.every((h) => !/delivered the opening teaching step after the plan/.test(h)));
		assert.ok(predRun.histories.every((h) => !/taught the next step after the learner's check answer/.test(h)));
	});
});

const THREE_NODE_PLAN_MERMAID = [
	"graph TD",
	"  orbits[Inner planet order] --> periods[Orbital periods] --> seasons[Axial tilt and seasons]",
].join("\n");

const PERIODS_QUIZ_INPUT = {
	question: "Which inner planet completes an orbit around the Sun in the shortest time?",
	options: [{ label: "Mercury" }, { label: "Mars" }],
	correctAnswer: "Mercury",
	explanation: "Mercury has the smallest orbital radius and fastest orbital speed.",
	type: "check",
	nodeId: "periods",
};

const SEASONS_QUIZ_INPUT = {
	question: "What primarily causes Earth's seasonal temperature cycle?",
	options: [{ label: "Axial tilt" }, { label: "Distance to Sun" }],
	correctAnswer: "Axial tilt",
	explanation: "Earth's 23.5-degree axial tilt changes solar incidence angles through the year.",
	type: "check",
	nodeId: "seasons",
};

const EXPLAIN_ORBITS_INPUT = {
	question: "List the four rocky inner planets in order from the Sun outward.",
	correctAnswer: "Mercury, Venus, Earth, Mars.",
	type: "check",
	nodeId: "orbits",
};

const EXPLAIN_PERIODS_INPUT = {
	question: "Explain why inner planets have shorter orbital periods than outer planets.",
	correctAnswer: "They orbit closer to the Sun, with a shorter path and stronger gravitational pull giving higher orbital speed.",
	type: "check",
	nodeId: "periods",
};

function explainAnswer(toolCallId = "exp-1", question = EXPLAIN_ORBITS_INPUT.question, text = "Mercury, Venus, Earth, Mars") {
	const qd: QuestionData = {
		id: toolCallId,
		kind: "explain",
		question,
		mode: "text",
		options: [],
		correctIndices: [],
		committedAnswer: EXPLAIN_ORBITS_INPUT.correctAnswer,
		createdAt: new Date().toISOString(),
	};
	return buildAnswer(qd, { text, confidence: 90 });
}

function gradedQuizAnswer(toolCallId: string, input: typeof QUIZ_INPUT, choice: string) {
	const options = normalizeOptions(input.options);
	const qd: QuestionData = {
		id: toolCallId,
		kind: "quiz",
		question: input.question,
		mode: "single-select",
		options,
		correctIndices: resolveCorrect(input.correctAnswer, options).indices,
		explanation: input.explanation,
		createdAt: new Date().toISOString(),
	};
	return buildAnswer(qd, { values: [choice], thinking: "Reasoning checked", confidence: 90 });
}

describe("createTurnCompletionRecovery — plan helpers (unit)", () => {
	it("1. latestPlanTree returns the latest clean plan_init tree (across compaction and rewrites) and ignores invalid/errored results", () => {
		const latestPlanTree = (teacherAgentMod as Record<string, unknown>).latestPlanTree as (
			messages: readonly unknown[],
		) => { nodes: Array<{ id: string }>; edges: unknown[]; version: number } | undefined;
		assert.equal(typeof latestPlanTree, "function", "latestPlanTree must be exported");

		const treeV1 = {
			nodes: [
				{ id: "orbits", title: "Orbits" },
				{ id: "periods", title: "Periods" },
			],
			edges: [{ from: "orbits", to: "periods" }],
			version: 1,
		};
		const treeV2 = {
			nodes: [
				{ id: "orbits", title: "Orbits" },
				{ id: "periods", title: "Periods" },
				{ id: "seasons", title: "Seasons" },
			],
			edges: [
				{ from: "orbits", to: "periods" },
				{ from: "periods", to: "seasons" },
			],
			version: 2,
		};
		const planMsg = (id: string, details: { ok: boolean; tree?: { nodes: Array<{ id: string; title: string }>; edges: Array<{ from: string; to: string }>; version: number } }, isError = false): LhMessage => ({
			id,
			role: "toolResult",
			toolCallId: `call-${id}`,
			toolName: "plan_init",
			content: [{ type: "text", text: "{}" }],
			details,
			isError,
			timestamp: Date.now(),
		});
		const compact = newCompactionMarker("summary", {
			firstKeptMessageId: "m-kept",
			tokensBefore: 2000,
			model: "fixture",
			at: "2026-01-01T00:00:00Z",
		});

		assert.equal(latestPlanTree(asAgentMessages([newUserMessage("hi")])), undefined);
		assert.equal(latestPlanTree(asAgentMessages([planMsg("p-err", { ok: true, tree: treeV1 }, true)])), undefined);
		assert.equal(latestPlanTree(asAgentMessages([planMsg("p-empty", { ok: true, tree: { nodes: [], edges: [], version: 1 } })])), undefined);
		assert.deepEqual(
			latestPlanTree(
				asAgentMessages([
					planMsg("p1", { ok: true, tree: treeV1 }),
					compact,
					newUserMessage("continue"),
				]),
			),
			treeV1,
			"scans across compaction markers to find pre-compaction plan_init",
		);
		assert.deepEqual(
			latestPlanTree(
				asAgentMessages([
					planMsg("p1", { ok: true, tree: treeV1 }),
					planMsg("p2", { ok: true, tree: treeV2 }),
					planMsg("p3-bad", { ok: false }, true),
				]),
			),
			treeV2,
			"returns latest valid plan_init and ignores trailing errored rewrite",
		);
	});

	it("2. hasUnvisitedPlanNodes tracks upcoming nodes accurately across compaction and fallbackTree", () => {
		const hasUnvisitedPlanNodes = (teacherAgentMod as Record<string, unknown>).hasUnvisitedPlanNodes as (
			messages: readonly unknown[],
			fallbackTree?: { nodes: Array<{ id: string; title: string }>; edges: Array<{ from: string; to: string }>; version: number },
		) => boolean;
		assert.equal(typeof hasUnvisitedPlanNodes, "function", "hasUnvisitedPlanNodes must be exported");

		const twoNodeTree = {
			nodes: [
				{ id: "orbits", title: "Orbits" },
				{ id: "periods", title: "Periods" },
			],
			edges: [{ from: "orbits", to: "periods" }],
			version: 1,
		};
		const planMsg: LhMessage = {
			id: "tr-plan-2",
			role: "toolResult",
			toolCallId: "plan-1",
			toolName: "plan_init",
			content: [{ type: "text", text: "{}" }],
			details: { ok: true, tree: twoNodeTree },
			isError: false,
			timestamp: Date.now(),
		};
		const q1: LhMessage = {
			...fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "q-1" })], { stopReason: "toolUse" }),
			id: "a-q1",
		};
		const q2: LhMessage = {
			...fauxAssistantMessage([fauxToolCall("quiz", PERIODS_QUIZ_INPUT, { id: "q-2" })], { stopReason: "toolUse" }),
			id: "a-q2",
		};
		const compact = newCompactionMarker("summary", {
			firstKeptMessageId: "a-q2",
			tokensBefore: 1500,
			model: "fixture",
			at: "2026-01-01T00:00:00Z",
		});

		assert.equal(hasUnvisitedPlanNodes(asAgentMessages([newUserMessage("hi")])), false, "no tree -> false");
		assert.equal(hasUnvisitedPlanNodes(asAgentMessages([planMsg, q1])), true, "periods still upcoming");
		assert.equal(hasUnvisitedPlanNodes(asAgentMessages([planMsg, q1, compact, q2])), false, "all nodes visited/current across compaction");
		assert.equal(hasUnvisitedPlanNodes(asAgentMessages([q1]), twoNodeTree), true, "fallbackTree resolves when transcript has no plan_init");
		assert.equal(hasUnvisitedPlanNodes(asAgentMessages([q1, q2]), twoNodeTree), false, "fallbackTree returns false when all nodes visited");
	});
});

describe("createTurnCompletionRecovery — mid-plan & unified recovery (integration)", () => {
	it("1a. mid-plan post-check (quiz) prose without check triggers MID_PLAN_CHECK_REMINDER once and poses next node check", async () => {
		const run = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("quiz", PERIODS_QUIZ_INPUT, { id: "chk-2" })], { stopReason: "toolUse" }),
		]);
		const chat = createConfiguredChat("Test: mid-plan quiz check recovery");
		const factory = teacherFactory(run.engine, chat.id);

		await turn(run.engine, chat.id, { type: "text", text: "Teach me inner planets." }, factory);
		await turn(run.engine, chat.id, { type: "text", text: "Let's start." }, factory);
		await turn(run.engine, chat.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, factory);

		const saved = chatStore.getChat(chat.id)!;
		assert.equal(run.dispatchCount, 5, "plan_init, present, chk-1, prose-only next step, one mid-plan check recovery");
		assert.match(run.histories[4]!, /taught the next step after the learner's check answer, but your turn ended without posing a check/);
		assert.doesNotMatch(JSON.stringify(saved.messages), /taught the next step after the learner's check answer/, "system reminder never persists");
		assert.match(JSON.stringify(saved.messages.at(-1)), /chk-2/);
		assert.equal(hasUnresolvedQuestion(saved.messages), true);
		assert.equal(endsInFailedTurn(saved.messages), false);
		assert.equal(saved.turns?.at(-1)?.steps.length, 2);
	});

	it("1b. mid-plan post-check (explain) behind trailing side-question markers recovers and poses next explain check", async () => {
		const run = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("explain", EXPLAIN_ORBITS_INPUT, { id: "exp-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("explain", EXPLAIN_PERIODS_INPUT, { id: "exp-2" })], { stopReason: "toolUse" }),
		]);
		const chat = createConfiguredChat("Test: mid-plan explain check behind side-question markers");
		const factory = teacherFactory(run.engine, chat.id, () => {}, { toolToggles: { explain: true } });

		await turn(run.engine, chat.id, { type: "text", text: "Teach me inner planets." }, factory);
		await turn(run.engine, chat.id, { type: "text", text: "Let's start." }, factory);

		// Persist the explain answer + trailing side-question markers, then run continuation (mirrors A4#64)
		const beforeAnswer = chatStore.getChat(chat.id)!.messages;
		chatStore.saveMessages(chat.id, [
			...beforeAnswer,
			newAnswerResult("exp-1", "explain", explainAnswer("exp-1")),
			sideMarker("side-question", "sq-mid-1"),
			sideMarker("side-question-told", "sq-mid-2"),
		]);
		await turn(run.engine, chat.id, { type: "continue" }, factory);

		const saved = chatStore.getChat(chat.id)!;
		assert.equal(run.dispatchCount, 5, "plan_init, present, exp-1, prose-only, one mid-plan check recovery");
		assert.match(run.histories[4]!, /taught the next step after the learner's check answer/);
		assert.match(JSON.stringify(saved.messages.at(-1)), /exp-2/);
		assert.equal(hasUnresolvedQuestion(saved.messages), true);
		assert.equal(endsInFailedTurn(saved.messages), false);
	});

	it("1c. consecutive 3-node mid-plan drops recover on nodes 2 and 3, then stop cleanly once all nodes are visited", async () => {
		const run = scripted([
			...planInitSteps(THREE_NODE_PLAN_MERMAID, "plan-3"),
			// Node 1 check
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "c-n1" })], { stopReason: "toolUse" }),
			// Answer node 1 -> prose-only for node 2 -> mid-plan recovery poses node 2 check
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("quiz", PERIODS_QUIZ_INPUT, { id: "c-n2" })], { stopReason: "toolUse" }),
			// Answer node 2 -> prose-only for node 3 -> mid-plan recovery poses node 3 check
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("quiz", SEASONS_QUIZ_INPUT, { id: "c-n3" })], { stopReason: "toolUse" }),
			// Answer node 3 -> all 3 nodes visited -> substantial closing prose must NOT trigger continuation
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat = createConfiguredChat("Test: 3-node consecutive mid-plan flow");
		const factory = teacherFactory(run.engine, chat.id);

		await turn(run.engine, chat.id, { type: "text", text: "Teach me planets." }, factory);
		await turn(run.engine, chat.id, { type: "text", text: "Start." }, factory);

		await turn(run.engine, chat.id, { type: "answer", toolCallId: "c-n1", answer: gradedQuizAnswer("c-n1", QUIZ_INPUT, "Mercury") }, factory);
		assert.equal(run.dispatchCount, 5, "node 2 check recovered");
		assert.match(JSON.stringify(chatStore.getChat(chat.id)!.messages.at(-1)), /c-n2/);

		await turn(run.engine, chat.id, { type: "answer", toolCallId: "c-n2", answer: gradedQuizAnswer("c-n2", PERIODS_QUIZ_INPUT, "Mercury") }, factory);
		assert.equal(run.dispatchCount, 7, "node 3 check recovered");
		assert.match(JSON.stringify(chatStore.getChat(chat.id)!.messages.at(-1)), /c-n3/);

		await turn(run.engine, chat.id, { type: "answer", toolCallId: "c-n3", answer: gradedQuizAnswer("c-n3", SEASONS_QUIZ_INPUT, "Axial tilt") }, factory);
		assert.equal(run.dispatchCount, 8, "all nodes visited -> 0 continuations on closing prose");
		assert.equal(hasUnresolvedQuestion(chatStore.getChat(chat.id)!.messages), false);
		assert.equal(endsInFailedTurn(chatStore.getChat(chat.id)!.messages), false);
	});

	it("2. all plan nodes visited (unvisited === 0) suppresses mid-plan continuation on substantial closing prose", async () => {
		const run = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxToolCall("quiz", PERIODS_QUIZ_INPUT, { id: "chk-2" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat = createConfiguredChat("Test: all plan nodes visited");
		const factory = teacherFactory(run.engine, chat.id);

		await turn(run.engine, chat.id, { type: "text", text: "Teach me." }, factory);
		await turn(run.engine, chat.id, { type: "text", text: "Start." }, factory);
		await turn(run.engine, chat.id, { type: "answer", toolCallId: "chk-1", answer: gradedQuizAnswer("chk-1", QUIZ_INPUT, "Mercury") }, factory);
		await turn(run.engine, chat.id, { type: "answer", toolCallId: "chk-2", answer: gradedQuizAnswer("chk-2", PERIODS_QUIZ_INPUT, "Mercury") }, factory);

		assert.equal(run.dispatchCount, 5, "zero continuation after final node check");
		assert.ok(run.histories.every((h) => !/taught the next step after the learner's check answer/.test(h)));
		assert.equal(endsInFailedTurn(chatStore.getChat(chat.id)!.messages), false);
	});

	it("3. closing plugin tool suppresses mid-plan continuation, errored plugin tool does NOT, and built-in read does NOT", async () => {
		// 3a. Clean non-builtin closing plugin tool (exam_planner_propose_progress) suppresses mid-plan continuation
		const pluginTool = {
			name: "exam_planner_propose_progress",
			label: "exam_planner_propose_progress",
			description: "Propose exam progress update.",
			parameters: Type.Object({ status: Type.String() }),
			execute: async () => ({ content: [{ type: "text" as const, text: "Proposed progress." }], details: { ok: true } }),
		};
		const runClean = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxToolCall("exam_planner_propose_progress", { status: "done" }, { id: "ep-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat1 = createConfiguredChat("Test: clean plugin tool suppresses mid-plan recovery");
		const f1 = teacherFactory(runClean.engine, chat1.id, () => {}, {
			pluginContributions: () => ({ instructions: [], tools: [pluginTool] }),
		});
		await turn(runClean.engine, chat1.id, { type: "text", text: "Teach me." }, f1);
		await turn(runClean.engine, chat1.id, { type: "text", text: "Start." }, f1);
		await turn(runClean.engine, chat1.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, f1);
		assert.equal(runClean.dispatchCount, 5, "clean closing plugin tool suppresses mid-plan continuation");
		assert.ok(runClean.histories.every((h) => !/taught the next step after the learner's check answer/.test(h)));

		// 3b. Errored non-builtin plugin tool does NOT suppress mid-plan continuation
		const failingPluginTool = {
			name: "exam_planner_propose_progress",
			label: "exam_planner_propose_progress",
			description: "Propose exam progress update.",
			parameters: Type.Object({ status: Type.String() }),
			execute: async () => {
				throw new Error("Plugin service unavailable");
			},
		};
		const runErr = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxToolCall("exam_planner_propose_progress", { status: "done" }, { id: "ep-err" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("quiz", PERIODS_QUIZ_INPUT, { id: "chk-2" })], { stopReason: "toolUse" }),
		]);
		const chat2 = createConfiguredChat("Test: errored plugin tool does not suppress mid-plan recovery");
		const f2 = teacherFactory(runErr.engine, chat2.id, () => {}, {
			pluginContributions: () => ({ instructions: [], tools: [failingPluginTool] }),
		});
		await turn(runErr.engine, chat2.id, { type: "text", text: "Teach me." }, f2);
		await turn(runErr.engine, chat2.id, { type: "text", text: "Start." }, f2);
		await turn(runErr.engine, chat2.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, f2);
		assert.equal(runErr.dispatchCount, 6, "errored plugin tool still triggers mid-plan check recovery");
		assert.match(runErr.histories[5]!, /taught the next step after the learner's check answer/);
		assert.match(JSON.stringify(chatStore.getChat(chat2.id)!.messages.at(-1)), /chk-2/);

		// 3c. Built-in read tool does NOT suppress mid-plan continuation
		const notePath = path.join(scratch, "orbit-notes.txt");
		fs.writeFileSync(notePath, "Mercury orbital period is 88 days.");
		const runRead = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxToolCall("read", { path: notePath }, { id: "rd-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("quiz", PERIODS_QUIZ_INPUT, { id: "chk-2" })], { stopReason: "toolUse" }),
		]);
		const chat3 = createConfiguredChat("Test: built-in read does not suppress mid-plan recovery");
		const f3 = teacherFactory(runRead.engine, chat3.id);
		await turn(runRead.engine, chat3.id, { type: "text", text: "Teach me." }, f3);
		await turn(runRead.engine, chat3.id, { type: "text", text: "Start." }, f3);
		await turn(runRead.engine, chat3.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, f3);
		const saved3 = chatStore.getChat(chat3.id)!;
		const readResult = saved3.messages.find((m) => m.role === "toolResult" && m.toolCallId === "rd-1");
		assert.ok(readResult?.role === "toolResult" && !readResult.isError, "real read executed cleanly");
		assert.equal(runRead.dispatchCount, 6, "built-in read does not suppress mid-plan check recovery");
		assert.match(runRead.histories[5]!, /taught the next step after the learner's check answer/);
		assert.match(JSON.stringify(saved3.messages.at(-1)), /chk-2/);
	});

	it("4. mid-plan empty escape hatch works on non-subscription & subscription paths, and 2nd prose-only stop is bounded to max 1", async () => {
		// 4a. Non-subscription empty escape hatch
		const runNonSub = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage(""),
		]);
		const chat1 = createConfiguredChat("Test: mid-plan escape hatch non-sub");
		const f1 = teacherFactory(runNonSub.engine, chat1.id);
		await turn(runNonSub.engine, chat1.id, { type: "text", text: "Teach me." }, f1);
		await turn(runNonSub.engine, chat1.id, { type: "text", text: "Start." }, f1);
		await turn(runNonSub.engine, chat1.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, f1);
		const saved1 = chatStore.getChat(chat1.id)!;
		assert.equal(runNonSub.dispatchCount, 5, "no extra empty-stream retry on mid-plan escape hatch");
		assert.equal(endsInFailedTurn(saved1.messages), false);
		const last1 = saved1.messages.at(-1);
		assert.equal(last1?.role === "assistant" && last1.stopReason, "stop");

		// 4b. Subscription (requestCycle) empty escape hatch
		const twoNodeTree = {
			nodes: [
				{ id: "orbits", title: "Orbits" },
				{ id: "periods", title: "Periods" },
			],
			edges: [{ from: "orbits", to: "periods" }],
			version: 1,
		};
		const planTr: LhMessage = {
			id: "sub-mid-plan",
			role: "toolResult",
			toolCallId: "plan-1",
			toolName: "plan_init",
			content: [{ type: "text", text: "{}" }],
			details: { ok: true, tree: twoNodeTree },
			isError: false,
			timestamp: Date.now(),
		};
		const chkPose: LhMessage = {
			...fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-sub" })], { stopReason: "toolUse" }),
			id: "sub-mid-pose",
		};
		const chkAns = newAnswerResult("chk-sub", "quiz", gradedAnswer("chk-sub"));
		const initialMessages = asAgentMessages([newUserMessage("Teach me."), planTr, chkPose, chkAns]);
		const purpose = { background: false };
		const scope = { accountId: "acc-1", epoch: 1, authorityRevision: 1, selectedModelId: "gpt-6.2-sol" };
		const cycle = new SubscriptionRequestCycle({
			initialMessages,
			foregroundOwed: true,
			purpose,
			scopeCurrent: () => true,
			restoreAutomatic: () => {},
		});
		const subFaux = createFauxCore({ provider: "chatgpt", models: [{ id: "gpt-6.2-sol" }] });
		let subDispatches = 0;
		const subHistories: string[] = [];
		subFaux.setResponses([
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage(""),
		]);
		const agent = createTeacherAgent(undefined, {
			engine: {
				model: subFaux.getModel(),
				streamFn: (model, context, options) => {
					subDispatches++;
					subHistories.push(JSON.stringify(context.messages));
					cycle.captured(scope);
					cycle.beforeDispatch(scope);
					return subFaux.streamSimple(model, context, options);
				},
			},
			messages: initialMessages,
			requestCycle: cycle,
			callPurpose: purpose,
		});
		agent.subscribe((event) => {
			cycle.hold(event);
		});
		await agent.continue();
		assert.equal(subDispatches, 2, "subscription mid-plan escape hatch stops in 2 dispatches without thinkingRecovery retry");
		assert.match(subHistories[1]!, /taught the next step after the learner's check answer/);
		const subLast = agent.state.messages.at(-1);
		assert.equal(subLast?.role === "assistant" && subLast.stopReason, "stop");

		// 4c. Max-1 bound on 2nd prose-only stop
		const runMax1 = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat3 = createConfiguredChat("Test: mid-plan max-1 bound");
		const f3 = teacherFactory(runMax1.engine, chat3.id);
		await turn(runMax1.engine, chat3.id, { type: "text", text: "Teach me." }, f3);
		await turn(runMax1.engine, chat3.id, { type: "text", text: "Start." }, f3);
		await turn(runMax1.engine, chat3.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, f3);
		assert.equal(runMax1.dispatchCount, 5, "bounded to at most 1 continuation");
		assert.equal(endsInFailedTurn(chatStore.getChat(chat3.id)!.messages), false);
	});

	it("5. send_to_user substantial prose triggers mid-plan recovery, and short send_to_user ends cleanly", async () => {
		// 5a. Mid-plan send_to_user + empty close -> triggers MID_PLAN_CHECK_REMINDER
		const runNonFinal = scripted(
			[
				() => fauxAssistantMessage([fauxToolCall("plan_init", { mermaid: PLAN_MERMAID }, { id: "plan-1" })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage([fauxToolCall("send_to_user", { message: "Here is the plan." }, { id: "say-plan" })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage(""),
				() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage([fauxToolCall("send_to_user", { message: SUBSTANTIAL_PROSE }, { id: "say-mid" })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage(""),
				() => fauxAssistantMessage([fauxToolCall("quiz", PERIODS_QUIZ_INPUT, { id: "chk-2" })], { stopReason: "toolUse" }),
			],
			{ models: [{ id: "claude-faux" }] },
		);
		const chat1 = createConfiguredChat("Test: mid-plan send_to_user recovery");
		const f1 = teacherFactory(runNonFinal.engine, chat1.id);
		await turn(runNonFinal.engine, chat1.id, { type: "text", text: "Teach me." }, f1);
		await turn(runNonFinal.engine, chat1.id, { type: "text", text: "Start." }, f1);
		await turn(runNonFinal.engine, chat1.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, f1);
		assert.equal(runNonFinal.dispatchCount, 7);
		assert.match(runNonFinal.histories[6]!, /taught the next step after the learner's check answer/);
		assert.match(JSON.stringify(chatStore.getChat(chat1.id)!.messages.at(-1)), /chk-2/);

		// 5b. Short send_to_user + empty close -> ends cleanly without triggering check recovery
		const runShortClose = scripted(
			[
				() => fauxAssistantMessage([fauxToolCall("plan_init", { mermaid: PLAN_MERMAID }, { id: "plan-1" })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage([fauxToolCall("send_to_user", { message: "Here is the plan." }, { id: "say-plan" })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage(""),
				() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage([fauxToolCall("send_to_user", { message: "Great job! We can pause here." }, { id: "say-short" })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage(""),
			],
			{ models: [{ id: "claude-faux" }] },
		);
		const chat2 = createConfiguredChat("Test: short send_to_user empty close");
		const f2 = teacherFactory(runShortClose.engine, chat2.id);
		await turn(runShortClose.engine, chat2.id, { type: "text", text: "Teach me." }, f2);
		await turn(runShortClose.engine, chat2.id, { type: "text", text: "Start." }, f2);
		await turn(runShortClose.engine, chat2.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, f2);
		assert.equal(runShortClose.dispatchCount, 6, "short send_to_user ends cleanly without check recovery");
		assert.equal(endsInFailedTurn(chatStore.getChat(chat2.id)!.messages), false);
	});

	it("6. mid-plan in-flight visual job defers continuation, and in-run subagent-steer re-arms it", async () => {
		const visualCall = (id: string) => fauxToolCall("visual", { brief: "Compare inner orbital periods." }, { id });

		// 6a. Deferred while in-flight
		const deferred = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([visualCall("vis-mid-1")], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat1 = createConfiguredChat("Test: mid-plan in-flight visual deferral");
		const f1 = teacherFactory(deferred.engine, chat1.id);
		await turn(deferred.engine, chat1.id, { type: "text", text: "Teach me." }, f1);
		await turn(deferred.engine, chat1.id, { type: "text", text: "Start." }, f1);
		await turn(deferred.engine, chat1.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, f1);
		assert.equal(deferred.dispatchCount, 5, "in-flight visual defers mid-plan check reminder");
		assert.ok(deferred.histories.every((h) => !/taught the next step after the learner's check answer/.test(h)));

		// 6b. Re-armed on in-run subagent-steer
		const rearmed = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([visualCall("vis-mid-2")], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("quiz", PERIODS_QUIZ_INPUT, { id: "chk-2" })], { stopReason: "toolUse" }),
		]);
		const chat2 = createConfiguredChat("Test: mid-plan in-run steer re-arms");
		const f2 = teacherFactory(rearmed.engine, chat2.id, (job, agent) => {
			agent.steer(buildSubagentSteer(job, { svg: "<svg/>", notes: "Orbital period chart" }));
		});
		await turn(rearmed.engine, chat2.id, { type: "text", text: "Teach me." }, f2);
		await turn(rearmed.engine, chat2.id, { type: "text", text: "Start." }, f2);
		await turn(rearmed.engine, chat2.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, f2);
		assert.equal(rearmed.dispatchCount, 6, "in-run steer clears inFlightJobs and re-arms mid-plan check recovery");
		assert.match(rearmed.histories[5]!, /taught the next step after the learner's check answer/);
		assert.match(JSON.stringify(chatStore.getChat(chat2.id)!.messages.at(-1)), /chk-2/);
	});

	it("7. mid-plan plan_init rewrite, short reply (<200 chars), and clarifying question (<400 chars ending in '?') suppress continuation", async () => {
		// 7a. plan_init rewrite in mid-plan turn
		const rewriteRun = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxToolCall("plan_init", { mermaid: REVISED_PLAN_MERMAID }, { id: "plan-rev" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat1 = createConfiguredChat("Test: mid-plan plan_init rewrite suppresses");
		const f1 = teacherFactory(rewriteRun.engine, chat1.id);
		await turn(rewriteRun.engine, chat1.id, { type: "text", text: "Teach me." }, f1);
		await turn(rewriteRun.engine, chat1.id, { type: "text", text: "Start." }, f1);
		await turn(rewriteRun.engine, chat1.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, f1);
		assert.equal(rewriteRun.dispatchCount, 5);
		assert.ok(rewriteRun.histories.every((h) => !/taught the next step after the learner's check answer/.test(h)));

		// 7b. Short reply (<200 chars)
		const shortRun = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage("Correct! Let's take a quick breather before continuing."),
		]);
		const chat2 = createConfiguredChat("Test: mid-plan short reply suppresses");
		const f2 = teacherFactory(shortRun.engine, chat2.id);
		await turn(shortRun.engine, chat2.id, { type: "text", text: "Teach me." }, f2);
		await turn(shortRun.engine, chat2.id, { type: "text", text: "Start." }, f2);
		await turn(shortRun.engine, chat2.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, f2);
		assert.equal(shortRun.dispatchCount, 4);

		// 7c. Clarifying question (<400 chars ending with '?')
		const qRun = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(CLARIFYING_QUESTION_260),
		]);
		const chat3 = createConfiguredChat("Test: mid-plan clarifying question suppresses");
		const f3 = teacherFactory(qRun.engine, chat3.id);
		await turn(qRun.engine, chat3.id, { type: "text", text: "Teach me." }, f3);
		await turn(qRun.engine, chat3.id, { type: "text", text: "Start." }, f3);
		await turn(qRun.engine, chat3.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, f3);
		assert.equal(qRun.dispatchCount, 4);
	});

	it("8. post-compaction mid-plan check recovery still resolves pre-compaction plan_init and unvisited nodes", async () => {
		const run = scripted([
			...planInitSteps(THREE_NODE_PLAN_MERMAID, "plan-3"),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxToolCall("quiz", PERIODS_QUIZ_INPUT, { id: "chk-2" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("quiz", SEASONS_QUIZ_INPUT, { id: "chk-3" })], { stopReason: "toolUse" }),
		]);
		const chat = createConfiguredChat("Test: post-compaction mid-plan recovery");
		const factory = teacherFactory(run.engine, chat.id);

		await turn(run.engine, chat.id, { type: "text", text: "Teach me." }, factory);
		await turn(run.engine, chat.id, { type: "text", text: "Start." }, factory);
		await turn(run.engine, chat.id, { type: "answer", toolCallId: "chk-1", answer: gradedQuizAnswer("chk-1", QUIZ_INPUT, "Mercury") }, factory);

		// Insert a compaction marker before chk-2 is answered
		const preCompact = chatStore.getChat(chat.id)!.messages;
		const lastMsgId = preCompact.at(-1)!.id;
		const compact = newCompactionMarker("Earlier summary of inner planet order", {
			firstKeptMessageId: lastMsgId,
			tokensBefore: 4000,
			model: "fixture",
			at: "2026-01-01T00:00:00Z",
		});
		chatStore.saveMessages(chat.id, [...preCompact.slice(0, -1), compact, preCompact.at(-1)!]);

		await turn(run.engine, chat.id, { type: "answer", toolCallId: "chk-2", answer: gradedQuizAnswer("chk-2", PERIODS_QUIZ_INPUT, "Mercury") }, factory);
		const saved = chatStore.getChat(chat.id)!;
		assert.equal(run.dispatchCount, 6, "post-compaction mid-plan check recovers for remaining 'seasons' node");
		assert.match(run.histories[5]!, /taught the next step after the learner's check answer/);
		assert.match(JSON.stringify(saved.messages.at(-1)), /chk-3/);
		assert.equal(hasUnresolvedQuestion(saved.messages), true);
	});
});

describe("P2.1 recovery surgical fixes — unit", () => {
	it("1. isClosingPluginTool matches closing/handoff plugin tools only and excludes read/helper/builtin tools", () => {
		const isClosingPluginTool = (teacherAgentMod as Record<string, unknown>).isClosingPluginTool as (
			toolName: string,
			builtinTools?: ReadonlySet<string>,
		) => boolean;
		assert.equal(typeof isClosingPluginTool, "function", "isClosingPluginTool must be exported");

		// Closing/handoff plugin tools must match
		for (const name of [
			"exam_planner_propose_progress",
			"learning_path_update_progress",
			"learning_path_suggest_pivot",
			"complete_lesson",
			"finish_lesson",
			"close_lesson",
			"end_session",
			"custom_end_session_now",
		]) {
			assert.equal(isClosingPluginTool(name), true, `${name} must be classified as a closing plugin tool`);
		}

		// Mid-lesson / read-only / helper plugin tools must NOT match
		for (const name of [
			"exam_planner_read_section",
			"exam_planner_search_source",
			"exam_planner_get_context",
			"exam_planner_sample_questions",
			"glossary_search",
			"glossary_upsert",
			"math_calculate",
			"propose_image_occlusion",
			"propose_mistake",
		]) {
			assert.equal(isClosingPluginTool(name), false, `${name} must NOT suppress check recovery`);
		}

		// Builtin tools are excluded even if name matches pattern
		assert.equal(isClosingPluginTool("quiz"), false);
		assert.equal(isClosingPluginTool("show_image"), false);
		assert.equal(isClosingPluginTool("end_session", new Set(["end_session"])), false);
	});

	it("2. isExplicitPauseRequest matches strictly end-anchored English pause utterances and rejects domain answers and clarifying prose", () => {
		const isExplicitPauseRequest = (teacherAgentMod as Record<string, unknown>).isExplicitPauseRequest as (
			message: unknown,
		) => boolean;
		assert.equal(typeof isExplicitPauseRequest, "function", "isExplicitPauseRequest must be exported");

		// Positive user utterances (statements, polite prefixes/tails, end-anchored questions, and short standalone words)
		for (const text of [
			"Let's pause",
			"Let's pause here",
			"Let's pause for now",
			"Let's stop",
			"Let's stop for now",
			"Let's take a break",
			"Let's call it a day",
			"Let's wrap up",
			"Let's continue later",
			"Ok, let's pause",
			"Okay, let's stop",
			"Please pause here",
			"I need a break",
			"I'd like to pause",
			"I'd like to take a break",
			"I would like to stop",
			"I'm done for today",
			"That's enough for today",
			"Enough for today",
			"Stop here",
			"Pause here",
			"Take a break",
			"Continue later",
			"Can we pause?",
			"Can we pause here?",
			"Can we stop for now?",
			"Can we take a break?",
			"Could we pause?",
			"Let's pause here for now, thanks.",
			"pause",
			"break.",
			"stop",
		]) {
			assert.equal(isExplicitPauseRequest(newUserMessage(text)), true, `expected explicit pause for "${text}"`);
		}

		// Domain / clarifying / non-pause negatives and overly long messages
		for (const text of [
			"Let's pause on step 1, I don't get sodium influx.",
			"Can we pause transcription at a terminator?",
			"The sinus pause lasted 2.5 seconds on the ECG.",
			"DNA double-strand break repair uses NHEJ.",
			"A stop codon terminates translation.",
			"Wait, can we discuss the order of topics first?",
			"Let's start with the first node.",
			`Let's take a break ${"a".repeat(120)}`,
		]) {
			assert.equal(isExplicitPauseRequest(newUserMessage(text)), false, `must NOT false-positive on "${text}"`);
		}

		// Answer-body fields (d.text, plugin d.answer) must NOT match 1-word domain answers ("stop", "break", "pause")
		for (const word of ["stop", "break", "pause"]) {
			const explainWord = newAnswerResult("chk-w", "explain", explainAnswer("chk-w", EXPLAIN_ORBITS_INPUT.question, word));
			assert.equal(isExplicitPauseRequest(explainWord), false, `explain answer body "${word}" must NOT trigger pause`);
		}
		const pluginStopAnswer: LhMessage = {
			id: "tr-plugin-stop",
			role: "toolResult",
			toolCallId: "pq-stop",
			toolName: "plugin_occ",
			content: [{ type: "text", text: "stop" }],
			details: {
				kind: "plugin-question",
				questionId: "qid-stop",
				pluginId: "fixture",
				typeId: "occ",
				contractVersion: 1,
				answer: "stop",
				answeredAt: new Date().toISOString(),
			},
			isError: false,
			timestamp: Date.now(),
		};
		assert.equal(isExplicitPauseRequest(pluginStopAnswer), false, "plugin answer body 'stop' must NOT trigger pause");

		// Multi-word explicit pause in explain answer body or side-channel thinking/readingThinking IS detected
		const pauseAnswer = newAnswerResult("chk-p", "explain", explainAnswer("chk-p", EXPLAIN_ORBITS_INPUT.question, "Let's take a break"));
		assert.equal(isExplicitPauseRequest(pauseAnswer), true, "explicit multi-word pause in explain answer text is detected");

		const pauseThinking = newAnswerResult("chk-t", "quiz", {
			...gradedAnswer("chk-t"),
			thinking: "stop",
		});
		assert.equal(isExplicitPauseRequest(pauseThinking), true, "short standalone pause in quiz side-channel thinking is detected");

		const pauseReadingThinking = newAnswerResult("chk-rt", "quiz", {
			...gradedAnswer("chk-rt"),
			readingThinking: "I'm done for today",
		});
		assert.equal(isExplicitPauseRequest(pauseReadingThinking), true, "explicit pause in readingThinking is detected");

		const domainAnswer = newAnswerResult(
			"chk-m",
			"explain",
			explainAnswer("chk-m", EXPLAIN_ORBITS_INPUT.question, "A sinus pause interrupts the normal SA node rhythm."),
		);
		assert.equal(isExplicitPauseRequest(domainAnswer), false, "domain answer containing 'pause' must NOT match");
		assert.equal(isExplicitPauseRequest(undefined), false);
	});

	it("3. answeredQuestionType classifies posed plugin question results by input.type and rejects probe, cancelled, or unauthenticated temporary acks", () => {
		const pluginDef = preparePluginQuestionType({
			id: "occ",
			label: "Occlusion check",
			contractVersion: 1,
			showThinking: false,
			questionSchema: Type.Object({ prompt: Type.String() }),
			answerSchema: Type.String(),
			probe: { toolName: "plugin_occ_probe", description: "Pose a probe occlusion question." },
			teach: { toolName: "plugin_occ", description: "Pose an image occlusion check." },
		});

		const makePosedPair = (
			callId: string,
			variant: "teach" | "probe",
			input: Parameters<typeof fauxToolCall>[1],
			mode: "answer" | "cancelled" | "temp-ack" = "answer",
		): LhMessage[] => {
			const toolName = variant === "teach" ? "plugin_occ" : "plugin_occ_probe";
			const occurrence = { messageId: `a-${callId}`, contentIndex: 0, toolCallId: callId, toolName };
			const posedMsg: LhMessage = {
				...fauxAssistantMessage([fauxToolCall(toolName, input, { id: callId })], { stopReason: "toolUse" }),
				id: `a-${callId}`,
				lhQuestions: {
					"0": {
						protocolVersion: 1,
						pluginId: "fixture",
						typeId: "occ",
						label: "Occlusion check",
						variant,
						questionId: `qid-${callId}`,
						occurrence,
						contractVersion: 1,
						input: input as never,
						questionSchema: pluginDef.questionSchema,
						answerSchema: pluginDef.answerSchema,
						showThinking: false,
						requiresAnswerRefinement: false,
					},
				},
			};
			const ansMsg: LhMessage =
				mode === "temp-ack"
					? {
							id: `tr-${callId}`,
							role: "toolResult",
							toolCallId: callId,
							toolName,
							content: [{ type: "text", text: "Question posed." }],
							details: {},
							isError: false,
							timestamp: Date.now(),
						}
					: {
							id: `tr-${callId}`,
							role: "toolResult",
							toolCallId: callId,
							toolName,
							lhQuestionOccurrence: occurrence,
							content: [{ type: "text", text: mode === "cancelled" ? "Cancelled" : "Mercury" }],
							details:
								mode === "cancelled"
									? {
											kind: "plugin-question-cancelled",
											questionId: `qid-${callId}`,
											occurrence,
											reason: "dismissed",
										}
									: {
											kind: "plugin-question",
											questionId: `qid-${callId}`,
											pluginId: "fixture",
											typeId: "occ",
											contractVersion: 1,
											answer: "Mercury",
											answeredAt: new Date().toISOString(),
										},
							isError: false,
							timestamp: Date.now(),
						};
			return [posedMsg, ansMsg];
		};

		assert.equal(
			answeredQuestionType(asAgentMessages(makePosedPair("p-check", "teach", { question: "Q", type: "check", nodeId: "orbits", payload: { prompt: "x" } }))),
			"check",
		);
		assert.equal(
			answeredQuestionType(asAgentMessages(makePosedPair("p-pred", "teach", { question: "Q", type: "predict", nodeId: "orbits", payload: { prompt: "x" } }))),
			"predict",
		);
		assert.equal(
			answeredQuestionType(asAgentMessages(makePosedPair("p-cancelled", "teach", { question: "Q", type: "check", nodeId: "orbits", payload: { prompt: "x" } }, "cancelled"))),
			undefined,
			"cancelled plugin question returns undefined",
		);
		assert.equal(
			answeredQuestionType(asAgentMessages(makePosedPair("p-temp-ack", "teach", { question: "Q", type: "check", nodeId: "orbits", payload: { prompt: "x" } }, "temp-ack"))),
			undefined,
			"temporary ack without lhQuestionOccurrence returns undefined",
		);
		assert.equal(
			answeredQuestionType(asAgentMessages(makePosedPair("p-probe", "probe", { question: "Q", payload: { prompt: "x" } }))),
			undefined,
			"probe plugin question without type returns undefined",
		);
	});
});

describe("P2.1 recovery surgical fixes — integration", () => {
	it("1. mid-plan read/helper plugin tools (exam_planner_read_section, glossary_search, math_calculate, propose_image_occlusion) do NOT suppress check recovery", async () => {
		const helperNames = [
			"exam_planner_read_section",
			"glossary_search",
			"math_calculate",
			"propose_image_occlusion",
		] as const;

		for (const toolName of helperNames) {
			const helperTool = {
				name: toolName,
				label: toolName,
				description: `Helper plugin tool ${toolName}.`,
				parameters: Type.Object({ query: Type.String() }),
				execute: async () => ({ content: [{ type: "text" as const, text: `Result from ${toolName}` }], details: { ok: true } }),
			};
			const run = scripted([
				...planInitSteps(),
				() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage([fauxToolCall(toolName, { query: "Mercury" }, { id: `call-${toolName}` })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
				() => fauxAssistantMessage([fauxToolCall("quiz", PERIODS_QUIZ_INPUT, { id: "chk-2" })], { stopReason: "toolUse" }),
			]);
			const chat = createConfiguredChat(`Test: ${toolName} preserves mid-plan recovery`);
			const factory = teacherFactory(run.engine, chat.id, () => {}, {
				pluginContributions: () => ({ instructions: [], tools: [helperTool] }),
			});
			await turn(run.engine, chat.id, { type: "text", text: "Teach me." }, factory);
			await turn(run.engine, chat.id, { type: "text", text: "Start." }, factory);
			await turn(run.engine, chat.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, factory);

			assert.equal(run.dispatchCount, 6, `${toolName} must NOT suppress mid-plan check recovery`);
			assert.match(run.histories[5]!, /taught the next step after the learner's check answer/);
			assert.match(JSON.stringify(chatStore.getChat(chat.id)!.messages.at(-1)), /chk-2/);
		}
	});

	it("2. closing plugin tools (exam_planner_propose_progress, learning_path_update_progress) suppress BOTH first-check and mid-plan recovery", async () => {
		for (const toolName of ["exam_planner_propose_progress", "learning_path_update_progress"] as const) {
			const closingTool = {
				name: toolName,
				label: toolName,
				description: `Closing plugin tool ${toolName}.`,
				parameters: Type.Object({ status: Type.String() }),
				execute: async () => ({ content: [{ type: "text" as const, text: "Updated." }], details: { ok: true } }),
			};

			// 2a. First-check recovery suppressed
			const runFirst = scripted([
				...planInitSteps(),
				() => fauxAssistantMessage([fauxToolCall(toolName, { status: "done" }, { id: `first-${toolName}` })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			]);
			const chatFirst = createConfiguredChat(`Test: ${toolName} suppresses first-check recovery`);
			const fFirst = teacherFactory(runFirst.engine, chatFirst.id, () => {}, {
				pluginContributions: () => ({ instructions: [], tools: [closingTool] }),
			});
			await turn(runFirst.engine, chatFirst.id, { type: "text", text: "Teach me." }, fFirst);
			await turn(runFirst.engine, chatFirst.id, { type: "text", text: "Start." }, fFirst);
			assert.equal(runFirst.dispatchCount, 4, `${toolName} suppresses first-check continuation`);
			assert.ok(runFirst.histories.every((h) => !/delivered the opening teaching step after the plan/.test(h)));

			// 2b. Mid-plan recovery suppressed
			const runMid = scripted([
				...planInitSteps(),
				() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage([fauxToolCall(toolName, { status: "done" }, { id: `mid-${toolName}` })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			]);
			const chatMid = createConfiguredChat(`Test: ${toolName} suppresses mid-plan recovery`);
			const fMid = teacherFactory(runMid.engine, chatMid.id, () => {}, {
				pluginContributions: () => ({ instructions: [], tools: [closingTool] }),
			});
			await turn(runMid.engine, chatMid.id, { type: "text", text: "Teach me." }, fMid);
			await turn(runMid.engine, chatMid.id, { type: "text", text: "Start." }, fMid);
			await turn(runMid.engine, chatMid.id, { type: "answer", toolCallId: "chk-1", answer: gradedAnswer("chk-1") }, fMid);
			assert.equal(runMid.dispatchCount, 5, `${toolName} suppresses mid-plan continuation`);
			assert.ok(runMid.histories.every((h) => !/taught the next step after the learner's check answer/.test(h)));
		}
	});

	it("3. explicit pause requests suppress continuation with 0 extra LLM calls, while clarifying/domain false positives still recover, and FIRST_TEACHING_CHECK_REMINDER carries widened escape hatch", async () => {
		// 3a. Explicit pause utterances after plan presentation -> 0 continuation calls
		for (const pauseText of ["Can we pause here?", "Let's take a break", "Ok, let's stop", "pause"]) {
			const runPause = scripted([
				...planInitSteps(),
				() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			]);
			const chat = createConfiguredChat(`Test: explicit pause "${pauseText}"`);
			const factory = teacherFactory(runPause.engine, chat.id);
			await turn(runPause.engine, chat.id, { type: "text", text: "Teach me." }, factory);
			await turn(runPause.engine, chat.id, { type: "text", text: pauseText }, factory);
			assert.equal(runPause.dispatchCount, 3, `explicit pause "${pauseText}" must spend 0 extra LLM calls`);
			assert.ok(runPause.histories.every((h) => !/delivered the opening teaching step after the plan/.test(h)));
		}

		// 3b. Explicit pause inside mid-plan check answer thinking -> 0 continuation calls
		const runMidPause = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chatMidPause = createConfiguredChat("Test: mid-plan explicit pause in check answer");
		const fMidPause = teacherFactory(runMidPause.engine, chatMidPause.id);
		await turn(runMidPause.engine, chatMidPause.id, { type: "text", text: "Teach me." }, fMidPause);
		await turn(runMidPause.engine, chatMidPause.id, { type: "text", text: "Start." }, fMidPause);
		await turn(
			runMidPause.engine,
			chatMidPause.id,
			{ type: "answer", toolCallId: "chk-1", answer: { ...gradedAnswer("chk-1"), thinking: "I'm done for today" } },
			fMidPause,
		);
		assert.equal(runMidPause.dispatchCount, 4, "mid-plan explicit pause suppresses continuation with 0 extra LLM calls");
		assert.ok(runMidPause.histories.every((h) => !/taught the next step after the learner's check answer/.test(h)));

		// 3c. Clarifying/domain text with 'pause' still recovers (no false positive) + widened FIRST_TEACHING_CHECK_REMINDER wording
		const runDomain = scripted([
			...planInitSteps(),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-domain" })], { stopReason: "toolUse" }),
		]);
		const chatDomain = createConfiguredChat("Test: domain false positive still recovers");
		const fDomain = teacherFactory(runDomain.engine, chatDomain.id);
		await turn(runDomain.engine, chatDomain.id, { type: "text", text: "Teach me action potentials." }, fDomain);
		await turn(runDomain.engine, chatDomain.id, { type: "text", text: "Let's pause on step 1, I don't get sodium influx." }, fDomain);
		assert.equal(runDomain.dispatchCount, 4, "clarifying/domain phrase must NOT suppress check recovery");
		assert.match(runDomain.histories[3]!, /answer a clarifying question, or start a free-form closing review/);
		assert.match(JSON.stringify(chatStore.getChat(chatDomain.id)!.messages.at(-1)), /chk-domain/);
	});

	it("4. answered plugin question tool with nodeId triggers mid-plan recovery identically to built-in quiz/explain", async () => {
		const pluginDef = preparePluginQuestionType({
			id: "img-occ",
			label: "Image occlusion",
			contractVersion: 1,
			showThinking: false,
			questionSchema: Type.Object({ prompt: Type.String() }),
			answerSchema: Type.String(),
			teach: { toolName: "plugin_image_occlusion", description: "Pose an image occlusion check." },
		});
		const contribution: NativePluginQuestionContribution = {
			pluginId: "fixture",
			definition: pluginDef,
			variant: "teach",
			signal: new AbortController().signal,
			requireActive() {},
		};

		const run = scripted([
			...planInitSteps(),
			() =>
				fauxAssistantMessage(
					[
						fauxToolCall(
							"plugin_image_occlusion",
							{ question: "Identify the innermost planet.", type: "check", nodeId: "orbits", payload: { prompt: "innermost" } },
							{ id: "pq-mid-1" },
						),
					],
					{ stopReason: "toolUse" },
				),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("quiz", PERIODS_QUIZ_INPUT, { id: "chk-after-pq" })], { stopReason: "toolUse" }),
		]);
		const chat = createConfiguredChat("Test: plugin check answer triggers mid-plan recovery");
		const factory = teacherFactory(run.engine, chat.id, () => {}, {
			pluginContributions: () => ({ instructions: [], tools: [], questionTypes: [contribution] }),
		});

		await turn(run.engine, chat.id, { type: "text", text: "Teach me inner planets." }, factory);
		await turn(run.engine, chat.id, { type: "text", text: "Start." }, factory);
		const afterPose = chatStore.getChat(chat.id)!;
		const snapshot = pendingPluginQuestionOf(afterPose.messages);
		assert.ok(snapshot, "plugin check must be pending");

		const answered = preparePluginQuestionAnswer(
			{ id: chat.id, messages: afterPose.messages },
			{
				type: "plugin-question-answer",
				questionId: snapshot.questionId,
				occurrence: snapshot.occurrence,
				answer: "Mercury",
			},
			() => ({
				status: "available" as const,
				definition: pluginDef,
				signal: contribution.signal,
				requireActive() {},
			}),
		);
		chatStore.saveMessages(chat.id, [...afterPose.messages, ...answered]);
		await turn(run.engine, chat.id, { type: "continue" }, factory);

		const saved = chatStore.getChat(chat.id)!;
		assert.equal(run.dispatchCount, 5, "plan_init, present, plugin check pose, prose-only next step, mid-plan recovery");
		assert.match(run.histories[4]!, /taught the next step after the learner's check answer/);
		assert.match(JSON.stringify(saved.messages.at(-1)), /chk-after-pq/);
		assert.equal(hasUnresolvedQuestion(saved.messages), true);
		assert.equal(endsInFailedTurn(saved.messages), false);
	});
});

const CLOSING_SYNTHESIS_650 =
	"Let us pull together the two equilibrium and resting potential laws we just derived into one compact mental skeleton. " +
	"First, the Nernst equation gives the equilibrium potential for a single permeable ion by balancing its chemical concentration gradient against the electrical potential across the membrane, so potassium drives the membrane toward roughly minus ninety millivolts while sodium pulls toward plus sixty millivolts. " +
	"Second, the Goldman-Hodgkin-Katz equation weights every permeable ion by its relative membrane permeability, which is why resting cells sit close to the potassium equilibrium potential yet slightly less negative due to small resting sodium leakage. " +
	"Whenever permeability shifts, the membrane potential moves immediately toward the equilibrium potential of the dominant ion.";
assert.ok(CLOSING_SYNTHESIS_650.length >= 650, "closing synthesis fixture must be >= 650 chars");

const DOMAIN_STEP_PROSE_500 =
	"Before we check this concept, trace the physiological and mechanical sequence step by step so every link in the chain stays explicit. " +
	"First identify the driving input signal or gradient that initiates the transition, then follow the transducer or molecular coupling mechanism that converts that input into a measurable output state. " +
	"Notice how changing a single upstream rate constant shifts both the steady-state operating point and the recovery time constant of the downstream response, which is the exact relationship tested in the next step.";
assert.ok(DOMAIN_STEP_PROSE_500.length >= 500, "domain step prose fixture must be >= 500 chars");

const LOCALIZED_CLOSING_LABEL = "\u6700\u7d42\u307e\u3068\u3081";

const REQUIRED_DOMAIN_NODES = [
	{ id: "atp-synthesis", title: "ATP Synthesis" },
	{ id: "protein-synthesis", title: "Protein Synthesis" },
	{ id: "summary-statistics", title: "Summary Statistics" },
	{ id: "optional-chaining", title: "Optional Chaining" },
	{ id: "closing-pressure", title: "Closing pressure of the aortic valve" },
	{ id: "stretch-reflex", title: "Stretch Reflex" },
	{ id: "stretch-receptors", title: "Muscle Stretch Receptors" },
	{ id: "muscle-stretch", title: "Muscle Stretch" },
	{ id: "atrial-stretch", title: "Atrial Stretch" },
	{ id: "lung-stretch", title: "Lung Stretch" },
	{ id: "stretch", title: "Stretch" },
	{ id: "final-velocity", title: "Final Velocity" },
] as const;

describe("hasRequiredUnvisitedPlanNodes & closing/optional exemption — unit", () => {
	function makePlanInitMsg(
		nodes: Array<{ id: string; title: string }>,
		id = "tr-plan-c3",
	): LhMessage {
		const edges = nodes.slice(0, -1).map((n, idx) => ({ from: n.id, to: nodes[idx + 1]!.id }));
		return {
			id,
			role: "toolResult",
			toolCallId: `call-${id}`,
			toolName: "plan_init",
			content: [{ type: "text", text: "{}" }],
			details: { ok: true, tree: { nodes, edges, version: 1 } },
			isError: false,
			timestamp: Date.now(),
		};
	}

	function makeCheckCall(nodeId: string, callId: string): LhMessage {
		return {
			...fauxAssistantMessage(
				[fauxToolCall("quiz", { ...QUIZ_INPUT, nodeId }, { id: callId })],
				{ stopReason: "toolUse" },
			),
			id: `a-${callId}`,
		};
	}

	it("1. exempts closing and optional upcoming nodes once at least one node is checked, including localized non-English titles and opaque-id titles", () => {
		const hasRequiredUnvisitedPlanNodes = (teacherAgentMod as Record<string, unknown>).hasRequiredUnvisitedPlanNodes as (
			messages: readonly unknown[],
			fallbackTree?: { nodes: Array<{ id: string; title: string }>; edges: Array<{ from: string; to: string }>; version: number },
		) => boolean;
		assert.equal(typeof hasRequiredUnvisitedPlanNodes, "function", "hasRequiredUnvisitedPlanNodes must be exported");

		const fourNodePlan = [
			{ id: "nernst", title: "Nernst equation" },
			{ id: "goldman", title: "Goldman-Hodgkin-Katz equation" },
			{ id: "closing-review", title: "Final Recap" },
			{ id: "deepening-optional", title: "Deepening (Optional)" },
		];
		const planMsg = makePlanInitMsg(fourNodePlan);
		const qNernst = makeCheckCall("nernst", "q-nernst");
		const qGoldman = makeCheckCall("goldman", "q-goldman");

		assert.equal(hasRequiredUnvisitedPlanNodes(asAgentMessages([newUserMessage("hi")])), false, "no tree -> false");
		assert.equal(hasRequiredUnvisitedPlanNodes(asAgentMessages([planMsg, qNernst])), true, "goldman is still required");
		assert.equal(
			hasRequiredUnvisitedPlanNodes(asAgentMessages([planMsg, qNernst, qGoldman])),
			false,
			"only closing-review and deepening-optional remain upcoming",
		);

		// Non-English localized title with English closing slug
		const localizedTree = {
			nodes: [
				{ id: "nernst", title: "Nernst equation" },
				{ id: "closing-review", title: LOCALIZED_CLOSING_LABEL },
			],
			edges: [{ from: "nernst", to: "closing-review" }],
			version: 1,
		};
		assert.equal(
			hasRequiredUnvisitedPlanNodes(asAgentMessages([makePlanInitMsg(localizedTree.nodes, "tr-loc"), qNernst])),
			false,
			"closing-review slug stays exempt regardless of localized non-English title",
		);
		assert.equal(
			hasRequiredUnvisitedPlanNodes(asAgentMessages([qNernst]), localizedTree),
			false,
			"fallbackTree resolves closing exemption when transcript has no plan_init",
		);

		// Title-based and slug-based closing/optional exemptions on opaque or semantic ids
		const exemptCases = [
			{ id: "n4", title: "Closing Review" },
			{ id: "n4", title: "Final Recap" },
			{ id: "n4", title: "Wrap Up" },
			{ id: "n4", title: "Summary" },
			{ id: "n4", title: "Recap" },
			{ id: "n4", title: "Deepening (Optional)" },
			{ id: "n4", title: "Further Reading [Deferred]" },
			{ id: "n4", title: "Optional: Clinical Case" },
			{ id: "n4", title: "Optional Deepening" },
			{ id: "stretch-practice", title: "Extra Problems" },
			{ id: "n4", title: "Stretch: Clinical Case" },
			{ id: "n4", title: "Deepening (Stretch)" },
			{ id: "n4", title: "Extra Problem [Stretch]" },
			{ id: "closing_skeleton", title: LOCALIZED_CLOSING_LABEL },
			{ id: "extra_bonus", title: "Extra Topic" },
		];
		for (const node of exemptCases) {
			const msg = makePlanInitMsg([{ id: "nernst", title: "Nernst equation" }, node], `tr-ex-${node.id}`);
			assert.equal(
				hasRequiredUnvisitedPlanNodes(asAgentMessages([msg, qNernst])),
				false,
				`expected exempt node ${node.id}[${node.title}]`,
			);
		}
	});

	it("2. never exempts biological or technical domain nodes whose ids or titles overlap closing/optional keywords", () => {
		const hasRequiredUnvisitedPlanNodes = (teacherAgentMod as Record<string, unknown>).hasRequiredUnvisitedPlanNodes as (
			messages: readonly unknown[],
		) => boolean;
		assert.equal(typeof hasRequiredUnvisitedPlanNodes, "function");

		const qIntro = makeCheckCall("intro", "q-intro");
		for (const domainNode of REQUIRED_DOMAIN_NODES) {
			const planMsg = makePlanInitMsg(
				[{ id: "intro", title: "Foundations" }, domainNode],
				`tr-dom-${domainNode.id}`,
			);
			assert.equal(
				hasRequiredUnvisitedPlanNodes(asAgentMessages([planMsg, qIntro])),
				true,
				`domain node ${domainNode.id}[${domainNode.title}] must remain required`,
			);
		}
	});

	it("3. treats all upcoming nodes as required when zero nodes have been checked yet (current === null && visited.size === 0)", () => {
		const hasRequiredUnvisitedPlanNodes = (teacherAgentMod as Record<string, unknown>).hasRequiredUnvisitedPlanNodes as (
			messages: readonly unknown[],
		) => boolean;
		assert.equal(typeof hasRequiredUnvisitedPlanNodes, "function");

		const closingOnlyPlan = makePlanInitMsg([
			{ id: "closing-review", title: "Closing Review" },
			{ id: "deepening-optional", title: "Deepening (Optional)" },
		]);
		assert.equal(
			hasRequiredUnvisitedPlanNodes(asAgentMessages([closingOnlyPlan])),
			true,
			"before any check is posed, even closing/optional nodes stay required",
		);
	});

	it("4. preserves unchanged contracts for hasUnvisitedPlanNodes, CLARIFYING_QUESTION_MAX_CHARS = 400, and isExplicitPauseRequest", () => {
		const hasUnvisitedPlanNodes = (teacherAgentMod as Record<string, unknown>).hasUnvisitedPlanNodes as (
			messages: readonly unknown[],
		) => boolean;
		const isSubstantialTeachingProse = (teacherAgentMod as Record<string, unknown>).isSubstantialTeachingProse as (
			text: string,
		) => boolean;
		const isExplicitPauseRequest = (teacherAgentMod as Record<string, unknown>).isExplicitPauseRequest as (
			message: unknown,
		) => boolean;

		const planMsg = makePlanInitMsg([
			{ id: "nernst", title: "Nernst equation" },
			{ id: "closing-review", title: "Closing Review" },
		]);
		assert.equal(
			hasUnvisitedPlanNodes(asAgentMessages([planMsg, makeCheckCall("nernst", "q-keep")])),
			true,
			"exported hasUnvisitedPlanNodes contract remains untouched for closing-review",
		);
		assert.equal(isSubstantialTeachingProse(`${"a".repeat(398)}?`), false, "399-char trailing '?' remains exempt (<400)");
		assert.equal(isSubstantialTeachingProse(`${"a".repeat(399)}?`), true, "400-char trailing '?' remains substantial");
		assert.equal(isExplicitPauseRequest(newUserMessage("Let's pause here")), true);
		assert.equal(isExplicitPauseRequest(newUserMessage("Let's pause on step 1, I don't get sodium influx.")), false);
	});
});

describe("hasRequiredUnvisitedPlanNodes & closing/optional exemption — integration", () => {
	it("1. stops with 0 extra LLM calls on 650+ char closing synthesis when only closing-review and deepening-optional remain (English and localized Unicode labels)", async () => {
		const nernstCheck = {
			question: "What does the Nernst equation calculate?",
			options: [{ label: "Single-ion equilibrium potential" }, { label: "Action potential duration" }],
			correctAnswer: "Single-ion equilibrium potential",
			explanation: "The Nernst equation computes equilibrium potential for one ion species.",
			type: "check",
			nodeId: "nernst",
		};
		const goldmanCheck = {
			question: "What additional factor does the Goldman-Hodgkin-Katz equation weight?",
			options: [{ label: "Relative ion permeabilities" }, { label: "Axon diameter" }],
			correctAnswer: "Relative ion permeabilities",
			explanation: "GHK weights each ion by its relative membrane permeability.",
			type: "check",
			nodeId: "goldman",
		};

		const closingMermaids = [
			[
				"graph TD",
				"  nernst[Nernst equation] --> goldman[Goldman-Hodgkin-Katz equation] --> closing-review[Final Recap] --> deepening-optional[Deepening (Optional)]",
			].join("\n"),
			[
				"graph TD",
				`  nernst[Nernst equation] --> goldman[Goldman-Hodgkin-Katz equation] --> closing-review[${LOCALIZED_CLOSING_LABEL}] --> deepening-optional[Deepening (Optional)]`,
			].join("\n"),
		];

		for (const [idx, mermaid] of closingMermaids.entries()) {
			const run = scripted([
				...planInitSteps(mermaid, `plan-close-${idx}`),
				() => fauxAssistantMessage([fauxToolCall("quiz", nernstCheck, { id: `c-nernst-${idx}` })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage([fauxToolCall("quiz", goldmanCheck, { id: `c-goldman-${idx}` })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage(CLOSING_SYNTHESIS_650),
			]);
			const chat = createConfiguredChat(`Test: closing review exemption #${idx}`);
			const factory = teacherFactory(run.engine, chat.id);

			await turn(run.engine, chat.id, { type: "text", text: "Teach me membrane potentials." }, factory);
			await turn(run.engine, chat.id, { type: "text", text: "Let's start." }, factory);
			await turn(
				run.engine,
				chat.id,
				{ type: "answer", toolCallId: `c-nernst-${idx}`, answer: gradedQuizAnswer(`c-nernst-${idx}`, nernstCheck, "Single-ion equilibrium potential") },
				factory,
			);
			await turn(
				run.engine,
				chat.id,
				{ type: "answer", toolCallId: `c-goldman-${idx}`, answer: gradedQuizAnswer(`c-goldman-${idx}`, goldmanCheck, "Relative ion permeabilities") },
				factory,
			);

			const saved = chatStore.getChat(chat.id)!;
			assert.equal(run.dispatchCount, 5, "plan_init, present, nernst check, goldman check, closing synthesis — 0 extra LLM turns");
			assert.ok(run.histories.every((h) => !/taught the next step after the learner's check answer/.test(h)));
			assert.equal(hasUnresolvedQuestion(saved.messages), false);
			assert.equal(endsInFailedTurn(saved.messages), false);
			const last = saved.messages.at(-1);
			assert.equal(last?.role === "assistant" && last.stopReason, "stop");
		}
	});

	it("2. triggers MID_PLAN_CHECK_REMINDER on 500+ char prose without check for every protected biological/technical domain node", async () => {
		const introCheck = {
			question: "Ready to connect the foundation to the core mechanism?",
			options: [{ label: "Yes, gradient drives flux" }, { label: "No, zero gradient needed" }],
			correctAnswer: "Yes, gradient drives flux",
			explanation: "A driving gradient powers the downstream mechanism.",
			type: "check",
			nodeId: "intro",
		};

		for (const domainNode of REQUIRED_DOMAIN_NODES) {
			const domainCheck = {
				question: `Identify the key mechanism for ${domainNode.title}.`,
				options: [{ label: "Correct mechanism" }, { label: "Unrelated mechanism" }],
				correctAnswer: "Correct mechanism",
				explanation: `${domainNode.title} is a required core node.`,
				type: "check",
				nodeId: domainNode.id,
			};
			const mermaid = ["graph TD", `  intro[Foundations] --> ${domainNode.id}[${domainNode.title}]`].join("\n");
			const run = scripted([
				...planInitSteps(mermaid, `plan-dom-${domainNode.id}`),
				() => fauxAssistantMessage([fauxToolCall("quiz", introCheck, { id: `c-intro-${domainNode.id}` })], { stopReason: "toolUse" }),
				() => fauxAssistantMessage(DOMAIN_STEP_PROSE_500),
				() => fauxAssistantMessage([fauxToolCall("quiz", domainCheck, { id: `c-dom-${domainNode.id}` })], { stopReason: "toolUse" }),
			]);
			const chat = createConfiguredChat(`Test: protected domain node ${domainNode.id}`);
			const factory = teacherFactory(run.engine, chat.id);

			await turn(run.engine, chat.id, { type: "text", text: `Teach me ${domainNode.title}.` }, factory);
			await turn(run.engine, chat.id, { type: "text", text: "Start." }, factory);
			await turn(
				run.engine,
				chat.id,
				{
					type: "answer",
					toolCallId: `c-intro-${domainNode.id}`,
					answer: gradedQuizAnswer(`c-intro-${domainNode.id}`, introCheck, "Yes, gradient drives flux"),
				},
				factory,
			);

			const saved = chatStore.getChat(chat.id)!;
			assert.equal(run.dispatchCount, 5, `${domainNode.id}[${domainNode.title}] must trigger MID_PLAN_CHECK_REMINDER`);
			assert.match(run.histories[4]!, /taught the next step after the learner's check answer/);
			assert.match(JSON.stringify(saved.messages.at(-1)), new RegExp(`c-dom-${domainNode.id}`));
			assert.equal(hasUnresolvedQuestion(saved.messages), true);
			assert.equal(endsInFailedTurn(saved.messages), false);
		}
	});

	it("3. keeps firstTeachingCheck mandatory when zero nodes are checked, even if the only plan node is closing-review", async () => {
		const closingOnlyMermaid = ["graph TD", "  closing-review[Closing Review]"].join("\n");
		const openingClosingCheck = {
			question: "Which law sets the single-ion equilibrium potential?",
			options: [{ label: "Nernst" }, { label: "Ohm" }],
			correctAnswer: "Nernst",
			explanation: "The Nernst equation gives single-ion equilibrium potential.",
			type: "check",
			nodeId: "closing-review",
		};
		const run = scripted([
			...planInitSteps(closingOnlyMermaid, "plan-first-closing"),
			() => fauxAssistantMessage(DOMAIN_STEP_PROSE_500),
			() => fauxAssistantMessage([fauxToolCall("quiz", openingClosingCheck, { id: "c-first-closing" })], { stopReason: "toolUse" }),
		]);
		const chat = createConfiguredChat("Test: firstTeachingCheck guard on closing-review plan");
		const factory = teacherFactory(run.engine, chat.id);

		await turn(run.engine, chat.id, { type: "text", text: "Let's do a closing review." }, factory);
		await turn(run.engine, chat.id, { type: "text", text: "Sounds good, start." }, factory);

		const saved = chatStore.getChat(chat.id)!;
		assert.equal(run.dispatchCount, 4, "firstTeachingCheck must still fire when 0 nodes have been checked");
		assert.match(run.histories[3]!, /delivered the opening teaching step after the plan, but your turn ended without a check/);
		assert.match(JSON.stringify(saved.messages.at(-1)), /c-first-closing/);
		assert.equal(hasUnresolvedQuestion(saved.messages), true);
		assert.equal(endsInFailedTurn(saved.messages), false);
	});
});

describe("plugin teaching session kind compatibility (#1745)", () => {
	it("disables check recovery when phaseTools filters out quiz/explain even if raw tools had them", async () => {
		const run = scripted([
			...planInitSteps(PLAN_MERMAID, "plan-filtered-tools"),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat = createConfiguredChat("Test: filtered phaseTools disables recovery");
		const factory = teacherFactory(run.engine, chat.id, () => {}, {
			sessionKind: { id: "fixture:no-checks", tools: { teacher: { quiz: false, explain: false } } },
		});

		await turn(run.engine, chat.id, { type: "text", text: "Teach me." }, factory);
		await turn(run.engine, chat.id, { type: "text", text: "Start." }, factory);

		assert.equal(run.dispatchCount, 3, "no recovery continuation when filtered phaseTools has no quiz/explain tool");
		assert.equal(hasUnresolvedQuestion(chatStore.getChat(chat.id)!.messages), false);
	});

	it("skips check recovery for custom plugin teaching kinds with custom prompts.teacher (first-turn and mid-plan)", async () => {
		const run = scripted([
			...planInitSteps(PLAN_MERMAID, "plan-custom-prompt"),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat = createConfiguredChat("Test: custom prompts.teacher skips first-turn recovery");
		const factory = teacherFactory(run.engine, chat.id, () => {}, {
			sessionKind: {
				id: "fixture:socratic",
				prompts: { teacher: "Guide the learner with open dialogue without mandatory per-step quizzes." },
			},
		});

		await turn(run.engine, chat.id, { type: "text", text: "Teach me." }, factory);
		await turn(run.engine, chat.id, { type: "text", text: "Let's begin." }, factory);

		assert.equal(run.dispatchCount, 3, "custom prompts.teacher must not be forced into native check recovery");
		assert.equal(hasUnresolvedQuestion(chatStore.getChat(chat.id)!.messages), false);

		// Mid-plan answer under custom prompts.teacher also skips recovery
		const midRun = scripted([
			...planInitSteps(PLAN_MERMAID, "plan-custom-prompt-mid"),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-cp-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat2 = createConfiguredChat("Test: custom prompts.teacher skips mid-plan recovery");
		const factory2 = teacherFactory(midRun.engine, chat2.id, () => {}, {
			sessionKind: {
				id: "fixture:socratic",
				prompts: { teacher: "Guide the learner with open dialogue." },
			},
		});
		await turn(midRun.engine, chat2.id, { type: "text", text: "Teach me." }, factory2);
		await turn(midRun.engine, chat2.id, { type: "text", text: "Start." }, factory2);
		await turn(
			midRun.engine,
			chat2.id,
			{ type: "answer", toolCallId: "chk-cp-1", answer: gradedAnswer("chk-cp-1") },
			factory2,
		);
		assert.equal(midRun.dispatchCount, 4, "custom prompts.teacher must not trigger mid-plan recovery");
	});

	it("skips check recovery for plugin teaching kinds with selected quizTypes while preserving native teach recovery", async () => {
		const selectedRun = scripted([
			...planInitSteps(PLAN_MERMAID, "plan-selected-quiz"),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
		]);
		const chat = createConfiguredChat("Test: selected quizTypes skips recovery");
		const factory = teacherFactory(selectedRun.engine, chat.id, () => {}, {
			sessionKind: {
				id: "fixture:vocab-lesson",
				selected: {
					id: "fixture:vocab-lesson",
					localId: "vocab-lesson",
					pluginId: "fixture",
					label: "Vocab Lesson",
					shape: "teaching",
					quizTypes: ["vocab_check"],
					prompts: { prober: "Probe vocab.", teacher: "Teach vocab." },
					tools: { prober: {}, teacher: {} },
				},
			},
		});

		await turn(selectedRun.engine, chat.id, { type: "text", text: "Teach me vocab." }, factory);
		await turn(selectedRun.engine, chat.id, { type: "text", text: "Go ahead." }, factory);
		assert.equal(selectedRun.dispatchCount, 3, "selected quizTypes kind must not be forced into native check recovery");

		// Native teach kind still recovers normally
		const nativeRun = scripted([
			...planInitSteps(PLAN_MERMAID, "plan-native-teach"),
			() => fauxAssistantMessage(SUBSTANTIAL_PROSE),
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_INPUT, { id: "chk-native-rec" })], { stopReason: "toolUse" }),
		]);
		const chat2 = createConfiguredChat("Test: native teach kind keeps recovery");
		const factory2 = teacherFactory(nativeRun.engine, chat2.id, () => {}, {
			sessionKind: { id: "teach" },
		});
		await turn(nativeRun.engine, chat2.id, { type: "text", text: "Teach me." }, factory2);
		await turn(nativeRun.engine, chat2.id, { type: "text", text: "Start." }, factory2);
		assert.equal(nativeRun.dispatchCount, 4, "native teach session still recovers missing opening check");
		assert.match(nativeRun.histories[3]!, /delivered the opening teaching step after the plan/);
		assert.equal(hasUnresolvedQuestion(chatStore.getChat(chat2.id)!.messages), true);
	});
});
