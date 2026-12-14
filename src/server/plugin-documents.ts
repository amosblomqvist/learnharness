import { readBoundedFormData, FormBodyLimitError } from "../../lib/bounded-form-data.ts";
import { convertPdf } from "../agent/subagents/pdf-ops.ts";
import { joinPages } from "../agent/subagents/pdf-markdown.ts";
import { PluginHostError } from "./plugin-host.ts";
import { serverLocale, serverTranslate } from "./i18n";
import { pluralForm } from "../core/i18n.ts";

export const MAX_DOCUMENT_BODY_BYTES = 26 * 1024 * 1024;
export const MAX_DOCUMENT_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_DOCUMENT_MARKDOWN_BYTES = 2 * 1024 * 1024;
export const MAX_DOCUMENT_PDF_PAGES = 1000;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];
const CONTROL = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/;

/** Pure upload conversion only: no learning, provider, or storage services.
 * Compose ONE instance process-wide. The fail-fast slot covers body reading,
 * conversion, and converter teardown, even after the caller has aborted. */
export function createPluginDocumentConverter(deps: { convertPdf?: typeof convertPdf } = {}) {
	const pdfConverter = deps.convertPdf ?? convertPdf;
	let busy = false;
	return {
		async convert(request: Request, signal: AbortSignal): Promise<{ name: string; markdown: string; notices: string[] }> {
			if (busy) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginDocumentErrors.conversionBusy"));
			busy = true;
			try {
				signal.throwIfAborted();
				let form: FormData;
				try {
					form = await readBoundedFormData(request, MAX_DOCUMENT_BODY_BYTES, signal);
				} catch (error) {
					signal.throwIfAborted();
					if (error instanceof FormBodyLimitError) throw new PluginHostError(413, serverTranslate(serverLocale(), "pluginDocumentErrors.uploadTooLarge"));
					throw new PluginHostError(400, serverTranslate(serverLocale(), "pluginDocumentErrors.uploadUnreadable"));
				}
				signal.throwIfAborted();
				const entries = [...form.entries()];
				const entry = entries[0];
				if (entries.length !== 1 || !entry || entry[0] !== "file" || !(entry[1] instanceof File)) {
					throw new PluginHostError(400, serverTranslate(serverLocale(), "pluginDocumentErrors.exactlyOneFile"));
				}
				const file = entry[1];
				if (file.size > MAX_DOCUMENT_FILE_BYTES) throw new PluginHostError(413, serverTranslate(serverLocale(), "pluginDocumentErrors.fileTooBig"));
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
						throw new PluginHostError(400, serverTranslate(serverLocale(), "pluginDocumentErrors.pdfUnreadable"));
					}
					signal.throwIfAborted();
					if (pdf.kind === "unreadable") throw new PluginHostError(400, serverTranslate(serverLocale(), "pluginDocumentErrors.pdfUnreadable"));
					if (pdf.kind === "too-long") throw new PluginHostError(400, serverTranslate(serverLocale(), "pluginDocumentErrors.pdfTooLong"));
					const skipped = pdf.pages.filter((page) => page.kind === "image-only").length;
					if (!pdf.pages.some((page) => page.kind === "text" && page.markdown.trim())) {
						throw new PluginHostError(400, serverTranslate(serverLocale(), skipped ? "pluginDocumentErrors.ocrUnsupportedNoText" : "pluginDocumentErrors.pdfBlankOrEmpty"));
					}
					markdown = joinPages(pdf.pages);
					notices.push(serverTranslate(serverLocale(), "pluginDocumentErrors.extractionMayContainErrors"));
					if (skipped) notices.push(serverTranslate(serverLocale(), `pluginDocumentErrors.skippedImageOnlyPages.${pluralForm(serverLocale(), skipped)}`, { count: skipped }));
				} else {
					try { markdown = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
					catch { throw new PluginHostError(400, serverTranslate(serverLocale(), "pluginDocumentErrors.notValidUtf8")); }
					if (CONTROL.test(markdown)) throw new PluginHostError(400, serverTranslate(serverLocale(), "pluginDocumentErrors.binaryOrControlChars"));
					if (!markdown.trim()) throw new PluginHostError(400, serverTranslate(serverLocale(), "pluginDocumentErrors.containsNoText"));
				}
				signal.throwIfAborted();
				if (new TextEncoder().encode(markdown).byteLength > MAX_DOCUMENT_MARKDOWN_BYTES) {
					throw new PluginHostError(413, serverTranslate(serverLocale(), "pluginDocumentErrors.markdownTooLarge"));
				}
				return { name: file.name, markdown, notices };
			} finally { busy = false; }
		},
	};
}
