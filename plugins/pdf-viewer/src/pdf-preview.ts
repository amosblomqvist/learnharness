import { getDocument, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { filePathLabel, findBestContextPassageOnPage, findTextMatchOnPage } from "./citations.ts";

export interface PdfMetadataSummary {
	title?: string;
	author?: string;
	year?: string;
	numPages?: number;
}

export interface PdfCitationPreviewData {
	filePath: string;
	fileName: string;
	title: string;
	titleIsFileName: boolean;
	author?: string;
	year?: string;
	page: number;
	endPage?: number;
	paragraphs: string[];
}

export const pdfBytesCache = new Map<string, Uint8Array>();
const inFlightReads = new Map<string, Promise<Uint8Array>>();
const previewDocCache = new Map<string, Promise<PDFDocumentProxy>>();
const metadataCache = new Map<string, PdfMetadataSummary>();
const pageTextCache = new Map<string, { rawText: string; lineBreakOffsets: Set<number>; readable: string }>();

function base64ToBytes(base64: string): Uint8Array {
	const binary = window.atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

/** Read a local PDF once via plugin backend and cache its bytes for both viewer & hover previews. */
export async function loadCachedPdfBytes(ctx: PluginFrontendContext, pdfPath: string): Promise<Uint8Array> {
	const cached = pdfBytesCache.get(pdfPath);
	if (cached) return cached;
	const existing = inFlightReads.get(pdfPath);
	if (existing) return existing;

	const promise = ctx
		.call<{ base64: string }>("read-pdf", { path: pdfPath })
		.then((res) => {
			if (!res?.base64) throw new Error("Empty PDF response.");
			const decoded = base64ToBytes(res.base64);
			if (pdfBytesCache.size >= 8) {
				const oldest = pdfBytesCache.keys().next().value;
				if (oldest) pdfBytesCache.delete(oldest);
			}
			pdfBytesCache.set(pdfPath, decoded);
			return decoded;
		})
		.finally(() => {
			inFlightReads.delete(pdfPath);
		});

	inFlightReads.set(pdfPath, promise);
	return promise;
}

function cleanMetadataTitle(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const cleaned = raw.replace(/\s+/g, " ").trim();
	if (cleaned.length < 3) return undefined;
	// Ignore boilerplate office/export titles that are less informative than the filename
	if (
		/^(?:untitled|document\d*|slide\s*\d+|microsoft\s+(?:word|powerpoint|excel)|powerpoint\s+presentation|latex)$/i.test(cleaned) ||
		/^microsoft\s+(?:word|powerpoint)\s*[-–—]/i.test(cleaned) ||
		/\.(?:docx?|pptx?|xlsx?|tex|pdf)$/i.test(cleaned)
	) {
		return undefined;
	}
	return cleaned;
}

function cleanMetadataAuthor(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const cleaned = raw.replace(/\s+/g, " ").trim();
	if (cleaned.length < 2) return undefined;
	if (
		/^(?:unknown|user|admin|author|owner|default|apache\s+poi|libreoffice|openoffice|microsoft(?:\s+office|\s+word|\s+powerpoint)?|latex|pdftex|xetex|luatex|ghostscript|chromium|skia|wkhtmltopdf|quartz|macos|acrobat)$/i.test(
			cleaned,
		)
	) {
		return undefined;
	}
	// Keep author line concise for hover cards
	if (cleaned.length > 52) {
		const parts = cleaned.split(/\s*[;,]\s*|\s+and\s+/i).filter(Boolean);
		if (parts.length > 2) return `${parts[0]} et al.`;
		return `${cleaned.slice(0, 49).trimEnd()}…`;
	}
	return cleaned;
}

function parsePdfDateYear(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const m = /(?:D:)?((?:19|20)\d{2})/.exec(raw);
	return m ? m[1] : undefined;
}

async function getPreviewDoc(ctx: PluginFrontendContext, pdfPath: string): Promise<PDFDocumentProxy> {
	const cached = previewDocCache.get(pdfPath);
	if (cached) return cached;

	const promise = (async () => {
		const bytes = await loadCachedPdfBytes(ctx, pdfPath);
		// Pass a copy because pdf.js transfers the ArrayBuffer to its worker.
		const task = getDocument({ data: bytes.slice(), verbosity: 0 });
		const doc = await task.promise;
		// Cap cached preview documents so long sessions stay light on memory
		if (previewDocCache.size > 6) {
			const oldestKey = previewDocCache.keys().next().value;
			if (oldestKey && oldestKey !== pdfPath) {
				const oldPromise = previewDocCache.get(oldestKey);
				previewDocCache.delete(oldestKey);
				void oldPromise?.then((d) => d.destroy()).catch(() => {});
			}
		}
		return doc;
	})().catch((err) => {
		previewDocCache.delete(pdfPath);
		throw err;
	});

	previewDocCache.set(pdfPath, promise);
	return promise;
}

function formatReadablePageText(items: ReadonlyArray<{ str?: string; hasEOL?: boolean }>): {
	rawText: string;
	lineBreakOffsets: Set<number>;
	readable: string;
} {
	const rawChunks: string[] = [];
	const lineBreakOffsets = new Set<number>();
	const readableParts: string[] = [];
	let offset = 0;

	for (const item of items) {
		const s = typeof item.str === "string" ? item.str : "";
		if (s.length > 0) {
			rawChunks.push(s);
			offset += s.length;
			readableParts.push(s);
		}
		if (item.hasEOL) {
			if (offset > 0) lineBreakOffsets.add(offset);
			readableParts.push("\n");
		}
	}

	const rawText = rawChunks.join("");
	// Join wrapped lines cleanly, de-hyphenating line breaks while preserving paragraph breaks
	const readable = readableParts
		.join("")
		.replace(/-\n([a-zäöüß])/g, "$1")
		.replace(/\n{2,}/g, "\n\n")
		.replace(/[ \t]*\n[ \t]*/g, " ")
		.replace(/[ \t]{2,}/g, " ")
		.trim();

	return { rawText, lineBreakOffsets, readable };
}

function truncateCleanly(text: string, maxChars: number): string {
	const trimmed = text.replace(/\s+/g, " ").trim();
	if (trimmed.length <= maxChars) return trimmed;
	const cut = trimmed.slice(0, maxChars);
	const lastSpace = cut.lastIndexOf(" ");
	return `${(lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\s]+$/, "")}…`;
}

/** Build 1-2 short, scannable preview paragraphs around a matched quote (or page opening). */
export function buildPreviewParagraphs(
	rawText: string,
	lineBreakOffsets: ReadonlySet<number>,
	quote?: string,
): string[] {
	const cleanSlice = (start: number, end: number): string => {
		let out = "";
		for (let i = Math.max(0, start); i < Math.min(rawText.length, end); i++) {
			if (lineBreakOffsets.has(i)) {
				if (out.endsWith("-")) {
					out = out.slice(0, -1);
				} else if (out.length > 0 && !/\s$/.test(out)) {
					out += " ";
				}
			}
			out += rawText[i]!;
		}
		return out.replace(/\s+/g, " ").trim();
	};

	const trimmedQuote = quote?.trim();
	if (trimmedQuote && rawText) {
		const match =
			findTextMatchOnPage(rawText, trimmedQuote, { lineBreakOffsets }) ??
			findBestContextPassageOnPage(rawText, trimmedQuote, { lineBreakOffsets });
		if (match) {
			// Expand match end cleanly to end of word/sentence if close by
			const matchStart = match.matchIndex;
			let matchEnd = match.matchIndex + match.matchLength;
			const afterEnd = rawText.slice(matchEnd, Math.min(rawText.length, matchEnd + 90));
			const sentenceStop = /^[^.!?]{0,75}[.!?]/.exec(afterEnd);
			if (sentenceStop) {
				matchEnd += sentenceStop[0].length;
			}
			const firstPara = truncateCleanly(cleanSlice(matchStart, matchEnd), 165);

			// Grab following context as a crisp second paragraph (like Anara's citation popover)
			const restRaw = cleanSlice(matchEnd, Math.min(rawText.length, matchEnd + 220)).replace(/^[,;:\s]+/, "");
			const paras: string[] = [];
			if (firstPara) paras.push(firstPara);
			if (restRaw.length >= 24) {
				paras.push(truncateCleanly(restRaw, 145));
			}
			if (paras.length > 0) return paras;
		}
		return [truncateCleanly(trimmedQuote, 180)];
	}

	// No quote: show the opening text of the cited page
	if (rawText) {
		const opening = cleanSlice(0, Math.min(rawText.length, 320));
		if (opening) {
			const sentences = opening.split(/(?<=[.!?])\s+/).filter(Boolean);
			if (sentences.length >= 2 && sentences[0]!.length >= 30 && sentences[0]!.length <= 155) {
				return [
					truncateCleanly(sentences[0]!, 155),
					truncateCleanly(sentences.slice(1).join(" "), 145),
				];
			}
			return [truncateCleanly(opening, 210)];
		}
	}

	return [];
}

/** Load cached PDF metadata + page context snippet for a citation hover card. */
export async function loadCitationPreview(
	ctx: PluginFrontendContext,
	pdfPath: string,
	page: number,
	endPage?: number,
	quote?: string,
): Promise<PdfCitationPreviewData> {
	const fileName = filePathLabel(pdfPath);
	const doc = await getPreviewDoc(ctx, pdfPath);

	let meta = metadataCache.get(pdfPath);
	if (!meta) {
		try {
			const rawMeta = await doc.getMetadata();
			const info = (rawMeta?.info ?? {}) as Record<string, unknown>;
			meta = {
				title: cleanMetadataTitle(info.Title),
				author: cleanMetadataAuthor(info.Author),
				year: parsePdfDateYear(info.CreationDate) ?? parsePdfDateYear(info.ModDate),
				numPages: doc.numPages,
			};
		} catch {
			meta = { numPages: doc.numPages };
		}
		metadataCache.set(pdfPath, meta);
	}

	const clampedPage = Math.max(1, Math.min(doc.numPages || page, page));
	const pageKey = `${pdfPath}#${clampedPage}`;
	let pageData = pageTextCache.get(pageKey);
	if (!pageData) {
		try {
			const pageProxy = await doc.getPage(clampedPage);
			const content = await pageProxy.getTextContent();
			pageData = formatReadablePageText(
				content.items as ReadonlyArray<{ str?: string; hasEOL?: boolean }>,
			);
			if (pageTextCache.size > 120) {
				const oldest = pageTextCache.keys().next().value;
				if (oldest) pageTextCache.delete(oldest);
			}
			pageTextCache.set(pageKey, pageData);
		} catch {
			pageData = { rawText: "", lineBreakOffsets: new Set(), readable: "" };
		}
	}

	const paragraphs = buildPreviewParagraphs(pageData.rawText, pageData.lineBreakOffsets, quote);
	const title = meta.title ?? fileName;

	return {
		filePath: pdfPath,
		fileName,
		title,
		titleIsFileName: !meta.title,
		author: meta.author,
		year: meta.year,
		page: clampedPage,
		endPage: endPage && endPage > clampedPage ? endPage : undefined,
		paragraphs,
	};
}

/** Return synchronously cached metadata (if already loaded) so hover cards render zero-flicker. */
export function getCachedPdfMetadata(pdfPath: string): PdfMetadataSummary | undefined {
	return metadataCache.get(pdfPath);
}

/** Dispose cached preview PDF.js documents on plugin deactivation. */
export function disposePreviewCache(): void {
	for (const promise of previewDocCache.values()) {
		void promise.then((d) => d.destroy()).catch(() => {});
	}
	previewDocCache.clear();
}
