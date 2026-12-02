/** Pure helpers for the graded-question aids: how a teach question is
 *  treated by the dock (plain, graded by the question helper, or a
 *  challenge with its hint ladder), the ladder's rules, how the helper's
 *  part folds into an answer, and the dock's small state machine. */
import type { AnswerAssist, QuestionAssistEntry } from "./contracts/chat.ts";
import { normalizeQuizType, type QuestionAnswerData } from "./question-core.ts";

/** A challenge gives at most this many hints (automatic ones after a miss
 *  and the ones he asks for with Hint, together). */
export const CHALLENGE_MAX_HINTS = 2;
/** A challenge ends at this wrong answer, hints or not: the third. */
export const CHALLENGE_MAX_ATTEMPTS = CHALLENGE_MAX_HINTS + 1;

/** How the dock treats a question's answer.
 *  - `ladder`: a teach quiz/explain whose role is `challenge`.
 *  - `grade`: a teach explain with `format: "numeric"` (graded by the helper).
 *  - `none`: everything else, including every probe-phase and ask question. */
export type AssistMode = "none" | "grade" | "ladder";

export function assistMode(tool: string, input: unknown, phase: string): AssistMode {
	if ((tool !== "quiz" && tool !== "explain") || phase !== "teach") return "none";
	const raw = input as { type?: unknown; format?: unknown } | null | undefined;
	if (normalizeQuizType(raw?.type) === "challenge") return "ladder";
	if (tool === "explain" && raw?.format === "numeric") return "grade";
	return "none";
}

/** What a wrong answer leads to, known before the check from what is saved.
 *  A numeric question ends at its one graded answer. A challenge goes on
 *  until the third wrong answer; until then a wrong answer is not revealed
 *  (the grader's sentence stays spoiler-free) and gets a hint while any
 *  are left. */
export interface ChallengeStep {
	/** A wrong answer ends the question (it is submitted and revealed). */
	finalIfWrong: boolean;
	/** A wrong answer gets a hint. */
	hintIfWrong: boolean;
	/** The grader must not state or imply the correct value or claim. */
	hidden: boolean;
}

export function challengeStep(mode: AssistMode, priorAttempts: number, hintsUsed: number): ChallengeStep {
	if (mode !== "ladder") return { finalIfWrong: true, hintIfWrong: false, hidden: false };
	const finalIfWrong = priorAttempts + 1 >= CHALLENGE_MAX_ATTEMPTS;
	return { finalIfWrong, hintIfWrong: !finalIfWrong && hintsUsed < CHALLENGE_MAX_HINTS, hidden: !finalIfWrong };
}

/** A typed answer's identity for grading: the graded text and the submitted
 *  text are the same answer when they agree up to surrounding and repeated
 *  whitespace. */
export function normalizeTypedAnswer(text: string | undefined): string {
	return (text ?? "").replace(/\s+/g, " ").trim();
}

/** Fold the helper's part into an answer: the server's record and the
 *  client's optimistic copy use the same rule. A give-up is an answer with
 *  nothing chosen, graded wrong. A grade sets the verdict of a typed answer;
 *  an ungraded one carries none. */
export function applyAssist(answer: QuestionAnswerData, assist: AnswerAssist | undefined): QuestionAnswerData {
	const { assist: _claimed, ...rest } = answer;
	if (!assist || (!assist.attempts?.length && !assist.gaveUp && !assist.grade)) return rest;
	const out: QuestionAnswerData = { ...rest, assist };
	if (assist.gaveUp) {
		out.correct = false;
		out.answers = [];
		out.dontKnow = false;
		delete out.text;
		delete out.other;
		delete out.confidence;
	} else if (assist.grade) {
		if ("error" in assist.grade) delete out.correct;
		else out.correct = assist.grade.correct;
	}
	return out;
}

// ─── the dock's helper state (one question) ─────────────────────────────────

/** What the grade op answered about one submitted answer. */
export interface GradeOutcome {
	correct: boolean;
	/** The grader's sentence on a typed answer. */
	feedback?: string;
	/** The question ends here: submit the answer now. */
	final: boolean;
	/** The model that graded a typed answer. */
	model?: string;
	/** The saved call: a recorded attempt, or the final grade of a typed answer. */
	entry?: QuestionAssistEntry;
	/** A hint was due after a wrong answer and could not be produced. Nothing
	 *  was saved: the attempt does not count. */
	hintError?: string;
}

export type AssistDockState =
	| { status: "idle" }
	| { status: "checking" }
	/** The check could not run (`grade`), or a wrong answer's hint could not
	 *  be made (`hint`, with the grader's sentence). Retry or Show answer. */
	| { status: "failed"; reason: "grade" | "hint"; message: string; feedback?: string };

export type AssistDockEvent =
	| { type: "check" }
	/** `typed`: the answer was text (its grade rides the submission). */
	| { type: "checked"; outcome: GradeOutcome; typed: boolean }
	| { type: "error"; message: string }
	| { type: "give-up" };

export type AssistDockEffect =
	/** Submit the answer with the helper's part. */
	| { submit: AnswerAssist }
	/** A wrong attempt was recorded: the selection clears for the next try. */
	| { attempted: true };

/** The dock's transitions around the helper. A numeric question whose
 *  grading fails is submitted anyway, ungraded; a challenge whose check or
 *  hint fails waits for Retry or Show answer, the attempt uncounted. */
export function assistDockNext(mode: AssistMode, state: AssistDockState, event: AssistDockEvent): { state: AssistDockState; effect?: AssistDockEffect } {
	switch (event.type) {
		case "check":
			return { state: { status: "checking" } };
		case "give-up":
			return { state: { status: "idle" }, effect: { submit: { gaveUp: true } } };
		case "error":
			if (mode === "grade") return { state: { status: "idle" }, effect: { submit: { grade: { error: event.message } } } };
			return { state: { status: "failed", reason: "grade", message: event.message } };
		case "checked": {
			const { outcome } = event;
			if (outcome.final) {
				const grade = event.typed ? { correct: outcome.correct, feedback: outcome.feedback ?? "", ...(outcome.model ? { model: outcome.model } : {}) } : undefined;
				return { state: { status: "idle" }, effect: { submit: grade ? { grade } : {} } };
			}
			if (outcome.entry) return { state: { status: "idle" }, effect: { attempted: true } };
			return { state: { status: "failed", reason: "hint", message: outcome.hintError ?? "", ...(outcome.feedback ? { feedback: outcome.feedback } : {}) } };
		}
	}
	return { state };
}

/** After a wrong typed attempt the same text cannot be sent again (an
 *  accidental Enter would spend a hint on it): only a changed answer. */
export function unchangedSinceAttempt(text: string, lastAttempt: string | undefined): boolean {
	return lastAttempt !== undefined && normalizeTypedAnswer(text) === normalizeTypedAnswer(lastAttempt);
}
