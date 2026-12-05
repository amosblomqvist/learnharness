import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { documentToMarkdown, type PdfPage } from "./pdf-markdown.ts";

// Text tools read pdf-markdown's Markdown, not raw pdfjs text items, so words and lines survive
// (raw items glue neighbouring words together).

export interface PdfPageInfo {
	page: number;
	text_length: number;
	image_count: number;
	/** Fraction of math-flavored chars, 0–1; a high value means the page should be rendered. */
	math_density: number;
}

export interface PdfInfo {
	path: string;
	page_count: number;
	/** Mean chars per page; the reader picks its strategy by it. */
	mean_text_length: number;
	pages: PdfPageInfo[];
}

// The legacy build runs in plain Node without a worker.
async function loadPdfjs() {
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	return pdfjs;
}

/** Without it pdfjs falls back on non-embedded standard fonts. pdfjs checks endsWith("/") even
 *  on Windows, so the trailing slash is a literal "/", not path.sep. */
export function standardFontsDir(): string {
	return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "node_modules", "pdfjs-dist", "standard_fonts") + "/";
}

async function openDocument(filePath: string) {
	return openPdfBytes(new Uint8Array(await fs.readFile(filePath)));
}

// The reader agents probe, triage, search and extract the same file over and over, and each pass over
// a long PDF takes seconds. Pages convert page-locally, so a cached page equals a fresh conversion.
type CachedPdf = { numPages: number; pages: Map<number, PdfPage>; info?: Omit<PdfInfo, "path"> };
const pdfCache = new Map<string, CachedPdf>();
const PDF_CACHE_FILES = 4;

// The entry for this version of the file, opening it only when it isn't cached. Most recent last.
async function cachedPdf(filePath: string): Promise<{ entry: CachedPdf; doc: () => Promise<PDFDocumentProxy>; close: () => Promise<void> }> {
	const stat = await fs.stat(filePath);
	const key = `${path.resolve(filePath)}\n${stat.size}\n${stat.mtimeMs}`;
	let opened: Awaited<ReturnType<typeof openDocument>> | undefined;
	const doc = async () => (opened ??= await openDocument(filePath)).doc;
	let entry = pdfCache.get(key);
	if (!entry) entry = { numPages: (await doc()).numPages, pages: new Map() };
	pdfCache.delete(key);
	pdfCache.set(key, entry);
	for (const old of pdfCache.keys()) if (pdfCache.size > PDF_CACHE_FILES) pdfCache.delete(old);
	return { entry, doc, close: async () => { await opened?.task.destroy(); } };
}

async function markdownPages(filePath: string, pageSpec: string): Promise<PdfPage[]> {
	const { entry, doc, close } = await cachedPdf(filePath);
	try {
		const numbers = parsePageSpec(pageSpec, entry.numPages);
		const missing = numbers.filter((n) => !entry.pages.has(n));
		if (missing.length) for (const page of await documentToMarkdown(await doc(), missing)) entry.pages.set(page.number, page);
		return numbers.map((n) => entry.pages.get(n)!);
	} finally {
		await close();
	}
}

type PdfLoadingTask = Pick<import("pdfjs-dist/legacy/build/pdf.mjs").PDFDocumentLoadingTask, "promise" | "destroy">;

async function loadBytes(data: Uint8Array, signal?: AbortSignal): Promise<PdfLoadingTask> {
	signal?.throwIfAborted();
	const pdfjs = await loadPdfjs();
	signal?.throwIfAborted();
	// No workerSrc needed: the legacy build uses a main-thread fake worker. verbosity 0 = errors
	// only, because scanned PDFs (JBIG2) otherwise flood the log with per-page warnings.
	return pdfjs.getDocument({ data, standardFontDataUrl: standardFontsDir(), verbosity: 0 });
}

/** Open caller-owned bytes (pdfjs may transfer them). The caller owns task destruction. */
export async function openPdfBytes(data: Uint8Array, signal?: AbortSignal) {
	signal?.throwIfAborted();
	const loadingTask = await loadBytes(data, signal);
	let destruction: Promise<void> | undefined;
	const destroy = () => destruction ??= Promise.resolve().then(() => loadingTask.destroy()).finally(() => {
		signal?.removeEventListener("abort", onAbort);
	});
	const onAbort = () => { void destroy().catch(() => {}); };
	try {
		// pdfjs's Node fake worker can leave the loading promise pending and reject unhandled if
		// destroyed before it is ready, so let it settle first, and never expose the doc after cancellation.
		const doc = await loadingTask.promise;
		signal?.throwIfAborted();
		signal?.addEventListener("abort", onAbort, { once: true });
		return { doc, task: { destroy } };
	} catch (error) {
		// Failed opens own a loading task too. Cleanup is best effort, without
		// replacing the parse error (or the caller's cancellation reason).
		await destroy().catch(() => {});
		signal?.throwIfAborted();
		throw error;
	}
}

function itemsToText(items: unknown[]): string {
	let out = "";
	for (const it of items) {
		if (it && typeof it === "object" && "str" in (it as Record<string, unknown>)) {
			const str = (it as { str?: unknown }).str;
			if (typeof str === "string") out += str;
		}
	}
	return out;
}

// Ranges ported from the PDF-reading skill's heuristic.
function mathDensity(text: string): number {
	let mathChars = 0;
	for (const c of text) {
		const code = c.codePointAt(0)!;
		if (
			(code >= 0x2200 && code <= 0x22ff) || // Mathematical Operators
			(code >= 0x2100 && code <= 0x214f) || // Letterlike Symbols
			(code >= 0x2190 && code <= 0x21ff) || // Arrows
			(code >= 0x27c0 && code <= 0x27ef) || // Misc Mathematical Symbols-A
			(code >= 0x2980 && code <= 0x29ff) || // Misc Mathematical Symbols-B
			(code >= 0x2a00 && code <= 0x2aff) || // Supplemental Mathematical Operators
			(code >= 0x0370 && code <= 0x03ff) || // Greek
			(code >= 0x1d400 && code <= 0x1d7ff) || // Mathematical Alphanumeric Symbols
			"∫∑∏√∂∇∞≈≠≤≥±×÷∈∉⊂⊃∪∩∧∨¬∀∃∅".includes(c)
		) {
			mathChars++;
		}
	}
	return mathChars / Math.max(text.length, 1);
}

/** Resolves only for parseable PDFs, without walking pages; garbage files throw pdfjs's precise
 *  error. */
export async function pdfProbe(filePath: string): Promise<void> {
	await (await cachedPdf(filePath)).close();
}

export async function pdfInfo(filePath: string): Promise<PdfInfo> {
	const { entry, doc, close } = await cachedPdf(filePath);
	try {
		entry.info ??= await scanInfo(await doc());
		return { path: filePath, ...entry.info };
	} finally {
		await close();
	}
}

async function scanInfo(doc: PDFDocumentProxy): Promise<Omit<PdfInfo, "path">> {
	const pdfjs = await loadPdfjs(); // OPS constant for the operator-list scan
	const pages: PdfPageInfo[] = [];
	let totalText = 0;
	for (let i = 1; i <= doc.numPages; i++) {
		const page = await doc.getPage(i);
		const content = await page.getTextContent();
		const text = itemsToText(content.items as unknown[]);
		const ops = await page.getOperatorList();
		let imageCount = 0;
		for (const fn of ops.fnArray) {
			if (fn === pdfjs.OPS.paintImageXObject) imageCount++;
		}
		totalText += text.length;
		pages.push({
			page: i,
			text_length: text.length,
			image_count: imageCount,
			math_density: Math.round(mathDensity(text) * 10000) / 10000,
		});
	}
	return {
		page_count: doc.numPages,
		mean_text_length: Math.round(totalText / Math.max(doc.numPages, 1)),
		pages,
	};
}

/** Parse 'all' | '1-5' | '1,3,7' | '3' into a sorted 1-indexed page list. */
export function parsePageSpec(spec: string, total: number): number[] {
	const trimmed = spec.trim().toLowerCase();
	if (trimmed === "all") return Array.from({ length: total }, (_, i) => i + 1);
	const pages = new Set<number>();
	for (const part of spec.split(",")) {
		const p = part.trim();
		if (!p) continue;
		if (p.includes("-")) {
			const [startRaw, endRaw] = p.split("-", 2) as [string, string];
			const start = Math.max(1, parseInt(startRaw, 10));
			const end = Math.min(total, parseInt(endRaw, 10));
			for (let pg = start; pg <= end; pg++) pages.add(pg);
		} else {
			const pg = parseInt(p, 10);
			if (pg >= 1 && pg <= total) pages.add(pg);
		}
	}
	return [...pages].sort((a, b) => a - b);
}

export type PdfConversion =
	| { kind: "converted"; pages: PdfPage[] }
	| { kind: "too-long"; pageCount: number }
	/** Broken, encrypted, or not a PDF at all: pdfjs could not read it. */
	| { kind: "unreadable" };

function isAbortError(error: unknown): boolean {
	return error instanceof Error && error.name === "AbortError";
}

/** The page cap is checked before any page is read. Cancellation is cooperative: pdfjs's Node
 *  fake worker cannot interrupt synchronous parsing, so the promise waits for conversion and
 *  best-effort destruction rather than a hard deadline. */
export async function convertPdf(data: Uint8Array, maxPages: number, options?: { signal?: AbortSignal }): Promise<PdfConversion> {
	const signal = options?.signal;
	let opened: Awaited<ReturnType<typeof openPdfBytes>> | undefined;
	let result: PdfConversion | undefined;
	let failure: unknown;
	try {
		opened = await openPdfBytes(data, signal);
		signal?.throwIfAborted();
		result = opened.doc.numPages > maxPages
			? { kind: "too-long", pageCount: opened.doc.numPages }
			: { kind: "converted", pages: await documentToMarkdown(opened.doc, undefined, signal) };
	} catch (error) {
		failure = error;
	} finally {
		try {
			await opened?.task.destroy();
		} catch (error) {
			if (!signal?.aborted && !isAbortError(failure)) throw error;
		}
	}
	// Also observe aborts arriving during final teardown. Never disguise
	// cancellation as a corrupt PDF, even when destroy rejects on abort.
	signal?.throwIfAborted();
	if (isAbortError(failure)) throw failure;
	return result ?? { kind: "unreadable" };
}

/** A page's Markdown, or "" for a page with no text (the agent renders those). */
function pageMarkdown(page: PdfPage): string {
	return page.kind === "text" ? page.markdown : "";
}

/** pdf_extract: Markdown of the requested pages, `--- Page N ---` headed. */
export async function pdfExtract(filePath: string, pageSpec: string): Promise<string> {
	const converted = await markdownPages(filePath, pageSpec);
	if (converted.length === 0) return "No pages selected — page spec matched nothing.";
	return converted.map((page) => `--- Page ${page.number} ---\n${pageMarkdown(page)}`).join("\n");
}

export interface PdfSearchHit {
	page: number;
	line: number;
	/** contextLines around the hit, `>>>` marking the hit line. */
	context: string;
}

/** pageTexts lets the agent extract a hit's full page without a second pass. */
export async function pdfSearch(
	filePath: string,
	query: string,
	opts?: { contextLines?: number; literal?: boolean },
): Promise<{ hits: PdfSearchHit[]; pageTexts: Map<number, string> }> {
	const contextLines = opts?.contextLines ?? 3;
	let pattern: RegExp;
	if (opts?.literal) {
		pattern = new RegExp(escapeRegex(query), "i");
	} else {
		try {
			pattern = new RegExp(query, "i");
		} catch (err) {
			throw new Error(`Invalid regex: ${(err as Error).message}`);
		}
	}
	const hits: PdfSearchHit[] = [];
	const pageTexts = new Map<number, string>();
	for (const page of await markdownPages(filePath, "all")) {
		const i = page.number;
		const text = pageMarkdown(page);
		pageTexts.set(i, text);
		const lines = text.split("\n");
		for (let ln = 0; ln < lines.length; ln++) {
			if (!pattern.test(lines[ln]!)) continue;
			const start = Math.max(0, ln - contextLines);
			const end = Math.min(lines.length, ln + contextLines + 1);
			const context = lines
				.slice(start, end)
				.map((l, j) => `${start + j === ln ? ">>>" : "   "} ${l}`)
				.join("\n");
			hits.push({ page: i, line: ln + 1, context });
		}
	}
	return { hits, pageTexts };
}

function escapeRegex(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}