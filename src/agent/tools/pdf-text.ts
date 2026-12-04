import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { pdfExtract, pdfInfo, pdfSearch } from "../subagents/pdf-ops.ts";
import { resolveSourcePath } from "./fs-shared.ts";

/**
 * Text-only PDF tools over the learner's own files, for the teaching
 * assistant: page triage, page text and search. The same three operations
 * the researcher has for downloaded PDFs (tools/pdf-read.ts), but the path
 * goes through resolveSourcePath, so File access settings and the
 * protected-location denials apply exactly as they do to read. No page
 * rendering: a scanned page or a formula set as an image is out of reach.
 *
 * Tool contract (the web.ts law): never throw into the agent loop. Every
 * failure returns an error string the model can adapt to.
 */

/** Extract output ceiling: narrow the page spec instead of dumping a book. */
const EXTRACT_MAX_CHARS = 24_000;
/** Search hits returned per call. */
const SEARCH_MAX_HITS = 40;

const pathInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Path to the PDF (relative or absolute)" }),
});
const extractInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Path to the PDF (relative or absolute)" }),
	pages: Type.String({ description: "Pages to extract: 'all', '1-5', '1,3,7', or '3'. Use pdf_info first; narrow the spec for big documents." }),
});
const searchInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Path to the PDF (relative or absolute)" }),
	query: Type.String({ minLength: 1, description: "Text to find (case-insensitive)" }),
});

function failure(tool: string, error: unknown): string {
	return `${tool} failed: ${error instanceof Error ? error.message : String(error)}`;
}

export function createPdfTextTools(): Record<string, AgentTool<any>> {
	return {
		pdf_info: {
			name: "pdf_info",
			label: "pdf_info",
			description: "Triage a PDF file: page count plus per-page signals (text_length, image_count, math_density). Call this before extracting. File access settings and protected-location denials apply.",
			parameters: pathInput,
			execute: serverExecute("pdf_info", pathInput, async ({ path }) => {
				try {
					const info = await pdfInfo(resolveSourcePath(path));
					return { page_count: info.page_count, mean_text_length: info.mean_text_length, pages: info.pages };
				} catch (error) { return failure("pdf_info", error); }
			}),
		},
		pdf_extract: {
			name: "pdf_extract",
			label: "pdf_extract",
			description: "Extract the text of pages of a PDF file (spec: 'all', '1-5', '1,3,7', '3'). Text only: a scanned page or a formula set as an image comes back empty.",
			parameters: extractInput,
			execute: serverExecute("pdf_extract", extractInput, async ({ path, pages }) => {
				try {
					const text = await pdfExtract(resolveSourcePath(path), pages);
					return text.length > EXTRACT_MAX_CHARS
						? `${text.slice(0, EXTRACT_MAX_CHARS)}\n\n[Output truncated at ${EXTRACT_MAX_CHARS} chars. Narrow the page spec and extract in smaller batches.]`
						: text;
				} catch (error) { return failure("pdf_extract", error); }
			}),
		},
		pdf_search: {
			name: "pdf_search",
			label: "pdf_search",
			description: "Find text in a PDF file. Returns the pages and lines that hit, with context.",
			parameters: searchInput,
			execute: serverExecute("pdf_search", searchInput, async ({ path, query }) => {
				try {
					const { hits } = await pdfSearch(resolveSourcePath(path), query, { literal: true });
					return hits.length > SEARCH_MAX_HITS
						? { hits: hits.slice(0, SEARCH_MAX_HITS), note: `${hits.length - SEARCH_MAX_HITS} more hits not shown. Use a more specific query.` }
						: { hits };
				} catch (error) { return failure("pdf_search", error); }
			}),
		},
	};
}
