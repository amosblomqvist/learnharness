/**
 * The QUESTION HELPER's model calls (cheap slot, foreground): one hint on an
 * open question, or the grade of a submitted typed answer (numeric, or a
 * free-answer challenge) with a hint when the answer is wrong and the
 * challenge goes on. Like the side-question helper it has its own prompt
 * directory (src/agent/prompts/question-assist/) that is not an editable
 * segment, plus the shared formatting guide, which honors the learner's
 * enabled override by the same key the other agents use.
 *
 * Each is one submit call, so a hint that breaks the rules (the leak check)
 * goes back to the model as a tool error and gets exactly one more try: the
 * run is capped at two assistant turns. A grade's verdict is fixed by its
 * first submission: a rewrite fixes only the sentence and the hint, and a
 * hint still broken after it is dropped, never the verdict.
 */

import fs from "node:fs";
import path from "node:path";
import { Type } from "typebox";
import type { Usage } from "@earendil-works/pi-ai";
import { PATHS } from "../../config.ts";
import type { PiEngine } from "./models.ts";
import { readPromptOverride } from "./prompt-segments.ts";
import { runSubmitAgent } from "./subagents/submit-agent.ts";

const PROMPTS_DIR = path.join(PATHS.root, "src", "agent", "prompts");
const HINT_BASE = path.join(PROMPTS_DIR, "question-assist", "hint.md");
const GRADE_BASE = path.join(PROMPTS_DIR, "question-assist", "grade.md");
const SHARED_FRAGMENTS = ["shared/40-formatting.md"];

/** The most assistant turns a hint may take: the first try and one rewrite. */
export const HINT_MAX_TURNS = 2;
/** The same for a grade: the first verdict and one rewrite of its sentence or hint. */
export const GRADE_MAX_TURNS = 2;

function readSource(file: string): string {
	try {
		return fs.readFileSync(file, "utf-8");
	} catch {
		return "";
	}
}

function withSharedFragments(segments: string[], switches: Record<string, boolean>): string {
	for (const key of SHARED_FRAGMENTS) {
		const override = switches[key] === true ? readPromptOverride(key) : null;
		segments.push(override ?? readSource(path.join(PROMPTS_DIR, ...key.split("/"))));
	}
	return segments.map((s) => s.trim()).filter(Boolean).join("\n\n---\n\n");
}

/** The hint model's system prompt, composed per call so an override switched
 *  on between calls lands on the next one. */
export function composeQuestionAssistInstructions(switches: Record<string, boolean> = {}): string {
	return withSharedFragments([readSource(HINT_BASE)], switches);
}

/** The hint prompt's closing line names the hint call's own tool; the grade
 *  call submits with submit_grade, so its copy of the rules ends before it. */
const HINT_SUBMIT_LINE = /\n?Submit exactly one hint with submit_hint\.\s*$/;

/** The grade model's system prompt: the grading rules, then the hint rules
 *  verbatim (they govern the `hint` a wrong answer gets), then the shared
 *  formatting guide. */
export function composeGradeInstructions(switches: Record<string, boolean> = {}): string {
	const hintRules = readSource(HINT_BASE).trim().replace(HINT_SUBMIT_LINE, "");
	return withSharedFragments([readSource(GRADE_BASE), hintRules ? `Hint rules:\n\n${hintRules}` : ""], switches);
}

/** One hint. `validate` is the leak check: a problem string is returned to
 *  the model as a tool error. Throws when no valid hint was submitted within
 *  the turn cap, on a provider failure, or on abort. */
export async function runHint(opts: {
	engine: PiEngine;
	instructions: string;
	prompt: string;
	signal?: AbortSignal;
	chatId?: string;
	validate: (hint: string) => string | null;
	/** One call per model request (the money channel), with the model that served it. */
	onUsage?: (usage: Usage, model: string) => void;
	/** Why a submitted hint was turned back (diagnostics). */
	onRejected?: (problem: string) => void;
}): Promise<string> {
	const result = await runSubmitAgent<{ hint: string }>({
		role: "questionAssist",
		toolName: "submit_hint",
		toolDescription: "Submit the one hint the learner will see.",
		parameters: Type.Object({ hint: Type.String({ description: "The hint, one or two sentences." }) }),
		fill: (input) => ({ hint: String(input?.hint ?? "").trim() }),
		validate: ({ hint }) => {
			const problem = opts.validate(hint);
			if (problem) opts.onRejected?.(problem);
			return problem;
		},
		systemPrompt: opts.instructions,
		prompt: opts.prompt,
		engine: opts.engine,
		signal: opts.signal,
		chatId: opts.chatId,
		maxTurns: HINT_MAX_TURNS,
		// A learner is waiting: never queue behind background workers.
		bypassWorkerRequestAdmission: true,
		onStep: (usage, model) => opts.onUsage?.(usage, model),
		neverSubmitted: "The model did not submit a usable hint.",
	});
	return result.hint;
}

export interface GradeResult {
	correct: boolean;
	/** The grader's sentence; empty when it was still leaking after the rewrite. */
	feedback: string;
	/** Present only when a hint was wanted, the answer is wrong, and the hint passed the checks. */
	hint?: string;
}

interface GradeSubmission { correct: boolean; feedback: string; hint?: string }

/** One grade of a typed answer. `wantHint`: a wrong answer also needs a hint
 *  (a challenge that goes on). `checkFeedback` runs while the answer stays
 *  hidden; `checkHint` is the hint leak check. A first submission that fails
 *  a check is sent back once; its verdict stands whatever the rewrite says,
 *  and what still fails after it is dropped (an empty sentence, no hint).
 *  Throws only when no verdict came at all (provider failure, abort, no
 *  submission). */
export async function runGrade(opts: {
	engine: PiEngine;
	instructions: string;
	prompt: string;
	signal?: AbortSignal;
	chatId?: string;
	wantHint: boolean;
	checkFeedback?: (feedback: string) => string | null;
	checkHint: (hint: string) => string | null;
	onUsage?: (usage: Usage, model: string) => void;
	onRejected?: (problem: string) => void;
}): Promise<GradeResult> {
	// Held in an object: the submit seam writes them from inside its callback.
	const seen: { verdict?: boolean; last?: GradeSubmission; submissions: number } = { submissions: 0 };
	const problemsOf = (value: GradeSubmission, correct: boolean): { feedback: string | null; hint: string | null } => ({
		feedback: !value.feedback ? "The feedback is empty: write one sentence."
			: !correct && opts.checkFeedback ? opts.checkFeedback(value.feedback) : null,
		hint: !correct && opts.wantHint ? (value.hint ? opts.checkHint(value.hint) : "A hint is requested and the answer is wrong: write `hint`.") : null,
	});
	const settle = (value: GradeSubmission, correct: boolean): GradeResult => {
		const problems = problemsOf(value, correct);
		return {
			correct,
			feedback: problems.feedback ? "" : value.feedback,
			...(!correct && opts.wantHint && !problems.hint && value.hint ? { hint: value.hint } : {}),
		};
	};
	try {
		await runSubmitAgent<GradeSubmission>({
			role: "questionAssist",
			toolName: "submit_grade",
			toolDescription: "Submit the grade: the verdict, one sentence of feedback and, when requested for a wrong answer, the hint.",
			parameters: Type.Object({
				correct: Type.Boolean({ description: "Whether his answer is correct by the grading rules." }),
				feedback: Type.String({ description: "One sentence naming what is right or what is off." }),
				hint: Type.Optional(Type.String({ description: "Only when a hint is requested and the answer is wrong: the hint, one or two sentences." })),
			}),
			fill: (input) => ({
				correct: input?.correct === true,
				feedback: String(input?.feedback ?? "").trim(),
				...(typeof input?.hint === "string" && input.hint.trim() ? { hint: input.hint.trim() } : {}),
			}),
			validate: (value) => {
				seen.submissions++;
				seen.verdict ??= value.correct;
				seen.last = value;
				const verdict = seen.verdict;
				if (seen.submissions >= GRADE_MAX_TURNS) return null;
				const problems = problemsOf(value, verdict);
				const problem = [problems.feedback, problems.hint].filter(Boolean).join(" ");
				if (!problem) return null;
				opts.onRejected?.(problem);
				return `${problem} Your verdict stands (correct: ${verdict}); submit again with the same verdict.`;
			},
			systemPrompt: opts.instructions,
			prompt: opts.prompt,
			engine: opts.engine,
			signal: opts.signal,
			chatId: opts.chatId,
			maxTurns: GRADE_MAX_TURNS,
			bypassWorkerRequestAdmission: true,
			onStep: (usage, model) => opts.onUsage?.(usage, model),
			neverSubmitted: "The model did not submit a grade.",
		});
	} catch (error) {
		// A verdict that came back for a rewrite still stands; only no verdict at all fails.
		if (seen.verdict === undefined || !seen.last || opts.signal?.aborted) throw error;
	}
	if (seen.verdict === undefined || !seen.last) throw new Error("The model did not submit a grade.");
	return settle(seen.last, seen.verdict);
}
