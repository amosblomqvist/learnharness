import { Type, type Static } from "typebox";
import { stripModelValueDebris } from "./value-debris.ts";
import { expandCitationsForModel } from "./citations.ts";

export interface QuizOption {
	label: string;
	value: string;
	description?: string;
}

// Parameter names must stay in sync with the prompts.

// No `description` field: the model used it to leak correctness, making quizzes answerable by elimination.
const quizOptionProps = {
	label: Type.String({ description: "Display label for the answer option — a bare claim, no reasoning" }),
	value: Type.Optional(
		Type.String({
			description: "Optional machine-readable value returned for the option. Defaults to the label.",
		}),
	),
};

// Ask is ungraded, so there is no correctness to leak.
const askOptionProps = {
	...quizOptionProps,
	description: Type.Optional(
		Type.String({ description: "Optional extra detail shown below the option" }),
	),
};

// Models sometimes emit `options` as a JSON-encoded string. The persisted call keeps the raw string,
// so the client must coerce again too. Non-arrays pass through untouched so validation can report them.
export function parseOptionsIfString<T>(options: string | T[] | undefined): unknown {
	if (typeof options !== "string") return options;
	try {
		const parsed: unknown = JSON.parse(options);
		if (Array.isArray(parsed)) return parsed;
	} catch {
		/* not JSON — fall through untouched */
	}
	return options;
}

// These checks run at the tool-call boundary and mirror the grading path exactly, so a valid question is always gradeable.

// Keys resolve exactly as normalizeOptions does: trimmed value, else trimmed label.
function optionProblems(
	options: Array<{ label: string; value?: string }>,
): { problems: string[]; keys: string[] } {
	const problems: string[] = [];
	const keys: string[] = [];
	options.forEach((option, i) => {
		const label = option.label.trim();
		if (label.length === 0) {
			problems.push(`options[${i}].label is empty — every option needs a label.`);
			return;
		}
		const key = option.value?.trim() || label;
		if (keys.includes(key)) {
			problems.push(`Two options resolve to the same value "${key}" — options must be distinct.`);
		}
		keys.push(key);
	});
	return { problems, keys };
}

export function askOptionProblems(options: Array<{ label: string; value?: string }>): string[] {
	return optionProblems(options).problems;
}

export function quizInputProblems(input: {
	options: Array<{ label: string; value?: string }>;
	correctAnswer: string | string[];
	multiSelect?: boolean;
}): string[] {
	const { problems, keys } = optionProblems(input.options);

	const entries = coerceCorrectAnswer(input.correctAnswer, keys);
	const unique = [...new Set(entries)];
	if (unique.length === 0 || unique.some((v) => v.length === 0)) {
		problems.push("correctAnswer is required — provide the value (or label) of the correct option(s).");
		return problems;
	}
	for (const v of unique) {
		if (!keys.includes(v)) {
			problems.push(
				`correctAnswer "${v}" does not match any option value. Valid values: ${keys.map((k) => `"${k}"`).join(", ")}. ` +
					"Copy the exact value (or label) of the intended option — never a paraphrase or slug.",
			);
		}
	}
	if (unique.length > 1 && input.multiSelect !== true) {
		problems.push(
				`correctAnswer lists ${unique.length} values but multiSelect is not true — a single-select question with several ` +
					"correct answers can never be answered correctly. Set multiSelect: true, or make exactly one option correct.",
		);
	}
	return problems;
}

// Models emit args in schema order, so `explanation` precedes `correctAnswer` to make the model reason before committing.
export const quizInputBase = Type.Object({
	question: Type.String({
		description: "The single quiz question to ask.",
	}),
	options: Type.Array(Type.Object(quizOptionProps), {
		minItems: 2,
		description:
			"REQUIRED. The answer options (2 or more) as a JSON ARRAY of option objects — never a " +
			"JSON-encoded string. Options only — there is no free-text mode. " +
			"Give each option a stable `value`; you reference the correct one by that value in correctAnswer. " +
			"Never add your own 'I don't know' option — that choice is added for you.",
	}),
	multiSelect: Type.Optional(
		Type.Boolean({
			description: "Set to true when more than one option is correct and the learner must select all of them.",
		}),
	),
	explanation: Type.String({
		description:
			"REQUIRED. Explanation revealed AFTER the learner answers (shown whether they got it right or wrong). " +
			"Use it to reinforce why the correct answer is correct. It is written BEFORE correctAnswer by design: " +
			"reason it out first, then commit the answer the reasoning supports.",
	}),
	correctAnswer: Type.Union([Type.String(), Type.Array(Type.String())], {
		description:
			"REQUIRED. The correct answer as the option value(s) — the `value` field of the option you intend. " +
			'Single-select: a single string (e.g. "mercury"). Multi-select: an array of strings (e.g. ["belize", "niue"]); ' +
			"the learner is only correct if their selection matches this set exactly. " +
			"Always pass the value, not a position number — this is self-checking and prevents miscounting. " +
			"A value that matches no option fails validation and the call is returned to you to fix.",
	}),
	details: Type.Optional(
		Type.String({ description: "Optional extra context or instructions shown under the question." }),
	),
});

export const QUIZ_QUESTION_TYPES = ["predict", "check"] as const;
export type QuizQuestionType = (typeof QUIZ_QUESTION_TYPES)[number];

// Old records have no type, and unhealable values become undefined; callers then render a check.
export function normalizeQuizType(raw: unknown): QuizQuestionType | undefined {
	if (typeof raw !== "string") return undefined;
	const v = stripModelValueDebris(raw);
	return v === "predict" ? "predict" : v === "check" ? "check" : undefined;
}

// Only teach-phase checks collapse behind the reveal. A prediction precedes the teaching, so collapsing it
// would invert the cycle. Untyped old records count as checks.
export function questionNeedsReveal(tool: string, rawInput: unknown, phase: string): boolean {
	if ((tool !== "quiz" && tool !== "explain") || phase !== "teach") return false;
	return normalizeQuizType((rawInput as { type?: unknown } | null)?.type) !== "predict";
}

const predictCheckType = Type.Union([Type.Literal("predict"), Type.Literal("check")], {
	description:
		"REQUIRED — the question's role in the teaching cycle, as a bare word (no quotes): predict = posed BEFORE " +
		"you teach the step (arrives open, never collapsed); check = posed AFTER the step's teaching is complete " +
		"(arrives collapsed behind the Check your understanding reveal)."
});

// `type` and `nodeId` lead because models dropped them on long calls when they trailed the content fields.
export const quizInputObject = Type.Object({
	type: predictCheckType,
	nodeId: Type.String({
		description:
			"REQUIRED plan-tree node id this question is about — must EXACTLY match one of this session's " +
			"plan_init node slugs (validated at call time; a mismatched id is rejected back to you). " +
			"The lesson's position on the map derives from these tags (the node the latest tagged question is about is " +
			"where the map stands; earlier ones count as visited). A node takes as many questions as it deserves: stay on " +
			"one node for as many turns as the understanding needs — one reasoning step at a time, never rush forward. " +
			"For off-map checks use ask_user_question.",
	}),
	...quizInputBase.properties,
});

// No nodeId or type: during probing there is no map yet and only one question role.
export const probeQuizInputSchema = quizInputBase;

// `type` is optional for old records, but must be declared or Value.Clean strips it.
export const quizDisplayInputSchema = Type.Object({
	...quizInputBase.properties,
	type: Type.Optional(Type.String()),
});

// The model commits to the correct answer before posing, so it can't grade the learner's free text sycophantically.
export const explainInputBase = Type.Object({
	question: Type.String({
		description: "The single question to ask.",
	}),
	correctAnswer: Type.String({
		description:
			"REQUIRED. The full correct answer in your own words, reasoning included — COMMITTED before the learner " +
			"ever sees the question. The commitment is immutable: when his answer returns, grade it strictly against this " +
			"text — never revise the commitment after seeing his words, and never mark a wrong answer right to be kind. " +
			"It is shown to him on submit; your next reply grades the nuance of what he wrote.",
	}),
	details: Type.Optional(
		Type.String({ description: "Optional extra context or instructions shown under the question." }),
	),
});

// `type` and `nodeId` lead for the same reason as in quizInputObject.
export const explainInputObject = Type.Object({
	type: predictCheckType,
	nodeId: Type.String({
		description:
			"REQUIRED plan-tree node id this question is about — must EXACTLY match one of this session's " +
			"plan_init node slugs (validated at call time; a mismatched id is rejected back to you). " +
			"The lesson's position on the map derives from these tags (the node the latest tagged question is about is " +
			"where the map stands; earlier ones count as visited). A node takes as many questions as it deserves: stay on " +
			"one node for as many turns as the understanding needs — one reasoning step at a time, never rush forward. " +
			"For off-map checks use ask_user_question.",
	}),
	...explainInputBase.properties,
});

export const explainDisplayInputSchema = Type.Object({
	...explainInputBase.properties,
	type: Type.Optional(Type.String()),
});

export function explainInputProblems(input: { correctAnswer: string }): string[] {
	if (input.correctAnswer.trim().length === 0) {
		return ["correctAnswer is required — commit to the full correct answer BEFORE posing the question."];
	}
	return [];
}

export const askInputSchema = Type.Object({
	// No `mode` param: the mode is inferred from whether options are present.
	question: Type.String({
		description: "The single question to ask the learner.",
	}),
	details: Type.Optional(
		Type.String({ description: "Optional extra context or instructions shown under the question." }),
	),
	options: Type.Optional(
		Type.Array(Type.Object(askOptionProps), {
			minItems: 2,
			description:
				"Optional multiple-choice options. Omit for free-form text input. " +
				"The learner can always choose 'Other' and type a custom answer when options are provided.",
		}),
	),
	multiSelect: Type.Optional(
		Type.Boolean({ description: "Set to true to allow multiple answers to the same question." }),
	),
});

export type QuizToolInput = Static<typeof quizInputObject>;
export type AskToolInput = Static<typeof askInputSchema>;
export type ExplainToolInput = Static<typeof explainInputObject>;

export interface OptionAnswer {
	label: string;
	value: string;
	index: number; // 1-based display index
}

export type QuestionKind = "quiz" | "ask" | "explain";
export type SelectMode = "single-select" | "multi-select";
export type QuestionMode = SelectMode | "text";

// Displayed letter → one-based position in the authored options array.
export type OptionOrder = Record<string, number>;

export interface QuestionData {
	id: string;
	kind: QuestionKind;
	// Absent on probe quizzes and old records, which count as checks.
	questionType?: QuizQuestionType;
	question: string;
	context?: string;
	mode: QuestionMode;
	options: QuizOption[]; // display order (post-shuffle)
	optionOrder?: OptionOrder;
	// Quiz only. Never send to the client before answering.
	correctIndices?: number[];
	// Explain only. Never send to the client before answering.
	committedAnswer?: string;
	// Quiz only (the MC "why"). Never send to the client before answering.
	explanation?: string;
	createdAt: string;
}

export interface QuestionAnswerData {
	kind: QuestionKind;
	// Absent on old records, which fall back to kind-based labels.
	tool?: string;
	// Absent on old records and probe answers.
	questionType?: QuizQuestionType;
	questionText: string;
	options?: { index: number; label: string }[];
	optionOrder?: OptionOrder; // absent on unlettered answers
	dontKnow: boolean;
	answers: OptionAnswer[];
	other?: string;
	text?: string;
	// Reasoning on the question.
	thinking?: string;
	// Thinking while reading the teaching prose; a separate channel from `thinking`.
	readingThinking?: string;
	confidence?: number; // 0-100 probability that the selection is correct; never set on "I don't know"
	correct?: boolean;
	correctIndices?: number[];
	committed?: string;
	explanation?: string;
	dismissed?: boolean;
	// Probe-phase "start from the basics" skip: ungraded, nothing revealed.
	skipped?: boolean;
	answeredAt: string;
}

export interface AnswerRequest {
	skipped?: boolean;
	dontKnow?: boolean;
	values?: string[];
	other?: string;
	text?: string;
	thinking?: string;
	readingThinking?: string;
	confidence?: number; // 0-100 probability; 50 is a real coin flip, always sent
}

// Indices are 0-based in display order.
export interface DockSelection {
	selected: Set<number>;
	otherSelected: boolean;
	dontKnow: boolean;
}

export const emptyDockSelection = (): DockSelection => ({ selected: new Set(), otherSelected: false, dontKnow: false });

// In-memory only, to survive the form's optimistic unmount. Indices use the call's stable shuffle.
export interface QuestionFormDraft {
	selection: DockSelection;
	thinking: string;
	other: string;
	text: string;
	confidenceIndex: number;
}

export interface QuestionDraft {
	form?: QuestionFormDraft;
	readingThinking?: string;
}

// Multi-select: options and "Other" are independent; picking one must never clear the other.
export function toggleOption(mode: SelectMode, sel: DockSelection, idx: number): DockSelection {
	if (mode === "multi-select") {
		const selected = new Set(sel.selected);
		if (selected.has(idx)) selected.delete(idx);
		else selected.add(idx);
		return { selected, otherSelected: sel.otherSelected, dontKnow: false };
	}
	return { selected: new Set([idx]), otherSelected: false, dontKnow: false };
}

export function toggleOther(mode: SelectMode, sel: DockSelection): DockSelection {
	if (mode === "multi-select") return { ...sel, otherSelected: !sel.otherSelected, dontKnow: false };
	return { selected: new Set(), otherSelected: true, dontKnow: false };
}

type RawOptions = string | Array<{ label: string; value?: string; description?: string }> | undefined;

export function normalizeOptions(options: RawOptions): QuizOption[] {
	return normalizeWithPositions(options).map(({ option }) => option);
}

function normalizeWithPositions(options: RawOptions): { option: QuizOption; position: number }[] {
	const seen = new Set<string>();
	const coerced = parseOptionsIfString(options);
	const list = Array.isArray(coerced)
		? (coerced as Array<{ label: string; value?: string; description?: string }>)
		: [];
	return list
		.map((option, i) => ({
			position: i + 1,
			option: {
				label: option.label.trim(),
				value: option.value?.trim() || option.label.trim(),
				description: option.description?.trim() || undefined,
			},
		}))
		.filter(({ option }) => {
			if (option.label.length === 0) return false;
			if (seen.has(option.value)) throw new Error(`duplicate option value "${option.value}"`);
			seen.add(option.value);
			return true;
		});
}

// mulberry32 seeded by a string, for a deterministic, hydration-safe shuffle.
export function seededRandom(seed: string): () => number {
	let h = 2166136261;
	for (let i = 0; i < seed.length; i++) {
		h ^= seed.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	let a = h >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

// In rendered components pass `seededRandom(toolCallId)`: Math.random() differs between server and
// client and breaks hydration.
export function shuffleOptions(options: QuizOption[], rand: () => number = Math.random): QuizOption[] {
	const out = [...options];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		const a = out[i]!;
		const b = out[j]!;
		out[i] = b;
		out[j] = a;
	}
	return out;
}

const OPTION_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

// Only quizzes shuffle. The seed must stay the call id so the order matches everywhere it renders.
export function questionDisplayOptions(raw: RawOptions, kind: QuestionKind, multi: boolean, toolCallId: string): {
	options: QuizOption[]; optionOrder?: OptionOrder;
} {
	const authored = normalizeWithPositions(raw);
	const options = authored.map(({ option }) => option);
	const displayed = kind === "quiz" ? shuffleOptions(options, seededRandom(toolCallId)) : options;
	if (kind === "explain" || multi || displayed.length === 0 || displayed.length > OPTION_LETTERS.length) return { options: displayed };
	const positions = new Map(authored.map(({ option, position }) => [option, position]));
	const optionOrder = Object.fromEntries(displayed.map((option, i) => [OPTION_LETTERS[i]!, positions.get(option)!]));
	return { options: displayed, optionOrder };
}

export function optionLetterAt(displayIndex: number): string | undefined {
	return OPTION_LETTERS[displayIndex - 1];
}

export function displayedOptionLetter(order: OptionOrder | undefined, displayIndex: number): string | undefined {
	const letter = optionLetterAt(displayIndex);
	return letter && order && Object.hasOwn(order, letter) ? letter : undefined;
}

// Exact option keys win before debris cleanup: a trailing period, quote, or backtick can be real content.
// Option values are required so no caller can strip a valid answer before the membership check.
export function coerceCorrectAnswer(
	correctAnswer: string | string[],
	optionValues: readonly string[],
): string[] {
	const clean = (value: string): string => {
		const trimmed = value.trim();
		return optionValues.includes(trimmed) ? trimmed : stripModelValueDebris(value);
	};
	if (Array.isArray(correctAnswer)) return correctAnswer.map(clean);
	const trimmed = correctAnswer.trim();
	// An exact string key can itself look like a JSON array.
	if (optionValues.includes(trimmed)) return [trimmed];
	if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
		try {
			const parsed = JSON.parse(trimmed);
			if (Array.isArray(parsed)) return parsed.map((v) => clean(String(v)));
		} catch {
			// not valid JSON — treat as a single literal value
		}
	}
	return [clean(correctAnswer)];
}

// Returns 1-based display indices, so it must run after shuffling. Keying by value makes a typo an error, not a wrong grade.
export function resolveCorrect(
	correctAnswer: string | string[] | undefined,
	options: QuizOption[],
): { indices: number[]; error?: string } {
	if (correctAnswer === undefined) return { indices: [], error: "correctAnswer is required" };
	const arr = coerceCorrectAnswer(correctAnswer, options.map((o) => o.value));
	if (arr.length === 0) return { indices: [], error: "correctAnswer is required" };
	const byValue = new Map(options.map((o, i) => [o.value, i + 1]));
	const indices: number[] = [];
	for (const raw of arr) {
		const v = typeof raw === "string" ? raw.trim() : raw;
		const idx = byValue.get(v);
		if (idx === undefined) {
			const known = options.map((o) => `"${o.value}"`).join(", ");
			return { indices: [], error: `correctAnswer "${v}" does not match any option value (${known})` };
		}
		indices.push(idx);
	}
	return { indices: Array.from(new Set(indices)).sort((a, b) => a - b) };
}

export function isCorrect(selectedIndices: number[], correctIndices: number[]): boolean {
	if (selectedIndices.length !== correctIndices.length) return false;
	const a = [...selectedIndices].sort((x, y) => x - y);
	const b = [...correctIndices].sort((x, y) => x - y);
	return a.every((v, i) => v === b[i]);
}

export function buildAnswer(qd: QuestionData, req: AnswerRequest, tool?: string): QuestionAnswerData {
	const base: QuestionAnswerData = {
		kind: qd.kind,
		...(tool ? { tool } : {}),
		questionType: qd.questionType,
		questionText: qd.question,
		options: qd.options.map((o, i) => ({ index: i + 1, label: o.label })),
		...(qd.optionOrder ? { optionOrder: qd.optionOrder } : {}),
		dontKnow: req.dontKnow === true,
		answers: [],
		thinking: req.thinking?.trim() || undefined,
		readingThinking: req.readingThinking?.trim() || undefined,
		answeredAt: new Date().toISOString(),
	};
	if (req.values && req.values.length > 0) {
		const byValue = new Map(qd.options.map((o, i) => [o.value, { ...o, index: i + 1 }]));
		for (const v of req.values) {
			const opt = byValue.get(v);
			if (!opt) continue;
			base.answers.push({ label: opt.label, value: opt.value, index: opt.index });
		}
		base.answers.sort((a, b) => a.index - b.index);
	}
	if (req.skipped === true) return { kind: qd.kind, ...(tool ? { tool } : {}), questionText: qd.question, dontKnow: false, answers: [], skipped: true, answeredAt: base.answeredAt };
	if (req.other?.trim()) base.other = req.other.trim();
	if (req.text?.trim()) base.text = req.text.trim();

	if (qd.kind === "quiz") {
		base.correctIndices = qd.correctIndices ?? [];
		base.explanation = qd.explanation;
		base.correct = base.dontKnow ? false : isCorrect(base.answers.map((a) => a.index), qd.correctIndices ?? []);
		if (!base.dontKnow && req.confidence !== undefined) {
			base.confidence = Math.max(0, Math.min(100, Math.round(req.confidence)));
		}
	}
	if (qd.kind === "explain") {
		// Free text is never graded on the client; the model grades it against its commitment.
		base.committed = qd.committedAnswer;
	}
	return base;
}

export function dismissedAnswer(kind: QuestionKind, questionText: string): QuestionAnswerData {
	return {
		kind,
		questionText,
		dontKnow: false,
		answers: [],
		dismissed: true,
		answeredAt: new Date().toISOString(),
	};
}

// Only what the learner added: the tool call already carries everything the model authored.
export function compactAnswerForModel(ad: QuestionAnswerData): Record<string, unknown> {
	if (ad.dismissed) return { kind: ad.kind, dismissed: true };
	if (ad.skipped) return { kind: ad.kind, skipped: true };
	const out: Record<string, unknown> = { kind: ad.kind };
	if (ad.dontKnow) out.dontKnow = true;
	// Callers may pass unvalidated records, so a non-array `answers` is omitted rather than crashing.
	if (ad.optionOrder) out.optionOrder = ad.optionOrder;
	if (Array.isArray(ad.answers) && ad.answers.length > 0)
		out.answers = ad.answers.map((a) => {
			const letter = displayedOptionLetter(ad.optionOrder, a.index);
			return { index: a.index, label: a.label, ...(letter ? { letter } : {}) };
		});
	if (ad.text) out.text = expandCitationsForModel(ad.text);
	if (ad.other) out.other = expandCitationsForModel(ad.other);
	// dontKnow implies incorrect, so `correct` is omitted.
	if (ad.correct !== undefined && !ad.dontKnow) out.correct = ad.correct;
	if (ad.confidence !== undefined) out.confidence = ad.confidence;
	if (ad.thinking) out.thinking = expandCitationsForModel(ad.thinking);
	if (ad.readingThinking) out.thinkingWhileReading = expandCitationsForModel(ad.readingThinking);
	return out;
}
