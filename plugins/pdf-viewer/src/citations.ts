export const PDF_CITE_HREF_PREFIX = "#pdf-cite";

export interface SessionPdf {
	path: string;
	label: string;
}

export interface PdfCitation {
	file?: string;
	page: number;
	endPage?: number;
	quote?: string;
	label?: string;
}

export interface PdfTextMatch {
	matchIndex: number;
	matchLength: number;
	score: number;
	strategy: "exact" | "normalized" | "fuzzy";
}

/** True when a path refers to a directory (ends with / or \). */
export function isDirectoryReference(value: string): boolean {
	return /[\\/]$/.test(value.trim());
}

/** Split a pre-sliced Lector search snippet around the first case-insensitive
 *  match of `term`, ignoring full-page `matchIndex` offsets. */
export function splitSearchSnippet(
	snippet: string,
	term: string,
): { before: string; match: string; after: string } | null {
	const trimmed = term.trim();
	if (!trimmed) return null;
	const idx = snippet.toLowerCase().indexOf(trimmed.toLowerCase());
	if (idx === -1) return null;
	return {
		before: snippet.slice(0, idx),
		match: snippet.slice(idx, idx + trimmed.length),
		after: snippet.slice(idx + trimmed.length),
	};
}

/** Display basename for a local file path across POSIX and Windows separators. */
export function filePathLabel(filePath: string): string {
	const cleaned = filePath.trim().replace(/[\\/]+$/, "");
	const slash = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
	return slash >= 0 ? cleaned.slice(slash + 1) : cleaned;
}

/** Check whether a string uses rooted local path syntax. */
function isRootedLocalPath(value: string): boolean {
	if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value)) return false;
	return (
		value.startsWith("/") ||
		value.startsWith("~/") ||
		/^[a-z]:[\\/]/i.test(value) ||
		/^\\\\[^\\/]+[\\/][^\\/]+/u.test(value)
	);
}

/** Extract backtick-wrapped rooted file paths from learner message text. */
function extractBacktickFilePaths(text: string): string[] {
	const found: string[] = [];
	const matches = text.matchAll(/(`+)([^`\r\n]+?)\1/g);
	for (const match of matches) {
		const candidate = match[2]!.trim();
		if (isRootedLocalPath(candidate)) found.push(candidate);
	}
	return found;
}

/** True when a path refers to a PDF file (not a directory ending in / or \). */
export function isPdfPath(filePath: string): boolean {
	const trimmed = filePath.trim();
	if (!trimmed || isDirectoryReference(trimmed)) return false;
	return /\.pdf$/i.test(trimmed);
}

/** Build a structured `#pdf-cite?...` markdown link target. */
export function buildPdfCitationHref(cite: {
	file?: string;
	page: number;
	endPage?: number;
	quote?: string;
}): string {
	const params = new URLSearchParams();
	if (cite.file && cite.file.trim()) params.set("file", cite.file.trim());
	params.set("page", String(Math.max(1, Math.floor(cite.page))));
	if (cite.endPage && cite.endPage > cite.page) params.set("endPage", String(Math.floor(cite.endPage)));
	if (cite.quote && cite.quote.trim()) params.set("quote", cite.quote.trim());
	return `${PDF_CITE_HREF_PREFIX}?${params.toString()}`;
}

/** Parse a `#pdf-cite?...` href produced by the agent or markdown preprocessor. */
export function parsePdfCitationHref(href: string | undefined): PdfCitation | null {
	if (!href) return null;
	const trimmed = href.trim();
	if (!trimmed.startsWith(PDF_CITE_HREF_PREFIX)) return null;
	const queryIndex = trimmed.indexOf("?");
	if (queryIndex === -1) return null;
	const params = new URLSearchParams(trimmed.slice(queryIndex + 1));
	const pageRaw = params.get("page") ?? params.get("p");
	if (!pageRaw) return null;
	const page = Number.parseInt(pageRaw, 10);
	if (!Number.isFinite(page) || page < 1) return null;
	const endPageRaw = params.get("endPage");
	const endPageParsed = endPageRaw ? Number.parseInt(endPageRaw, 10) : undefined;
	const endPage =
		endPageParsed !== undefined && Number.isFinite(endPageParsed) && endPageParsed > page
			? endPageParsed
			: undefined;
	const file = (params.get("file") ?? params.get("path") ?? "").trim() || undefined;
	const quote = (params.get("quote") ?? params.get("q") ?? params.get("text") ?? "").trim() || undefined;
	return { file, page, endPage, quote };
}

/** Collect all unique PDF files referenced across native or projected session messages. */
export function collectSessionPdfs(messages: readonly unknown[]): SessionPdf[] {
	const result: SessionPdf[] = [];
	const seen = new Set<string>();

	const add = (raw: unknown) => {
		if (typeof raw !== "string") return;
		const cleaned = raw.trim();
		if (!isPdfPath(cleaned)) return;
		const key = /^[a-z]:[\\/]/i.test(cleaned) ? cleaned.replace(/\\/g, "/").toLowerCase() : cleaned;
		if (seen.has(key)) return;
		seen.add(key);
		result.push({ path: cleaned, label: filePathLabel(cleaned) });
	};

	const scanText = (text: string) => {
		for (const p of extractBacktickFilePaths(text)) add(p);
	};

	for (const entry of messages) {
		if (!entry || typeof entry !== "object") continue;
		const msg = entry as Record<string, unknown>;

		// Native Pi/LhMessage format (`content` + optional `details`)
		if (msg.role === "user") {
			if (typeof msg.content === "string") scanText(msg.content);
			else if (Array.isArray(msg.content)) {
				for (const block of msg.content) {
					if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
						const text = (block as { text?: unknown }).text;
						if (typeof text === "string") scanText(text);
					}
				}
			}
		} else if (msg.role === "assistant" && Array.isArray(msg.content)) {
			for (const block of msg.content) {
				if (!block || typeof block !== "object") continue;
				const b = block as { type?: unknown; arguments?: unknown };
				if (b.type === "toolCall" && b.arguments && typeof b.arguments === "object") {
					const args = b.arguments as { path?: unknown; pdf?: { path?: unknown } };
					add(args.path);
					add(args.pdf?.path);
				}
			}
		} else if (msg.role === "custom" && msg.details && typeof msg.details === "object") {
			const details = msg.details as { kind?: unknown; result?: { path?: unknown }; path?: unknown };
			if (details.kind === "pdf") add(details.result?.path);
			add(details.path);
		}

		// Projected transcript format (`parts`)
		if (Array.isArray(msg.parts)) {
			for (const rawPart of msg.parts) {
				if (!rawPart || typeof rawPart !== "object") continue;
				const part = rawPart as Record<string, unknown>;
				if (msg.role === "user" && part.type === "text" && typeof part.text === "string") {
					scanText(part.text);
				} else if (part.type === "data-subagent-artifact") {
					const data = part.data as { kind?: unknown; result?: { path?: unknown } } | undefined;
					if (data?.kind === "pdf") add(data.result?.path);
				} else if (typeof part.type === "string" && part.type.startsWith("tool-")) {
					const input = part.input as { path?: unknown; pdf?: { path?: unknown } } | null | undefined;
					if (input && typeof input === "object") {
						add(input.path);
						add(input.pdf?.path);
					}
				}
			}
		}
	}

	return result;
}

/** Resolve a citation's `file` hint (basename, relative path, or full path) to a local session PDF path. */
export function resolveSessionPdfPath(
	fileOrPath: string | undefined,
	sessionPdfs: readonly SessionPdf[],
	activePdfPath?: string | null,
): string | null {
	const raw = fileOrPath?.trim();
	if (!raw) {
		if (activePdfPath) return activePdfPath;
		return sessionPdfs[0]?.path ?? null;
	}

	const norm = (s: string) => s.replace(/\\/g, "/").toLowerCase();
	const rawNorm = norm(raw);
	const rawLabel = filePathLabel(raw).toLowerCase();
	const rawStem = rawLabel.replace(/\.pdf$/i, "");

	// 1. Exact path match
	for (const pdf of sessionPdfs) {
		if (pdf.path === raw || norm(pdf.path) === rawNorm) return pdf.path;
	}
	// 2. Exact / case-insensitive basename match
	for (const pdf of sessionPdfs) {
		if (pdf.label.toLowerCase() === rawLabel) return pdf.path;
	}
	// 3. Stem match (e.g., file=attention-is-all-you-need matching attention-is-all-you-need.pdf)
	for (const pdf of sessionPdfs) {
		const pdfStem = pdf.label.toLowerCase().replace(/\.pdf$/i, "");
		if (pdfStem === rawStem) return pdf.path;
	}
	// 4. Suffix path match (e.g., folder/notes.pdf matching /home/user/folder/notes.pdf)
	for (const pdf of sessionPdfs) {
		if (norm(pdf.path).endsWith(`/${rawNorm}`)) return pdf.path;
	}
	// 5. Explicit rooted local PDF path
	if (isRootedLocalPath(raw) && isPdfPath(raw)) {
		return raw;
	}
	// 6. Single-PDF session fallback
	if (sessionPdfs.length === 1) return sessionPdfs[0]!.path;
	return activePdfPath ?? null;
}

// ─── Markdown citation preprocessing ─────────────────────────────────────────

export interface PreprocessPdfCitationsOptions {
	defaultFile?: string;
	/** Convert bare `(p. 12)` / `(pp. 12-14)` / `[p. 12]` references when PDFs are present. */
	enableBarePageCitations?: boolean;
}

function formatCitationLabel(
	file: string | undefined,
	page: number,
	endPage?: number,
	prefixRaw?: string,
): string {
	const prefix = prefixRaw?.trim() ?? "";
	const isGerman = /^(?:S\.|Seiten?)$/i.test(prefix);
	const pagePart = endPage && endPage > page
		? (isGerman ? `S. ${page}–${endPage}` : `pp. ${page}–${endPage}`)
		: (isGerman ? `S. ${page}` : `p. ${page}`);
	if (!file) return pagePart;
	return `${filePathLabel(file)}, ${pagePart}`;
}

function unquote(raw: string): string {
	const trimmed = raw.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("“") && trimmed.endsWith("”")) ||
		(trimmed.startsWith("„") && trimmed.endsWith("“")) ||
		(trimmed.startsWith("„") && trimmed.endsWith("”"))
	) {
		return trimmed.slice(1, -1).trim();
	}
	return trimmed;
}

// Multilingual page markers: English (p., pp., page, pages), German (S., Seite, Seiten), Spanish/etc. (pág., págs.)
const PAGE_MARKER = "(pp?\\.|pages?|S\\.|Seiten?|pág(?:s)?\\.)";

// 1. Bracketed quoted citations: [filename.pdf, p. 12: "quote"], [S. 13: "quote"], [p. 12: "quote"]
const BRACKET_QUOTED_CITE_RE = new RegExp(
	`\\[(?:([^\\]\\n,"“”„]+?\\.pdf)\\s*,\\s*)?${PAGE_MARKER}\\s*(\\d+)(?:\\s*[-–—]\\s*(\\d+))?\\s*(?::|,)\\s*(?:"([^"\\n]{2,260})"|“([^”\\n]{2,260})”|„([^“”\\n]{2,260})[“”])\\](?!\\()`,
	"gi",
);

// 2. Parenthetical quoted citations: (filename.pdf, p. 12: "quote"), (S. 13, "quote")
const PAREN_QUOTED_CITE_RE = new RegExp(
	`\\((?:([^()\\n,"“”„]+?\\.pdf)\\s*,\\s*)?${PAGE_MARKER}\\s*(\\d+)(?:\\s*[-–—]\\s*(\\d+))?\\s*(?::|,)\\s*(?:"([^"\\n]{2,260})"|“([^”\\n]{2,260})”|„([^“”\\n]{2,260})[“”])\\)`,
	"gi",
);

// 3. Bare parenthetical or bracketed page citations: (p. 12), (S. 13), (S. 13 f.), (vgl. S. 13), (Seite 13), (pp. 12-14), (paper.pdf, S. 13), [p. 12], [S. 13]
const BARE_PAREN_CITE_RE = new RegExp(
	`\\((?:(?:vgl\\.|siehe|see|cf\\.)\\s+)?(?:([^()\\n,"“”„]+?\\.pdf)\\s*,\\s*)?${PAGE_MARKER}\\s*(\\d+)(?:\\s*[-–—]\\s*(\\d+))?(?:\\s*ff?\\.)?\\)`,
	"gi",
);
const BARE_BRACKET_CITE_RE = new RegExp(
	`\\[(?:(?:vgl\\.|siehe|see|cf\\.)\\s+)?(?:([^\\]\\n,"“”„]+?\\.pdf)\\s*,\\s*)?${PAGE_MARKER}\\s*(\\d+)(?:\\s*[-–—]\\s*(\\d+))?(?:\\s*ff?\\.)?\\](?!\\()`,
	"gi",
);

function rewriteProseChunk(chunk: string, options: PreprocessPdfCitationsOptions): string {
	const defaultFile = options.defaultFile;

	const replaceMatch = (
		_full: string,
		fileRaw: string | undefined,
		markerRaw: string,
		pageRaw: string,
		endPageRaw: string | undefined,
		quoteA?: string,
		quoteB?: string,
		quoteC?: string,
	): string => {
		const page = Number.parseInt(pageRaw, 10);
		if (!Number.isFinite(page) || page < 1) return _full;
		const endPage = endPageRaw ? Number.parseInt(endPageRaw, 10) : undefined;
		const validEnd = endPage !== undefined && Number.isFinite(endPage) && endPage > page ? endPage : undefined;
		const file = fileRaw?.trim() || defaultFile;
		const quote = unquote(quoteA ?? quoteB ?? quoteC ?? "") || undefined;
		const label = formatCitationLabel(fileRaw?.trim(), page, validEnd, markerRaw);
		const href = buildPdfCitationHref({ file, page, endPage: validEnd, quote });
		return `[${label}](${href})`;
	};

	let out = chunk.replace(BRACKET_QUOTED_CITE_RE, replaceMatch);
	out = out.replace(PAREN_QUOTED_CITE_RE, replaceMatch);
	if (options.enableBarePageCitations) {
		out = out.replace(BARE_PAREN_CITE_RE, (full, fileRaw, markerRaw, pageRaw, endPageRaw) =>
			replaceMatch(full, fileRaw, markerRaw, pageRaw, endPageRaw),
		);
		out = out.replace(BARE_BRACKET_CITE_RE, (full, fileRaw, markerRaw, pageRaw, endPageRaw) =>
			replaceMatch(full, fileRaw, markerRaw, pageRaw, endPageRaw),
		);
	}
	return out;
}

/**
 * Rewrite shorthand inline PDF citations into structured `#pdf-cite?...` markdown
 * links while skipping fenced code blocks, inline code spans, math spans, and
 * existing markdown links `[...](...)`.
 */
export function preprocessPdfCitations(
	markdown: string,
	options: PreprocessPdfCitationsOptions = {},
): string {
	if (!markdown) return markdown;
	// Fast exit: nothing that looks like a page citation or #pdf-cite link.
	if (
		!markdown.includes(PDF_CITE_HREF_PREFIX) &&
		!/(?:^|[^\w])(?:pp?\.|pages?|S\.|Seiten?|pág(?:s)?\.)\s*\d+/i.test(markdown)
	) {
		return markdown;
	}

	const out: string[] = [];
	let i = 0;
	let plainStart = 0;
	const n = markdown.length;

	const flushPlain = (end: number) => {
		if (end > plainStart) {
			out.push(rewriteProseChunk(markdown.slice(plainStart, end), options));
		}
	};

	while (i < n) {
		const atLineStart = i === 0 || markdown[i - 1] === "\n";

		// 1. Fenced code block (``` or ~~~)
		if (atLineStart) {
			const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(markdown.slice(i));
			if (fenceMatch) {
				flushPlain(i);
				const fenceChar = fenceMatch[1]![0]!;
				const fenceLen = fenceMatch[1]!.length;
				const firstNewline = markdown.indexOf("\n", i);
				if (firstNewline === -1) {
					out.push(markdown.slice(i));
					return out.join("");
				}
				let pos = firstNewline + 1;
				const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*(?:\\r?\\n|$)`);
				while (pos < n) {
					const nl = markdown.indexOf("\n", pos);
					const lineEnd = nl === -1 ? n : nl + 1;
					if (closeRe.test(markdown.slice(pos, lineEnd))) {
						pos = lineEnd;
						break;
					}
					pos = lineEnd;
				}
				out.push(markdown.slice(i, pos));
				i = pos;
				plainStart = i;
				continue;
			}
		}

		const ch = markdown[i]!;

		// 2. Inline code span (`...`)
		if (ch === "`") {
			let run = 1;
			while (i + run < n && markdown[i + run] === "`") run++;
			const delim = "`".repeat(run);
			const closeIdx = markdown.indexOf(delim, i + run);
			if (closeIdx !== -1) {
				flushPlain(i);
				const end = closeIdx + run;
				out.push(markdown.slice(i, end));
				i = end;
				plainStart = i;
				continue;
			}
			i += run;
			continue;
		}

		// 3. Math spans ($$...$$ or $...$)
		if (ch === "$" && (i === 0 || markdown[i - 1] !== "\\")) {
			if (markdown[i + 1] === "$") {
				const closeIdx = markdown.indexOf("$$", i + 2);
				if (closeIdx !== -1) {
					flushPlain(i);
					const end = closeIdx + 2;
					out.push(markdown.slice(i, end));
					i = end;
					plainStart = i;
					continue;
				}
			} else {
				let j = i + 1;
				while (j < n) {
					if (markdown[j] === "\n") break;
					if (markdown[j] === "$" && markdown[j - 1] !== "\\") {
						flushPlain(i);
						const end = j + 1;
						out.push(markdown.slice(i, end));
						i = end;
						plainStart = i;
						break;
					}
					j++;
				}
				if (plainStart === i && j < n && markdown[j] === "$") continue;
			}
		}

		// 4. Existing markdown links `[...](...)` — never rewrite inside link text or external hrefs,
		//    but canonicalize `#pdf-cite?...` hrefs so unescaped spaces/parens in LLM-emitted quotes
		//    still parse cleanly as CommonMark links.
		if (ch === "[") {
			const closeBracket = markdown.indexOf("]", i + 1);
			if (closeBracket !== -1 && markdown[closeBracket + 1] === "(") {
				let depth = 1;
				let j = closeBracket + 2;
				while (j < n && depth > 0) {
					if (markdown[j] === "\\") {
						j += 2;
						continue;
					}
					if (markdown[j] === "(") depth++;
					else if (markdown[j] === ")") depth--;
					j++;
				}
				if (depth === 0) {
					flushPlain(i);
					const label = markdown.slice(i + 1, closeBracket);
					const rawHref = markdown.slice(closeBracket + 2, j - 1).trim();
					if (rawHref.startsWith(PDF_CITE_HREF_PREFIX)) {
						const parsed = parsePdfCitationHref(rawHref);
						if (parsed) {
							const canonical = buildPdfCitationHref({
								file: parsed.file ?? options.defaultFile,
								page: parsed.page,
								endPage: parsed.endPage,
								quote: parsed.quote,
							});
							out.push(`[${label}](${canonical})`);
							i = j;
							plainStart = i;
							continue;
						}
					}
					out.push(markdown.slice(i, j));
					i = j;
					plainStart = i;
					continue;
				}
			}
		}

		i++;
	}

	flushPlain(n);
	return out.join("");
}

// ─── PDF page text matching for Anara-style passage highlighting ─────────────

const LIGATURES: Record<string, string> = {
	"\uFB00": "ff",
	"\uFB01": "fi",
	"\uFB02": "fl",
	"\uFB03": "ffi",
	"\uFB04": "ffl",
	"\uFB05": "st",
	"\uFB06": "st",
};

interface NormalizedWithMap {
	norm: string;
	/** For each index k in `norm`, the inclusive start offset in the original string. */
	origStart: number[];
	/** For each index k in `norm`, the exclusive end offset in the original string. */
	origEnd: number[];
}

function normalizeChar(ch: string): string {
	if (ch in LIGATURES) return LIGATURES[ch]!;
	if (ch === "\u2018" || ch === "\u2019" || ch === "\u2032" || ch === "\u2039" || ch === "\u203A") return "'";
	if (ch === "\u201C" || ch === "\u201D" || ch === "\u201E" || ch === "\u2033" || ch === "\u00AB" || ch === "\u00BB") return '"';
	if (ch === "\u2011" || ch === "\u2012" || ch === "\u2013" || ch === "\u2014" || ch === "\u2212") return "-";
	if (ch === "\u00AD" || ch === "\u200B" || ch === "\uFEFF") return ""; // soft hyphen / zero-width space
	// Strip combining diacritics after NFD decomposition for tolerant matching
	const decomposed = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
	return decomposed.toLowerCase();
}

export interface FindTextMatchOptions {
	/**
	 * Raw character offsets in `pageText` where PDF.js reported an end-of-line
	 * (`item.hasEOL === true`). Because `calculateHighlightRects` indexes into
	 * verbatim concatenated `item.str` chunks (which often lack spaces between
	 * wrapped lines), passing these offsets prevents wrapped words from gluing
	 * together and allows hyphenated line wraps to de-hyphenate cleanly.
	 */
	lineBreakOffsets?: ReadonlySet<number>;
	/**
	 * Optional surrounding chat sentence/clause used internally to disambiguate
	 * short quotes that occur multiple times on the same PDF page (e.g. both in
	 * a heading/caption and in the body paragraph).
	 */
	contextHint?: string;
}

function buildNormalizedText(raw: string, lineBreakOffsets?: ReadonlySet<number>): NormalizedWithMap {
	const chars: string[] = [];
	const origStart: number[] = [];
	const origEnd: number[] = [];
	let prevSpace = true;
	let skipLineBreakAt = -1;

	for (let i = 0; i < raw.length; i++) {
		if (lineBreakOffsets?.has(i) && i !== skipLineBreakAt && !prevSpace) {
			chars.push(" ");
			origStart.push(i);
			origEnd.push(i);
			prevSpace = true;
		}
		const ch = raw[i]!;
		if (/\s/.test(ch)) {
			if (!prevSpace) {
				chars.push(" ");
				origStart.push(i);
				origEnd.push(i + 1);
				prevSpace = true;
			}
			continue;
		}
		// Skip hyphen directly followed by whitespace or a PDF line break (line-wrap hyphenation)
		if (ch === "-" && ((i + 1 < raw.length && /\s/.test(raw[i + 1]!)) || lineBreakOffsets?.has(i + 1))) {
			if (lineBreakOffsets?.has(i + 1)) skipLineBreakAt = i + 1;
			continue;
		}
		const mapped = normalizeChar(ch);
		if (!mapped) continue;
		for (let k = 0; k < mapped.length; k++) {
			chars.push(mapped[k]!);
			origStart.push(i);
			origEnd.push(i + 1);
			prevSpace = false;
		}
	}

	if (chars.length > 0 && chars[chars.length - 1] === " ") {
		chars.pop();
		origStart.pop();
		origEnd.pop();
	}

	return { norm: chars.join(""), origStart, origEnd };
}

function buildAlnumStream(raw: string): NormalizedWithMap {
	const chars: string[] = [];
	const origStart: number[] = [];
	const origEnd: number[] = [];
	for (let i = 0; i < raw.length; i++) {
		const mapped = normalizeChar(raw[i]!);
		for (let k = 0; k < mapped.length; k++) {
			const c = mapped[k]!;
			if (/[\p{L}\p{N}]/u.test(c)) {
				chars.push(c);
				origStart.push(i);
				origEnd.push(i + 1);
			}
		}
	}
	return { norm: chars.join(""), origStart, origEnd };
}

interface WordToken {
	word: string;
	origStart: number;
	origEnd: number;
}

function tokenizeWords(raw: string, lineBreakOffsets?: ReadonlySet<number>): WordToken[] {
	const tokens: WordToken[] = [];
	let cur = "";
	let start = -1;
	let end = -1;
	let skipLineBreakAt = -1;

	const flush = () => {
		if (cur.length > 0 && start >= 0) {
			tokens.push({ word: cur, origStart: start, origEnd: end });
		}
		cur = "";
		start = -1;
		end = -1;
	};

	for (let i = 0; i < raw.length; i++) {
		if (lineBreakOffsets?.has(i) && i !== skipLineBreakAt) {
			flush();
		}
		const ch = raw[i]!;
		if (ch === "-" && cur.length > 0 && lineBreakOffsets?.has(i + 1)) {
			skipLineBreakAt = i + 1;
			continue;
		}
		const mapped = normalizeChar(ch);
		if (/[\p{L}\p{N}]/u.test(mapped)) {
			if (start === -1) start = i;
			cur += mapped.replace(/[^\p{L}\p{N}]/gu, "");
			end = i + 1;
		} else {
			flush();
		}
	}
	flush();
	return tokens;
}

/** Lightweight multilingual stopword list for Strategy 4 content-word matching. */
const CITATION_STOPWORDS = new Set([
	"the", "a", "an", "of", "to", "in", "on", "for", "and", "or", "is", "are",
	"was", "were", "be", "been", "being", "by", "with", "from", "that", "this",
	"these", "those", "its", "it", "as", "at", "into", "than", "then", "when",
	"where", "which", "who", "der", "die", "das", "ein", "eine", "eines",
	"einem", "einen", "und", "oder", "von", "zu", "im", "am", "auf", "mit",
	"fur", "ist", "sind", "war", "waren", "als", "bei", "dem", "den", "des",
	"dass", "sich", "nicht", "auch",
]);

function tokensRoughlyEqual(a: string, b: string): boolean {
	if (a === b) return true;
	const minLen = Math.min(a.length, b.length);
	const maxLen = Math.max(a.length, b.length);
	if (minLen < 4 || maxLen - minLen > 3) return false;
	// Simple English/German plural & inflectional suffixes (e.g. cost/costs, threshold/thresholds)
	if (a + "s" === b || b + "s" === a || a + "es" === b || b + "es" === a || a + "en" === b || b + "en" === a) {
		return true;
	}
	if (minLen >= 5) {
		let common = 0;
		while (common < minLen && a[common] === b[common]) common++;
		if (common >= Math.max(5, maxLen - 3)) return true;
	}
	return false;
}

function computePageTokenFreq(pTokens: readonly WordToken[]): Map<string, number> {
	const freq = new Map<string, number>();
	for (const t of pTokens) {
		freq.set(t.word, (freq.get(t.word) ?? 0) + 1);
	}
	return freq;
}

function tokenIdfWeight(word: string, freq: ReadonlyMap<string, number>): number {
	const count = freq.get(word) ?? 1;
	// 1 occurrence => 1.0; 2 => 0.63; 5 => 0.39; 10 => 0.28
	return 1 / Math.log2(1 + count);
}

/** Disambiguate when a short quote matches multiple occurrences on the same page. */
function pickBestOccurrence(
	pageText: string,
	candidates: ReadonlyArray<{ start: number; end: number }>,
	lineBreakOffsets?: ReadonlySet<number>,
	contextHint?: string,
): { start: number; end: number } {
	if (candidates.length <= 1) return candidates[0]!;
	const pTokens = tokenizeWords(pageText, lineBreakOffsets);
	const freq = computePageTokenFreq(pTokens);

	const hintContent: string[] = [];
	if (contextHint && contextHint.trim().length >= 8) {
		for (const tok of tokenizeWords(contextHint).map((t) => t.word)) {
			if (tok.length < 4 || CITATION_STOPWORDS.has(tok)) continue;
			if (!hintContent.some((e) => tokensRoughlyEqual(e, tok))) hintContent.push(tok);
		}
	}

	let best = candidates[0]!;
	let bestScore = -1;

	for (const cand of candidates) {
		const winStart = Math.max(0, cand.start - 140);
		const winEnd = Math.min(pageText.length, cand.end + 160);
		const winSlice = pageText.slice(winStart, winEnd);
		const winTokens = tokenizeWords(winSlice);
		const candRelMid = (cand.start + cand.end) / 2 - winStart;

		// Tight same-sentence slice (does not bleed across paragraph breaks or other sentences)
		const expanded = expandMatchToSentenceBounds(
			pageText,
			{ matchIndex: cand.start, matchLength: cand.end - cand.start, score: 1, strategy: "exact" },
			lineBreakOffsets,
		);
		const sentStart = expanded.matchIndex;
		const sentEnd = expanded.matchIndex + expanded.matchLength;

		let score = 0;
		if (hintContent.length > 0) {
			const matched = new Set<number>();
			for (const wt of winTokens) {
				const idx = hintContent.findIndex((hw, i) => !matched.has(i) && tokensRoughlyEqual(hw, wt.word));
				if (idx !== -1) {
					matched.add(idx);
					const absPos = winStart + wt.origStart;
					const inSameSentence = absPos >= sentStart && absPos <= sentEnd;
					const dist = Math.abs(wt.origStart - candRelMid);
					const proximity = inSameSentence ? 1.5 : 0.45 / (1 + dist / 60);
					score += tokenIdfWeight(wt.word, freq) * proximity * (1 + Math.min(0.4, wt.word.length / 20));
				}
			}
		}

		// Prefer occurrences inside real body sentences over short standalone headings
		const sentLen = sentEnd - sentStart;
		if (sentLen > cand.end - cand.start + 15 && /[.!?]/.test(pageText.slice(sentStart, sentEnd))) {
			score += 0.35;
		}

		if (score > bestScore) {
			bestScore = score;
			best = cand;
		}
	}

	return best;
}

/**
 * Locate a cited passage inside a PDF page's raw concatenated PDF.js text
 * (`item.str` joined verbatim, matching Lector's `calculateHighlightRects`).
 */
export function findTextMatchOnPage(
	pageText: string,
	query: string,
	options: FindTextMatchOptions = {},
): PdfTextMatch | null {
	const trimmedQuery = query.trim();
	if (!pageText || !trimmedQuery) return null;
	const { lineBreakOffsets, contextHint } = options;

	// 1. Fast exact case-insensitive match (disambiguating repeated occurrences when contextHint is available)
	const lowerPage = pageText.toLowerCase();
	const lowerQuery = trimmedQuery.toLowerCase();
	if (lowerPage.length === pageText.length && lowerQuery.length === trimmedQuery.length) {
		const hits: Array<{ start: number; end: number }> = [];
		let pos = 0;
		while (hits.length < 8) {
			const idx = lowerPage.indexOf(lowerQuery, pos);
			if (idx === -1) break;
			hits.push({ start: idx, end: idx + trimmedQuery.length });
			pos = idx + Math.max(1, trimmedQuery.length);
		}
		if (hits.length > 0) {
			const chosen = pickBestOccurrence(pageText, hits, lineBreakOffsets, contextHint);
			return { matchIndex: chosen.start, matchLength: chosen.end - chosen.start, score: 1, strategy: "exact" };
		}
	}

	// 2. Normalized whitespace/punctuation/ligature/line-break match
	const normPage = buildNormalizedText(pageText, lineBreakOffsets);
	const normQuery = buildNormalizedText(trimmedQuery).norm;
	if (normQuery.length >= 2) {
		const hits: Array<{ start: number; end: number }> = [];
		let pos = 0;
		while (hits.length < 8) {
			const idx = normPage.norm.indexOf(normQuery, pos);
			if (idx === -1) break;
			hits.push({
				start: normPage.origStart[idx]!,
				end: normPage.origEnd[idx + normQuery.length - 1]!,
			});
			pos = idx + Math.max(1, normQuery.length);
		}
		if (hits.length > 0) {
			const chosen = pickBestOccurrence(pageText, hits, lineBreakOffsets, contextHint);
			return { matchIndex: chosen.start, matchLength: chosen.end - chosen.start, score: 0.96, strategy: "normalized" };
		}
	}

	// 2b. Space-and-punctuation-agnostic alphanumeric match (handles PDF items glued without spaces across lines)
	const alnumPage = buildAlnumStream(pageText);
	const alnumQuery = buildAlnumStream(trimmedQuery).norm;
	if (alnumQuery.length >= 4) {
		const idx = alnumPage.norm.indexOf(alnumQuery);
		if (idx !== -1) {
			const start = alnumPage.origStart[idx]!;
			const end = alnumPage.origEnd[idx + alnumQuery.length - 1]!;
			return { matchIndex: start, matchLength: end - start, score: 0.92, strategy: "normalized" };
		}
	}

	// 3. Fuzzy ordered token-window match (handles minor ellipses, inflections, or slight quoting drift)
	const qTokens = tokenizeWords(trimmedQuery).map((t) => t.word);
	const pTokens = tokenizeWords(pageText, lineBreakOffsets);
	if (qTokens.length >= 2 && pTokens.length > 0) {
		const maxWindow = Math.min(pTokens.length, Math.max(qTokens.length * 2, qTokens.length + 6));
		let bestScore = 0;
		let bestStart = -1;
		let bestEnd = -1;

		for (let i = 0; i < pTokens.length; i++) {
			const startWord = pTokens[i]!.word;
			const firstQIdx = qTokens.findIndex((qt) => tokensRoughlyEqual(qt, startWord));
			if (firstQIdx === -1) continue;
			// Ordered greedy subsequence scan starting from `firstQIdx` so slight prefix drift still matches
			let qi = firstQIdx;
			let matched = 0;
			let lastMatchedIdx = i;
			const limit = Math.min(pTokens.length, i + maxWindow);
			for (let j = i; j < limit && qi < qTokens.length; j++) {
				const w = pTokens[j]!.word;
				// Advance qi to find w within a small lookahead
				let foundAt = -1;
				for (let k = qi; k < Math.min(qTokens.length, qi + 4); k++) {
					if (tokensRoughlyEqual(qTokens[k]!, w)) {
						foundAt = k;
						break;
					}
				}
				if (foundAt !== -1) {
					matched++;
					qi = foundAt + 1;
					lastMatchedIdx = j;
				}
			}
			const recall = matched / qTokens.length;
			const spanLen = lastMatchedIdx - i + 1;
			const density = matched / spanLen;
			const score = recall * 0.75 + density * 0.25;
			if (recall >= 0.5 && matched >= 2 && score > bestScore) {
				bestScore = score;
				bestStart = pTokens[i]!.origStart;
				bestEnd = pTokens[lastMatchedIdx]!.origEnd;
			}
		}

		if (bestStart >= 0 && bestEnd > bestStart) {
			return {
				matchIndex: bestStart,
				matchLength: bestEnd - bestStart,
				score: Number(bestScore.toFixed(3)),
				strategy: "fuzzy",
			};
		}
	}

	// 4. Content-word bag/window fallback (handles paraphrased quotes with reordered words,
	//    plural/inflection changes, or extra stopwords while rejecting unrelated pages).
	const qContent: string[] = [];
	for (const tok of qTokens) {
		if (tok.length < 2 || CITATION_STOPWORDS.has(tok)) continue;
		if (!qContent.some((existing) => tokensRoughlyEqual(existing, tok))) {
			qContent.push(tok);
		}
	}
	if (qContent.length >= 2 && pTokens.length > 0) {
		const maxSpan = Math.min(pTokens.length, Math.max(14, qContent.length * 4));
		let bestScore = 0;
		let bestStart = -1;
		let bestEnd = -1;

		for (let i = 0; i < pTokens.length; i++) {
			const firstIdx = qContent.findIndex((qw) => tokensRoughlyEqual(qw, pTokens[i]!.word));
			if (firstIdx === -1) continue;

			const matchedSet = new Set<number>([firstIdx]);
			let lastMatchedIdx = i;
			let maxWordLen = pTokens[i]!.word.length;
			let totalMatchedWordLen = pTokens[i]!.word.length;
			const limit = Math.min(pTokens.length, i + maxSpan);

			for (let j = i + 1; j < limit && matchedSet.size < qContent.length; j++) {
				const w = pTokens[j]!.word;
				const qIdx = qContent.findIndex((qw, idx) => !matchedSet.has(idx) && tokensRoughlyEqual(qw, w));
				if (qIdx !== -1) {
					matchedSet.add(qIdx);
					lastMatchedIdx = j;
					if (w.length > maxWordLen) maxWordLen = w.length;
					totalMatchedWordLen += w.length;
				}
			}

			const matchedCount = matchedSet.size;
			const contentRecall = matchedCount / qContent.length;
			if (matchedCount < 2 || contentRecall < 0.6 || maxWordLen < 4) continue;

			const spanLen = lastMatchedIdx - i + 1;
			const density = matchedCount / spanLen;
			const avgWordLen = totalMatchedWordLen / matchedCount;
			const specificity = Math.min(1, avgWordLen / 8);
			const score = contentRecall * 0.65 + density * 0.2 + specificity * 0.15;
			if (score > bestScore) {
				bestScore = score;
				bestStart = pTokens[i]!.origStart;
				bestEnd = pTokens[lastMatchedIdx]!.origEnd;
			}
		}

		if (bestStart >= 0 && bestEnd > bestStart) {
			return {
				matchIndex: bestStart,
				matchLength: bestEnd - bestStart,
				score: Number(bestScore.toFixed(3)),
				strategy: "fuzzy",
			};
		}
	}

	// 5. Ellipsis-segment fallback (handles direct quotes containing `...`, `…`, or `[...]`)
	if (/(?:\[\s*(?:\.{2,3}|…)\s*\]|\.{3,}|…)/.test(trimmedQuery)) {
		const segments = trimmedQuery
			.split(/(?:\[\s*(?:\.{2,3}|…)\s*\]|\.{3,}|…)/)
			.map((s) => s.trim())
			.filter((s) => s.length >= 12 || tokenizeWords(s).length >= 3)
			.sort((a, b) => b.length - a.length);
		for (const seg of segments) {
			const subMatch = findTextMatchOnPage(pageText, seg, options);
			if (subMatch) return subMatch;
		}
	}

	return null;
}

const SENTENCE_ABBREV_RE =
	/(?:^|[\s([„"'])(?:z\.\s*B|d\.\s*h|u\.\s*a|bzw|vgl|ca|etc|e\.\s*g|i\.\s*e|vs|Dr|Prof|Fig|Tab|Abb|Kap|Nr|No|Vol|Eq|Sec|Abs|Art|S|p|pp)$/i;

function isSentenceTerminatorAt(pageText: string, idx: number, lineBreakOffsets?: ReadonlySet<number>): boolean {
	const ch = pageText[idx];
	if (ch !== "." && ch !== "!" && ch !== "?") return false;

	// Check what follows the punctuation (allow closing quotes/brackets before space or PDF line break)
	let afterIdx = idx + 1;
	while (afterIdx < pageText.length && /["”’)\]]/.test(pageText[afterIdx]!)) afterIdx++;
	const followedByBoundary =
		afterIdx >= pageText.length ||
		/\s/.test(pageText[afterIdx]!) ||
		Boolean(lineBreakOffsets?.has(afterIdx));
	if (!followedByBoundary) return false;

	if (ch === ".") {
		// Skip decimals / version or section numbers like `0.696` or `3.1`
		const prevChar = idx > 0 ? pageText[idx - 1]! : "";
		const nextChar = idx + 1 < pageText.length ? pageText[idx + 1]! : "";
		if (/\d/.test(prevChar) && /\d/.test(nextChar)) return false;
		// Skip numbered list / section prefixes like `3. ` or `3.1 ` followed by text
		const beforeShort = pageText.slice(Math.max(0, idx - 16), idx);
		if (/(?:^|\s)\d{1,3}$/.test(beforeShort) && !lineBreakOffsets?.has(afterIdx)) return false;
		// Skip first period of multi-part single-letter abbreviations (`z. B.`, `d. h.`, `u. a.`, `e. g.`, `i. e.`)
		if (
			/(?:^|[\s([„"'])[A-Za-zÄÖÜäöü]$/.test(beforeShort) &&
			/^\s*[A-Za-zÄÖÜäöü]\./.test(pageText.slice(idx + 1, idx + 5))
		) {
			return false;
		}
		// Skip common German/English abbreviations (`z. B.`, `e.g.`, `Fig.`, `S.`, etc.)
		if (SENTENCE_ABBREV_RE.test(beforeShort)) return false;
	}

	return true;
}

/**
 * Expand a matched snippet cleanly to its enclosing full sentence(s) while respecting
 * PDF.js `lineBreakOffsets` (so `...Satzende.Der nächste...` is recognized even without
 * a space), skipping abbreviations/decimals, and stopping at bullet markers.
 */
export function expandMatchToSentenceBounds(
	pageText: string,
	match: PdfTextMatch,
	lineBreakOffsets?: ReadonlySet<number>,
): PdfTextMatch {
	const origStart = Math.max(0, match.matchIndex);
	const origEnd = Math.min(pageText.length, match.matchIndex + match.matchLength);
	if (origEnd <= origStart) return match;

	// Walk backwards up to 240 chars to the start of the sentence
	const minSearch = Math.max(0, origStart - 240);
	let start = origStart;
	let foundStartBoundary = false;

	for (let i = origStart - 1; i >= minSearch; i--) {
		const ch = pageText[i]!;
		if (ch === "•" || ch === "▪" || ch === "◦" || ch === "‣" || ch === "\n") {
			start = i + 1;
			foundStartBoundary = true;
			break;
		}
		if (isSentenceTerminatorAt(pageText, i, lineBreakOffsets)) {
			let s = i + 1;
			while (s < origStart && /[\s"”’)\]]/.test(pageText[s]!)) s++;
			start = s;
			foundStartBoundary = true;
			break;
		}
		// Stop at a line break preceded by a short heading-like line (e.g. `3.1 Vision\nEine Vision...`)
		if (lineBreakOffsets?.has(i + 1) && i + 1 <= origStart) {
			const prevLineStart = (() => {
				for (let k = i; k >= Math.max(0, i - 80); k--) {
					if (lineBreakOffsets.has(k)) return k;
				}
				return Math.max(0, i - 80);
			})();
			const prevLine = pageText.slice(prevLineStart, i + 1).trim();
			if (
				prevLine.length > 0 &&
				prevLine.length <= 58 &&
				!/[,;:–—-]$/.test(prevLine) &&
				/^(?:\d+(?:\.\d+)*\.?\s+|[A-ZÄÖÜ])/.test(prevLine) &&
				!/[.!?]$/.test(prevLine) &&
				/^[A-ZÄÖÜ„"'(]/.test(pageText.slice(i + 1, i + 4).trimStart())
			) {
				start = i + 1;
				foundStartBoundary = true;
				break;
			}
		}
	}
	if (!foundStartBoundary && minSearch === 0) {
		start = 0;
	}
	while (start < origStart && /\s/.test(pageText[start]!)) start++;
	// If we didn't find a clean sentence start within 240 chars, snap only to word start
	if (!foundStartBoundary && minSearch > 0) {
		start = origStart;
		while (start > 0 && /[\p{L}\p{N}]/u.test(pageText[start - 1]!) && !lineBreakOffsets?.has(start)) {
			start--;
		}
	}

	// Walk forwards up to 280 chars to the end of the sentence
	const maxSearch = Math.min(pageText.length, origEnd + 280);
	let end = origEnd;
	let foundEndBoundary = false;

	// If match already ends right on a sentence terminator, keep it!
	const lastMatchCharIdx = (() => {
		let k = origEnd - 1;
		while (k > origStart && /[\s"”’)\]]/.test(pageText[k]!)) k--;
		return k;
	})();
	if (lastMatchCharIdx >= origStart && isSentenceTerminatorAt(pageText, lastMatchCharIdx, lineBreakOffsets)) {
		foundEndBoundary = true;
		end = origEnd;
	} else {
		for (let i = origEnd; i < maxSearch; i++) {
			const ch = pageText[i]!;
			if (ch === "•" || ch === "▪" || ch === "◦" || ch === "‣") {
				end = i;
				foundEndBoundary = true;
				break;
			}
			if (isSentenceTerminatorAt(pageText, i, lineBreakOffsets)) {
				let e = i + 1;
				while (e < maxSearch && /["”’)\]]/.test(pageText[e]!)) e++;
				end = e;
				foundEndBoundary = true;
				break;
			}
		}
	}
	if (!foundEndBoundary && maxSearch === pageText.length) {
		end = pageText.length;
	}
	while (end > origEnd && /\s/.test(pageText[end - 1]!)) end--;
	if (!foundEndBoundary && maxSearch < pageText.length) {
		end = origEnd;
		while (end < pageText.length && /[\p{L}\p{N}]/u.test(pageText[end]!) && !lineBreakOffsets?.has(end)) {
			end++;
		}
	}

	// Guard against runaway expansion (e.g. unpunctuated tables or slide diagrams)
	if (end - start > 520 || end <= start) {
		return match;
	}

	return {
		...match,
		matchIndex: start,
		matchLength: end - start,
	};
}

/**
 * Fallback matcher for single-page citations that have no explicit `&quote=...`:
 * uses page-level rarity (IDF) weighting so rare domain terms drive the match
 * instead of repeated topic words, applies a strict internal quality threshold
 * (returning null rather than highlighting the wrong paragraph), and expands
 * cleanly to full sentence boundaries.
 */
export function findBestContextPassageOnPage(
	pageText: string,
	contextClause: string,
	options: FindTextMatchOptions = {},
): PdfTextMatch | null {
	const trimmed = contextClause.trim();
	if (!pageText || trimmed.length < 10) return null;

	// Try exact/normalized/fuzzy first in case the surrounding clause contains a verbatim quote
	const direct = findTextMatchOnPage(pageText, trimmed, options);
	if (direct) return expandMatchToSentenceBounds(pageText, direct, options.lineBreakOffsets);

	const { lineBreakOffsets } = options;
	const qRawTokens = tokenizeWords(trimmed).map((t) => t.word);
	const qContent: string[] = [];
	for (const tok of qRawTokens) {
		if (tok.length < 4 || CITATION_STOPWORDS.has(tok)) continue;
		if (!qContent.some((e) => tokensRoughlyEqual(e, tok))) qContent.push(tok);
	}
	if (qContent.length < 2) return null;

	const pTokens = tokenizeWords(pageText, lineBreakOffsets);
	if (pTokens.length === 0) return null;
	const pageFreq = computePageTokenFreq(pTokens);

	// Precompute page-level IDF weight for each query content word
	const qWeights = qContent.map((qw) => {
		let approxFreq = 0;
		for (const [pw, cnt] of pageFreq.entries()) {
			if (tokensRoughlyEqual(qw, pw)) approxFreq += cnt;
		}
		const baseIdf = approxFreq > 0 ? 1 / Math.log2(1 + approxFreq) : 0;
		const lenBonus = 1 + Math.min(0.45, Math.max(0, qw.length - 5) * 0.06);
		return baseIdf * lenBonus;
	});

	const maxSpan = 24;
	let bestScore = 0;
	let bestStart = -1;
	let bestEnd = -1;
	let secondBestScore = 0;
	let bestStartTokenIdx = -1;

	for (let i = 0; i < pTokens.length; i++) {
		const firstIdx = qContent.findIndex((qw) => tokensRoughlyEqual(qw, pTokens[i]!.word));
		if (firstIdx === -1) continue;

		const matchedSet = new Set<number>([firstIdx]);
		let weightedSum = qWeights[firstIdx]!;
		let rareMatches = qWeights[firstIdx]! >= 0.55 ? 1 : 0;
		let lastMatchedIdx = i;
		const limit = Math.min(pTokens.length, i + maxSpan);

		for (let j = i + 1; j < limit; j++) {
			const w = pTokens[j]!.word;
			const qIdx = qContent.findIndex((qw, idx) => !matchedSet.has(idx) && tokensRoughlyEqual(qw, w));
			if (qIdx !== -1) {
				matchedSet.add(qIdx);
				weightedSum += qWeights[qIdx]!;
				if (qWeights[qIdx]! >= 0.55) rareMatches++;
				lastMatchedIdx = j;
			}
		}

		const count = matchedSet.size;
		// Strict internal quality gate: require rare/specific terms, not just repeated topic words
		if (count < 2) continue;
		if (count === 2 && (weightedSum < 1.35 || rareMatches < 1)) continue;
		if (count >= 3 && weightedSum < 1.5) continue;

		const spanLen = lastMatchedIdx - i + 1;
		const density = count / spanLen;
		const recall = count / Math.min(qContent.length, 8);
		const score = weightedSum * 1.35 + recall * 0.8 + density * 0.9;

		if (score > bestScore) {
			// Track runner-up outside overlapping span to detect highly ambiguous pages
			if (bestStartTokenIdx >= 0 && Math.abs(i - bestStartTokenIdx) > maxSpan) {
				secondBestScore = Math.max(secondBestScore, bestScore);
			}
			bestScore = score;
			bestStart = pTokens[i]!.origStart;
			bestEnd = pTokens[lastMatchedIdx]!.origEnd;
			bestStartTokenIdx = i;
		} else if (bestStartTokenIdx >= 0 && Math.abs(i - bestStartTokenIdx) > maxSpan && score > secondBestScore) {
			secondBestScore = score;
		}
	}

	if (bestStart < 0 || bestEnd <= bestStart) return null;
	// If two distant paragraphs tied almost identically with weak overall weight, prefer clean page jump over wrong highlight
	if (secondBestScore > 0 && bestScore < 2.2 && bestScore / secondBestScore < 1.12) {
		return null;
	}

	return expandMatchToSentenceBounds(
		pageText,
		{
			matchIndex: bestStart,
			matchLength: bestEnd - bestStart,
			score: Number(Math.min(0.89, bestScore / 5).toFixed(3)),
			strategy: "fuzzy",
		},
		lineBreakOffsets,
	);
}

/**
 * Merge fragmented per-word highlight rectangles on the same visual line into
 * smooth, continuous annotation-style highlight bars (bridging justified word
 * spacing while preserving separate lines and multi-column gutters).
 */
export function mergeLineHighlightRects<
	T extends { pageNumber: number; left: number; top: number; width: number; height: number },
>(rects: readonly T[]): T[] {
	if (rects.length === 0) return [];
	const sorted = [...rects].sort((a, b) => {
		if (a.pageNumber !== b.pageNumber) return a.pageNumber - b.pageNumber;
		const sameLineTol = Math.max(a.height, b.height, 8) * 0.55;
		if (Math.abs(a.top - b.top) <= sameLineTol) return a.left - b.left;
		return a.top - b.top;
	});

	const merged: T[] = [];
	for (const rect of sorted) {
		if (rect.width <= 0 || rect.height <= 0) continue;
		const prev = merged[merged.length - 1];
		if (prev && prev.pageNumber === rect.pageNumber) {
			const prevBottom = prev.top + prev.height;
			const curBottom = rect.top + rect.height;
			const overlapY = Math.min(prevBottom, curBottom) - Math.max(prev.top, rect.top);
			const minH = Math.min(prev.height, rect.height);
			const maxH = Math.max(prev.height, rect.height);
			const sameLine = overlapY >= minH * 0.45 || Math.abs(prev.top - rect.top) <= maxH * 0.55;
			const gapX = rect.left - (prev.left + prev.width);
			// Bridge justified word spaces (up to ~2.2x line height) without jumping across two-column gutters
			if (sameLine && gapX <= maxH * 2.2 && gapX >= -prev.width) {
				const newLeft = Math.min(prev.left, rect.left);
				const newRight = Math.max(prev.left + prev.width, rect.left + rect.width);
				const newTop = Math.min(prev.top, rect.top);
				const newBottom = Math.max(prevBottom, curBottom);
				merged[merged.length - 1] = {
					...prev,
					left: newLeft,
					top: newTop,
					width: newRight - newLeft,
					height: newBottom - newTop,
				};
				continue;
			}
		}
		merged.push({ ...rect });
	}

	// Add subtle 1px vertical padding so glyphs sit cleanly inside the continuous annotation bar
	return merged.map((r) => ({
		...r,
		top: Math.max(0, r.top - 1),
		height: r.height + 2,
	}));
}

export interface ExtractedSessionCitation {
	messageId: string;
	label: string;
	file?: string;
	page: number;
	endPage?: number;
	quote?: string;
}

function collectNestedStrings(value: unknown, out: string[], depth = 0): void {
	if (depth > 6 || value == null) return;
	if (typeof value === "string") {
		if (value.trim()) out.push(value);
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) collectNestedStrings(item, out, depth + 1);
		return;
	}
	if (typeof value === "object") {
		for (const v of Object.values(value as Record<string, unknown>)) {
			collectNestedStrings(v, out, depth + 1);
		}
	}
}

/**
 * Extract all PDF citations from a LearnHarness session record, including:
 * - assistant `text` blocks
 * - assistant `toolCall` arguments (such as `send_to_user` prose, question prompts, and practice problems)
 * - assistant messages inside `sideChats`
 */
export function extractSessionCitations(record: {
	messages?: readonly unknown[];
	sideChats?: readonly unknown[];
}): ExtractedSessionCitation[] {
	const messages = Array.isArray(record.messages) ? record.messages : [];
	const sessionPdfs = collectSessionPdfs(messages);
	const defaultFile = sessionPdfs.length === 1 ? sessionPdfs[0]!.label : undefined;
	const citations: ExtractedSessionCitation[] = [];
	const linkRe = /\[([^\]]+)\]\((#pdf-cite\?[^)\s]+)\)/g;

	const scanMarkdown = (messageId: string, text: string) => {
		if (!text.includes(PDF_CITE_HREF_PREFIX) && !/(?:pp?\.|pages?|S\.|Seiten?)\s*\d+/i.test(text)) return;
		const processed = preprocessPdfCitations(text, { defaultFile });
		for (const match of processed.matchAll(linkRe)) {
			const label = match[1]!.trim();
			const parsed = parsePdfCitationHref(match[2]!);
			if (!parsed) continue;
			citations.push({
				messageId,
				label,
				...(parsed.file ? { file: parsed.file } : {}),
				page: parsed.page,
				...(parsed.endPage ? { endPage: parsed.endPage } : {}),
				...(parsed.quote ? { quote: parsed.quote } : {}),
			});
		}
	};

	for (const rawMsg of messages) {
		if (!rawMsg || typeof rawMsg !== "object") continue;
		const msg = rawMsg as Record<string, unknown>;
		if (msg.role !== "assistant") continue;
		const messageId = typeof msg.id === "string" ? msg.id : "";
		if (typeof msg.content === "string") {
			scanMarkdown(messageId, msg.content);
			continue;
		}
		const content = Array.isArray(msg.content) ? msg.content : [];
		for (const rawBlock of content) {
			if (!rawBlock || typeof rawBlock !== "object") continue;
			const block = rawBlock as Record<string, unknown>;
			if (block.type === "text" && typeof block.text === "string") {
				scanMarkdown(messageId, block.text);
			} else if (block.type === "toolCall" && block.arguments) {
				const texts: string[] = [];
				collectNestedStrings(block.arguments, texts);
				for (const t of texts) scanMarkdown(messageId, t);
			}
		}
	}

	if (Array.isArray(record.sideChats)) {
		for (const rawThread of record.sideChats) {
			if (!rawThread || typeof rawThread !== "object") continue;
			const thread = rawThread as { messages?: unknown };
			if (!Array.isArray(thread.messages)) continue;
			for (const rawSideMsg of thread.messages) {
				if (!rawSideMsg || typeof rawSideMsg !== "object") continue;
				const sideMsg = rawSideMsg as { id?: unknown; role?: unknown; text?: unknown };
				if (sideMsg.role === "assistant" && typeof sideMsg.text === "string") {
					scanMarkdown(typeof sideMsg.id === "string" ? sideMsg.id : "", sideMsg.text);
				}
			}
		}
	}

	return citations;
}
