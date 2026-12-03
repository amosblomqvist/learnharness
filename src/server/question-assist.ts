/**
 * The question helper, server side: a hint on an open question, from the
 * cheap slot, while the learner is still working on it, and the check of a
 * submitted answer to a numeric question or a challenge.
 *
 *  - One route (POST /api/chats/[id]/question-assist) with an `op`
 *    discriminator: `hint`, or `grade`. A grade decides from the saved
 *    entries what a wrong answer leads to (challengeStep): the end of the
 *    question, or a saved attempt with a hint. A multiple-choice answer is
 *    checked against the key without a model; a typed one by the model, in
 *    one call with the hint it needs. A broken hint never changes a verdict:
 *    that wrong answer is then not saved (the attempt does not count) and
 *    the reply says the hint failed.
 *  - FOREGROUND: the learner is waiting. It waits for an in-flight
 *    compaction (every model interaction for a chat does) but is never
 *    queued behind background workers.
 *  - The question must still be open when the hint lands. A question that
 *    was answered, paused or dismissed meanwhile has nowhere to carry the
 *    hint: 409 `question-not-pending`, nothing saved, usage still recorded.
 *  - Saved entries live on the session (`questionAssists`), so a reload
 *    does not lose a hint and the server can stamp the hints used onto the
 *    answer. A failed call saves nothing.
 *  - A call outlives the view that asked: the entry is saved and the view
 *    refetches on `question-assist-changed`. Only deleting the chat aborts it.
 */

import { randomBytes } from "node:crypto";
import type { Usage } from "@earendil-works/pi-ai";
import { emit } from "../core/events.ts";
import type { CallUsage, QuestionAssistEntry } from "../core/contracts.ts";
import type { ChatStore } from "../core/ports.ts";
import { callUsageSteps } from "../core/fallback-usage.ts";
import { challengeStep, type GradeOutcome } from "../core/answer-assist.ts";
import { isCorrect, questionDisplayOptions, resolveCorrect } from "../core/question-core.ts";
import { parseQuizInput } from "../core/tool-parts.ts";
import {
	buildGradePrompt, buildHintPrompt, callAssistEntries, feedbackLeakProblem, gradeAnswerOf, gradeTarget, hintLeakProblem, hintsGiven, hintTarget,
	type GradeRequest, type QuestionAssistInput,
} from "../core/question-assist.ts";
import { composeGradeInstructions, composeQuestionAssistInstructions, runGrade, runHint } from "../agent/question-assist.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { awaitCompaction } from "./compaction.ts";
import { resolveRoleEngine, type RoleEngineResult } from "./role-engine.ts";

export interface QuestionAssistDeps {
	chatStore: ChatStore;
	engineFor: () => Promise<RoleEngineResult>;
	instructions: () => string;
	/** The grade call's system prompt (default: composed from the prompt files). */
	gradeInstructions?: () => string;
	/** Awaited before the model call (the compaction gate). */
	beforeCall?: (chatId: string) => Promise<void>;
	now?: () => string;
}

/** A hint a wrong answer needed could not be made (the attempt does not count). */
export const HINT_FAILED = "No hint could be produced.";

export interface QuestionAssistService {
	/** Serve a hint request. */
	hint(chatId: string, input: Extract<QuestionAssistInput, { op: "hint" }>): Promise<Response>;
	/** Check a submitted answer (numeric question or challenge). 200 is a GradeOutcome. */
	grade(chatId: string, input: GradeRequest): Promise<Response>;
	/** The chat's saved entries (optionally one question's); null for an unknown chat. */
	list(chatId: string, toolCallId?: string): QuestionAssistEntry[] | null;
	/** Abort every running call of a chat (the chat is being deleted). */
	stopAll(chatId: string): void;
}

const defaultGradeInstructions = () => composeGradeInstructions(effectiveSettings().agent.prompts);
const busyKey = (chatId: string, toolCallId: string) => `${chatId}\u0000${toolCallId}`;
const newEntryId = () => `qa_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;

export function createQuestionAssistService(deps: QuestionAssistDeps): QuestionAssistService {
	const now = deps.now ?? (() => new Date().toISOString());
	const running = new Map<string, AbortController>();

	const refuse = (status: number, error: string, code?: string) => Response.json({ error, ...(code ? { code } : {}) }, { status });

	function recordUsage(chatId: string, id: string, model: string, steps: CallUsage[], admitted: boolean, kind: "hint" | "grade" = "hint") {
		if (steps.length === 0 || !admitted) return;
		try {
			deps.chatStore.appendTurnUsage(chatId, { id, kind, messageId: id, at: now(), model, steps });
			emit("record-changed", { chatId }); // an open chat refreshes its cost
		} catch { /* the session was deleted: no usage destination */ }
	}

	async function hint(chatId: string, input: Extract<QuestionAssistInput, { op: "hint" }>): Promise<Response> {
		const initial = deps.chatStore.getChat(chatId);
		if (!initial) return refuse(404, "Unknown chat");
		// A repeated request returns the saved entry, whatever state the question is in now.
		const saved = (initial.questionAssists ?? []).find((entry) => entry.requestId === input.requestId && entry.toolCallId === input.toolCallId && entry.op === "hint");
		if (saved) return Response.json({ entry: saved });
		const first = hintTarget(initial, input.toolCallId);
		if (!first.ok) return refuse(first.code === "question-not-pending" ? 409 : 400, first.error, first.code === "question-not-pending" ? first.code : undefined);
		const key = busyKey(chatId, input.toolCallId);
		if (running.has(key)) return refuse(409, "A hint is already being prepared for this question.", "assist-busy");
		const controller = new AbortController();
		running.set(key, controller);
		const id = newEntryId();
		const steps: CallUsage[] = [];
		let resolved: Extract<RoleEngineResult, { ok: true }> | undefined;
		try {
			await deps.beforeCall?.(chatId);
			const engine = await deps.engineFor();
			if (!engine.ok) return Response.json(engine.body, { status: engine.status });
			resolved = engine;
			// The question may have closed during the waits above; the prompt reads current truth.
			const record = deps.chatStore.getChat(chatId);
			if (!record) return refuse(404, "Unknown chat");
			const target = hintTarget(record, input.toolCallId);
			if (!target.ok) return refuse(target.code === "question-not-pending" ? 409 : 400, target.error, target.code === "question-not-pending" ? target.code : undefined);
			const earlier = callAssistEntries(record.questionAssists, input.toolCallId, target.call.messageId);
			const prompt = buildHintPrompt(record, target, input, earlier);
			let text: string;
			try {
				text = await runHint({
					engine: engine.engine, instructions: deps.instructions(), prompt, signal: controller.signal, chatId,
					validate: (candidate) => hintLeakProblem(candidate, target),
					onUsage: (usage: Usage) => steps.push(...callUsageSteps(usage, engine.modelId)),
					onRejected: (problem) => console.info(`[chat ${chatId}] hint turned back: ${problem}`),
				});
			} catch (error) {
				if (controller.signal.aborted) return refuse(404, "Unknown chat");
				console.error(`[chat ${chatId}] hint failed:`, error);
				return refuse(502, "No hint could be produced.");
			}
			// Persist only while the question is still open.
			const current = deps.chatStore.getChat(chatId);
			if (!current) return refuse(404, "Unknown chat");
			const still = hintTarget(current, input.toolCallId);
			if (!still.ok) return refuse(still.code === "question-not-pending" ? 409 : 400, still.error, still.code === "question-not-pending" ? still.code : undefined);
			const entry: QuestionAssistEntry = {
				id, requestId: input.requestId, toolCallId: input.toolCallId, messageId: still.call.messageId, tool: still.tool, op: "hint", at: now(), model: engine.modelId,
				...(input.request ? { request: input.request } : {}),
				...(input.focus ? { focus: input.focus } : {}),
				hint: text,
			};
			const stored = deps.chatStore.updateQuestionAssists(chatId, (entries) => [...entries, entry]);
			if (!stored) return refuse(404, "Unknown chat");
			emit("question-assist-changed", { chatId });
			return Response.json({ entry });
		} finally {
			// Money was spent whether or not a hint came of it.
			if (resolved) recordUsage(chatId, id, resolved.modelId, steps, resolved.usageAdmitted());
			if (running.get(key) === controller) running.delete(key);
		}
	}

	/** The outcome a saved grade entry stands for (a repeated request). */
	const outcomeOf = (entry: QuestionAssistEntry): GradeOutcome => ({
		correct: entry.grade?.correct === true,
		...(entry.grade?.feedback ? { feedback: entry.grade.feedback } : {}),
		final: entry.attempt !== true,
		...(entry.model ? { model: entry.model } : {}),
		entry,
	});
	const notPending = (target: { ok: false; code: string; error: string }) =>
		refuse(target.code === "question-not-pending" ? 409 : 400, target.error, target.code === "question-not-pending" ? target.code : undefined);

	async function grade(chatId: string, input: GradeRequest): Promise<Response> {
		const initial = deps.chatStore.getChat(chatId);
		if (!initial) return refuse(404, "Unknown chat");
		const saved = (initial.questionAssists ?? []).find((entry) => entry.requestId === input.requestId && entry.toolCallId === input.toolCallId && entry.op === "grade");
		if (saved) return Response.json(outcomeOf(saved));
		const first = gradeTarget(initial, input.toolCallId);
		if (!first.ok) return notPending(first);
		if (!gradeAnswerOf(first, input.answer, input.thinking)) return refuse(400, "The answer does not fit this question.");
		const key = busyKey(chatId, input.toolCallId);
		if (running.has(key)) return refuse(409, "The helper is already working on this question.", "assist-busy");
		const controller = new AbortController();
		running.set(key, controller);
		const id = newEntryId();
		const steps: CallUsage[] = [];
		let resolved: Extract<RoleEngineResult, { ok: true }> | undefined;
		/** Save the entry while the question is still open; the refusal when it closed (or the chat went). */
		const persist = (fields: Omit<QuestionAssistEntry, "id" | "requestId" | "toolCallId" | "messageId" | "tool" | "op" | "at">): Response | QuestionAssistEntry => {
			const current = deps.chatStore.getChat(chatId);
			if (!current) return refuse(404, "Unknown chat");
			const still = gradeTarget(current, input.toolCallId);
			if (!still.ok) return notPending(still);
			const entry: QuestionAssistEntry = { id, requestId: input.requestId, toolCallId: input.toolCallId, messageId: still.call.messageId, tool: still.tool, op: "grade", at: now(), ...fields };
			if (!deps.chatStore.updateQuestionAssists(chatId, (entries) => [...entries, entry])) return refuse(404, "Unknown chat");
			emit("question-assist-changed", { chatId });
			return entry;
		};
		try {
			await deps.beforeCall?.(chatId);
			const record = deps.chatStore.getChat(chatId);
			if (!record) return refuse(404, "Unknown chat");
			const target = gradeTarget(record, input.toolCallId);
			if (!target.ok) return notPending(target);
			const answer = gradeAnswerOf(target, input.answer, input.thinking);
			if (!answer) return refuse(400, "The answer does not fit this question.");
			const earlier = callAssistEntries(record.questionAssists, input.toolCallId, target.call.messageId);
			const priorAttempts = earlier.filter((entry) => entry.op === "grade" && entry.attempt === true).length;
			const step = challengeStep(target.mode, priorAttempts, hintsGiven(record.questionAssists, input.toolCallId, target.call.messageId));
			const engineOrRefusal = async () => {
				const engine = await deps.engineFor();
				if (engine.ok) resolved = engine;
				return engine;
			};

			if (target.tool === "quiz") {
				// Multiple choice: the key decides; a model only writes the hint.
				const quiz = parseQuizInput(target.input);
				const correctIndices = quiz ? resolveCorrect(quiz.correctAnswer, questionDisplayOptions(quiz.options, "quiz", quiz.multiSelect === true, target.call.toolCallId).options).indices : [];
				const correct = !answer.dontKnow && isCorrect((answer.answers ?? []).map((a) => a.index), correctIndices);
				if (correct || step.finalIfWrong) return Response.json({ correct, final: true } satisfies GradeOutcome);
				if (!step.hintIfWrong) {
					const entry = persist({ answer, grade: { correct: false, feedback: "" }, attempt: true });
					return entry instanceof Response ? entry : Response.json(outcomeOf(entry));
				}
				const engine = await engineOrRefusal();
				if (!engine.ok) return Response.json(engine.body, { status: engine.status });
				let text: string;
				try {
					text = await runHint({
						engine: engine.engine, instructions: deps.instructions(), signal: controller.signal, chatId,
						prompt: buildHintPrompt(record, target, { working: answer.thinking, attempt: answer }, earlier),
						validate: (candidate) => hintLeakProblem(candidate, target),
						onUsage: (usage: Usage) => steps.push(...callUsageSteps(usage, engine.modelId)),
						onRejected: (problem) => console.info(`[chat ${chatId}] challenge hint turned back: ${problem}`),
					});
				} catch (error) {
					if (controller.signal.aborted) return refuse(404, "Unknown chat");
					console.error(`[chat ${chatId}] challenge hint failed:`, error);
					return Response.json({ correct: false, final: false, hintError: HINT_FAILED } satisfies GradeOutcome);
				}
				const entry = persist({ model: engine.modelId, answer, grade: { correct: false, feedback: "" }, attempt: true, hint: text });
				return entry instanceof Response ? entry : Response.json(outcomeOf(entry));
			}

			// A typed answer: the model grades it, and writes the hint a miss needs in the same call.
			const engine = await engineOrRefusal();
			if (!engine.ok) return Response.json(engine.body, { status: engine.status });
			let result: Awaited<ReturnType<typeof runGrade>>;
			try {
				result = await runGrade({
					engine: engine.engine, instructions: (deps.gradeInstructions ?? defaultGradeInstructions)(), signal: controller.signal, chatId,
					prompt: buildGradePrompt(record, target, answer, earlier, step),
					wantHint: step.hintIfWrong,
					...(step.hidden ? { checkFeedback: (feedback: string) => feedbackLeakProblem(feedback, target) } : {}),
					checkHint: (candidate) => hintLeakProblem(candidate, target),
					onUsage: (usage: Usage) => steps.push(...callUsageSteps(usage, engine.modelId)),
					onRejected: (problem) => console.info(`[chat ${chatId}] grade turned back: ${problem}`),
				});
			} catch (error) {
				if (controller.signal.aborted) return refuse(404, "Unknown chat");
				console.error(`[chat ${chatId}] grade failed:`, error);
				return refuse(502, "The answer could not be checked.");
			}
			const graded = { correct: result.correct, feedback: result.feedback };
			if (result.correct || step.finalIfWrong) {
				const entry = persist({ model: engine.modelId, answer, grade: graded });
				return entry instanceof Response ? entry : Response.json(outcomeOf(entry));
			}
			// The verdict stands either way; without its hint the miss is not saved.
			if (step.hintIfWrong && !result.hint) {
				return Response.json({ correct: false, ...(result.feedback ? { feedback: result.feedback } : {}), final: false, model: engine.modelId, hintError: HINT_FAILED } satisfies GradeOutcome);
			}
			const entry = persist({ model: engine.modelId, answer, grade: graded, attempt: true, ...(result.hint ? { hint: result.hint } : {}) });
			return entry instanceof Response ? entry : Response.json(outcomeOf(entry));
		} finally {
			if (resolved) recordUsage(chatId, id, resolved.modelId, steps, resolved.usageAdmitted(), "grade");
			if (running.get(key) === controller) running.delete(key);
		}
	}

	return {
		hint,
		grade,
		list: (chatId, toolCallId) => {
			const record = deps.chatStore.getChat(chatId);
			if (!record) return null;
			const entries = record.questionAssists ?? [];
			return toolCallId ? entries.filter((entry) => entry.toolCallId === toolCallId) : entries;
		},
		stopAll(chatId) {
			for (const [key, controller] of running) if (key.startsWith(`${chatId}\u0000`)) controller.abort();
		},
	};
}

interface QuestionAssistGlobal { __lhQuestionAssistService?: QuestionAssistService }
export const questionAssist: QuestionAssistService = ((globalThis as typeof globalThis & QuestionAssistGlobal).__lhQuestionAssistService ??= createQuestionAssistService({
	chatStore: stores.chatStore,
	engineFor: () => resolveRoleEngine("questionAssist", { purpose: "foreground" }),
	instructions: () => composeQuestionAssistInstructions(effectiveSettings().agent.prompts),
	beforeCall: awaitCompaction,
}));
