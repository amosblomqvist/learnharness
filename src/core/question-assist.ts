/**
 * ASKING WHILE A QUESTION IS OPEN — the pure half.
 *
 * Two things the learner can do instead of answering a builtin question:
 *
 *  - PAUSE it with a message to the teacher (the `question-aside` input).
 *    The question's call is closed with a paused result (never an answer:
 *    no selection, confidence, key or verdict), every other open question
 *    of the same batch is closed with it, and his message (text, pasted
 *    images, or both) follows as an ordinary user message. The teacher (the prober before probe_done)
 *    answers, then decides whether to re-pose, pose another or teach on.
 *  - ask the question HELPER for a minimal hint (core/contracts QuestionAssistEntry).
 *    Hints are saved on the session and ride the answer, the dismissal or
 *    the pause to the teacher.
 *
 * The same helper CHECKS submitted answers (the grade op): a numeric answer,
 * and every answer to a challenge problem, whose wrong answers are attempts
 * with a hint after each (core/answer-assist.ts has the ladder's rules).
 * The checks are saved too, and the server stamps a challenge's attempts and
 * a typed answer's grade onto the answer from them (withAssist).
 *
 * Everything here is deterministic: the appends of an aside, hint and
 * attempt stamping, the helper's prompts and their leak check, and the
 * identity test that lets an identical re-posed question get the learner's
 * draft back.
 */

import type { LhMessage } from "./native-messages.ts";
import {
	failedOutputCallIds, newUserMessage, newAnswerResult, questionCallsOf, recapTextBlocks, userFacingTextOf,
	type QuestionCall,
} from "./native-messages.ts";
import { ChatInputError } from "./chat-input-error.ts";
import type { ChatInput } from "./input-events.ts";
import type { AnswerAssist, ChallengeAttempt, QuestionAssistAnswer, QuestionAssistEntry, QuestionHintSnapshot } from "./contracts/chat.ts";
import {
	asideAnswer, coerceCorrectAnswer, CONFIDENCE_STOPS, DEFAULT_CONFIDENCE_INDEX, displayedOptionLetter,
	normalizeQuizType, questionDisplayOptions,
	type DockSelection, type DraftImage, type QuestionAnswerData, type QuestionFormDraft,
} from "./question-core.ts";
import { parseQuestionInput } from "./tool-parts.ts";
import { toolQuestionKind } from "./pending.ts";
import { phaseAt3Lh } from "./phases.ts";
import { applyAssist, assistMode, CHALLENGE_MAX_HINTS, normalizeTypedAnswer, type AssistMode, type ChallengeStep } from "./answer-assist.ts";

export type QuestionAsideInput = Extract<ChatInput, { type: "question-aside" }>;

const NOT_PENDING = "This question is no longer pending. Sync the saved session before trying again.";

// ─── the aside (pause) ──────────────────────────────────────────────────────

/** The records an aside appends, in order: a result for every open builtin
 *  question of the newest assistant message (call order) so each call is
 *  closed adjacent to its assistant message, then the learner's message.
 *  Refuses when the target is not an open question, when a sibling is
 *  malformed (it must be retried or discarded first) and in session kinds
 *  without the question box. Pure. */
export function questionAsideAppends(
	record: { messages: LhMessage[]; kind?: string; questionAssists?: QuestionAssistEntry[] },
	input: QuestionAsideInput,
): LhMessage[] {
	if (record.kind === "practice" || record.kind === "intake") throw new ChatInputError("Questions cannot be paused to ask the teacher in this kind of session.");
	const calls = questionCallsOf(record.messages);
	const target = calls.find((call) => call.toolCallId === input.toolCallId);
	if (!target || target.status !== "answerable") throw new ChatInputError(NOT_PENDING);
	if (calls.some((call) => call.status === "malformed")) throw new ChatInputError("Retry or discard the broken question first.");
	const results = calls.filter((call) => call.status === "answerable").map((call) => {
		const parsed = parseQuestionInput(call.tool, call.input);
		if (!parsed) throw new ChatInputError(NOT_PENDING);
		const kind = toolQuestionKind(call.tool);
		const answer = call === target
			? asideAnswer(kind, call.tool, parsed.question, "asked", {
				opened: input.opened, working: input.working, readingThinking: input.readingThinking,
				hints: hintSnapshots(record.questionAssists, call.toolCallId, call.messageId),
			})
			: asideAnswer(kind, call.tool, parsed.question, "batch");
		return newAnswerResult(call.toolCallId, call.tool, answer);
	});
	return [...results, newUserMessage(input.text, input.images)];
}

// ─── hints on the answer ────────────────────────────────────────────────────

/** Call ids can repeat across assistant messages; an entry that recorded its
 *  posing message belongs only to that message's call. */
export function sameMessage(entry: { messageId?: string }, messageId: string | undefined): boolean {
	return !entry.messageId || !messageId || entry.messageId === messageId;
}

/** The saved hints for one question call, chronological. */
export function hintSnapshots(entries: readonly QuestionAssistEntry[] | undefined, toolCallId: string, messageId?: string): QuestionHintSnapshot[] | undefined {
	const hints = (entries ?? [])
		.filter((entry) => entry.op === "hint" && entry.toolCallId === toolCallId && sameMessage(entry, messageId) && typeof entry.hint === "string" && entry.hint.trim())
		.sort((a, b) => a.at.localeCompare(b.at))
		.map((entry): QuestionHintSnapshot => ({
			text: entry.hint!,
			...(entry.request ? { request: entry.request } : {}),
			...(entry.focus ? { focus: entry.focus.text } : {}),
			at: entry.at,
		}));
	return hints.length > 0 ? hints : undefined;
}

/** Stamp the authoritative hints on a learner's answer or dismissal. What
 *  the client sent under `hints` (display only) and `aside` (an answer is
 *  never a pause) is never trusted: the saved entries decide. */
export function withHints(answer: QuestionAnswerData, entries: readonly QuestionAssistEntry[] | undefined, toolCallId: string, messageId?: string): QuestionAnswerData {
	const { hints: _clientHints, aside: _aside, ...rest } = answer;
	const hints = hintSnapshots(entries, toolCallId, messageId);
	return hints ? { ...rest, hints } : rest;
}

// ─── the helper's part in an answer (numeric answers, challenges) ──────────

/** One question call's saved entries (its posing message's), chronological. */
export function callAssistEntries(entries: readonly QuestionAssistEntry[] | undefined, toolCallId: string, messageId?: string): QuestionAssistEntry[] {
	return (entries ?? [])
		.filter((entry) => entry.toolCallId === toolCallId && sameMessage(entry, messageId))
		.sort((a, b) => a.at.localeCompare(b.at));
}

/** A challenge's earlier wrong attempts, oldest first. */
export function challengeAttempts(entries: readonly QuestionAssistEntry[] | undefined, toolCallId: string, messageId?: string): ChallengeAttempt[] {
	return callAssistEntries(entries, toolCallId, messageId)
		.filter((entry) => entry.op === "grade" && entry.attempt === true && entry.answer)
		.map((entry): ChallengeAttempt => ({
			answer: entry.answer!,
			...(entry.grade?.feedback ? { feedback: entry.grade.feedback } : {}),
			...(entry.hint?.trim() ? { hint: entry.hint } : {}),
			at: entry.at,
		}));
}

/** Every hint shown on the question: asked for, or given after a miss. On a
 *  challenge they share one budget (CHALLENGE_MAX_HINTS). */
export function hintsGiven(entries: readonly QuestionAssistEntry[] | undefined, toolCallId: string, messageId?: string): number {
	return callAssistEntries(entries, toolCallId, messageId).filter((entry) => typeof entry.hint === "string" && entry.hint.trim()).length;
}

/** The saved grade of a typed answer that ended the question, for exactly
 *  this text: a submission whose text changed after grading is ungraded. */
export function finalGradeEntry(entries: readonly QuestionAssistEntry[] | undefined, toolCallId: string, messageId: string | undefined, text: string | undefined): QuestionAssistEntry | undefined {
	const wanted = normalizeTypedAnswer(text);
	if (!wanted) return undefined;
	return callAssistEntries(entries, toolCallId, messageId)
		.filter((entry) => entry.op === "grade" && entry.attempt !== true && entry.grade && normalizeTypedAnswer(entry.answer?.text) === wanted)
		.at(-1);
}

/** What an ungraded typed answer says when the client claimed no failure. */
const NO_SAVED_GRADE = "No saved grade matches this answer.";

/**
 * The record's version of an answer or dismissal: the saved hints (withHints)
 * and the question helper's part, from the saved entries, never from the
 * client. A challenge carries its earlier attempts (a dismissal too); its
 * give-up is the learner's own claim. A typed answer carries a verdict only
 * from a saved grade of exactly its text, otherwise it is ungraded and the
 * teacher grades it; a multiple-choice verdict stays the client's.
 */
export function withAssist(
	answer: QuestionAnswerData,
	record: { messages: readonly LhMessage[]; questionAssists?: readonly QuestionAssistEntry[] },
	call: { toolCallId: string; messageId?: string; tool: string; input: unknown },
): QuestionAnswerData {
	const claimed = answer.assist;
	const { assist: _claimed, ...stamped } = withHints(answer, record.questionAssists, call.toolCallId, call.messageId);
	if (stamped.kind === "explain") delete stamped.correct;
	const mode = assistMode(call.tool, call.input, phaseAt3Lh(record.messages));
	if (mode === "none") return stamped;
	const assist: AnswerAssist = {};
	const attempts = mode === "ladder" ? challengeAttempts(record.questionAssists, call.toolCallId, call.messageId) : [];
	if (attempts.length > 0) assist.attempts = attempts;
	if (stamped.dismissed) return applyAssist(stamped, assist);
	if (mode === "ladder" && claimed?.gaveUp === true) return applyAssist(stamped, { ...assist, gaveUp: true });
	if (stamped.kind === "explain") {
		const saved = finalGradeEntry(record.questionAssists, call.toolCallId, call.messageId, stamped.text);
		const claimedError = claimed?.grade && "error" in claimed.grade && typeof claimed.grade.error === "string" ? claimed.grade.error.slice(0, 200) : undefined;
		assist.grade = saved?.grade
			? { correct: saved.grade.correct, feedback: saved.grade.feedback, ...(saved.model ? { model: saved.model } : {}) }
			: { error: claimedError || NO_SAVED_GRADE };
	}
	return applyAssist(stamped, assist);
}

// ─── identity of a re-posed question ────────────────────────────────────────

/** Two question calls with the same fingerprint are the same question to
 *  the learner: the same kind and role, text, details, options (label and
 *  value), correct answer and select mode. The node, the explanation and
 *  anything else the teacher can reword freely are ignored. Null when the
 *  call is not a readable builtin question. */
export function questionFingerprint(tool: string, input: unknown): string | null {
	const parsed = parseQuestionInput(tool, input);
	if (!parsed) return null;
	const kind = toolQuestionKind(tool);
	const raw = input as { type?: unknown } | null;
	const options = "options" in parsed && Array.isArray(parsed.options)
		? parsed.options.map((o) => [o.label.trim(), (o.value ?? o.label).trim()] as const).sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
		: undefined;
	let correct: string[] | string | undefined;
	if ("correctAnswer" in parsed) {
		correct = kind === "explain"
			? String(parsed.correctAnswer).trim()
			: coerceCorrectAnswer(parsed.correctAnswer, (options ?? []).map((o) => o[1])).sort();
	}
	return JSON.stringify({
		kind,
		type: kind === "ask" ? undefined : normalizeQuizType(raw?.type),
		question: parsed.question.trim(),
		details: parsed.details?.trim() || undefined,
		options,
		correct,
		multiSelect: "multiSelect" in parsed && parsed.multiSelect === true,
	});
}

/** What the box and the card held when he paused: option VALUES, because
 *  the display order of a re-posed question is shuffled by its call id. */
export interface AsideFormStash {
	values: string[];
	dontKnow: boolean;
	otherSelected: boolean;
	other: string;
	text: string;
	thinking: string;
	confidence?: number;
	/** Images pasted into the card's answer or thinking field. */
	answerImages?: readonly DraftImage[];
	thinkingImages?: readonly DraftImage[];
}

/** The stash as a form draft on the question as the NEW call shows it:
 *  values to that call's display indices. Values the question no longer has
 *  drop out. */
export function remapDraftByValue(stash: AsideFormStash, tool: string, input: unknown, toolCallId: string): QuestionFormDraft {
	const parsed = parseQuestionInput(tool, input);
	const multi = !!parsed && "multiSelect" in parsed && parsed.multiSelect === true;
	const shown = parsed && "options" in parsed
		? questionDisplayOptions(parsed.options, toolQuestionKind(tool), multi, toolCallId).options
		: [];
	const selected = new Set<number>();
	for (const value of stash.values) {
		const index = shown.findIndex((option) => option.value === value);
		if (index >= 0) selected.add(index);
	}
	const selection: DockSelection = { selected, otherSelected: stash.otherSelected, dontKnow: stash.dontKnow };
	let confidenceIndex = DEFAULT_CONFIDENCE_INDEX;
	if (stash.confidence !== undefined) {
		let best = Infinity;
		CONFIDENCE_STOPS.forEach((stop, i) => {
			const distance = Math.abs(stop - stash.confidence!);
			if (distance < best) { best = distance; confidenceIndex = i; }
		});
	}
	return {
		selection, thinking: stash.thinking, other: stash.other, text: stash.text, confidenceIndex,
		...(stash.answerImages?.length ? { answerImages: stash.answerImages } : {}),
		...(stash.thinkingImages?.length ? { thinkingImages: stash.thinkingImages } : {}),
	};
}

// ─── the hint ───────────────────────────────────────────────────────────────

export const HINT_WORKING_MAX = 8_000;
export const HINT_REQUEST_MAX = 2_000;
export const HINT_FOCUS_MAX = 1_000;

export interface HintRequest {
	working?: string;
	request?: string;
	focus?: { text: string; part: "question" | "context" | "option" };
}

/** A submitted answer for the grade op: option VALUES (multiple choice) or
 *  the typed text, as the dock captured it. */
export interface GradeAnswer {
	values?: string[];
	dontKnow?: true;
	text?: string;
	confidence?: number;
}

/** The grade op: check a submitted answer to a numeric question or a
 *  challenge. The server decides from the saved entries whether a wrong
 *  answer ends the question or is an attempt with a hint (challengeStep). */
export interface GradeRequest {
	op: "grade";
	requestId: string;
	toolCallId: string;
	answer: GradeAnswer;
	/** His reasoning with the answer (Your thinking). */
	thinking?: string;
}

/** A request to the question helper, off a POST body. */
export type QuestionAssistInput = ({ op: "hint"; requestId: string; toolCallId: string } & HintRequest) | GradeRequest;

export function parseQuestionAssistInput(body: unknown): QuestionAssistInput {
	if (typeof body !== "object" || body === null) throw new ChatInputError("The request body must be an object.");
	const b = body as Record<string, unknown>;
	if (b.op !== "hint" && b.op !== "grade") throw new ChatInputError(`Unknown question-assist op: ${String(b.op)}`);
	if (typeof b.requestId !== "string" || !b.requestId || b.requestId.length > 100) throw new ChatInputError("A requestId is required.");
	if (typeof b.toolCallId !== "string" || !b.toolCallId) throw new ChatInputError("A toolCallId is required.");
	const text = (value: unknown, label: string, max: number): string | undefined => {
		if (value === undefined) return undefined;
		if (typeof value !== "string") throw new ChatInputError(`${label} must be text.`);
		if (value.length > max) throw new ChatInputError(`${label} is too long.`);
		return value.trim() || undefined;
	};
	if (b.op === "grade") {
		const a = b.answer as Record<string, unknown> | null | undefined;
		if (typeof a !== "object" || a === null) throw new ChatInputError("The answer to check is required.");
		let values: string[] | undefined;
		if (a.values !== undefined) {
			if (!Array.isArray(a.values) || a.values.length > 26 || a.values.some((v) => typeof v !== "string" || v.length > HINT_FOCUS_MAX)) throw new ChatInputError("values must be option values.");
			values = a.values as string[];
		}
		if (a.dontKnow !== undefined && typeof a.dontKnow !== "boolean") throw new ChatInputError("dontKnow must be true or false.");
		if (a.confidence !== undefined && (typeof a.confidence !== "number" || !Number.isFinite(a.confidence))) throw new ChatInputError("confidence must be a number.");
		const answerText = text(a.text, "text", HINT_WORKING_MAX);
		const thinking = text(b.thinking, "thinking", HINT_WORKING_MAX);
		const answer: GradeAnswer = {
			...(values?.length ? { values } : {}),
			...(a.dontKnow === true ? { dontKnow: true as const } : {}),
			...(answerText ? { text: answerText } : {}),
			...(a.confidence !== undefined ? { confidence: Math.max(0, Math.min(100, Math.round(a.confidence as number))) } : {}),
		};
		if (!answer.values && !answer.dontKnow && !answer.text) throw new ChatInputError("The answer to check is empty.");
		return { op: "grade", requestId: b.requestId, toolCallId: b.toolCallId, answer, ...(thinking ? { thinking } : {}) };
	}
	const working = text(b.working, "working", HINT_WORKING_MAX);
	const request = text(b.request, "request", HINT_REQUEST_MAX);
	let focus: HintRequest["focus"];
	if (b.focus !== undefined) {
		const f = b.focus as { text?: unknown; part?: unknown } | null;
		if (typeof f !== "object" || f === null || (f.part !== "question" && f.part !== "context" && f.part !== "option")) throw new ChatInputError("focus needs text and a part.");
		const focusText = text(f.text, "focus", HINT_FOCUS_MAX);
		if (focusText) focus = { text: focusText, part: f.part };
	}
	return { op: "hint", requestId: b.requestId, toolCallId: b.toolCallId, ...(working ? { working } : {}), ...(request ? { request } : {}), ...(focus ? { focus } : {}) };
}

export type HintTarget =
	| { ok: true; call: QuestionCall; tool: "quiz" | "explain"; input: Record<string, unknown> }
	| { ok: false; code: "question-not-pending" | "hint-unavailable"; error: string };

/** Is a hint allowed on this call now? Only an open question the dock is
 *  showing, in a teaching session's teach phase, and never on ask_user_question
 *  or a prediction; a challenge has none left once CHALLENGE_MAX_HINTS were
 *  shown. Pure over the saved record. */
export function hintTarget(record: { messages: LhMessage[]; kind?: string; questionAssists?: readonly QuestionAssistEntry[] }, toolCallId: string): HintTarget {
	const call = questionCallsOf(record.messages).find((entry) => entry.toolCallId === toolCallId);
	if (!call || call.status !== "answerable") return { ok: false, code: "question-not-pending", error: NOT_PENDING };
	if (record.kind === "practice" || record.kind === "intake") return { ok: false, code: "hint-unavailable", error: "Hints are not offered in this kind of session." };
	if (call.tool !== "quiz" && call.tool !== "explain") return { ok: false, code: "hint-unavailable", error: "Hints are offered on check questions in the teaching phase only." };
	if (phaseAt3Lh(record.messages) !== "teach") return { ok: false, code: "hint-unavailable", error: "Hints are offered in the teaching phase only." };
	const type = normalizeQuizType((call.input as { type?: unknown } | null)?.type);
	if (type === "predict") return { ok: false, code: "hint-unavailable", error: "A prediction is a guess before the teaching. Ask the teacher instead." };
	if (type === "challenge" && hintsGiven(record.questionAssists, toolCallId, call.messageId) >= CHALLENGE_MAX_HINTS) return { ok: false, code: "hint-unavailable", error: NO_HINTS_LEFT };
	return { ok: true, call, tool: call.tool, input: (call.input ?? {}) as Record<string, unknown> };
}

/** The refusal of a hint on a challenge whose hints are used up. */
export const NO_HINTS_LEFT = "No hints are left on this challenge.";

export type GradeTarget =
	| { ok: true; call: QuestionCall; tool: "quiz" | "explain"; input: Record<string, unknown>; mode: Exclude<AssistMode, "none"> }
	| { ok: false; code: "question-not-pending" | "grade-unavailable"; error: string };

/** Is the helper the one to check this answer? Only an open numeric
 *  question or challenge (assistMode) in a teaching session. Pure. */
export function gradeTarget(record: { messages: LhMessage[]; kind?: string }, toolCallId: string): GradeTarget {
	const call = questionCallsOf(record.messages).find((entry) => entry.toolCallId === toolCallId);
	if (!call || call.status !== "answerable") return { ok: false, code: "question-not-pending", error: NOT_PENDING };
	if (record.kind === "practice" || record.kind === "intake") return { ok: false, code: "grade-unavailable", error: "Answers are not checked by the helper in this kind of session." };
	const mode = assistMode(call.tool, call.input, phaseAt3Lh(record.messages));
	if (mode === "none" || (call.tool !== "quiz" && call.tool !== "explain")) return { ok: false, code: "grade-unavailable", error: "The teacher grades this question." };
	return { ok: true, call, tool: call.tool, input: (call.input ?? {}) as Record<string, unknown>, mode };
}

/** The submitted answer as the record keeps it: option values resolved to
 *  the labels and display positions he saw. Null when it answers nothing
 *  (an unknown option, a typed answer on a choice question or the reverse). */
export function gradeAnswerOf(target: Extract<GradeTarget, { ok: true }>, answer: GradeAnswer, thinking?: string): QuestionAssistAnswer | null {
	const parsed = parseQuestionInput(target.tool, target.input);
	if (!parsed) return null;
	const reasoning = thinking?.trim() ? { thinking: thinking.trim() } : {};
	if (target.tool === "explain") return answer.text && !answer.values && !answer.dontKnow ? { text: answer.text, ...reasoning } : null;
	if (answer.text || !("options" in parsed)) return null;
	if (answer.dontKnow) return answer.values?.length ? null : { dontKnow: true, ...reasoning };
	const multi = "multiSelect" in parsed && parsed.multiSelect === true;
	const { options } = questionDisplayOptions(parsed.options, "quiz", multi, target.call.toolCallId);
	const picked: { index: number; label: string; value: string }[] = [];
	for (const value of new Set(answer.values ?? [])) {
		const index = options.findIndex((o) => o.value === value);
		if (index < 0) return null;
		picked.push({ index: index + 1, label: options[index]!.label, value });
	}
	if (picked.length === 0 || (!multi && picked.length > 1)) return null;
	picked.sort((a, b) => a.index - b.index);
	return { answers: picked, ...(answer.confidence !== undefined ? { confidence: answer.confidence } : {}), ...reasoning };
}

/** The tail of the posing message's prose the helper may read. */
const TEACHING_EXCERPT_CHARS = 4_000;

/** The parts of the helper's prompt both calls share: the question as he
 *  sees it, what is hidden from him, and the teaching right before. */
function questionSection(record: { messages: readonly LhMessage[] }, target: { call: QuestionCall; tool: "quiz" | "explain"; input: Record<string, unknown> }) {
	const parsed = parseQuestionInput(target.tool, target.input);
	if (!parsed) throw new ChatInputError(NOT_PENDING);
	const out: string[] = [];
	const free = target.tool === "explain";
	const numeric = free && (target.input as { format?: unknown }).format === "numeric";
	const multi = "multiSelect" in parsed && parsed.multiSelect === true;
	out.push(`Question (${numeric ? "numeric answer" : free ? "free answer" : multi ? "multiple choice, select all that apply" : "multiple choice, select one"}):\n${parsed.question}`);
	if (parsed.details?.trim()) out.push(parsed.details.trim());
	let letterOf = (index: number) => String(index);
	if (!free && "options" in parsed && "correctAnswer" in parsed) {
		const { options, optionOrder } = questionDisplayOptions(parsed.options, "quiz", multi, target.call.toolCallId);
		letterOf = (index: number) => displayedOptionLetter(optionOrder, index) ?? String(index);
		out.push(`Options as he sees them:\n${options.map((o, i) => `${letterOf(i + 1)}. ${o.label}`).join("\n")}`);
		const correct = coerceCorrectAnswer(parsed.correctAnswer, options.map((o) => o.value));
		const named = correct.map((value) => {
			const index = options.findIndex((o) => o.value === value);
			return index >= 0 ? `${letterOf(index + 1)}. ${options[index]!.label}` : value;
		});
		out.push(`Correct answer (hidden from him):\n${named.join("\n")}`);
		if ("explanation" in parsed && parsed.explanation?.trim()) out.push(`Explanation (hidden from him):\n${parsed.explanation.trim()}`);
	} else if ("correctAnswer" in parsed) {
		out.push(`Committed answer (hidden from him):\n${String(parsed.correctAnswer).trim()}`);
		const finalAnswer = (target.input as { finalAnswer?: unknown }).finalAnswer;
		if (numeric && typeof finalAnswer === "string" && finalAnswer.trim()) out.push(`Committed final value (hidden from him):\n${finalAnswer.trim()}`);
	}
	const posing = record.messages.find((m) => m.id === target.call.messageId && m.role === "assistant");
	const failedOutputs = failedOutputCallIds(record.messages);
	const teaching = posing ? userFacingTextOf((posing as { content: unknown }).content, failedOutputs, recapTextBlocks(record.messages, failedOutputs).get(posing.id)).join("\n\n").trim() : "";
	if (teaching) out.push(`Teaching right before the question (excerpt):\n${teaching.slice(-TEACHING_EXCERPT_CHARS)}`);
	/** One answer of his, in one line. */
	const describe = (answer: QuestionAssistAnswer): string => {
		if (answer.dontKnow) return "\"I don't know\"";
		if (answer.answers?.length) return answer.answers.map((a) => `${letterOf(a.index)}. ${a.label}`).join("; ");
		return `"${answer.text ?? ""}"`;
	};
	return { out, describe };
}

/** His earlier attempts and the hints he asked for, oldest first. */
function earlierSection(earlier: readonly QuestionAssistEntry[], describe: (answer: QuestionAssistAnswer) => string): string[] {
	const out: string[] = [];
	const attempts = earlier.filter((e) => e.op === "grade" && e.attempt === true && e.answer);
	if (attempts.length > 0) {
		out.push(`His earlier attempts (all wrong):\n${attempts.map((e, i) => [
			`${i + 1}. ${describe(e.answer!)}`,
			e.grade?.feedback ? `   Grader: ${e.grade.feedback}` : "",
			e.hint ? `   Hint shown after it: ${e.hint}` : "",
		].filter(Boolean).join("\n")).join("\n")}`);
	}
	const hints = earlier.filter((e) => e.op === "hint" && e.hint);
	if (hints.length > 0) out.push(`Earlier hints:\n${hints.map((e, i) => `${i + 1}. ${e.hint}${e.request ? ` (he had asked: ${e.request})` : ""}`).join("\n")}`);
	return out;
}

/** The hint model's user prompt. It sees the question, the committed answer
 *  and explanation (hidden from the learner), the teaching right before,
 *  his unsubmitted working, what he highlighted and asked, the hints he
 *  already had and, on a challenge, his earlier attempts and the wrong
 *  answer just submitted. Never his confidence or personal memory. */
export function buildHintPrompt(
	record: { messages: readonly LhMessage[] },
	target: { call: QuestionCall; tool: "quiz" | "explain"; input: Record<string, unknown> },
	req: HintRequest & { attempt?: QuestionAssistAnswer },
	earlier: readonly QuestionAssistEntry[],
): string {
	const { out, describe } = questionSection(record, target);
	out.push(`His working so far (not submitted):\n${req.working?.trim() || "(nothing yet)"}`);
	if (req.focus) out.push(`He highlighted (in the ${req.focus.part}):\n${req.focus.text}`);
	if (req.request) out.push(`He asked:\n${req.request}`);
	out.push(...earlierSection(earlier, describe));
	if (req.attempt) out.push(`His answer just now, which is wrong (he tries again after your hint):\n${describe(req.attempt)}`);
	return out.join("\n\n");
}

/** The grade model's user prompt: the hint prompt's view of the question,
 *  his answer and reasoning, and the request (whether the answer stays
 *  hidden, whether a hint is wanted). */
export function buildGradePrompt(
	record: { messages: readonly LhMessage[] },
	target: { call: QuestionCall; tool: "quiz" | "explain"; input: Record<string, unknown> },
	answer: QuestionAssistAnswer,
	earlier: readonly QuestionAssistEntry[],
	step: Pick<ChallengeStep, "hidden" | "hintIfWrong">,
): string {
	const { out, describe } = questionSection(record, target);
	out.push(...earlierSection(earlier, describe));
	out.push(`His reasoning:\n${answer.thinking?.trim() || "(none given)"}`);
	out.push(`His answer to grade:\n${answer.text ?? ""}`);
	out.push([
		"Request:",
		step.hidden ? "- The answer stays hidden: if he is wrong he tries again." : "- The answer is shown to him with your verdict.",
		step.hintIfWrong ? "- A hint is requested." : "- No hint is requested.",
	].join("\n"));
	return out.join("\n\n");
}

/** Explicit option references, in either letter case. A lone lowercase "a" or
 *  an uppercase "I" after a bare "answer" (or "A" after "answer:") is ordinary prose, so those
 *  only count in the forms below that cannot be prose. */
const ANY_LETTER = String.raw`(?:\(\s*[A-Za-z]\s*\)|[A-Z](?![A-Za-z'’])|[a-z](?=\s*(?:[.,;:!?]|$)))`;
const PLAIN_LETTER = String.raw`(?:\(\s*[A-Za-z]\s*\)|[B-HJ-Z](?![A-Za-z'’])|[a-z](?=\s*(?:[.,;:!?]|$)))`;
const OPTION_LETTER = String.raw`(?:${ANY_LETTER}|[b-hj-z](?![A-Za-z'’]))`;
const HINT_REFERENCE_PATTERNS = [
	new RegExp(String.raw`\b(?:[Oo]ption|[Cc]hoice)\s*:?\s*` + OPTION_LETTER),
	new RegExp(String.raw`\b[Aa]nswer\s*:\s*` + PLAIN_LETTER),
	new RegExp(String.raw`\b[Aa]nswer\s+(?:is|would be|should be)\s*:?\s*` + OPTION_LETTER),
	new RegExp(String.raw`\b[Aa]nswer\s+(?:\(\s*[A-Za-z]\s*\)|[A-HJ-Z](?![A-Za-z'’]))`),
	/选项\s*[（(]?[A-Za-z][）)]?/,
	/答案\s*(?:是|为|应该是|应是)/,
];

/** The deterministic backstop under the hint prompt (plan: only explicit
 *  references and the full committed answer; a bare "(C)" or a short label
 *  is legitimate prose, especially in CJK and math content). A problem
 *  string is sent back to the model so it can rewrite; null accepts. */
export function hintLeakProblem(hint: string, target: { tool: "quiz" | "explain"; input: Record<string, unknown> }): string | null {
	const text = hint.trim();
	if (!text) return "The hint is empty.";
	const reference = HINT_REFERENCE_PATTERNS.find((pattern) => pattern.test(text));
	if (reference) return "The hint names an option letter or states the answer. Rewrite it without referring to options by letter and without saying what the answer is.";
	return committedAnswerLeak(text, target) ? "The hint repeats the committed answer. Point to where to look instead of stating it." : null;
}

/** The leak check on the grader's sentence while the answer stays hidden:
 *  only the committed answer itself (a sentence about HIS answer may well
 *  say "your answer is…"). */
export function feedbackLeakProblem(feedback: string, target: { tool: "quiz" | "explain"; input: Record<string, unknown> }): string | null {
	return committedAnswerLeak(feedback, target) ? "The feedback states the committed answer, which stays hidden. Say what is off without giving the correct value or claim." : null;
}

const leakForm = (text: string) => text.replace(/\$/g, "").replace(/\s+/g, " ").trim().toLowerCase();
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Does the text state an explain question's committed answer: the whole
 *  worked commitment, or a numeric question's final value as a standalone
 *  token (a value short or wordless enough to occur by chance is not
 *  checked: "3", "increases"). */
function committedAnswerLeak(text: string, target: { tool: "quiz" | "explain"; input: Record<string, unknown> }): boolean {
	if (target.tool !== "explain") return false;
	const said = leakForm(text);
	const committed = leakForm(String(target.input.correctAnswer ?? ""));
	if (committed && said.includes(committed)) return true;
	if (target.input.format !== "numeric") return false;
	const final = leakForm(String(target.input.finalAnswer ?? ""));
	if (final.length < 3 || !/\d/.test(final)) return false;
	return new RegExp(String.raw`(?<![\w.])${escapeRegExp(final)}(?![\w])`).test(said);
}
