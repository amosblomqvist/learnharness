import { Type } from "typebox";
import type { Usage } from "@earendil-works/pi-ai";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { PiEngine } from "../models.ts";
import { runSubmitAgent } from "../subagents/submit-agent.ts";
import { choiceLetter, clampScore, type PracticeProblem } from "../../core/practice.ts";
import { MATH_TEXT_RULE } from "./writer.ts";

/** Grading (Just Learn Things, project 2), in two passes: the Vision model
 *  reads each page of the learner's work (transcription + where each
 *  problem is), then the Main model grades every problem against the key. */

// ─── Pass 1: read one page ─────────────────────────────────────────────────

export const READER_SYSTEM = [
	"You read one page of a learner's work on a quiz or exam: usually handwriting from a tablet or a scan.",
	"For each problem whose work appears on this page, give its number, a faithful transcription of exactly what they wrote (do not fix mistakes, do not finish their work, mark illegible parts as [illegible]), and a box around that problem's work as fractions of the page (x, y from the top-left corner, width, height).",
	"For multiple choice and select-all problems, transcribe which letters they chose.",
	"Work that continues a problem from an earlier page belongs to that problem. If the page has no work on it, submit no items. Do NOT grade.",
	MATH_TEXT_RULE,
	"Submit with one submit_page call.",
].join("\n\n");

const pageSchema = Type.Object({
	items: Type.Array(Type.Object({
		problem: Type.Number({ description: "The problem number." }),
		text: Type.String({ description: "What they wrote for it, transcribed in math text." }),
		box: Type.Object({
			x: Type.Number(), y: Type.Number(), width: Type.Number(), height: Type.Number(),
		}, { description: "Fractions of the page, top-left origin." }),
	})),
});

export type PageItem = { problem: number; text: string; box: { x: number; y: number; width: number; height: number } };

export function problemIndex(problems: readonly PracticeProblem[]): string {
	return problems.map((p) => {
		const choices = p.choices?.length ? ` Options: ${p.choices.map((c, i) => `(${choiceLetter(i)}) ${c}`).join(" ")}` : "";
		return `${p.n}. [${p.type}] ${p.statement}${choices}`;
	}).join("\n");
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

export async function readPage(opts: {
	problems: readonly PracticeProblem[];
	image: { data: string; mimeType: string };
	label: string;
	engine: PiEngine;
	signal?: AbortSignal;
	onStep?: (usage: Usage, model: string) => void;
}): Promise<PageItem[]> {
	const numbers = new Set(opts.problems.map((p) => p.n));
	const messages: AgentMessage[] = [{
		role: "user",
		content: [
			{ type: "text", text: `THE PROBLEMS\n${problemIndex(opts.problems)}\n\nThe page (${opts.label}):` },
			{ type: "image", data: opts.image.data, mimeType: opts.image.mimeType },
		],
		timestamp: Date.now(),
	}];
	const submitted = await runSubmitAgent<{ items: PageItem[] }>({
		role: "pdfReader",
		toolName: "submit_page",
		toolDescription: "Submit each problem's work found on this page.",
		parameters: pageSchema,
		fill: (raw) => raw,
		validate: (v) => {
			const bad = v.items.find((i) => !numbers.has(Math.round(i.problem)));
			return bad ? `items: problem ${bad.problem} does not exist; use the numbers in THE PROBLEMS.` : null;
		},
		systemPrompt: READER_SYSTEM,
		prompt: "",
		messages,
		engine: opts.engine,
		signal: opts.signal,
		onStep: (usage, model) => opts.onStep?.(usage, model),
		neverSubmitted: "The page reader never submitted.",
		maxTurns: 4,
	});
	return submitted.items.map((i) => {
		const x = clamp01(i.box.x), y = clamp01(i.box.y);
		return { problem: Math.round(i.problem), text: i.text.trim(), box: { x, y, width: Math.min(1 - x, clamp01(i.box.width)), height: Math.min(1 - y, clamp01(i.box.height)) } };
	});
}

// ─── Pass 2: grade ─────────────────────────────────────────────────────────

export const GRADER_SYSTEM = [
	"You grade a learner's quiz or exam fairly and specifically, the way a good teaching assistant would.",
	"For each problem: a score from 0 to its points (halves allowed). Give partial credit for correct progress; accept correct methods that differ from the solution; a bare final answer to a free-response problem earns little.",
	"wrong: where it went wrong, addressed to the learner (\"You pulled the 1/B out unsquared…\"): the specific mistake and why it is a mistake. Leave it empty at full marks.",
	"missed_step: the number of the first solution step their work misses or gets wrong. Omit it at full marks.",
	"If a problem has no work, score it 0 with wrong \"No work found for this problem.\"",
	MATH_TEXT_RULE,
	"Submit every problem with one submit_grades call.",
].join("\n\n");

const gradeSchema = Type.Object({
	grades: Type.Array(Type.Object({
		problem: Type.Number(),
		score: Type.Number(),
		wrong: Type.Optional(Type.String()),
		missed_step: Type.Optional(Type.Number()),
	})),
});

export type Grade = { problem: number; score: number; wrong?: string; missedStep?: number };

export function graderPrompt(items: readonly { problem: PracticeProblem; work: string }[]): string {
	return items.map(({ problem: p, work }) => {
		const key = p.answer.choices?.length
			? `Right options: ${p.answer.choices.map(choiceLetter).join(", ")}`
			: `Expected answer: ${p.answer.text ?? ""}`;
		const choices = p.choices?.length ? `\nOptions: ${p.choices.map((c, i) => `(${choiceLetter(i)}) ${c}`).join(" ")}` : "";
		return [
			`=== Problem ${p.n} (${p.points} ${p.points === 1 ? "point" : "points"}, ${p.type}) ===`,
			`${p.statement}${choices}`,
			key,
			`Solution steps:\n${p.solution.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
			`THE LEARNER'S WORK:\n${work.trim() || "(none)"}`,
		].join("\n");
	}).join("\n\n");
}

export async function gradeWork(opts: {
	items: readonly { problem: PracticeProblem; work: string }[];
	engine: PiEngine;
	signal?: AbortSignal;
	onStep?: (usage: Usage, model: string) => void;
}): Promise<Grade[]> {
	const byN = new Map(opts.items.map((i) => [i.problem.n, i.problem]));
	const submitted = await runSubmitAgent<{ grades: { problem: number; score: number; wrong?: string; missed_step?: number }[] }>({
		role: "teacher",
		toolName: "submit_grades",
		toolDescription: "Submit a grade for every problem.",
		parameters: gradeSchema,
		fill: (raw) => raw,
		validate: (v) => {
			const missing = [...byN.keys()].filter((n) => !v.grades.some((g) => Math.round(g.problem) === n));
			if (missing.length) return `grades: missing problem ${missing.join(", ")}.`;
			const over = v.grades.find((g) => { const p = byN.get(Math.round(g.problem)); return p && (g.score < 0 || g.score > p.points); });
			return over ? `grades: problem ${over.problem} scores outside 0 to its points.` : null;
		},
		systemPrompt: GRADER_SYSTEM,
		prompt: graderPrompt(opts.items),
		engine: opts.engine,
		signal: opts.signal,
		onStep: (usage, model) => opts.onStep?.(usage, model),
		neverSubmitted: "The grader never submitted.",
		maxTurns: 4,
	});
	return submitted.grades.flatMap((g) => {
		const p = byN.get(Math.round(g.problem));
		if (!p) return [];
		const score = clampScore(g.score, p.points);
		const steps = p.solution.length;
		const missed = g.missed_step !== undefined ? Math.round(g.missed_step) : undefined;
		return [{
			problem: p.n,
			score,
			...(score < p.points && g.wrong?.trim() ? { wrong: g.wrong.trim() } : {}),
			...(score < p.points && missed !== undefined && missed >= 1 && missed <= steps ? { missedStep: missed } : {}),
		}];
	});
}
