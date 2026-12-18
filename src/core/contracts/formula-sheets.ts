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

export interface FormulaSheetCourseGroup {
	/** Normalized course name, or empty string for uncategorized sheets. */
	course: string;
	uncategorized: boolean;
	sheets: FormulaSheetSummary[];
}

/** Group formula sheets by course name (sorted alphabetically, uncategorized last). */
export function groupFormulaSheetsByCourse(
	sheets: readonly FormulaSheetSummary[],
): FormulaSheetCourseGroup[] {
	const buckets = new Map<string, FormulaSheetSummary[]>();
	for (const sheet of sheets) {
		const key = sheet.course?.trim() ?? "";
		const list = buckets.get(key) ?? [];
		list.push(sheet);
		buckets.set(key, list);
	}
	return [...buckets.entries()]
		.sort(([a], [b]) => {
			if (!a && !b) return 0;
			if (!a) return 1;
			if (!b) return -1;
			return a.localeCompare(b, undefined, { sensitivity: "base" });
		})
		.map(([course, items]) => ({
			course,
			uncategorized: course === "",
			sheets: items,
		}));
}

/** Deterministic offline merge fallback when combining multiple exam sheets without AI deduplication. */
export function concatenateSheetMarkdown(
	sources: readonly { title: string; markdown: string }[],
): string {
	return sources
		.map((s) => ({ title: s.title.trim(), markdown: s.markdown.trim() }))
		.filter((s) => s.markdown.length > 0)
		.map((s) => `## ${s.title}\n\n${s.markdown}`)
		.join("\n\n---\n\n");
}

export const MAX_PDF_IMPORT_PAGES = 12;
export const MAX_AI_SCAN_PDF_PAGES = 60;

export type FormulaDetectionMethod = "ai-vision" | "manual";

export interface AiLocatedPagesResult {
	pages: number[];
	summary?: string;
}

export function isAutoPageSpec(spec: string | undefined | null): boolean {
	const trimmed = (spec ?? "").trim().toLowerCase();
	return trimmed === "" || trimmed === "auto" || trimmed === "ai" || trimmed === "自动" || trimmed === "自动识别";
}

/**
 * Parse the vision model's JSON response from Stage 1 PDF page triage.
 * Accepts raw JSON, fenced ```json blocks, or an embedded JSON object with `formulaPages`.
 */
export function parseAiLocatedPages(rawText: string, totalPages: number): AiLocatedPagesResult {
	const trimmed = rawText.trim();
	const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
	const candidate = fenced ? fenced[1]!.trim() : trimmed;
	const jsonSlice = candidate.startsWith("{")
		? candidate
		: (() => {
				const start = candidate.indexOf("{");
				const end = candidate.lastIndexOf("}");
				return start >= 0 && end > start ? candidate.slice(start, end + 1) : candidate;
			})();

	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonSlice);
	} catch {
		const arrMatch = /\[[\s\d,]*\]/.exec(candidate);
		if (arrMatch) {
			try {
				parsed = { formulaPages: JSON.parse(arrMatch[0]) };
			} catch {
				throw new Error("AI page-locator returned unreadable output.");
			}
		} else {
			throw new Error("AI page-locator returned unreadable output.");
		}
	}

	if (Array.isArray(parsed)) {
		parsed = { formulaPages: parsed };
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("AI page-locator output must be a JSON object.");
	}
	const record = parsed as Record<string, unknown>;
	const rawPages = Array.isArray(record.formulaPages)
		? record.formulaPages
		: Array.isArray(record.pages)
			? record.pages
			: [];

	const valid = new Set<number>();
	for (const entry of rawPages) {
		const n = typeof entry === "number" ? entry : typeof entry === "string" ? Number(entry.trim()) : NaN;
		if (Number.isInteger(n) && n >= 1 && n <= totalPages) {
			valid.add(n);
		}
	}

	const pages = [...valid].sort((a, b) => a - b).slice(0, MAX_PDF_IMPORT_PAGES);
	const summary = typeof record.summary === "string" && record.summary.trim() ? record.summary.trim() : undefined;
	return { pages, ...(summary ? { summary } : {}) };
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
