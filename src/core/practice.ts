// "Math text" is prose with `$…$` inline math, `$$…$$` display math, `**bold**`
// and `*italic*`, paragraphs split by blank lines. Nothing else.
import type { JobUsage } from "./contracts/jobs.ts";

export type PracticeKind = "quiz" | "exam";
export type QuestionType = "mc" | "multi" | "short" | "free";
export const QUESTION_TYPES: readonly QuestionType[] = ["mc", "multi", "short", "free"];
export const QUESTION_TYPE_LABEL: Record<QuestionType, string> = {
	mc: "Multiple choice",
	multi: "Select all that apply",
	short: "Short answer",
	free: "Free response",
};

export type PracticeStatus = "generating" | "ready" | "grading" | "graded" | "failed";

export interface PracticeTopic {
	label: string;
	claimIds: string[];
}

export interface PracticeFile {
	id: string;
	name: string;
	kind: PracticeFileKind;
	/** Page count for PDFs; 1 for images and text. */
	pages: number;
	bytes: number;
}
export type PracticeFileKind = "pdf" | "image" | "text";

export interface PracticeConfig {
	kind: PracticeKind;
	topics: PracticeTopic[];
	/** Notes, slides or readings to draw from. */
	scope: PracticeFile[];
	/** Only ask about what the scope covers, in its notation. */
	scopeOnly: boolean;
	types: QuestionType[];
	/** A past exam whose style to copy. */
	style: PracticeFile | null;
	instructions: string;
	problems: number;
	/** Exams only; quizzes score one point per problem. */
	totalPoints: number | null;
	/** Exams only; null = untimed. */
	timeLimitMin: number | null;
	/** Problem titles to avoid repeating. */
	avoid?: string[];
}

export interface PracticeProblem {
	/** 1-based. */
	n: number;
	type: QuestionType;
	title: string;
	points: number;
	/** Math text. */
	statement: string;
	/** mc and multi only; math text. */
	choices?: string[];
	/** 0-based choice indices (mc, multi) or the expected answer (short, free). */
	answer: { choices?: number[]; text?: string };
	/** One step per entry, math text. */
	solution: string[];
	claims: string[];
	/** 1–3 short topic keywords; absent on sets written before keywords existed. */
	keywords?: string[];
}

export interface InAppAnswer {
	choices?: number[];
	text?: string;
}

export interface WorkLocation {
	/** Index into submission.files. */
	file: number;
	/** 1-based page within that file. */
	page: number;
	/** Fractions of the page, top-left origin. */
	box?: { x: number; y: number; width: number; height: number };
}

export interface QuestionResult {
	n: number;
	score: number;
	points: number;
	/** What the grader read (math text), or the typed answer. */
	work?: string;
	where?: WorkLocation;
	/** Math text; absent at full marks. */
	wrong?: string;
	/** 1-based solution step the work missed or got wrong. */
	missedStep?: number;
}

export interface PracticeResults {
	score: number;
	total: number;
	gradedAt: string;
	/** Wall time of the grading run. */
	seconds: number;
	questions: QuestionResult[];
}

export interface PracticeSet {
	version: 1;
	id: string;
	title: string;
	kind: PracticeKind;
	createdAt: string;
	updatedAt: string;
	config: PracticeConfig;
	status: PracticeStatus;
	progress?: string;
	/** `during` says which run to try again. */
	error?: { message: string; during: "generating" | "grading" };
	problems: PracticeProblem[];
	/** When the learner first opened a ready exam; the timer's start. */
	startedAt?: string;
	submission?: { files: PracticeFile[]; at: string } | { answers: Record<string, InAppAnswer>; at: string };
	results?: PracticeResults;
	usage: { write?: JobUsage; read?: JobUsage; grade?: JobUsage };
	/** provider:id per role. */
	models?: { write?: string; read?: string; grade?: string };
}

export interface PracticeSummary {
	id: string;
	title: string;
	kind: PracticeKind;
	status: PracticeStatus;
	problems: number;
	score: number | null;
	total: number;
	createdAt: string;
	updatedAt: string;
}

export const PRACTICE_LIMITS = {
	quiz: { problems: [1, 15] },
	exam: { problems: [2, 30], points: [10, 500], minutes: [5, 300] },
} as const;

export function defaultPracticeConfig(kind: PracticeKind = "quiz"): PracticeConfig {
	return {
		kind,
		topics: [],
		scope: [],
		scopeOnly: true,
		types: ["mc", "short", "free"],
		style: null,
		instructions: "",
		problems: kind === "quiz" ? 5 : 6,
		totalPoints: kind === "exam" ? 100 : null,
		timeLimitMin: kind === "exam" ? 75 : null,
	};
}

const clampInt = (v: unknown, lo: number, hi: number, fallback: number) => {
	const n = typeof v === "number" ? Math.round(v) : Number.NaN;
	return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

/** Parses untrusted JSON; errors are shown to the learner. */
export function parsePracticeConfig(raw: unknown): { ok: true; config: PracticeConfig } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object") return { ok: false, error: "Send the practice settings." };
	const r = raw as Record<string, unknown>;
	const kind: PracticeKind = r.kind === "exam" ? "exam" : "quiz";
	const base = defaultPracticeConfig(kind);
	const topics = Array.isArray(r.topics)
		? r.topics.flatMap((t): PracticeTopic[] => {
			if (!t || typeof t !== "object") return [];
			const label = typeof (t as PracticeTopic).label === "string" ? (t as PracticeTopic).label.trim().slice(0, 200) : "";
			const ids = Array.isArray((t as PracticeTopic).claimIds) ? (t as PracticeTopic).claimIds.filter((x): x is string => typeof x === "string").slice(0, 400) : [];
			return label ? [{ label, claimIds: ids }] : [];
		}).slice(0, 30)
		: [];
	const types = Array.isArray(r.types) ? QUESTION_TYPES.filter((t) => (r.types as unknown[]).includes(t)) : [];
	const scope = Array.isArray(r.scope) ? r.scope.filter(isFileRef).slice(0, 12) : [];
	const style = isFileRef(r.style) ? r.style : null;
	if (types.length === 0) return { ok: false, error: "Pick at least one question type." };
	if (topics.length === 0 && scope.length === 0) return { ok: false, error: "Add a topic or some notes to draw from." };
	const limits = PRACTICE_LIMITS[kind];
	const config: PracticeConfig = {
		kind,
		topics,
		scope,
		scopeOnly: scope.length > 0 && r.scopeOnly !== false,
		types,
		style,
		instructions: typeof r.instructions === "string" ? r.instructions.trim().slice(0, 2000) : "",
		problems: clampInt(r.problems, limits.problems[0], limits.problems[1], base.problems),
		totalPoints: kind === "exam" ? clampInt(r.totalPoints, PRACTICE_LIMITS.exam.points[0], PRACTICE_LIMITS.exam.points[1], 100) : null,
		timeLimitMin: kind === "exam" && r.timeLimitMin !== null && r.timeLimitMin !== undefined && r.timeLimitMin !== ""
			? clampInt(r.timeLimitMin, PRACTICE_LIMITS.exam.minutes[0], PRACTICE_LIMITS.exam.minutes[1], 75)
			: null,
	};
	if (Array.isArray(r.avoid)) config.avoid = r.avoid.filter((x): x is string => typeof x === "string").slice(0, 60);
	return { ok: true, config };
}

function isFileRef(v: unknown): v is PracticeFile {
	if (!v || typeof v !== "object") return false;
	const f = v as PracticeFile;
	return typeof f.id === "string" && /^[a-z0-9_-]{6,64}$/i.test(f.id) && typeof f.name === "string" && ["pdf", "image", "text"].includes(f.kind)
		&& typeof f.pages === "number" && typeof f.bytes === "number";
}

export function totalPoints(problems: readonly PracticeProblem[]): number {
	return problems.reduce((s, p) => s + p.points, 0);
}

/** Rounds to half points, within [0, points]. */
export function clampScore(score: number, points: number): number {
	if (!Number.isFinite(score)) return 0;
	return Math.min(points, Math.max(0, Math.round(score * 2) / 2));
}

/** mc is all or nothing; multi scores (right − wrong) / right options, never below zero. */
export function scoreChoice(problem: Pick<PracticeProblem, "type" | "points" | "answer">, picked: readonly number[]): number {
	const correct = new Set(problem.answer.choices ?? []);
	const chosen = new Set(picked);
	if (correct.size === 0) return 0;
	if (problem.type === "mc") return chosen.size === 1 && correct.has([...chosen][0]!) ? problem.points : 0;
	let right = 0;
	let wrong = 0;
	for (const c of chosen) (correct.has(c) ? right++ : wrong++);
	return clampScore((problem.points * Math.max(0, right - wrong)) / correct.size, problem.points);
}

/** Only full marks and zero get a color; partial stays neutral. */
export function scoreTone(score: number, points: number): "full" | "zero" | "partial" {
	if (score >= points) return "full";
	if (score <= 0) return "zero";
	return "partial";
}

export function formatScore(n: number): string {
	return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export const choiceLetter = (i: number) => String.fromCharCode(65 + i);

/** An error for the writer, or null when the problems fit the settings. */
export function validateProblems(problems: readonly PracticeProblem[], config: PracticeConfig, knownClaims?: ReadonlySet<string>): string | null {
	if (problems.length !== config.problems) return `Write exactly ${config.problems} problems (got ${problems.length}).`;
	for (const p of problems) {
		const at = `Problem ${p.n}`;
		if (!config.types.includes(p.type)) return `${at}: type "${p.type}" was not asked for. Use only ${config.types.join(", ")}.`;
		if (!p.statement.trim()) return `${at}: the statement is empty.`;
		if (p.solution.length === 0) return `${at}: give the solution as steps.`;
		const keywords = p.keywords ?? [];
		if (keywords.length < 1 || keywords.length > 3) return `${at}: give 1 to 3 keywords.`;
		if (keywords.some((k) => k.length > 40)) return `${at}: keep each keyword under 40 characters.`;
		if (!(p.points > 0)) return `${at}: points must be positive.`;
		if (p.type === "mc" || p.type === "multi") {
			const n = p.choices?.length ?? 0;
			if (n < 3 || n > 6) return `${at}: give 3 to 6 choices.`;
			const keys = p.answer.choices ?? [];
			if (keys.some((k) => !Number.isInteger(k) || k < 0 || k >= n)) return `${at}: answer.choices must be 0-based indices into choices.`;
			if (p.type === "mc" && keys.length !== 1) return `${at}: multiple choice has exactly one right answer.`;
			if (p.type === "multi" && keys.length < 1) return `${at}: select-all needs at least one right answer.`;
		} else if (!p.answer.text?.trim()) {
			return `${at}: give the expected answer in answer.text.`;
		}
		if (knownClaims) {
			const unknown = p.claims.filter((c) => !knownClaims.has(c));
			if (unknown.length > 0) return `${at}: unknown claim id ${unknown[0]}. Use only ids from the claim list, or none.`;
		}
	}
	if (config.totalPoints !== null && totalPoints(problems) !== config.totalPoints) {
		return `Points must add up to ${config.totalPoints} (they add up to ${totalPoints(problems)}).`;
	}
	return null;
}

/** A keyword at or above this share of its points is a strength; below it, a growth area. */
export const STRENGTH_THRESHOLD = 0.75;

export interface KeywordResult {
	keyword: string;
	earned: number;
	possible: number;
	/** earned ÷ possible, 0–1. */
	share: number;
	/** Problem numbers tagged with this keyword, in order. */
	questions: number[];
}

export interface QuizSummary {
	earned: number;
	possible: number;
	/** earned ÷ possible, 0–1. */
	share: number;
	/** Highest share first. */
	strengths: KeywordResult[];
	/** Lowest share first. */
	growth: KeywordResult[];
}

/** Sets written before keywords existed use each problem's title as its one keyword. */
export function problemKeywords(p: Pick<PracticeProblem, "title" | "keywords">): string[] {
	return p.keywords?.length ? p.keywords : [p.title];
}

/** Points share overall and per keyword; keywords group case-insensitively, labeled by their first spelling. */
export function quizSummary(problems: readonly PracticeProblem[], results: Pick<PracticeResults, "score" | "total" | "questions">): QuizSummary {
	const scores = new Map(results.questions.map((q) => [q.n, q.score]));
	const groups = new Map<string, KeywordResult>();
	for (const p of problems) {
		const earned = scores.get(p.n) ?? 0;
		const seen = new Set<string>();
		for (const raw of problemKeywords(p)) {
			const label = raw.trim();
			const key = label.toLowerCase();
			if (!key || seen.has(key)) continue;
			seen.add(key);
			const g = groups.get(key) ?? { keyword: label, earned: 0, possible: 0, share: 0, questions: [] };
			g.earned += earned;
			g.possible += p.points;
			g.questions.push(p.n);
			groups.set(key, g);
		}
	}
	const all = [...groups.values()].map((g) => ({ ...g, share: g.possible > 0 ? g.earned / g.possible : 0 }));
	const first = (g: KeywordResult) => g.questions[0] ?? 0;
	return {
		earned: results.score,
		possible: results.total,
		share: results.total > 0 ? results.score / results.total : 0,
		strengths: all.filter((g) => g.share >= STRENGTH_THRESHOLD).sort((a, b) => b.share - a.share || first(a) - first(b)),
		growth: all.filter((g) => g.share < STRENGTH_THRESHOLD).sort((a, b) => a.share - b.share || first(a) - first(b)),
	};
}

export function practiceSummary(set: PracticeSet): PracticeSummary {
	return {
		id: set.id,
		title: set.title,
		kind: set.kind,
		status: set.status,
		problems: set.problems.length || set.config.problems,
		score: set.results?.score ?? null,
		total: set.results?.total ?? (set.problems.length ? totalPoints(set.problems) : set.config.totalPoints ?? set.config.problems),
		createdAt: set.createdAt,
		updatedAt: set.updatedAt,
	};
}

export function practiceSubtitle(set: Pick<PracticeSet, "kind" | "problems" | "config">): string {
	const n = set.problems.length || set.config.problems;
	const parts = [`${n} ${n === 1 ? "problem" : "problems"}`];
	if (set.kind === "exam") {
		parts.push(`${set.problems.length ? totalPoints(set.problems) : set.config.totalPoints} points`);
		if (set.config.timeLimitMin) parts.push(`${set.config.timeLimitMin} minutes`);
	}
	return `${parts.join(", ")}. Show all work.`;
}

export type MathTextPiece = { kind: "text" | "inline" | "display"; value: string };

/** `\$` is a literal dollar; an unmatched `$` stays prose. */
export function splitMathText(s: string): MathTextPiece[] {
	const out: MathTextPiece[] = [];
	let text = "";
	let i = 0;
	const flush = () => { if (text) out.push({ kind: "text", value: text }); text = ""; };
	while (i < s.length) {
		if (s[i] === "\\" && s[i + 1] === "$") { text += "$"; i += 2; continue; }
		if (s[i] === "$") {
			const display = s[i + 1] === "$";
			const open = i + (display ? 2 : 1);
			const close = findClose(s, open, display);
			if (close >= 0) {
				flush();
				out.push({ kind: display ? "display" : "inline", value: s.slice(open, close).trim() });
				i = close + (display ? 2 : 1);
				continue;
			}
		}
		text += s[i];
		i++;
	}
	flush();
	return out;
}

function findClose(s: string, from: number, display: boolean): number {
	for (let i = from; i < s.length; i++) {
		if (s[i] === "\\") { i++; continue; }
		if (s[i] === "$") {
			if (!display) return s[i + 1] === "$" ? -1 : i;
			if (s[i + 1] === "$") return i;
		}
	}
	return -1;
}

const TEX_SPECIALS: Record<string, string> = {
	"\\": "\\textbackslash{}", "{": "\\{", "}": "\\}", "#": "\\#", "%": "\\%", "&": "\\&", "_": "\\_",
	"^": "\\textasciicircum{}", "~": "\\textasciitilde{}", "$": "\\$", "<": "\\textless{}", ">": "\\textgreater{}",
};

export function escapeTexText(s: string): string {
	const escaped = s.replace(/[\\{}#%&_^~$<>]/g, (c) => TEX_SPECIALS[c]!);
	return escaped
		.replace(/\*\*(.+?)\*\*/g, "\\textbf{$1}")
		.replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, "$1\\emph{$2}")
		.replace(/"(\S[^"]*?)"/g, "``$1''");
}

export function mathTextToTex(s: string): string {
	return splitMathText(s.replace(/\r\n?/g, "\n"))
		.map((p) => p.kind === "inline" ? `$${p.value}$` : p.kind === "display" ? `\n\\[${p.value}\\]\n` : escapeTexText(p.value).replace(/\n{2,}/g, "\n\n\\par\n"))
		.join("");
}

const ANSWER_SPACE: Record<QuestionType, string> = { mc: "1.5em", multi: "1.5em", short: "6em", free: "16em" };

/** Latin Modern keeps text and math one family, matching KaTeX's Computer Modern in the app. */
export function practiceTex(set: Pick<PracticeSet, "title" | "kind" | "problems" | "config">): string {
	const lines = [
		"\\documentclass[11pt]{article}",
		"\\usepackage[utf8]{inputenc}",
		"\\usepackage[T1]{fontenc}",
		"\\usepackage[margin=1in]{geometry}",
		"\\usepackage{amsmath,amssymb,amsthm,mathtools,bm}",
		"\\usepackage{lmodern}",
		"\\usepackage{enumitem}",
		"\\setlength{\\parindent}{0pt}",
		"\\setlength{\\parskip}{0.5em}",
		"\\pagestyle{plain}",
		"\\begin{document}",
		`{\\Large\\bfseries ${escapeTexText(set.title)}\\par}`,
		"\\vspace{0.3em}",
		`${escapeTexText(practiceSubtitle(set))}\\par`,
		"\\vspace{0.8em}",
		"Name: \\rule{7cm}{0.4pt}\\par",
		"\\vspace{1.2em}",
	];
	for (const p of set.problems) {
		const pts = set.kind === "exam" ? ` (${p.points} ${p.points === 1 ? "point" : "points"})` : "";
		lines.push("\\begin{samepage}");
		lines.push(`\\textbf{${p.n}.}${pts}\\quad ${mathTextToTex(p.statement)}\\par`);
		if (p.type === "multi") lines.push("\\textit{Select all that apply.}\\par");
		if (p.choices?.length) {
			lines.push("\\begin{enumerate}[label=(\\Alph*),itemsep=2pt,topsep=4pt]");
			for (const c of p.choices) lines.push(`\\item ${mathTextToTex(c)}`);
			lines.push("\\end{enumerate}");
		}
		lines.push("\\end{samepage}");
		lines.push(`\\vspace{${ANSWER_SPACE[p.type]}}`);
		lines.push("");
	}
	lines.push("\\end{document}", "");
	return lines.join("\n");
}

export function downloadName(title: string, ext: string): string {
	const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, 80) || "Practice";
	return `${base}.${ext}`;
}

/** Negative once over; null when untimed or not started. */
export function timeLeftMs(set: Pick<PracticeSet, "config" | "startedAt">, now: number): number | null {
	if (!set.config.timeLimitMin || !set.startedAt) return null;
	return Date.parse(set.startedAt) + set.config.timeLimitMin * 60_000 - now;
}

export function formatClock(ms: number): string {
	const total = Math.max(0, Math.ceil(ms / 1000));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const two = (n: number) => String(n).padStart(2, "0");
	return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}
