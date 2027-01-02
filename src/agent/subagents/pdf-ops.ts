import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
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
 *   @napi-rs/canvas (Skia) — off-thread inside a warm Node Worker so heavy
 *   parsing/rendering never blocks the main event loop.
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

export interface WorkerPdfCrop {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface WorkerPdfRenderOptions {
	dpi: number;
	crop: WorkerPdfCrop;
	fitLongSide?: number;
}

export interface WorkerPdfPageHandle {
	render(opts: WorkerPdfRenderOptions, signal?: AbortSignal): Promise<Buffer>;
}

/** Shared internal marker so headless.renderOpenPdfPage detects worker-backed pages
 *  while leaving mock PDFPageProxy objects on the in-process paintPdfPage path. */
export const WORKER_PDF_PAGE_SYMBOL: unique symbol = Symbol.for("learnharness.workerPdfPage");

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

// ─── Warm PDF worker thread (eval: true so next.config.ts stays untouched) ───

const PDF_WORKER_IDLE_MS = 60_000;

const PDF_WORKER_SOURCE = `"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const zlib = require("node:zlib");

const MAX_PDF_CANVAS_PIXELS = 16_000_000;
const MAX_PDF_CANVAS_SIDE = 8192;

let pdfjsPromise;
let canvasPromise;

function getPdfjs() {
	if (!pdfjsPromise) pdfjsPromise = import(workerData.pdfjsUrl);
	return pdfjsPromise;
}

function getCanvas() {
	if (!canvasPromise) canvasPromise = import(workerData.canvasUrl);
	return canvasPromise;
}

function itemsToText(items) {
	let out = "";
	for (const it of items) {
		if (it && typeof it === "object" && "str" in it && typeof it.str === "string") {
			out += it.str;
		}
	}
	return out;
}

function mathDensity(text) {
	let mathChars = 0;
	for (const c of text) {
		const code = c.codePointAt(0);
		if (
			(code >= 0x2200 && code <= 0x22ff) ||
			(code >= 0x2100 && code <= 0x214f) ||
			(code >= 0x2190 && code <= 0x21ff) ||
			(code >= 0x27c0 && code <= 0x27ef) ||
			(code >= 0x2980 && code <= 0x29ff) ||
			(code >= 0x2a00 && code <= 0x2aff) ||
			(code >= 0x0370 && code <= 0x03ff) ||
			(code >= 0x1d400 && code <= 0x1d7ff) ||
			"∫∑∏√∂∇∞≈≠≤≥±×÷∈∉⊂⊃∪∩∧∨¬∀∃∅".includes(c)
		) {
			mathChars++;
		}
	}
	return mathChars / Math.max(text.length, 1);
}

function pdfCanvasGeometry(baseWidth, baseHeight, dpi) {
	if (![baseWidth, baseHeight].every((n) => Number.isFinite(n) && n > 0)) {
		throw new Error("PDF page dimensions must be finite and positive");
	}
	if (!Number.isFinite(dpi) || dpi <= 0 || dpi / 72 === 0) {
		throw new Error("PDF render DPI must be finite and positive");
	}
	let scale = Math.min(dpi / 72, MAX_PDF_CANVAS_SIDE / baseWidth, MAX_PDF_CANVAS_SIDE / baseHeight);
	const area = (baseWidth * scale) * (baseHeight * scale);
	if (area > MAX_PDF_CANVAS_PIXELS) scale *= Math.sqrt(MAX_PDF_CANVAS_PIXELS / area);
	const dimensions = (s) => ({
		width: Math.max(1, Math.ceil(baseWidth * s)),
		height: Math.max(1, Math.ceil(baseHeight * s)),
	});
	const fits = ({ width, height }) =>
		width <= MAX_PDF_CANVAS_SIDE && height <= MAX_PDF_CANVAS_SIDE && width * height <= MAX_PDF_CANVAS_PIXELS;
	if (!fits(dimensions(scale))) {
		let low = 0;
		let high = scale;
		for (let i = 0; i < 64; i++) {
			const mid = low + (high - low) / 2;
			if (fits(dimensions(mid))) low = mid;
			else high = mid;
		}
		scale = low;
	}
	if (scale <= 0 || baseWidth * scale === 0 || baseHeight * scale === 0) {
		throw new Error("PDF page dimensions cannot be rendered at a positive scale");
	}
	return { scale, ...dimensions(scale) };
}

function pngChunk(type, data) {
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0);
	out.write(type, 4, "ascii");
	data.copy(out, 8);
	out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
	return out;
}

function providerSafePng(png) {
	const SIG_LEN = 8;
	if (png.length < SIG_LEN + 12 || png.subarray(0, SIG_LEN).toString("hex") !== "89504e470d0a1a0a") return png;
	const parts = [];
	let off = SIG_LEN;
	while (off + 12 <= png.length) {
		const len = png.readUInt32BE(off);
		if (off + 12 + len > png.length) break;
		parts.push({ type: png.subarray(off + 4, off + 8).toString("ascii"), data: png.subarray(off + 8, off + 8 + len) });
		off += 12 + len;
	}
	const idats = parts.filter((p) => p.type === "IDAT");
	if (idats.length < 2) return png;
	const merged = Buffer.concat(idats.map((p) => p.data));
	let emittedIdat = false;
	const out = [png.subarray(0, SIG_LEN)];
	for (const p of parts) {
		if (p.type !== "IDAT") out.push(pngChunk(p.type, p.data));
		else if (!emittedIdat) {
			out.push(pngChunk("IDAT", merged));
			emittedIdat = true;
		}
	}
	return Buffer.concat(out);
}

const docs = new Map();
const activeRenders = new Map();
let nextDocId = 1;

async function getCachedPage(entry, pageNumber) {
	let page = entry.pages.get(pageNumber);
	if (!page) {
		page = await entry.doc.getPage(pageNumber);
		entry.pages.set(pageNumber, page);
	}
	return page;
}

function serializeError(error) {
	return {
		name: error instanceof Error ? error.name : "Error",
		message: error instanceof Error ? error.message : String(error),
	};
}

parentPort.on("message", async (msg) => {
	const { id, op } = msg;
	if (op === "cancelRender") {
		const state = activeRenders.get(msg.renderId);
		if (state) {
			state.cancelled = true;
			if (state.task) {
				try { state.task.cancel(); } catch { /* best effort */ }
			}
		}
		return;
	}
	try {
		if (op === "open") {
			const pdfjs = await getPdfjs();
			const loadingTask = pdfjs.getDocument({
				data: msg.data,
				standardFontDataUrl: workerData.standardFontDataUrl,
				wasmUrl: workerData.wasmUrl,
				verbosity: 0,
			});
			try {
				const doc = await loadingTask.promise;
				const docId = nextDocId++;
				docs.set(docId, { loadingTask, doc, pages: new Map() });
				parentPort.postMessage({ id, result: { docId, numPages: doc.numPages } });
			} catch (error) {
				await loadingTask.destroy().catch(() => {});
				throw error;
			}
			return;
		}
		if (op === "destroy") {
			const entry = docs.get(msg.docId);
			if (entry) {
				docs.delete(msg.docId);
				entry.pages.clear();
				await entry.loadingTask.destroy();
			}
			parentPort.postMessage({ id, result: true });
			return;
		}
		const entry = docs.get(msg.docId);
		if (!entry) throw new Error("PDF document is closed");

		if (op === "textContent") {
			const page = await getCachedPage(entry, msg.pageNumber);
			const content = await page.getTextContent();
			parentPort.postMessage({ id, result: { items: content.items, styles: {}, lang: null } });
			return;
		}
		if (op === "operatorList") {
			const page = await getCachedPage(entry, msg.pageNumber);
			const ops = await page.getOperatorList();
			parentPort.postMessage({ id, result: { fnArray: ops.fnArray, argsArray: [] } });
			return;
		}
		if (op === "info") {
			const pdfjs = await getPdfjs();
			const pages = [];
			let totalText = 0;
			for (let i = 1; i <= entry.doc.numPages; i++) {
				const page = await getCachedPage(entry, i);
				const content = await page.getTextContent();
				const text = itemsToText(content.items);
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
			parentPort.postMessage({
				id,
				result: {
					page_count: entry.doc.numPages,
					mean_text_length: Math.round(totalText / Math.max(entry.doc.numPages, 1)),
					pages,
				},
			});
			return;
		}
		if (op === "render") {
			const { pageNumber, dpi, crop, fitLongSide, renderId } = msg;
			const state = { task: null, cancelled: false };
			activeRenders.set(renderId, state);
			try {
				const { createCanvas } = await getCanvas();
				if (state.cancelled) {
					const err = new Error("Render cancelled");
					err.name = "AbortError";
					throw err;
				}
				const page = await getCachedPage(entry, pageNumber);
				if (state.cancelled) {
					const err = new Error("Render cancelled");
					err.name = "AbortError";
					throw err;
				}
				const base = page.getViewport({ scale: 1 });
				const regionWidth = base.width * crop.width;
				const regionHeight = base.height * crop.height;
				const regionDpi = fitLongSide === undefined ? dpi : Math.min(dpi, (fitLongSide * 72) / Math.max(regionWidth, regionHeight));
				const geometry = pdfCanvasGeometry(regionWidth, regionHeight, regionDpi);
				const viewport = page.getViewport({
					scale: geometry.scale,
					offsetX: -crop.x * base.width * geometry.scale,
					offsetY: -crop.y * base.height * geometry.scale,
				});
				const canvas = createCanvas(geometry.width, geometry.height);
				const ctx = canvas.getContext("2d");
				const task = page.render({ canvasContext: ctx, canvas, viewport });
				state.task = task;
				if (state.cancelled) {
					try { task.cancel(); } catch { /* best effort */ }
				}
				await task.promise;
				if (state.cancelled) {
					const err = new Error("Render cancelled");
					err.name = "AbortError";
					throw err;
				}
				const safe = providerSafePng(canvas.toBuffer("image/png"));
				const out = new Uint8Array(safe.byteLength);
				out.set(safe);
				parentPort.postMessage({ id, result: out }, [out.buffer]);
				return;
			} finally {
				activeRenders.delete(renderId);
			}
		}
		throw new Error("Unknown PDF worker operation: " + op);
	} catch (error) {
		parentPort.postMessage({ id, error: serializeError(error) });
	}
});
`;

interface PendingRpc {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
}

interface PdfWorkerSlot {
	worker: Worker;
	idleTimer: ReturnType<typeof setTimeout> | null;
	pending: Map<number, PendingRpc>;
	openDocs: Set<number>;
	disposed: boolean;
}

interface PdfWorkerPool {
	active: PdfWorkerSlot | null;
	nextId: number;
	nextRenderId: number;
	openCount: number;
}

const pdfWorkerHost = globalThis as typeof globalThis & { __lhPdfWorkerPool?: PdfWorkerPool };
const workerPool: PdfWorkerPool = pdfWorkerHost.__lhPdfWorkerPool ??= {
	active: null,
	nextId: 1,
	nextRenderId: 1,
	openCount: 0,
};

/** Internal test/diagnostics helper: total PDF document opens on the worker. */
export function getPdfWorkerOpenCount(): number {
	return workerPool.openCount;
}

/** Internal test helper: trigger the exact idle-expiration teardown path on the
 *  current idle PDF worker without awaiting async exit, so tests can verify
 *  replacement workers are never clobbered by a terminating predecessor. */
export function expireIdlePdfWorkerForTest(): boolean {
	const slot = workerPool.active;
	if (!slot || slot.disposed || slot.pending.size > 0 || slot.openDocs.size > 0) return false;
	clearSlotIdleTimer(slot);
	slot.disposed = true;
	workerPool.active = null;
	void slot.worker.terminate().catch(() => undefined);
	return true;
}

function clearSlotIdleTimer(slot: PdfWorkerSlot): void {
	if (slot.idleTimer) {
		clearTimeout(slot.idleTimer);
		slot.idleTimer = null;
	}
}

function updateSlotRef(slot: PdfWorkerSlot): void {
	if (slot.disposed) return;
	if (slot.pending.size > 0 || slot.openDocs.size > 0) {
		clearSlotIdleTimer(slot);
		slot.worker.ref();
	} else {
		slot.worker.unref();
		clearSlotIdleTimer(slot);
		const timer = setTimeout(() => {
			if (!slot.disposed && slot.pending.size === 0 && slot.openDocs.size === 0) {
				slot.disposed = true;
				slot.idleTimer = null;
				if (workerPool.active === slot) workerPool.active = null;
				void slot.worker.terminate().catch(() => undefined);
			}
		}, PDF_WORKER_IDLE_MS);
		timer.unref();
		slot.idleTimer = timer;
	}
}

function getPdfWorkerSlot(): PdfWorkerSlot {
	if (workerPool.active && !workerPool.active.disposed) return workerPool.active;
	const req = createRequire(import.meta.url);
	const pdfjsUrl = pathToFileURL(req.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href;
	const canvasUrl = pathToFileURL(req.resolve("@napi-rs/canvas")).href;
	const worker = new Worker(PDF_WORKER_SOURCE, {
		eval: true,
		workerData: {
			pdfjsUrl,
			canvasUrl,
			standardFontDataUrl: standardFontsDir(),
			wasmUrl: pdfWasmDir(),
		},
	});
	const slot: PdfWorkerSlot = {
		worker,
		idleTimer: null,
		pending: new Map(),
		openDocs: new Set(),
		disposed: false,
	};
	workerPool.active = slot;

	const failSlot = (error: Error) => {
		clearSlotIdleTimer(slot);
		slot.disposed = true;
		if (workerPool.active === slot) workerPool.active = null;
		slot.openDocs.clear();
		for (const [id, rpc] of slot.pending) {
			slot.pending.delete(id);
			rpc.reject(error);
		}
	};

	worker.on("message", (msg: { id?: number; result?: unknown; error?: { name?: string; message?: string } }) => {
		if (typeof msg?.id !== "number") return;
		const rpc = slot.pending.get(msg.id);
		if (!rpc) return;
		slot.pending.delete(msg.id);
		updateSlotRef(slot);
		if (msg.error) {
			const err = new Error(msg.error.message ?? "PDF worker error");
			if (msg.error.name) err.name = msg.error.name;
			rpc.reject(err);
		} else {
			rpc.resolve(msg.result);
		}
	});
	worker.on("error", (err) => failSlot(err instanceof Error ? err : new Error(String(err))));
	worker.on("exit", (code) => {
		failSlot(new Error(`PDF worker exited unexpectedly (${code})`));
	});

	return slot;
}

function pdfWorkerCall<T>(slot: PdfWorkerSlot, payload: Record<string, unknown>, transfer?: ArrayBuffer[]): Promise<T> {
	if (slot.disposed) return Promise.reject(new Error("PDF worker is closed"));
	const id = workerPool.nextId++;
	return new Promise<T>((resolve, reject) => {
		slot.pending.set(id, {
			resolve: resolve as (value: unknown) => void,
			reject,
		});
		updateSlotRef(slot);
		try {
			if (transfer && transfer.length > 0) slot.worker.postMessage({ ...payload, id }, transfer);
			else slot.worker.postMessage({ ...payload, id });
		} catch (error) {
			slot.pending.delete(id);
			updateSlotRef(slot);
			reject(error instanceof Error ? error : new Error(String(error)));
		}
	});
}

function toTransferableUint8Array(data: Uint8Array): Uint8Array {
	if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength && data.buffer instanceof ArrayBuffer) {
		return data;
	}
	return new Uint8Array(data);
}

const WORKER_PDF_DOC_SYMBOL = Symbol.for("learnharness.workerPdfDoc");

interface WorkerPdfDocInternals {
	docId: number;
	info(): Promise<{ page_count: number; mean_text_length: number; pages: PdfPageInfo[] }>;
	renderPage(pageNumber: number, opts: WorkerPdfRenderOptions, signal?: AbortSignal): Promise<Buffer>;
}

function createWorkerPdfDocProxy(slot: PdfWorkerSlot, docId: number, numPages: number): PDFDocumentProxy {
	const pageCache = new Map<number, PDFPageProxy>();

	const renderPage = async (pageNumber: number, opts: WorkerPdfRenderOptions, signal?: AbortSignal): Promise<Buffer> => {
		signal?.throwIfAborted();
		const renderId = workerPool.nextRenderId++;
		const onAbort = () => {
			if (!slot.disposed) {
				try { slot.worker.postMessage({ op: "cancelRender", renderId }); } catch { /* ignore */ }
			}
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		try {
			const bytes = await pdfWorkerCall<Uint8Array>(slot, {
				op: "render",
				docId,
				pageNumber,
				dpi: opts.dpi,
				crop: opts.crop,
				fitLongSide: opts.fitLongSide,
				renderId,
			});
			signal?.throwIfAborted();
			return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		} catch (error) {
			signal?.throwIfAborted();
			throw error;
		} finally {
			signal?.removeEventListener("abort", onAbort);
		}
	};

	const internals: WorkerPdfDocInternals = {
		docId,
		info: () => pdfWorkerCall<{ page_count: number; mean_text_length: number; pages: PdfPageInfo[] }>(slot, { op: "info", docId }),
		renderPage,
	};

	const proxy = {
		numPages,
		[WORKER_PDF_DOC_SYMBOL]: internals,
		getPage: async (pageNumber: number): Promise<PDFPageProxy> => {
			const existing = pageCache.get(pageNumber);
			if (existing) return existing;
			if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > numPages) {
				throw new Error(`Invalid page request: ${pageNumber}`);
			}
			const handle: WorkerPdfPageHandle = {
				render: (opts, signal) => renderPage(pageNumber, opts, signal),
			};
			const page = {
				pageNumber,
				[WORKER_PDF_PAGE_SYMBOL]: handle,
				getTextContent: () => pdfWorkerCall(slot, { op: "textContent", docId, pageNumber }),
				getOperatorList: () => pdfWorkerCall(slot, { op: "operatorList", docId, pageNumber }),
			} as unknown as PDFPageProxy;
			pageCache.set(pageNumber, page);
			return page;
		},
	};
	return proxy as unknown as PDFDocumentProxy;
}

function getWorkerDocInternals(doc: PDFDocumentProxy): WorkerPdfDocInternals | undefined {
	return (doc as unknown as Record<symbol, WorkerPdfDocInternals | undefined>)[WORKER_PDF_DOC_SYMBOL];
}

async function openWorkerPdfBytes(data: Uint8Array, signal?: AbortSignal) {
	// Pre-aborted calls must reject before touching the worker or transferring data.
	signal?.throwIfAborted();
	const slot = getPdfWorkerSlot();
	const owned = toTransferableUint8Array(data);
	const opened = await pdfWorkerCall<{ docId: number; numPages: number }>(
		slot,
		{ op: "open", data: owned },
		[owned.buffer as ArrayBuffer],
	).catch((error) => {
		signal?.throwIfAborted();
		throw error;
	});

	const { docId, numPages } = opened;
	workerPool.openCount++;
	slot.openDocs.add(docId);
	updateSlotRef(slot);

	let destruction: Promise<void> | undefined;
	const onAbort = () => { void destroy().catch(() => {}); };
	const destroy = () => destruction ??= (slot.disposed
		? Promise.resolve()
		: pdfWorkerCall<boolean>(slot, { op: "destroy", docId }).then(() => undefined)
	).finally(() => {
		slot.openDocs.delete(docId);
		signal?.removeEventListener("abort", onAbort);
		updateSlotRef(slot);
	});

	if (signal?.aborted) {
		await destroy().catch(() => {});
		signal.throwIfAborted();
	}

	signal?.addEventListener("abort", onAbort, { once: true });
	const doc = createWorkerPdfDocProxy(slot, docId, numPages);
	return { doc, task: { destroy } };
}

async function openDocument(filePath: string, signal?: AbortSignal) {
	signal?.throwIfAborted();
	return openPdfBytes(new Uint8Array(await fs.readFile(filePath)), signal);
}

type PdfLoadingTask = Pick<import("pdfjs-dist/legacy/build/pdf.mjs").PDFDocumentLoadingTask, "promise" | "destroy">;
type PdfTaskLoader = (data: Uint8Array, signal?: AbortSignal) => PdfLoadingTask | Promise<PdfLoadingTask>;

/** Open caller-owned bytes (the default path transfers them to the PDF worker).
 *  The caller owns task destruction. Custom loadTask seams run directly. */
export async function openPdfBytes(data: Uint8Array, signal?: AbortSignal, loadTask?: PdfTaskLoader) {
	signal?.throwIfAborted();
	if (!loadTask) {
		return openWorkerPdfBytes(data, signal);
	}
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

/** Cheap validity probe: getDocument resolves only for parseable PDFs —
 *  no page walk, no text extraction (unlike pdfInfo). The reader's upfront
 *  unreadable-source gate; garbage files throw pdfjs's precise error. */
export async function pdfProbe(filePath: string): Promise<void> {
	const { task } = await openDocument(filePath);
	try {
		// open succeeded
	} finally {
		await task.destroy().catch(() => {});
	}
}

async function computePdfInfo(doc: PDFDocumentProxy, filePath: string): Promise<PdfInfo> {
	const internals = getWorkerDocInternals(doc);
	if (internals) {
		const stats = await internals.info();
		return { path: filePath, ...stats };
	}
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const pages: PdfPageInfo[] = [];
	let totalText = 0;
	for (let i = 1; i <= doc.numPages; i++) {
		const page = await doc.getPage(i);
		const content = await page.getTextContent();
		let text = "";
		for (const it of content.items as unknown[]) {
			if (it && typeof it === "object" && "str" in (it as Record<string, unknown>)) {
				const str = (it as { str?: unknown }).str;
				if (typeof str === "string") text += str;
			}
		}
		const ops = await page.getOperatorList();
		let imageCount = 0;
		for (const fn of ops.fnArray) {
			if (fn === pdfjs.OPS.paintImageXObject) imageCount++;
		}
		let mathChars = 0;
		for (const c of text) {
			const code = c.codePointAt(0)!;
			if (
				(code >= 0x2200 && code <= 0x22ff) ||
				(code >= 0x2100 && code <= 0x214f) ||
				(code >= 0x2190 && code <= 0x21ff) ||
				(code >= 0x27c0 && code <= 0x27ef) ||
				(code >= 0x2980 && code <= 0x29ff) ||
				(code >= 0x2a00 && code <= 0x2aff) ||
				(code >= 0x0370 && code <= 0x03ff) ||
				(code >= 0x1d400 && code <= 0x1d7ff) ||
				"∫∑∏√∂∇∞≈≠≤≥±×÷∈∉⊂⊃∪∩∧∨¬∀∃∅".includes(c)
			) {
				mathChars++;
			}
		}
		totalText += text.length;
		pages.push({
			page: i,
			text_length: text.length,
			image_count: imageCount,
			math_density: Math.round((mathChars / Math.max(text.length, 1)) * 10000) / 10000,
		});
	}
	return {
		path: filePath,
		page_count: doc.numPages,
		mean_text_length: Math.round(totalText / Math.max(doc.numPages, 1)),
		pages,
	};
}

/** pdf_info from already-read bytes: validates and triages in a single open. */
export async function pdfInfoFromBytes(data: Uint8Array, filePath: string, signal?: AbortSignal): Promise<PdfInfo> {
	const { doc, task } = await openPdfBytes(data, signal);
	try {
		return await computePdfInfo(doc, filePath);
	} finally {
		await task.destroy().catch(() => {});
	}
}

/** pdf_info: page count + per-page triage signals. ALWAYS run first. */
export async function pdfInfo(filePath: string): Promise<PdfInfo> {
	const { doc, task } = await openDocument(filePath);
	try {
		return await computePdfInfo(doc, filePath);
	} finally {
		await task.destroy().catch(() => {});
	}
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
export function createPdfConverter(loadTask?: PdfTaskLoader) {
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
 * cap is checked before any page is read. Cancellation is cooperative: the
 * promise waits for opening/conversion and best-effort destruction, not a hard
 * deadline, so teardown finishes before the busy slot is released. */
export async function convertPdf(data: Uint8Array, maxPages: number, options?: { signal?: AbortSignal }): Promise<PdfConversion> {
	return defaultPdfConverter(data, maxPages, options);
}

/** A page's Markdown, or "" for a page with no text (the agent renders those). */
function pageMarkdown(page: PdfPage): string {
	return page.kind === "text" ? page.markdown : "";
}

/** pdf_extract: Markdown of the requested pages, `--- Page N ---` headed. */
export async function pdfExtract(filePath: string, pageSpec: string): Promise<string> {
	const { doc, task } = await openDocument(filePath);
	try {
		const pages = parsePageSpec(pageSpec, doc.numPages);
		if (pages.length === 0) return "No pages selected — page spec matched nothing.";
		const converted = await documentToMarkdown(doc, pages);
		return converted.map((page) => `--- Page ${page.number} ---\n${pageMarkdown(page)}`).join("\n");
	} finally {
		await task.destroy().catch(() => {});
	}
}

export interface PdfSearchHit {
	page: number;
	line: number;
	/** contextLines around the hit, `>>>` marking the hit line. */
	context: string;
}

function compileSearchPattern(query: string, literal?: boolean): RegExp {
	if (literal) return new RegExp(escapeRegex(query), "i");
	try {
		return new RegExp(query, "i");
	} catch (err) {
		throw new Error(`Invalid regex: ${(err as Error).message}`);
	}
}

function runSearchOnPages(
	pages: readonly PdfPage[],
	pattern: RegExp,
	contextLines: number,
): { hits: PdfSearchHit[]; pageTexts: Map<number, string> } {
	const hits: PdfSearchHit[] = [];
	const pageTexts = new Map<number, string>();
	for (const page of pages) {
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

/** pdf_search: keyword/regex across all pages with context lines.
 *  pageTexts rides along so the agent can extract a hit's full page without
 *  a second pass (the skill pipelines `search → extract` the same way). */
export async function pdfSearch(
	filePath: string,
	query: string,
	opts?: { contextLines?: number; literal?: boolean },
): Promise<{ hits: PdfSearchHit[]; pageTexts: Map<number, string> }> {
	const contextLines = opts?.contextLines ?? 3;
	const pattern = compileSearchPattern(query, opts?.literal);
	const { doc, task } = await openDocument(filePath);
	try {
		return runSearchOnPages(await documentToMarkdown(doc), pattern, contextLines);
	} finally {
		await task.destroy().catch(() => {});
	}
}

/** Job-scoped PDF document session: opens once, caches triage info and
 *  per-page Markdown (formatting is strictly page-local), and renders pages
 *  from the same open worker document. Always close() in finally. */
export interface PdfDocumentSession {
	readonly path: string;
	readonly numPages: number;
	info(): Promise<PdfInfo>;
	extract(pageSpec: string): Promise<string>;
	search(query: string, opts?: { contextLines?: number; literal?: boolean }): Promise<{ hits: PdfSearchHit[]; pageTexts: Map<number, string> }>;
	getPage(pageNumber: number): Promise<PDFPageProxy>;
	close(): Promise<void>;
}

export async function openPdfSession(filePath: string, signal?: AbortSignal): Promise<PdfDocumentSession> {
	const { doc, task } = await openDocument(filePath, signal);
	let cachedInfo: PdfInfo | undefined;
	const cachedPages = new Map<number, PdfPage>();

	async function ensurePages(numbers: readonly number[]): Promise<PdfPage[]> {
		const missing = numbers.filter((n) => !cachedPages.has(n));
		if (missing.length > 0) {
			const converted = await documentToMarkdown(doc, missing);
			for (const page of converted) cachedPages.set(page.number, page);
		}
		return numbers.map((n) => cachedPages.get(n)!);
	}

	return {
		path: filePath,
		numPages: doc.numPages,
		async info() {
			if (!cachedInfo) cachedInfo = await computePdfInfo(doc, filePath);
			return cachedInfo;
		},
		async extract(pageSpec: string) {
			const pages = parsePageSpec(pageSpec, doc.numPages);
			if (pages.length === 0) return "No pages selected — page spec matched nothing.";
			const converted = await ensurePages(pages);
			return converted.map((page) => `--- Page ${page.number} ---\n${pageMarkdown(page)}`).join("\n");
		},
		async search(query: string, opts?: { contextLines?: number; literal?: boolean }) {
			const contextLines = opts?.contextLines ?? 3;
			const pattern = compileSearchPattern(query, opts?.literal);
			const allNumbers = Array.from({ length: doc.numPages }, (_, i) => i + 1);
			const converted = await ensurePages(allNumbers);
			return runSearchOnPages(converted, pattern, contextLines);
		},
		getPage(pageNumber: number) {
			return doc.getPage(pageNumber);
		},
		async close() {
			await task.destroy().catch(() => {});
		},
	};
}

function escapeRegex(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Where rendered pages land (mirrors the skill's /tmp convention). */
export function renderDir(filePath: string): string {
	// FNV-1a short hash of the absolute path — stable per file, no deps.
	const abs = path.resolve(filePath);
	let h = 0x811c9dc5;
	for (let i = 0; i < abs.length; i++) {
		h ^= abs.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return path.join("/tmp", `lh-pdf-${h.toString(16).padStart(8, "0")}`);
}
