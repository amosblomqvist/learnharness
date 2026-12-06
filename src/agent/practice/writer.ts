import { Type } from "typebox";
import type { Usage } from "@earendil-works/pi-ai";
import type { PiEngine } from "../models.ts";
import { runSubmitAgent } from "../subagents/submit-agent.ts";
import { QUESTION_TYPE_LABEL, type PracticeConfig, type PracticeProblem, type QuestionType, validateProblems } from "../../core/practice.ts";

export const MATH_TEXT_RULE =
	"MATH TEXT: every statement, choice, answer and solution step is plain prose with inline math in $…$ and display math in $$…$$. " +
	"You may use **bold** and *italic*. Separate paragraphs with a blank line. Use NO other LaTeX outside math: no \\textbf, no \\begin{…}, no \\item, no \\section. " +
	"Inside math, use only standard amsmath/amssymb commands. Write a literal dollar sign as \\$.";

export const WRITER_SYSTEM = [
	"You write practice quizzes and exams for one learner who is studying hard material on their own.",
	"Write problems a good university course would ask: they test understanding, not trivia; each is self-contained, unambiguous and solvable with what the learner was taught; the key is correct. Never give away the answer in the statement.",
	"Quizzes are short checks of understanding. Exams mix difficulty and weight points by effort; the points MUST add up to the total asked for.",
	"Multiple choice (mc): 4 options, exactly one right, wrong options drawn from real misconceptions. Select all that apply (multi): 4 or 5 options, at least one right. Give the right options as 0-based indices in answer_choices.",
	"Short answer (short): one value, expression or sentence; put it in answer_text. Free response (free): derivations, proofs or explanations; answer_text says what a full-credit answer contains.",
	"Every problem gets a worked solution as steps: one move per step, complete enough to grade a learner's work against it step by step.",
	"claims: the ids of claims from THE CLAIMS that the problem tests (only ids from that list; omit when none apply).",
	"title: 2 to 5 words naming the problem (\"Minibatch variance\"). The set's title names the subject, like \"Practice exam: Stochastic gradient descent\" or \"Quiz: Bayes' rule\".",
	"keywords: 1 to 3 short topic keywords (1–3 words each, lowercase unless a proper noun, e.g. \"chain rule\", \"Bayes' rule\") naming the skills the problem tests. When problems test the same skill, use the exact same keyword so results group by it.",
	MATH_TEXT_RULE,
	"Submit everything with one submit_practice call.",
].join("\n\n");

const problemSchema = Type.Object({
	type: Type.Union([Type.Literal("mc"), Type.Literal("multi"), Type.Literal("short"), Type.Literal("free")]),
	title: Type.String({ description: "2 to 5 words." }),
	points: Type.Number({ description: "Points for this problem (quizzes: 1)." }),
	statement: Type.String({ description: "The problem, in math text." }),
	choices: Type.Optional(Type.Array(Type.String(), { description: "mc and multi only: the options, in math text." })),
	answer_choices: Type.Optional(Type.Array(Type.Number(), { description: "mc and multi only: 0-based indices of the right options." })),
	answer_text: Type.Optional(Type.String({ description: "short and free: the expected answer, in math text." })),
	solution: Type.Array(Type.String(), { description: "The worked solution, one step per entry, in math text." }),
	claims: Type.Optional(Type.Array(Type.String(), { description: "Ids from THE CLAIMS that this problem tests." })),
	keywords: Type.Array(Type.String(), { description: "1 to 3 short topic keywords." }),
});

const schema = Type.Object({
	title: Type.String({ description: "The set's title." }),
	problems: Type.Array(problemSchema),
});

type RawProblem = { type: QuestionType; title: string; points: number; statement: string; choices?: string[]; answer_choices?: number[]; answer_text?: string; solution: string[]; claims?: string[]; keywords?: string[] };
type Raw = { title: string; problems: RawProblem[] };

export type WriterClaim = { id: string; name: string; statement: string };
export type WriterSource = { name: string; text: string };

export interface WriterInput {
	config: PracticeConfig;
	claims: WriterClaim[];
	/** Text of the notes, slides or readings (already capped). */
	scope: WriterSource[];
	/** Text of the past exam to copy the style of (already capped). */
	style: WriterSource | null;
	/** Set on the repair round: what went wrong typesetting the last attempt. */
	repair?: { problems: PracticeProblem[]; title: string; error: string };
}

export function writerPrompt(input: WriterInput): string {
	const c = input.config;
	const parts: string[] = [];
	const kind = c.kind === "exam" ? "an exam" : "a quiz";
	const ask = [`Write ${kind} with exactly ${c.problems} problems.`];
	if (c.kind === "exam") ask.push(`Points must add up to ${c.totalPoints}.${c.timeLimitMin ? ` It should take about ${c.timeLimitMin} minutes.` : ""}`);
	else ask.push("Each problem is worth 1 point.");
	ask.push(`Use only these question types: ${c.types.map((t) => `${t} (${QUESTION_TYPE_LABEL[t]})`).join(", ")}. Use each of them at least once when there are enough problems.`);
	parts.push(ask.join(" "));
	if (c.topics.length) parts.push(`TOPICS\n${c.topics.map((t) => `- ${t.label}`).join("\n")}`);
	parts.push(input.claims.length
		? `THE CLAIMS (from the learner's knowledge graph; what they were taught)\n${input.claims.map((cl) => `[${cl.id}] ${cl.name}: ${cl.statement}`).join("\n")}`
		: "THE CLAIMS\n(none: the topics are not in the learner's graph yet; leave claims empty)");
	if (input.scope.length) {
		parts.push(c.scopeOnly
			? "SCOPE: ask ONLY about what the material below covers, and use its notation and conventions exactly."
			: "SCOPE: the material below is what the learner studied; draw on it and follow its notation.");
		for (const s of input.scope) parts.push(`--- ${s.name} ---\n${s.text}`);
	}
	if (input.style) parts.push(`STYLE: copy the style of this past exam: its kinds of questions, wording, difficulty and layout of parts. Do not copy its problems.\n--- ${input.style.name} ---\n${input.style.text}`);
	if (c.instructions) parts.push(`THE LEARNER'S INSTRUCTIONS\n${c.instructions}`);
	if (c.avoid?.length) parts.push(`Write different problems from an earlier set, which had: ${c.avoid.join("; ")}.`);
	if (input.repair) {
		parts.push(`REPAIR: your last attempt failed to typeset with pdflatex:\n${input.repair.error}\n\nResubmit the same set with the math fixed (standard amsmath only, every $ balanced). The last attempt:\n${JSON.stringify({ title: input.repair.title, problems: input.repair.problems }, null, 1)}`);
	}
	return parts.join("\n\n");
}

export function toProblems(raw: Raw): PracticeProblem[] {
	return raw.problems.map((p, i) => ({
		n: i + 1,
		type: p.type,
		title: p.title.trim(),
		points: p.points,
		statement: p.statement.trim(),
		...(p.choices?.length ? { choices: p.choices.map((x) => x.trim()) } : {}),
		answer: {
			...(p.answer_choices ? { choices: [...new Set(p.answer_choices.map((x) => Math.round(x)))].sort((a, b) => a - b) } : {}),
			...(p.answer_text?.trim() ? { text: p.answer_text.trim() } : {}),
		},
		solution: p.solution.map((s) => s.trim()).filter(Boolean),
		claims: [...new Set(p.claims ?? [])],
		keywords: uniqueKeywords(p.keywords ?? []),
	}));
}

/** Trimmed, non-empty, first spelling kept when two differ only in case. */
function uniqueKeywords(raw: readonly string[]): string[] {
	const seen = new Set<string>();
	return raw.map((k) => k.trim()).filter((k) => {
		const key = k.toLowerCase();
		if (!k || seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

export async function writePractice(opts: WriterInput & {
	engine: PiEngine;
	signal?: AbortSignal;
	onStep?: (usage: Usage, model: string) => void;
}): Promise<{ title: string; problems: PracticeProblem[] }> {
	const known = new Set(opts.claims.map((c) => c.id));
	const quiz = opts.config.kind === "quiz";
	const submitted = await runSubmitAgent<Raw>({
		role: "teacher",
		toolName: "submit_practice",
		toolDescription: "Submit the whole set: its title and every problem with its key and solution.",
		parameters: schema,
		fill: (raw: Raw) => ({ ...raw, problems: raw.problems.map((p) => (quiz ? { ...p, points: 1 } : p)) }),
		validate: (value) => (value.title.trim() ? validateProblems(toProblems(value), opts.config, known) : "Give the set a title."),
		systemPrompt: WRITER_SYSTEM,
		prompt: writerPrompt(opts),
		engine: opts.engine,
		signal: opts.signal,
		onStep: (usage, model) => opts.onStep?.(usage, model),
		neverSubmitted: "The writer never submitted the problems.",
		maxTurns: 6,
	});
	return { title: submitted.title.trim(), problems: toProblems(submitted) };
}
