/**
 * Server helpers for rendering PDF exam formula pages to PNGs and faithfully
 * transcribing formula-sheet images into Markdown + KaTeX using a configured
 * vision-capable model.
 */

import { normalizeContext, type ImageContent, type Message, type TextContent } from "@earendil-works/pi-ai";
import {
	detectFormulaSheetPages,
	isAutoPageSpec,
	parsePdfPageSpec,
	type FormulaDetectionMethod,
	type PdfPageTextSample,
} from "../core/contracts/formula-sheets.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import { CLAUDE_CODE_PROVIDER } from "../agent/claude-code/constants.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { openPdfBytes } from "../agent/subagents/pdf-ops.ts";
import { renderOpenPdfPage } from "../agent/subagents/headless.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { effectiveSettings } from "./stores.ts";

export interface RenderedFormulaPdfPage {
	page: number;
	png: Buffer;
}

const MAX_PDF_BYTES = 48 * 1024 * 1024;

export interface RenderFormulaPdfResult {
	totalPages: number;
	selectedPages: number[];
	detectionMethod: FormulaDetectionMethod;
	detectionReason: string;
	pages: RenderedFormulaPdfPage[];
}

async function readPdfPageTextSamples(
	doc: Awaited<ReturnType<typeof openPdfBytes>>["doc"],
	signal?: AbortSignal,
): Promise<PdfPageTextSample[]> {
	const samples: PdfPageTextSample[] = [];
	for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
		signal?.throwIfAborted();
		const pdfPage = await doc.getPage(pageNum);
		try {
			const content = await pdfPage.getTextContent();
			const lines: string[] = [];
			let current = "";
			for (const item of content.items) {
				if (item && typeof item === "object" && "str" in item) {
					const str = (item as { str?: unknown; hasEOL?: unknown }).str;
					if (typeof str === "string") current += str;
					if ((item as { hasEOL?: unknown }).hasEOL) {
						lines.push(current);
						current = "";
					} else {
						current += " ";
					}
				}
			}
			if (current.trim()) lines.push(current);
			samples.push({ page: pageNum, text: lines.join("\n") });
		} finally {
			pdfPage.cleanup();
		}
	}
	return samples;
}

export async function renderFormulaPdfPages(
	pdfBytes: Uint8Array,
	pageSpec: string = "",
	signal?: AbortSignal,
): Promise<RenderFormulaPdfResult> {
	if (pdfBytes.byteLength === 0) throw new Error("Uploaded PDF is empty.");
	if (pdfBytes.byteLength > MAX_PDF_BYTES) throw new Error("PDF exceeds 48 MiB limit.");

	const opened = await openPdfBytes(pdfBytes, signal);
	try {
		const totalPages = opened.doc.numPages;
		let selectedPages: number[];
		let detectionMethod: FormulaDetectionMethod;
		let detectionReason: string;

		if (isAutoPageSpec(pageSpec)) {
			const samples = await readPdfPageTextSamples(opened.doc, signal);
			const detected = detectFormulaSheetPages(samples);
			selectedPages = detected.pages;
			detectionMethod = detected.method;
			detectionReason = detected.reason;
		} else {
			const parsed = parsePdfPageSpec(pageSpec, totalPages);
			if (!parsed.ok) throw new Error(parsed.error);
			selectedPages = parsed.pages;
			detectionMethod = "manual";
			detectionReason = `Manual page selection: P.${selectedPages.join(", ")}`;
		}

		const rendered: RenderedFormulaPdfPage[] = [];
		for (const pageNum of selectedPages) {
			signal?.throwIfAborted();
			const pdfPage = await opened.doc.getPage(pageNum);
			try {
				const png = await renderOpenPdfPage(pdfPage, { dpi: 180, fitLongSide: 2000 }, signal);
				rendered.push({ page: pageNum, png });
			} finally {
				pdfPage.cleanup();
			}
		}
		return {
			totalPages,
			selectedPages,
			detectionMethod,
			detectionReason,
			pages: rendered,
		};
	} finally {
		await opened.task.destroy();
	}
}

export interface ExtractImageInput {
	dataBase64: string;
	mimeType: string;
	label?: string;
}

const EXTRACT_SYSTEM_PROMPT = [
	"You are a precision verbatim transcriber for university exam Official Formula Sheets.",
	"Convert the attached exam formula sheet image(s) into clean, well-structured Markdown + LaTeX (KaTeX-compatible).",
	"",
	"STRICT RULES:",
	"1. **Verbatim Fidelity Only**: Transcribe ONLY the formulas, constants, tables, conditions, and headings that are visibly printed in the official formula sheet / reference tables. NEVER invent, add, or 'helpfully complete' missing formulas, derivations, or properties that are NOT printed on the page.",
	"2. **Filter Out Exam Questions & Deduplicate**: If any attached page is an exam cover page, instruction block, blank page, or numbered exam question/problem rather than part of the official formula sheet / appendix / constants table, IGNORE those exam questions completely. If multiple past papers repeat the same formula verbatim, keep ONE clean copy without duplicating.",
	"3. **Exact Notation**: Preserve exact symbols, subscripts, superscripts, signs, limits of integration/summation, vector/hat/tilde accents, and given constant values verbatim.",
	"4. **KaTeX Formatting**: Use `$...$` for inline math and `$$...$$` on separate lines for display formulas. Use Markdown tables (`| ... |`) for transform pairs, integral tables, or distribution tables.",
	"5. **Diagrams & Illegible Spots**: If a page contains a circuit diagram, plot, or unreadable smudge that cannot be accurately represented in text/LaTeX, place a brief marker `[Diagram / illegible spot — verify against original image]` in place rather than guessing.",
	"6. **Clean Output**: Output ONLY the transcribed Markdown document — no conversational preamble, no closing commentary, and no outer triple-backtick markdown fence wrapping the entire document.",
].join("\n");

async function resolveVisionEngine(): Promise<PiEngine> {
	const effective = effectiveSettings();
	const candidates = [
		effective.models.vision,
		effective.models.strong,
		effective.models.cheap,
	];

	const tried = new Set<string>();
	for (const spec of candidates) {
		if (!spec) continue;
		const key = `${spec.provider}:${spec.id}`;
		if (tried.has(key)) continue;
		tried.add(key);
		if (spec.provider === CLAUDE_CODE_PROVIDER || spec.provider === ANTIGRAVITY_PROVIDER) continue;
		if (isSubscriptionProvider(spec.provider)) {
			await refreshConnectionCatalog(spec.provider).catch(() => {});
		}
		if (!providerKeyPresent(spec.provider)) continue;
		try {
			const engine = piEngineForSpec(spec);
			if (engine.model.input?.includes("image") || spec === effective.models.vision || spec === effective.models.strong) {
				return engine;
			}
		} catch {
			// try next slot
		}
	}

	throw new Error("No vision-capable model is configured. Configure an image-capable Vision or Strong model in Settings -> Agent.");
}

function stripOuterMarkdownFence(text: string): string {
	const trimmed = text.trim();
	const match = /^```(?:markdown|md)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(trimmed);
	return match ? match[1]!.trim() : trimmed;
}

export async function extractFormulaMarkdownFromImages(opts: {
	images: ExtractImageInput[];
	courseHint?: string;
	signal?: AbortSignal;
}): Promise<{ markdown: string; model: string }> {
	if (opts.images.length === 0) {
		throw new Error("At least one formula sheet image is required.");
	}
	const engine = await resolveVisionEngine();
	const content: Array<TextContent | ImageContent> = [
		{
			type: "text",
			text: [
				opts.courseHint?.trim() ? `Course / Exam context: ${opts.courseHint.trim()}` : undefined,
				`Transcribe all ${opts.images.length} attached Official Exam Formula Sheet page(s) verbatim into Markdown + KaTeX:`,
			].filter(Boolean).join("\n"),
		},
	];
	for (let i = 0; i < opts.images.length; i++) {
		const img = opts.images[i]!;
		if (img.label) {
			content.push({ type: "text", text: `--- Page ${i + 1}: ${img.label} ---` });
		}
		content.push({
			type: "image",
			data: img.dataBase64,
			mimeType: img.mimeType || "image/png",
		});
	}

	const messages: Message[] = [
		{ role: "user", content, timestamp: Date.now() },
	];

	const stream = engine.streamFn(
		engine.model,
		normalizeContext({ systemPrompt: EXTRACT_SYSTEM_PROMPT, messages, tools: [] }),
		{
			signal: opts.signal,
		},
	);

	let text = "";
	for await (const event of stream) {
		if (event.type === "text_delta") {
			text += event.delta;
		} else if (event.type === "done") {
			const finalText = event.message.content
				.filter((part): part is TextContent => part.type === "text")
				.map((part) => part.text)
				.join("");
			if (finalText) text = finalText;
		} else if (event.type === "error") {
			throw new Error(event.error.errorMessage || "Formula extraction model call failed.");
		}
	}

	const cleaned = stripOuterMarkdownFence(text);
	if (!cleaned) {
		throw new Error("Model returned empty transcription.");
	}
	return {
		markdown: cleaned,
		model: `${engine.model.provider}:${engine.model.id}`,
	};
}
