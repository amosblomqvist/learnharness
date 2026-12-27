import { readBoundedFormData, FormBodyLimitError } from "../../lib/bounded-form-data.ts";
import { convertPdf, openPdfBytes } from "../agent/subagents/pdf-ops.ts";
import { joinPages } from "../agent/subagents/pdf-markdown.ts";
import { MAX_PDF_CANVAS_PIXELS, renderOpenPdfPage } from "../agent/subagents/headless.ts";
import type { PluginPdfInfo, PluginPdfRenderResult } from "../core/plugins.ts";
import { PluginHostError } from "./plugin-host.ts";

export const MAX_DOCUMENT_BODY_BYTES = 26 * 1024 * 1024;
export const MAX_DOCUMENT_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_DOCUMENT_MARKDOWN_BYTES = 2 * 1024 * 1024;
export const MAX_DOCUMENT_PDF_PAGES = 1000;
export const MIN_PDF_RENDER_SCALE = 0.5;
export const MAX_PDF_RENDER_SCALE = 3.0;
export const DEFAULT_PDF_RENDER_SCALE = 1.5;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ALLOWED_PDF_MIMES = new Set(["", "application/pdf", "application/x-pdf", "application/octet-stream"]);
const CONTROL = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/;
const CONTROL_ALL = new RegExp(CONTROL.source, "g");

function baseMime(value: string): string {
	return (value.split(";")[0] ?? "").trim().toLowerCase();
}

function pngDimensions(png: Buffer): { width: number; height: number } {
	if (
		png.length < 24 ||
		!PNG_SIGNATURE.every((byte, i) => png[i] === byte) ||
		png.toString("ascii", 12, 16) !== "IHDR"
	) {
		throw new PluginHostError(500, "Rendered PDF page is not a valid PNG.");
	}
	const width = png.readUInt32BE(16);
	const height = png.readUInt32BE(20);
	if (width < 1 || height < 1) throw new PluginHostError(500, "Rendered PDF page has invalid dimensions.");
	return { width, height };
}

function isAbortError(error: unknown): boolean {
	return error instanceof Error && error.name === "AbortError";
}

async function readForm(request: Request, signal: AbortSignal): Promise<FormData> {
	try {
		return await readBoundedFormData(request, MAX_DOCUMENT_BODY_BYTES, signal);
	} catch (error) {
		signal.throwIfAborted();
		if (error instanceof FormBodyLimitError) {
			throw new PluginHostError(413, "Document upload is too large. Max 26 MiB including multipart metadata.");
		}
		throw new PluginHostError(400, "Could not read the upload. It may be incomplete; please select the file again.");
	}
}

async function readPdfBytes(file: File, signal: AbortSignal): Promise<Uint8Array> {
	if (file.size > MAX_DOCUMENT_FILE_BYTES) throw new PluginHostError(413, "Too big. Max 25 MiB.");
	if (!ALLOWED_PDF_MIMES.has(baseMime(file.type))) {
		throw new PluginHostError(400, "Only PDF files are supported.");
	}
	const bytes = new Uint8Array(await file.arrayBuffer());
	signal.throwIfAborted();
	if (bytes.length < PDF_MAGIC.length || !PDF_MAGIC.every((byte, i) => bytes[i] === byte)) {
		throw new PluginHostError(400, "File does not have a valid PDF header.");
	}
	return bytes;
}

/** Pure upload conversion & PDF rasterization: no learning, provider, or storage services.
 * Compose ONE instance process-wide. The fail-fast slot covers body reading,
 * conversion/rendering, and pdfjs teardown, even after the caller has aborted. */
export function createPluginDocumentConverter(deps: {
	convertPdf?: typeof convertPdf;
	openPdf?: typeof openPdfBytes;
	renderPage?: typeof renderOpenPdfPage;
} = {}) {
	const pdfConverter = deps.convertPdf ?? convertPdf;
	const pdfOpener = deps.openPdf ?? openPdfBytes;
	const pageRenderer = deps.renderPage ?? renderOpenPdfPage;
	let busy = false;

	async function withSlot<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
		if (busy) throw new PluginHostError(409, "Document conversion is busy. Please retry.");
		busy = true;
		try {
			signal.throwIfAborted();
			return await fn();
		} finally {
			busy = false;
		}
	}

	async function withOpenPdf<T>(
		bytes: Uint8Array,
		signal: AbortSignal,
		work: (doc: Awaited<ReturnType<typeof openPdfBytes>>["doc"]) => Promise<T>,
		renderErrorMessage = "Could not open this PDF.",
	): Promise<T> {
		let opened: Awaited<ReturnType<typeof openPdfBytes>> | undefined;
		let openedOk = false;
		let result: T | undefined;
		let failure: unknown;
		try {
			opened = await pdfOpener(bytes, signal);
			openedOk = true;
			signal.throwIfAborted();
			result = await work(opened.doc);
		} catch (error) {
			failure = error;
		} finally {
			try {
				await opened?.task.destroy();
			} catch (error) {
				if (!signal.aborted && !isAbortError(failure)) failure ??= error;
			}
		}
		signal.throwIfAborted();
		if (isAbortError(failure)) throw failure;
		if (failure instanceof PluginHostError) throw failure;
		if (failure !== undefined) {
			throw new PluginHostError(400, openedOk ? renderErrorMessage : "Could not open this PDF.");
		}
		return result!;
	}

	return {
		async convert(request: Request, signal: AbortSignal): Promise<{ name: string; markdown: string; notices: string[] }> {
			return withSlot(signal, async () => {
				const form = await readForm(request, signal);
				signal.throwIfAborted();
				const entries = [...form.entries()];
				const entry = entries[0];
				if (entries.length !== 1 || !entry || entry[0] !== "file" || !(entry[1] instanceof File)) {
					throw new PluginHostError(400, "Upload exactly one file in the file field.");
				}
				const file = entry[1];
				if (file.size > MAX_DOCUMENT_FILE_BYTES) throw new PluginHostError(413, "Too big. Max 25 MiB.");
				const bytes = new Uint8Array(await file.arrayBuffer());
				signal.throwIfAborted();
				let markdown: string;
				const notices: string[] = [];
				if (PDF_MAGIC.every((byte, i) => bytes[i] === byte) || /\.pdf$/i.test(file.name)) {
					// Await the actual converter, never an abort race: its promise includes
					// loading-task destruction, which must settle before releasing busy.
					let pdf;
					try { pdf = await pdfConverter(bytes, MAX_DOCUMENT_PDF_PAGES, { signal }); }
					catch {
						signal.throwIfAborted();
						throw new PluginHostError(400, "Could not open this PDF.");
					}
					signal.throwIfAborted();
					if (pdf.kind === "unreadable") throw new PluginHostError(400, "Could not open this PDF.");
					if (pdf.kind === "too-long") throw new PluginHostError(400, "Too long. Max 1,000 pages.");
					const skipped = pdf.pages.filter((page) => page.kind === "image-only").length;
					if (!pdf.pages.some((page) => page.kind === "text" && page.markdown.trim())) {
						throw new PluginHostError(400, skipped ? "OCR is not supported. This PDF has no extractable text." : "This PDF is blank or contains no extractable text.");
					}
					markdown = joinPages(pdf.pages);
					notices.push("PDF text extraction may contain errors; check the result against the original.");
					if (skipped) notices.push(`Skipped ${skipped} image-only ${skipped === 1 ? "page" : "pages"}; OCR is not supported.`);
				} else {
					try { markdown = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
					catch { throw new PluginHostError(400, "This document is not valid UTF-8 text."); }
					if (CONTROL.test(markdown)) throw new PluginHostError(400, "This document contains binary or control characters, not supported text.");
					if (!markdown.trim()) throw new PluginHostError(400, "This document contains no text.");
				}
				signal.throwIfAborted();
				if (new TextEncoder().encode(markdown).byteLength > MAX_DOCUMENT_MARKDOWN_BYTES) {
					throw new PluginHostError(413, "Converted Markdown is too large. Max 2 MiB.");
				}
				return { name: file.name, markdown, notices };
			});
		},
		async pdfInfo(request: Request, signal: AbortSignal): Promise<PluginPdfInfo> {
			return withSlot(signal, async () => {
				const form = await readForm(request, signal);
				signal.throwIfAborted();
				const entries = [...form.entries()];
				const entry = entries[0];
				if (entries.length !== 1 || !entry || entry[0] !== "file" || !(entry[1] instanceof File)) {
					throw new PluginHostError(400, "Upload exactly one PDF file in the file field.");
				}
				const bytes = await readPdfBytes(entry[1], signal);
				return withOpenPdf(bytes, signal, async (doc) => {
					const pageCount = doc.numPages;
					if (!Number.isInteger(pageCount) || pageCount < 1) throw new PluginHostError(400, "Could not open this PDF.");
					if (pageCount > MAX_DOCUMENT_PDF_PAGES) throw new PluginHostError(400, "Too long. Max 1,000 pages.");
					const meta = typeof doc.getMetadata === "function" ? await doc.getMetadata().catch(() => null) : null;
					signal.throwIfAborted();
					const rawTitle = (meta?.info as Record<string, unknown> | undefined)?.Title;
					const title = typeof rawTitle === "string" ? rawTitle.replace(CONTROL_ALL, "").trim() || undefined : undefined;
					return {
						pageCount,
						...(title ? { title } : {}),
						maxRenderPixels: MAX_PDF_CANVAS_PIXELS,
						maxBytes: MAX_DOCUMENT_FILE_BYTES,
					};
				});
			});
		},
		async renderPdfPage(request: Request, signal: AbortSignal): Promise<PluginPdfRenderResult> {
			return withSlot(signal, async () => {
				const form = await readForm(request, signal);
				signal.throwIfAborted();
				let file: File | undefined;
				let pageRaw: string | undefined;
				let scaleRaw: string | undefined;
				for (const [key, value] of form.entries()) {
					if (key === "file") {
						if (file !== undefined || !(value instanceof File)) {
							throw new PluginHostError(400, "Upload exactly one PDF file in the file field.");
						}
						file = value;
					} else if (key === "page") {
						if (pageRaw !== undefined || typeof value !== "string") {
							throw new PluginHostError(400, "page must be a positive integer.");
						}
						pageRaw = value;
					} else if (key === "scale") {
						if (scaleRaw !== undefined || typeof value !== "string") {
							throw new PluginHostError(400, "scale must be a number between 0.5 and 3.0.");
						}
						scaleRaw = value;
					} else {
						throw new PluginHostError(400, `Unsupported form field: ${key}`);
					}
				}
				if (!file) throw new PluginHostError(400, "Upload exactly one PDF file in the file field.");
				if (!pageRaw || !/^[1-9]\d*$/.test(pageRaw.trim())) {
					throw new PluginHostError(400, "page must be a positive integer.");
				}
				const pageNumber = Number(pageRaw.trim());
				if (!Number.isSafeInteger(pageNumber) || pageNumber < 1) {
					throw new PluginHostError(400, "page must be a positive integer.");
				}
				let scale = DEFAULT_PDF_RENDER_SCALE;
				if (scaleRaw !== undefined && scaleRaw.trim() !== "") {
					const parsed = Number(scaleRaw.trim());
					if (!Number.isFinite(parsed) || parsed < MIN_PDF_RENDER_SCALE || parsed > MAX_PDF_RENDER_SCALE) {
						throw new PluginHostError(400, "scale must be a number between 0.5 and 3.0.");
					}
					scale = parsed;
				}
				const bytes = await readPdfBytes(file, signal);
				return withOpenPdf(
					bytes,
					signal,
					async (doc) => {
						const pageCount = doc.numPages;
						if (!Number.isInteger(pageCount) || pageCount < 1) throw new PluginHostError(400, "Could not open this PDF.");
						if (pageCount > MAX_DOCUMENT_PDF_PAGES) throw new PluginHostError(400, "Too long. Max 1,000 pages.");
						if (pageNumber < 1 || pageNumber > pageCount) {
							throw new PluginHostError(400, `Page ${pageNumber} is out of range (1..${pageCount}).`);
						}
						const page = await doc.getPage(pageNumber);
						try {
							signal.throwIfAborted();
							const png = await pageRenderer(page, { dpi: scale * 72 }, signal);
							signal.throwIfAborted();
							const { width, height } = pngDimensions(png);
							return {
								page: pageNumber,
								pageCount,
								width,
								height,
								mimeType: "image/png" as const,
								dataBase64: png.toString("base64"),
							};
						} finally {
							page.cleanup();
						}
					},
					"Could not render this PDF page.",
				);
			});
		},
	};
}
