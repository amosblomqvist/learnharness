/**
 * Official Exam Formula Sheet contracts — pure types, validators, PDF page-range
 * parsing, and strict exam-mode prompt builders. Browser-safe (no Node builtins).
 */

export interface FormulaSheetPage {
	id: string;
	filename: string;
	mimeType: string;
	label?: string;
	sourcePage?: number;
}

export interface MustMemorizeItem {
	id: string;
	/** Short title or topic tag (e.g. "Laplace initial value theorem"). */
	title?: string;
	/** Markdown + LaTeX formula or derivation note. */
	formula: string;
	/** Optional reminder of when to use it or how to derive it from an in-sheet formula. */
	note?: string;
	addedAt: string;
	chatId?: string;
}

export interface FormulaSheet {
	id: string;
	title: string;
	course?: string;
	/** Verbatim Markdown + LaTeX transcription of the official exam formula sheet. */
	markdown: string;
	/** Original scanned/screenshot pages of the formula sheet (for side-by-side verification). */
	pages: FormulaSheetPage[];
	/** Out-of-sheet formulas/identities the learner must memorize or derive for this course. */
	mustMemorize: MustMemorizeItem[];
	createdAt: string;
	updatedAt: string;
}

export interface FormulaSheetSummary {
	id: string;
	title: string;
	course?: string;
	pageCount: number;
	mustMemorizeCount: number;
	hasMarkdown: boolean;
	updatedAt: string;
}

const SHEET_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PAGE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function isFormulaSheetId(value: unknown): value is string {
	return typeof value === "string" && SHEET_ID_RE.test(value);
}

export function isFormulaPageId(value: unknown): value is string {
	return typeof value === "string" && PAGE_ID_RE.test(value);
}

export function toFormulaSheetSummary(sheet: FormulaSheet): FormulaSheetSummary {
	return {
		id: sheet.id,
		title: sheet.title,
		...(sheet.course ? { course: sheet.course } : {}),
		pageCount: sheet.pages.length,
		mustMemorizeCount: sheet.mustMemorize.length,
		hasMarkdown: sheet.markdown.trim().length > 0,
		updatedAt: sheet.updatedAt,
	};
}

export const MAX_PDF_IMPORT_PAGES = 12;

export interface PdfPageTextSample {
	/** 1-based page number. */
	page: number;
	text: string;
}

export type FormulaDetectionMethod = "standalone" | "heading" | "heuristic" | "scanned-fallback" | "manual";

export interface FormulaPageDetectionResult {
	pages: number[];
	method: Exclude<FormulaDetectionMethod, "manual">;
	reason: string;
}

export function isAutoPageSpec(spec: string | undefined | null): boolean {
	const trimmed = (spec ?? "").trim().toLowerCase();
	return trimmed === "" || trimmed === "auto" || trimmed === "自动" || trimmed === "自动识别";
}

const FORMULA_HEADING_RE = new RegExp(
	[
		"\\bformula\\s*sheet\\b",
		"\\bformulae(\\s*sheet)?\\b",
		"\\buseful\\s+formula[es]?\\b",
		"\\breference\\s+formula[es]?\\b",
		"\\bequation\\s*sheet\\b",
		"\\bequations?\\s+and\\s+constants?\\b",
		"\\bphysical\\s+constants?\\b",
		"\\btable\\s+of\\s+(?:laplace|fourier|z[-\\s]?transforms?|integrals?|derivatives?|distributions?|identities)\\b",
		"\\bstandard\\s+normal\\s+(?:distribution\\s+)?table\\b",
		"\\bstatistical\\s+tables?\\b",
		"公式表",
		"常用公式",
		"参考公式",
		"公式栏",
		"常用变换表",
		"拉普拉斯变换表",
		"傅里叶变换表",
		"Z\\s*变换表",
		"标准正态分布表",
		"常用积分表",
		"常用物理常数",
		"数学用表",
		"附表\\s*[一二三四五六七八九十0-9：:]",
	].join("|"),
	"i",
);

const EXAM_QUESTION_RE = new RegExp(
	[
		"(?:^|\\n)\\s*(?:question|problem)\\s+\\d+",
		"(?:^|\\n)\\s*(?:section|part)\\s+[a-z0-9]+\\b",
		"\\[\\s*\\d+\\s*(?:marks?|pts?|points?)\\s*\\]",
		"\\(\\s*\\d+\\s*(?:marks?|pts?|points?)\\s*\\)",
		"answer\\s+all\\s+questions",
		"(?:^|\\n)\\s*[一二三四五六七八九十]+\\s*[、.]\\s*(?:选择|填空|判断|简答|计算|证明|综合|解答)",
		"(?:选择题|填空题|计算题|证明题|解答题|简答题)",
		"（\\s*(?:本大题)?共?\\s*\\d+\\s*分\\s*）",
		"\\(\\s*\\d+\\s*分\\s*\\)",
	].join("|"),
	"im",
);

const MATH_CHAR_RE = /[∫∑∏√∂∇∞≈≠≤≥±×÷∈∉⊂⊃∪∩∧∨¬∀∃∅α-ωΑ-Ω=]/g;

function mathSignalScore(text: string): number {
	const trimmed = text.trim();
	if (trimmed.length < 25) return 0;
	const mathHits = (trimmed.match(MATH_CHAR_RE) ?? []).length;
	const eqHits = (trimmed.match(/=/g) ?? []).length;
	const density = mathHits / Math.max(trimmed.length, 1);
	const questionHits = (trimmed.match(new RegExp(EXAM_QUESTION_RE.source, "gim")) ?? []).length;
	const promptVerbs = (trimmed.match(/\b(calculate|prove\s+that|find\s+the|determine|show\s+that|evaluate|explain\s+why)\b|(?:求|证明|试计算|已知|设)/gi) ?? []).length;
	return density * 100 + Math.min(eqHits, 25) * 0.6 - questionHits * 6 - promptVerbs * 1.4;
}

/**
 * Automatically detect which page(s) of an exam PDF contain the Official Formula Sheet.
 * Works regardless of whether the formula sheet is at the end, front, middle appendix,
 * or provided as a standalone formula-sheet PDF.
 */
export function detectFormulaSheetPages(pages: readonly PdfPageTextSample[]): FormulaPageDetectionResult {
	const sorted = [...pages].sort((a, b) => a.page - b.page);
	const total = sorted.length;
	if (total === 0) {
		return { pages: [], method: "scanned-fallback", reason: "PDF has no readable pages." };
	}

	const headingHits = new Set<number>();
	const questionHits = new Set<number>();
	for (const sample of sorted) {
		const head = sample.text.slice(0, 1200);
		if (FORMULA_HEADING_RE.test(head) || FORMULA_HEADING_RE.test(sample.text)) {
			headingHits.add(sample.page);
		}
		if (EXAM_QUESTION_RE.test(sample.text)) {
			questionHits.add(sample.page);
		}
	}

	const anchorPages = sorted
		.filter((s) => {
			if (!headingHits.has(s.page)) return false;
			if (!questionHits.has(s.page)) return true;
			return FORMULA_HEADING_RE.test(s.text.slice(0, 250));
		})
		.map((s) => s.page);

	if (anchorPages.length > 0) {
		const picked = new Set<number>(anchorPages);
		for (const anchor of anchorPages) {
			const startIdx = sorted.findIndex((s) => s.page === anchor);
			for (let i = startIdx + 1; i < sorted.length && picked.size < MAX_PDF_IMPORT_PAGES; i++) {
				const next = sorted[i]!;
				if (questionHits.has(next.page) && !headingHits.has(next.page)) break;
				if (next.text.trim().length < 15 && !headingHits.has(next.page)) break;
				picked.add(next.page);
			}
		}
		const resultPages = [...picked].sort((a, b) => a - b).slice(0, MAX_PDF_IMPORT_PAGES);
		return {
			pages: resultPages,
			method: "heading",
			reason: `Matched formula-sheet heading on P.${resultPages.join(", ")}`,
		};
	}

	const meanTextLen = sorted.reduce((sum, s) => sum + s.text.trim().length, 0) / total;
	if (total <= 4 && questionHits.size === 0) {
		const all = sorted.map((s) => s.page);
		return {
			pages: all,
			method: meanTextLen < 40 ? "scanned-fallback" : "standalone",
			reason: meanTextLen < 40
				? `Scanned short PDF (${total} page${total > 1 ? "s" : ""}); imported all pages`
				: `Standalone formula sheet PDF (${total} page${total > 1 ? "s" : ""})`,
		};
	}

	if (meanTextLen < 40) {
		const count = Math.min(3, total);
		const trailing = sorted.slice(total - count).map((s) => s.page);
		return {
			pages: trailing,
			method: "scanned-fallback",
			reason: `Scanned PDF without text layer; imported trailing ${count} pages (P.${trailing.join(", ")})`,
		};
	}

	const scored = sorted.map((s) => ({ page: s.page, score: mathSignalScore(s.text), hasQ: questionHits.has(s.page) }));
	const candidates = scored.filter((s) => !s.hasQ && s.score >= 8.5);
	if (candidates.length > 0 && candidates.length <= MAX_PDF_IMPORT_PAGES) {
		const resultPages = candidates.map((c) => c.page);
		return {
			pages: resultPages,
			method: "heuristic",
			reason: `Detected high formula density on P.${resultPages.join(", ")}`,
		};
	}

	const trailingNonQ: number[] = [];
	for (let i = sorted.length - 1; i >= 0 && trailingNonQ.length < 4; i--) {
		const s = sorted[i]!;
		if (questionHits.has(s.page)) break;
		if (s.text.trim().length >= 20) trailingNonQ.unshift(s.page);
	}
	if (trailingNonQ.length > 0) {
		return {
			pages: trailingNonQ,
			method: "heuristic",
			reason: `Detected trailing appendix pages P.${trailingNonQ.join(", ")}`,
		};
	}

	const count = Math.min(2, total);
	const fallback = sorted.slice(total - count).map((s) => s.page);
	return {
		pages: fallback,
		method: "scanned-fallback",
		reason: `No explicit formula-sheet heading found; defaulted to trailing ${count} pages (P.${fallback.join(", ")})`,
	};
}

/**
 * Parse a learner-supplied PDF page specification against a document with `totalPages`.
 * Supported forms:
 * - "last 2" / "-2" -> trailing N pages
 * - "12-13" / "10, 12-14" / "12 13" -> explicit 1-based pages/ranges
 * - "all" / "" -> all pages (up to MAX_PDF_IMPORT_PAGES; empty defaults to last 2 pages)
 */
export function parsePdfPageSpec(
	spec: string,
	totalPages: number,
): { ok: true; pages: number[] } | { ok: false; error: string } {
	if (!Number.isInteger(totalPages) || totalPages < 1) {
		return { ok: false, error: "PDF has no readable pages." };
	}
	const trimmed = spec.trim();
	if (!trimmed) {
		const count = Math.min(2, totalPages);
		const start = totalPages - count + 1;
		return { ok: true, pages: Array.from({ length: count }, (_, i) => start + i) };
	}

	const lower = trimmed.toLowerCase();
	if (lower === "all" || trimmed === "全部") {
		if (totalPages > MAX_PDF_IMPORT_PAGES) {
			return {
				ok: false,
				error: `PDF has ${totalPages} pages (max ${MAX_PDF_IMPORT_PAGES} per import). Specify pages such as "last 2" or "${totalPages - 1}-${totalPages}".`,
			};
		}
		return { ok: true, pages: Array.from({ length: totalPages }, (_, i) => i + 1) };
	}

	const lastMatch = /^(?:last\s*(\d+)|最后\s*(\d+)\s*页?|-(\d+))$/i.exec(trimmed);
	if (lastMatch) {
		const rawCount = Number(lastMatch[1] ?? lastMatch[2] ?? lastMatch[3]);
		if (!Number.isInteger(rawCount) || rawCount < 1) {
			return { ok: false, error: `Invalid trailing page count: "${spec}"` };
		}
		const count = Math.min(rawCount, totalPages);
		if (count > MAX_PDF_IMPORT_PAGES) {
			return { ok: false, error: `Cannot import more than ${MAX_PDF_IMPORT_PAGES} pages at once.` };
		}
		const start = totalPages - count + 1;
		return { ok: true, pages: Array.from({ length: count }, (_, i) => start + i) };
	}

	const picked = new Set<number>();
	const tokens = trimmed.split(/[\s,，;；]+/).filter(Boolean);
	for (const token of tokens) {
		const rangeMatch = /^(\d+)\s*[-–—~]\s*(\d+)$/.exec(token);
		if (rangeMatch) {
			const start = Number(rangeMatch[1]);
			const end = Number(rangeMatch[2]);
			if (start < 1 || end < 1 || start > totalPages || end > totalPages || start > end) {
				return { ok: false, error: `Page range "${token}" is out of bounds (1–${totalPages}).` };
			}
			for (let p = start; p <= end; p++) picked.add(p);
			continue;
		}
		if (/^\d+$/.test(token)) {
			const page = Number(token);
			if (page < 1 || page > totalPages) {
				return { ok: false, error: `Page ${page} is out of bounds (1–${totalPages}).` };
			}
			picked.add(page);
			continue;
		}
		return { ok: false, error: `Could not understand page selector "${token}". Try "last 2" or "${Math.max(1, totalPages - 1)}-${totalPages}".` };
	}

	const pages = [...picked].sort((a, b) => a - b);
	if (pages.length === 0) {
		return { ok: false, error: "Select at least one page." };
	}
	if (pages.length > MAX_PDF_IMPORT_PAGES) {
		return { ok: false, error: `Selected ${pages.length} pages (max ${MAX_PDF_IMPORT_PAGES} per import).` };
	}
	return { ok: true, pages };
}

/** Maximum characters of sheet markdown injected into system prompts to keep context safe. */
const MAX_PROMPT_SHEET_CHARS = 28_000;

function formatSheetBody(sheet: Pick<FormulaSheet, "title" | "course" | "markdown">): string {
	const header = sheet.course ? `${sheet.title} (${sheet.course})` : sheet.title;
	const body = sheet.markdown.trim();
	const clipped = body.length > MAX_PROMPT_SHEET_CHARS
		? `${body.slice(0, MAX_PROMPT_SHEET_CHARS)}\n\n[...Formula sheet truncated for prompt budget; refer to the complete right-hand panel.]`
		: body;
	return [
		`### Bound Official Exam Formula Sheet: ${header}`,
		clipped || "(The bound sheet currently has original page images only, without transcribed text yet.)",
	].join("\n\n");
}

/**
 * Exam-faithful system prompt instructions for prober / teacher / practice agents
 * when a chat is bound to an official exam formula sheet.
 * Placed as a stable trailing prompt block so provider prompt caching stays hot across turns.
 */
export function examFormulaSheetRule(sheet: Pick<FormulaSheet, "title" | "course" | "markdown">): string {
	return [
		"## Official Exam Formula Sheet Mode (Strict Exam Fidelity)",
		"This session is bound to the learner's real **Official Exam Formula Sheet** (shown continuously in the learner's right-hand panel, just like the formula sheet printed at the back of an exam paper). Enforce exam fidelity strictly:",
		"1. **No Narrowed Formula Hints on Questions**: Do **NOT** append a narrowed reference-formula subset beneath `quiz`, `explain`, or `problem` stems. The learner already has the complete official sheet open beside the chat and must practice locating and rearranging the right entry themselves.",
		"2. **Notation & Constant Alignment**: When posing quantitative or derivation questions, prefer the exact symbol conventions, variable names, transform definitions, and physical/mathematical constants printed in the official sheet below.",
		"3. **Strict Anti-Leakage Before Submission**: While a question or practice problem is unanswered, **NEVER** supply any formula that is NOT in the official sheet, **NEVER** point to which specific line/section of the sheet solves the problem, and **NEVER** pre-rearrange an in-sheet formula toward the target unknown (unless the learner explicitly gives up and asks for the full solution).",
		"4. **Post-Answer Exam Debrief Tagging**: After the learner submits an answer (or requests a full solution walkthrough), explicitly break down the formulas used into two clear categories so the learner knows what to memorize before the exam:",
		"   - **In-sheet (lookup & rearrangement)**: Identify which entry in the official formula sheet applies and the key algebraic rearrangement or substitution path.",
		"   - **Out-of-sheet (must memorize or derive)**: Explicitly call out every formula, identity, boundary condition, or constant used that is **NOT** printed in the official sheet, and note whether it should be memorized directly or derived on the spot from an in-sheet entry.",
		"",
		formatSheetBody(sheet),
	].join("\n");
}

/**
 * Anti-leakage exam rule for the side-question companion (`side-chat`)
 * when the parent session is bound to an official exam formula sheet.
 */
export function sideChatExamFormulaRule(sheet: Pick<FormulaSheet, "title" | "course" | "markdown">): string {
	return [
		"## Official Exam Formula Sheet Guardrail (Side Questions)",
		"The parent session is running in **Strict Exam Formula Sheet Mode** with the official exam formula sheet below open in the learner's right panel.",
		"- Match the symbol conventions and definitions in the official sheet when clarifying concepts.",
		"- If the learner is asking while a question or problem is still unanswered: **NEVER** leak out-of-sheet formulas that solve the active question, **NEVER** tell them which exact formula in the sheet to plug in, and **NEVER** rearrange an in-sheet formula for them unless they explicitly say they give up. Guide their reasoning and notation understanding instead.",
		"- Once an answer has been submitted (or for general conceptual review), you may freely distinguish **In-sheet** entries from **Out-of-sheet (must memorize/derive)** items.",
		"",
		formatSheetBody(sheet),
	].join("\n");
}
