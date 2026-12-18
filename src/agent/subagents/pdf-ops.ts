import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
	computePdfCacheKey,
	defaultPdfCacheDir,
	mergePdfCacheEntry,
	readPdfCacheEntry,
	type CachedPdfEntry,
	type PdfCacheLimits,
	type PdfCachePatch,
} from "./pdf-cache.ts";
import { documentToMarkdown, type PdfPage } from "./pdf-markdown.ts";

/**
 * PDF plumbing for the pdf-reader sub-agent — sources v0 (2026-09): Node
 * ports of the four pdf-reader skill scripts (pdf_info / pdf_extract /
 * pdf_search / pdf_render), on the user-chosen hybrid stack:
 *
 * - TEXT (info / extract / search): pdfjs-dist — pure JS, no native deps.
 *   extract and search read pdf-markdown's Markdown, so words and lines
 *   survive (the raw text items glued "lecture" + "Plants").
 * - RENDER: subagents/headless.ts uses the same pdfjs engine with
 *   @napi-rs/canvas (Skia), in-process — no browser needed.
 *
 * Doctrine (the skill's reading strategy, mirrored in the sub-agent's system
 * prompt): triage with pdf_info FIRST, then size-based strategy — short PDFs
 * render all pages, medium render flagged (math/image-heavy) pages, long
 * ones search for targeted lookups before reading anything at length.
 *
 * These are pure library functions — no model in sight. The pdf-reader
 * agent (pdf-reader.ts) drives them through its own tool loop.
 */

export interface PdfPageInfo {
	page: number;
	text_length: number;
	image_count: number;
	/** Fraction of math-flavored chars — the render-this-page signal (port
	 *  of the skill's unicode-range density heuristic). */
	math_density: number;
}

export interface PdfInfo {
	path: string;
	page_count: number;
	/** Mean chars/page — the size class the strategy branches on. */
	mean_text_length: number;
	pages: PdfPageInfo[];
}

/** Load the legacy pdfjs build (runs headless in plain node, no worker). */
async function loadPdfjs() {
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	return pdfjs;
}

/** Standard-font data dir (live-smoke finding 2026-09-19: without it pdfjs
 *  warns and falls back on non-embedded standard fonts — Helvetica, Times…).
 *  The node side takes a plain filesystem path, shared by text and rendering.
 *  pdfjs checks endsWith("/") even on Windows: use a literal trailing slash,
 *  NOT path.sep ("\\" on Windows). Node fs accepts this path on every OS. */
export function standardFontsDir(): string {
	return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "node_modules", "pdfjs-dist", "standard_fonts") + "/";
}

/** pdfjs's bundled WASM image decoders (jbig2.wasm for JBIG2/CCITT fax
 *  and openjpeg.wasm for JPEG 2000; qcms_bg.wasm lives in the same dir).
 *  Without this dir pdfjs cannot load those decoders in node and paints
 *  the images as nothing, so scanned pages render blank. Same trailing
 *  slash rule as standardFontsDir. */
export function pdfWasmDir(): string {
	return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "node_modules", "pdfjs-dist", "wasm") + "/";
}

type PdfLoadingTask = Pick<import("pdfjs-dist/legacy/build/pdf.mjs").PDFDocumentLoadingTask, "promise" | "destroy">;
export type PdfTaskLoader = (data: Uint8Array, signal?: AbortSignal) => PdfLoadingTask | Promise<PdfLoadingTask>;

export interface PdfReadSessionOptions {
	signal?: AbortSignal;
	loadTask?: PdfTaskLoader;
	/** Disk cache directory override. Pass `null` to disable disk caching.
	 *  When omitted and `loadTask` is provided, disk caching is disabled automatically. */
	cacheDir?: string | null;
	/** Optional eviction and entry-size caps for the disk cache. */
	cacheLimits?: PdfCacheLimits;
}

function resolvePdfCacheDir(opts?: PdfReadSessionOptions): string | null {
	if (opts?.cacheDir === null) return null;
	if (typeof opts?.cacheDir === "string") {
		const trimmed = opts.cacheDir.trim();
		return trimmed ? path.resolve(/* turbopackIgnore: true */ trimmed) : null;
	}
	if (opts?.loadTask !== undefined) return null;
	if ((process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT)) && !process.env.LH_PDF_CACHE_DIR?.trim()) {
		return null;
	}
	return defaultPdfCacheDir();
}

function clonePdfInfo(info: PdfInfo, filePath: string): PdfInfo {
	return {
		path: filePath,
		page_count: info.page_count,
		mean_text_length: info.mean_text_length,
		pages: info.pages.map((p) => ({ ...p })),
	};
}

async function openDocument(filePath: string, opts?: PdfReadSessionOptions) {
	opts?.signal?.throwIfAborted();
	return openPdfBytes(new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ filePath)), opts?.signal, opts?.loadTask);
}

async function loadBytes(data: Uint8Array, signal?: AbortSignal): Promise<PdfLoadingTask> {
	signal?.throwIfAborted();
	const pdfjs = await loadPdfjs();
	signal?.throwIfAborted();
	// The legacy build in plain node runs on a main-thread fake worker (no
	// workerSrc needed); teardown is the loading task's destroy().
	// verbosity 0 = errors only — scanned PDFs (JBIG2 XObjects) otherwise
	// flood the log with per-page warnings (live-smoke finding 2026-09-19).
	return pdfjs.getDocument({ data, standardFontDataUrl: standardFontsDir(), wasmUrl: pdfWasmDir(), verbosity: 0 });
}

/** Open caller-owned bytes (pdfjs may transfer them). The caller owns task destruction. */
export async function openPdfBytes(data: Uint8Array, signal?: AbortSignal, loadTask: PdfTaskLoader = loadBytes) {
	signal?.throwIfAborted();
	const loadingTask = await loadTask(data, signal);
	let destruction: Promise<void> | undefined;
	const destroy = () => destruction ??= Promise.resolve().then(() => loadingTask.destroy()).finally(() => {
		signal?.removeEventListener("abort", onAbort);
	});
	const onAbort = () => { void destroy().catch(() => {}); };
	try {
		// Opening bytes is a cooperative checkpoint. pdfjs's Node fake worker
		// can leave the loading promise pending and reject internally without
		// a handler if destroyed between setup and readiness. Let it settle
		// before destroying, and never expose the opened doc after cancellation.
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

/** Concatenate a page's text items into a body string. */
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

/** Math-flavored char fraction — the skill's heuristic, verbatim ranges. */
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

/** Cheap validity probe: getDocument resolves only for parseable PDFs —
 *  no page walk, no text extraction (unlike pdfInfo). Always bypasses the
 *  disk cache so corrupt/modified files are probed live. */
export async function pdfProbe(filePath: string, opts?: PdfReadSessionOptions): Promise<void> {
	const { task } = await openDocument(filePath, opts);
	await task.destroy();
}

export interface PdfReadSession {
	readonly path: string;
	readonly numPages: number;
	info(): Promise<PdfInfo>;
	extract(pageSpec: string): Promise<string>;
	search(
		query: string,
		opts?: { contextLines?: number; literal?: boolean },
	): Promise<{ hits: PdfSearchHit[]; pageTexts: Map<number, string> }>;
	close(): Promise<void>;
}

/** Open a run-scoped PDF session that parses the document once, shares
 *  per-page Markdown across search -> extract, persists to the disk cache
 *  per operation batch, and destroys its loading task on close(). */
export async function openPdfReadSession(
	filePath: string,
	opts?: PdfReadSessionOptions,
): Promise<PdfReadSession> {
	opts?.signal?.throwIfAborted();

	const cacheDir = resolvePdfCacheDir(opts);
	let cacheKey: string | null = null;
	let cachedEntry: CachedPdfEntry | null = null;
	if (cacheDir !== null) {
		cacheKey = await computePdfCacheKey(filePath);
		opts?.signal?.throwIfAborted();
		if (cacheKey !== null) {
			cachedEntry = await readPdfCacheEntry(cacheDir, cacheKey, opts?.cacheLimits);
			opts?.signal?.throwIfAborted();
		}
	}

	type OpenedPdf = Awaited<ReturnType<typeof openDocument>>;
	let opened: OpenedPdf | null = null;
	let openPromise: Promise<OpenedPdf> | null = null;
	let closed = false;
	let closePromise: Promise<void> | undefined;
	let cachedInfo: PdfInfo | null = null;
	const pageMarkdownCache = new Map<number, string>();
	let numPages: number;

	if (cachedEntry?.info !== undefined && cachedEntry.info.page_count >= 1) {
		// Cache HIT: defer opening the PDF until a missing page is requested.
		numPages = cachedEntry.info.page_count;
		cachedInfo = clonePdfInfo(cachedEntry.info, filePath);
	} else {
		// Cache MISS: eagerly open so numPages and corrupt-PDF rejection stay upfront.
		opened = await openDocument(filePath, opts);
		numPages = opened.doc.numPages;
	}

	if (cachedEntry) {
		for (const [k, md] of Object.entries(cachedEntry.pages)) {
			const pageNum = Number(k);
			if (Number.isInteger(pageNum) && pageNum >= 1 && pageNum <= numPages) {
				pageMarkdownCache.set(pageNum, md);
			}
		}
	}

	const assertOpen = () => {
		if (closed) throw new Error("PdfReadSession is closed");
	};

	const ensureDoc = async (): Promise<PDFDocumentProxy> => {
		assertOpen();
		if (opened) return opened.doc;
		if (!openPromise) {
			openPromise = openDocument(filePath, opts).then(
				async (res) => {
					if (closed) {
						await res.task.destroy().catch(() => {});
						throw new Error("PdfReadSession is closed");
					}
					opened = res;
					return res;
				},
				(err) => {
					openPromise = null;
					throw err;
				},
			);
		}
		const res = await openPromise;
		assertOpen();
		return res.doc;
	};

	const persistPatch = async (patch: PdfCachePatch): Promise<void> => {
		if (cacheDir === null || cacheKey === null || closed || opts?.signal?.aborted) return;
		const currentKey = await computePdfCacheKey(filePath);
		if (closed || opts?.signal?.aborted || currentKey !== cacheKey) return;
		await mergePdfCacheEntry(cacheDir, cacheKey, patch, opts?.cacheLimits);
	};

	const ensurePages = async (pages: readonly number[]): Promise<void> => {
		const missing = pages.filter((p) => !pageMarkdownCache.has(p));
		if (missing.length === 0) return;
		const doc = await ensureDoc();
		let converted: PdfPage[];
		try {
			converted = await documentToMarkdown(doc, missing, opts?.signal);
		} catch (error) {
			opts?.signal?.throwIfAborted();
			throw error;
		}
		opts?.signal?.throwIfAborted();
		if (closed) return;
		const batch: Record<string, string> = {};
		for (const page of converted) {
			const md = pageMarkdown(page);
			pageMarkdownCache.set(page.number, md);
			batch[String(page.number)] = md;
		}
		if (Object.keys(batch).length > 0 && !closed && !opts?.signal?.aborted) {
			await persistPatch({ pages: batch });
		}
	};

	return {
		path: filePath,
		numPages,

		async info(): Promise<PdfInfo> {
			assertOpen();
			if (cachedInfo) return cachedInfo;
			const doc = await ensureDoc();
			const pdfjs = await loadPdfjs(); // OPS constant for the operator-list scan
			const pages: PdfPageInfo[] = [];
			let totalText = 0;
			try {
				for (let i = 1; i <= doc.numPages; i++) {
					opts?.signal?.throwIfAborted();
					const page = await doc.getPage(i);
					const content = await page.getTextContent();
					const text = itemsToText(content.items as unknown[]);
					// count page images: paintImageXObject ops in the operator list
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
			} catch (error) {
				opts?.signal?.throwIfAborted();
				throw error;
			}
			opts?.signal?.throwIfAborted();
			const result: PdfInfo = {
				path: filePath,
				page_count: doc.numPages,
				mean_text_length: Math.round(totalText / Math.max(doc.numPages, 1)),
				pages,
			};
			if (!closed && !opts?.signal?.aborted) {
				cachedInfo = result;
				await persistPatch({ info: result });
			}
			return result;
		},

		async extract(pageSpec: string): Promise<string> {
			assertOpen();
			const pages = parsePageSpec(pageSpec, numPages);
			if (pages.length === 0) return "No pages selected — page spec matched nothing.";
			await ensurePages(pages);
			return pages.map((p) => `--- Page ${p} ---\n${pageMarkdownCache.get(p) ?? ""}`).join("\n");
		},

		async search(
			query: string,
			searchOpts?: { contextLines?: number; literal?: boolean },
		): Promise<{ hits: PdfSearchHit[]; pageTexts: Map<number, string> }> {
			assertOpen();
			const contextLines = searchOpts?.contextLines ?? 3;
			let pattern: RegExp;
			if (searchOpts?.literal) {
				pattern = new RegExp(escapeRegex(query), "i");
			} else {
				try {
					pattern = new RegExp(query, "i");
				} catch (err) {
					throw new Error(`Invalid regex: ${(err as Error).message}`);
				}
			}
			const allPages = Array.from({ length: numPages }, (_, i) => i + 1);
			await ensurePages(allPages);
			const hits: PdfSearchHit[] = [];
			const pageTexts = new Map<number, string>();
			for (const i of allPages) {
				const text = pageMarkdownCache.get(i) ?? "";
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
		},

		async close(): Promise<void> {
			closed = true;
			cachedInfo = null;
			pageMarkdownCache.clear();
			await (closePromise ??= (async () => {
				if (opened) {
					await opened.task.destroy();
					return;
				}
				if (openPromise) {
					const res = await openPromise.catch(() => null);
					if (res) await res.task.destroy();
				}
			})());
		},
	};
}

async function withPdfReadSession<T>(
	filePath: string,
	fn: (session: PdfReadSession) => Promise<T>,
	opts?: PdfReadSessionOptions,
): Promise<T> {
	const session = await openPdfReadSession(filePath, opts);
	try {
		return await fn(session);
	} finally {
		await session.close();
	}
}

/** pdf_info: page count + per-page triage signals. ALWAYS run first. */
export async function pdfInfo(filePath: string, opts?: PdfReadSessionOptions): Promise<PdfInfo> {
	return withPdfReadSession(filePath, (session) => session.info(), opts);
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

/** Server-internal loading-task seam for lifecycle tests, not a plugin capability.
 * Both injected and default loaders use the same conversion and cleanup path. */
export function createPdfConverter(loadTask: PdfTaskLoader = loadBytes) {
	return async (data: Uint8Array, maxPages: number, options?: { signal?: AbortSignal }): Promise<PdfConversion> => {
		const signal = options?.signal;
		let opened: Awaited<ReturnType<typeof openPdfBytes>> | undefined;
		let result: PdfConversion | undefined;
		let failure: unknown;
		try {
			opened = await openPdfBytes(data, signal, loadTask);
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
	};
}

const defaultPdfConverter = createPdfConverter();

/** An uploaded PDF's pages as Markdown (the notes import's door). The page
 * cap is checked before any page is read. Cancellation is cooperative: pdfjs's
 * Node fake worker cannot interrupt synchronous parsing/formatting. The promise
 * waits for opening/conversion and best-effort destruction, not a hard deadline. */
export async function convertPdf(data: Uint8Array, maxPages: number, options?: { signal?: AbortSignal }): Promise<PdfConversion> {
	return defaultPdfConverter(data, maxPages, options);
}

/** A page's Markdown, or "" for a page with no text (the agent renders those). */
function pageMarkdown(page: PdfPage): string {
	return page.kind === "text" ? page.markdown : "";
}

/** pdf_extract: Markdown of the requested pages, `--- Page N ---` headed. */
export async function pdfExtract(filePath: string, pageSpec: string, opts?: PdfReadSessionOptions): Promise<string> {
	return withPdfReadSession(filePath, (session) => session.extract(pageSpec), opts);
}

export interface PdfSearchHit {
	page: number;
	line: number;
	/** contextLines around the hit, `>>>` marking the hit line. */
	context: string;
}

/** pdf_search: keyword/regex across all pages with context lines.
 *  pageTexts rides along so the agent can extract a hit's full page without
 *  a second pass (the skill pipelines `search → extract` the same way). */
export async function pdfSearch(
	filePath: string,
	query: string,
	opts?: { contextLines?: number; literal?: boolean } & PdfReadSessionOptions,
): Promise<{ hits: PdfSearchHit[]; pageTexts: Map<number, string> }> {
	return withPdfReadSession(filePath, (session) => session.search(query, opts), opts);
}

function escapeRegex(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Where rendered pages land (mirrors the skill's /tmp convention). */
export function renderDir(filePath: string): string {
	// FNV-1a short hash of the absolute path — stable per file, no deps.
	const abs = path.resolve(/* turbopackIgnore: true */ filePath);
	let h = 0x811c9dc5;
	for (let i = 0; i < abs.length; i++) {
		h ^= abs.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return path.join(/* turbopackIgnore: true */ "/tmp", `lh-pdf-${h.toString(16).padStart(8, "0")}`);
}
