"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
	assistDockNext, CHALLENGE_MAX_HINTS, challengeAttempts, finalGradeEntry,
	type AnswerAssist, type AnswerRequest, type AssistDockEvent, type AssistDockState, type AssistMode,
	type ChallengeAttempt, type GradeAnswer, type GradeOutcome, type QuestionAssistEntry,
} from "@/src/core";

/** What the dock needs from the question helper to check answers (built by
 *  ChatView from useQuestionAssist). */
export interface DockAnswerAssist {
	/** This question's saved helper calls (attempts, grades, hints), oldest first. */
	entries: readonly QuestionAssistEntry[];
	/** The helper can see the question: its posing turn has been saved. */
	ready: boolean;
	/** The helper is busy with this question (a hint is being made). */
	busy: boolean;
	/** Check a submitted answer. Never throws. */
	check(req: { answer: GradeAnswer; thinking?: string }): Promise<AnswerCheck>;
}

export type AnswerCheck = { ok: true; outcome: GradeOutcome } | { ok: false; error: string };

/** A challenge's wrong answer whose hint failed (nothing was counted). */
export const CHALLENGE_HINT_UNAVAILABLE = "Hint unavailable — try again or show the answer.";
/** A challenge answer that could not be checked (nothing was counted). */
export const CHECK_UNAVAILABLE = "Couldn't check your answer — try again or show the answer.";

/** How the checked answer leaves the dock. */
export interface AnswerAssistHandlers {
	/** The question is still the one that was checked, and the dock is mounted. */
	current(): boolean;
	/** Submit the answer with the helper's part. */
	submit(assist: AnswerAssist): void;
	/** A wrong attempt was recorded: clear the selection for the next try. */
	attempted(): void;
}

/** The submitted answer as the grade op takes it. */
export function gradeAnswerOf(request: AnswerRequest): GradeAnswer {
	return {
		...(request.values?.length ? { values: [...request.values] } : {}),
		...(request.dontKnow ? { dontKnow: true as const } : {}),
		...(request.text?.trim() ? { text: request.text } : {}),
		...(request.confidence !== undefined && !request.dontKnow ? { confidence: request.confidence } : {}),
	};
}

/**
 * The dock's half of a numeric question or a challenge: the check before
 * the answer is submitted, its state (checking, or failed with Retry), and
 * the saved attempts the card lists. The attempts are the server's record,
 * so they survive a reload; what is local is only the check in flight and
 * a failure waiting for Retry or Show answer.
 */
export function useAnswerAssist(opts: {
	mode: AssistMode;
	assist: DockAnswerAssist | undefined;
	toolCallId: string;
	/** The answer is typed text (explain), not a selection. */
	typed: boolean;
}) {
	const { assist, toolCallId, typed } = opts;
	const mode: AssistMode = assist ? opts.mode : "none";
	const [state, setState] = useState<AssistDockState>({ status: "idle" });
	const stateRef = useRef(state);
	const last = useRef<{ request: AnswerRequest; handlers: AnswerAssistHandlers } | null>(null);
	const assistRef = useRef(assist);
	assistRef.current = assist;

	const dispatch = useCallback((event: AssistDockEvent) => {
		const next = assistDockNext(mode, stateRef.current, event);
		stateRef.current = next.state;
		setState(next.state);
		return next.effect;
	}, [mode]);

	const entries = assist?.entries;
	const attempts: ChallengeAttempt[] = useMemo(() => mode === "ladder" ? challengeAttempts(entries, toolCallId) : [], [mode, entries, toolCallId]);
	const hintsUsed = useMemo(() => (entries ?? []).filter((entry) => typeof entry.hint === "string" && entry.hint.trim()).length, [entries]);

	const check = useCallback(async (request: AnswerRequest, handlers: AnswerAssistHandlers): Promise<void> => {
		const helper = assistRef.current;
		if (!helper || mode === "none" || stateRef.current.status === "checking") return;
		// A typed answer already graded as final (its submission was refused
		// and is being sent again): submit with that grade, no second check.
		if (typed) {
			const saved = finalGradeEntry(helper.entries, toolCallId, undefined, request.text);
			if (saved?.grade) {
				handlers.submit({ grade: { correct: saved.grade.correct, feedback: saved.grade.feedback, ...(saved.model ? { model: saved.model } : {}) } });
				return;
			}
		}
		last.current = { request, handlers };
		dispatch({ type: "check" });
		const result = await helper.check({ answer: gradeAnswerOf(request), ...(request.thinking?.trim() ? { thinking: request.thinking } : {}) });
		if (!handlers.current()) {
			// The dock moved on (another question, or unmounted): never leave it
			// held in "checking".
			stateRef.current = { status: "idle" };
			setState(stateRef.current);
			return;
		}
		const effect = dispatch(result.ok ? { type: "checked", outcome: result.outcome, typed } : { type: "error", message: result.error });
		if (!effect) return;
		if ("submit" in effect) handlers.submit(effect.submit);
		else handlers.attempted();
	}, [dispatch, mode, toolCallId, typed]);

	const retry = useCallback(() => {
		const previous = last.current;
		if (previous && stateRef.current.status === "failed") void check(previous.request, previous.handlers);
	}, [check]);

	const giveUp = useCallback((submit: (assist: AnswerAssist) => void) => {
		const effect = dispatch({ type: "give-up" });
		if (effect && "submit" in effect) submit(effect.submit);
	}, [dispatch]);

	return {
		mode,
		state,
		attempts,
		hintsUsed,
		/** On a challenge: hints still available (automatic and asked for). */
		hintsLeft: mode === "ladder" ? Math.max(0, CHALLENGE_MAX_HINTS - hintsUsed) : null,
		/** The text of the last wrong typed attempt: the same text cannot go again. */
		lastAttemptText: typed ? attempts.at(-1)?.answer.text : undefined,
		check,
		retry,
		giveUp,
	};
}
