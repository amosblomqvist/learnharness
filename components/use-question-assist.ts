"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CHALLENGE_MAX_HINTS, callAssistEntries, HINT_REQUEST_MAX, HINT_WORKING_MAX, normalizeQuizType, type GradeAnswer, type Phase3, type QuestionAssistEntry } from "@/src/core";
import { useNotifyHub } from "./server-events";
import type { QuestionGradeRequest, QuestionGradeResult, QuestionHintRequest, QuestionHintResult } from "./session-core";
import { CHECK_UNAVAILABLE, type AnswerCheck } from "./use-answer-assist";

/** The copy for a hint that could not be produced (leak guard, model failure). */
export const HINT_UNAVAILABLE = "Hint unavailable — try again";
/** The box text is too long to go with a hint as its request. */
export const ANSWER_TOO_LONG = `Answers can contain up to ${HINT_WORKING_MAX.toLocaleString("en-US")} characters.`;
export const HINT_REQUEST_TOO_LONG = `Hint requests can contain up to ${HINT_REQUEST_MAX.toLocaleString("en-US")} characters.`;

/** The slice of the session the hook talks to (SessionModel's methods). */
export interface QuestionAssistApi {
	fetchQuestionAssists(toolCallId?: string): Promise<QuestionAssistEntry[] | null>;
	setQuestionAssists(entries: readonly QuestionAssistEntry[]): void;
	requestQuestionHint(req: QuestionHintRequest): Promise<QuestionHintResult>;
	/** Absent: answers are never checked by the helper (the dock submits them as they stand). */
	requestQuestionGrade?(req: QuestionGradeRequest): Promise<QuestionGradeResult>;
}

/** Hints exist where the server offers them (`hintTarget`): check
 *  questions (quiz or explain) in the teaching phase. Never ask_user_question
 *  (nothing to hint at), a probe, or a prediction (a deliberate guess before
 *  the teaching). */
export function hintableQuestion(tool: string, input: unknown, phase: Phase3): boolean {
	if (phase !== "teach" || (tool !== "quiz" && tool !== "explain")) return false;
	const type = input && typeof input === "object" ? normalizeQuizType((input as { type?: unknown }).type) : undefined;
	return type !== "predict";
}

/** The question the hook follows: the saved-or-live pending builtin call.
 *  `challenge`: its hints share the challenge's budget. */
export interface AssistTarget { toolCallId: string; messageId: string; challenge?: boolean }

/** What one hint request carries. The box text rides as `request`; a
 *  highlight rides as `focus`. */
export interface HintArgs {
	request?: string;
	focus?: { text: string; part: "question" | "context" | "option" };
	working?: string;
}

export interface QuestionAssistView {
	/** This call's saved hints, oldest first. */
	hints: readonly QuestionAssistEntry[];
	/** A hint is being produced right now. */
	pendingHint: boolean;
	/** What the last request showed, until the next one starts. */
	hintError: string | null;
	/** Ask for a hint. Resolves true when one was added. Never throws. */
	requestHint(args: HintArgs): Promise<boolean>;
	/** Every saved call on this question (hints, attempts, grades), oldest first. */
	entries: readonly QuestionAssistEntry[];
	/** On a challenge: the hints still to be had (null: no budget). */
	hintsLeft: number | null;
	/** An answer is being checked right now. */
	pendingGrade: boolean;
	/** Check a submitted answer (numeric question, challenge). Never throws. */
	requestGrade(args: { answer: GradeAnswer; thinking?: string }): Promise<AnswerCheck>;
}

function requestId(prefix = "qh"): string {
	return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** The error a failed check shows: a refused model setup or question names
 *  itself; anything else (the model, a busy helper, the network) is a retry. */
export function gradeErrorText(result: Extract<QuestionGradeResult, { ok: false }>): string {
	return result.status === 503 || result.status === 400 ? result.error : CHECK_UNAVAILABLE;
}

/** The error line a failed hint request shows. A refused model setup or a
 *  refused question names itself; everything else (leak guard, model
 *  failure, a helper already busy, the network) is the same retry. */
export function hintErrorText(result: Extract<QuestionHintResult, { ok: false }>): string {
	return result.status === 503 || result.status === 400 ? result.error : HINT_UNAVAILABLE;
}

/**
 * The hints on the open question: read from the session record (on mount, when
 * the question changes, and whenever the server says they changed) and asked
 * for through the question-assist route. A hint outlives the view that asked
 * for it — the server keeps it — so a result for a question that has since
 * left is dropped here and read back from the server instead. The same holds
 * for the checks of submitted answers (numeric questions, challenges): their
 * saved attempts and grades are this question's `entries`.
 */
export function useQuestionAssist(chatId: string, api: QuestionAssistApi, target: AssistTarget | null): QuestionAssistView {
	const [entries, setEntries] = useState<readonly QuestionAssistEntry[]>([]);
	const [pendingHint, setPendingHint] = useState(false);
	const [pendingGrade, setPendingGrade] = useState(false);
	const [hintError, setHintError] = useState<string | null>(null);
	const apiRef = useRef(api);
	apiRef.current = api;
	const hub = useNotifyHub();
	const key = target ? `${target.messageId}\u0000${target.toolCallId}` : null;
	const targetRef = useRef({ key, target });
	targetRef.current = { key, target };
	const mounted = useRef(true);
	useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

	const refresh = useCallback(async () => {
		const read = await apiRef.current.fetchQuestionAssists();
		if (!read || !mounted.current) return;
		setEntries(read);
		apiRef.current.setQuestionAssists(read);
	}, []);

	// The question changed: read what the server holds for it. A new question
	// starts without the last one's in-flight state or error.
	useEffect(() => {
		setPendingHint(false);
		setPendingGrade(false);
		setHintError(null);
		if (key) void refresh();
	}, [key, refresh]);
	useEffect(() => {
		if (!hub) return;
		const off = hub.subscribe("question-assist-changed", (event) => { if (event.chatId === chatId && targetRef.current.key) void refresh(); });
		return () => { off(); };
	}, [hub, chatId, refresh]);

	const requestHint = useCallback(async (args: HintArgs): Promise<boolean> => {
		const { key: asked, target: question } = targetRef.current;
		if (!asked || !question) return false;
		// His words are the request: too many is his to shorten (the server
		// would refuse them). His working is context: its latest part goes.
		if (args.request && args.request.length > HINT_REQUEST_MAX) { setHintError(HINT_REQUEST_TOO_LONG); return false; }
		const working = args.working?.slice(-HINT_WORKING_MAX);
		setHintError(null);
		setPendingHint(true);
		const result = await apiRef.current.requestQuestionHint({
			requestId: requestId(),
			toolCallId: question.toolCallId,
			...(working ? { working } : {}),
			...(args.request ? { request: args.request } : {}),
			...(args.focus ? { focus: args.focus } : {}),
		});
		// The question left (answered, paused, replaced) while the hint was
		// being made: the server decided what to keep; read it back.
		if (!mounted.current || targetRef.current.key !== asked) { if (mounted.current) void refresh(); return false; }
		setPendingHint(false);
		if (result.ok) {
			setEntries((previous) => {
				const next = previous.some((entry) => entry.id === result.entry.id) ? previous : [...previous, result.entry];
				apiRef.current.setQuestionAssists(next);
				return next;
			});
			return true;
		}
		if (result.status === 409 && result.code === "question-not-pending") { void refresh(); return false; }
		setHintError(hintErrorText(result));
		return false;
	}, [refresh]);

	const requestGrade = useCallback(async (args: { answer: GradeAnswer; thinking?: string }): Promise<AnswerCheck> => {
		const { key: asked, target: question } = targetRef.current;
		const api = apiRef.current;
		if (!asked || !question || !api.requestQuestionGrade) return { ok: false, error: CHECK_UNAVAILABLE };
		// The answer itself is never clipped (the server would refuse it): name the limit.
		if ((args.answer.text?.length ?? 0) > HINT_WORKING_MAX) return { ok: false, error: ANSWER_TOO_LONG };
		setPendingGrade(true);
		const thinking = args.thinking?.slice(-HINT_WORKING_MAX);
		const result = await api.requestQuestionGrade({
			requestId: requestId("qg"),
			toolCallId: question.toolCallId,
			answer: args.answer,
			...(thinking ? { thinking } : {}),
		});
		// The question left while it was being checked: read back what the server kept.
		if (!mounted.current || targetRef.current.key !== asked) { if (mounted.current) void refresh(); return { ok: false, error: CHECK_UNAVAILABLE }; }
		setPendingGrade(false);
		if (result.ok) {
			const saved = result.outcome.entry;
			if (saved) {
				setEntries((previous) => {
					const next = previous.some((entry) => entry.id === saved.id) ? previous : [...previous, saved];
					apiRef.current.setQuestionAssists(next);
					return next;
				});
			}
			return { ok: true, outcome: result.outcome };
		}
		if (result.status === 409 && result.code === "question-not-pending") void refresh();
		return { ok: false, error: gradeErrorText(result) };
	}, [refresh]);

	const callId = target?.toolCallId;
	const messageId = target?.messageId;
	const callEntries = useMemo(() => callId ? callAssistEntries(entries, callId, messageId) : [], [entries, callId, messageId]);
	const hints = callEntries.filter((entry) => entry.op === "hint" && typeof entry.hint === "string" && entry.hint.trim());
	const given = callEntries.filter((entry) => typeof entry.hint === "string" && entry.hint.trim()).length;
	const hintsLeft = target?.challenge ? Math.max(0, CHALLENGE_MAX_HINTS - given) : null;
	return { hints, pendingHint, hintError, requestHint, entries: callEntries, hintsLeft, pendingGrade, requestGrade };
}
