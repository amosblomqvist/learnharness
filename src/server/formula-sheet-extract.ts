/**
 * Pure-AI PDF formula-sheet reader & verbatim extractor.
 *
 * Zero local regex/text heuristics:
 * 1. Stage 1 (AI Visual Page Locator): renders every page of the PDF at compact
 *    triage resolution and lets the configured vision model visually identify
 *    exactly which page(s) contain official formula sheets / reference tables.
 * 2. Stage 2 (High-Res Original Capture): renders ONLY the AI-confirmed formula
 *    pages at crisp high resolution (185 DPI / 2048px) for the right-panel
 *    original-image viewer.
 * 3. Stage 3 (AI Verbatim Transcription): transcribes those crisp formula pages
 *    into clean Markdown + KaTeX without inventing out-of-sheet formulas.
 */

import { normalizeContext, type ImageContent, type Message, type TextContent } from "@earendil-works/pi-ai";
import {
	isAutoPageSpec,
	MAX_AI_SCAN_PDF_PAGES,
	MAX_PDF_IMPORT_PAGES,
	parseAiLocatedPages,
	parsePdfPageSpec,
	type FormulaDetectionMethod,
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

export interface RenderFormulaPdfResult {
	totalPages: number;
	selectedPages: number[];
	detectionMethod: FormulaDetectionMethod;
	detectionReason: string;
	model?: string;
	pages: RenderedFormulaPdfPage[];
}

const MAX_PDF_BYTES = 48 * 1024 * 1024;
const AI_TRIAGE_BATCH_SIZE = 10;

const LOCATE_SYSTEM_PROMPT = [
	"You are inspecting rendered pages from a university exam paper or study PDF.",
	"Your ONLY job is to identify which 1-based page numbers contain an **Official Formula Sheet / Reference Formulas / Reference Tables** (such as Laplace/Fourier/Z-transform tables, integral/derivative tables, probability distribution tables, trigonometric/vector identities, or physical/mathematical constants tables).",
	"",
	"RULES:",
	"- Visually inspect every attached page carefully — do NOT rely on page order (formula sheets may appear at the front, middle appendix, back, or span the entire PDF).",
	"- EXCLUDE exam cover pages, candidate instructions, blank pages, grading rubrics, and ordinary numbered exam questions/problems/solutions.",
	"- INCLUDE a page if it is a formula sheet page, reference table page, constants sheet, OR if it contains a dedicated official 'Useful Formulas / Reference Formulas' box.",
	"- If NONE of the attached pages in this batch contain formula sheets or reference tables, return an empty array `[]`.",
	"- Output STRICT JSON ONLY (no markdown prose outside JSON): {\"formulaPages\": [11, 12], \"summary\": \"short 1-sentence description\"}",
].join("\n");

const EXTRACT_SYSTEM_PROMPT = [
	"You are a precision verbatim transcriber for university exam Official Formula Sheets.",
	"Convert the attached exam formula sheet image(s) into clean, well-structured Markdown + LaTeX (KaTeX-compatible).",
	"",
	"STRICT RULES:",
	"1. **Verbatim Fidelity Only**: Transcribe ONLY the formulas, constants, tables, conditions, and headings that are visibly printed in the official formula sheet / reference tables. NEVER invent, add, or 'helpfully complete' missing formulas, derivations, or properties that are NOT printed on the page.",
	"2. **Filter Out Exam Questions & Deduplicate**: If any attached page also contains an exam cover, instruction block, blank space, or numbered exam questions/problems, IGNORE those exam questions completely and transcribe ONLY the official formula sheet / reference tables. If multiple past papers repeat the same formula verbatim, keep ONE clean copy without duplicating.",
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

async function runVisionCompletion(
	engine: PiEngine,
	systemPrompt: string,
	content: Array<TextContent | ImageContent>,
	signal?: AbortSignal,
): Promise<string> {
	const messages: Message[] = [
		{ role: "user", content, timestamp: Date.now() },
	];
	const stream = engine.streamFn(
		engine.model,
		normalizeContext({ systemPrompt, messages, tools: [] }),
		{ signal },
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
			throw new Error(event.error.errorMessage || "Vision model call failed.");
		}
	}
	return text.trim();
}

async function locateFormulaPagesWithAi(
	doc: Awaited<ReturnType<typeof openPdfBytes>>["doc"],
	signal?: AbortSignal,
): Promise<{ pages: number[]; reason: string; model: string }> {
	const totalPages = doc.numPages;
	if (totalPages > MAX_AI_SCAN_PDF_PAGES) {
		throw new Error(
			`PDF has ${totalPages} pages (exceeds ${MAX_AI_SCAN_PDF_PAGES}-page AI full-scan cap). Open Page Override to specify a page range.`,
		);
	}

	const engine = await resolveVisionEngine();
	const modelId = `${engine.model.provider}:${engine.model.id}`;
	const found = new Set<number>();
	const summaries: string[] = [];

	for (let start = 1; start <= totalPages; start += AI_TRIAGE_BATCH_SIZE) {
		const end = Math.min(totalPages, start + AI_TRIAGE_BATCH_SIZE - 1);
		const content: Array<TextContent | ImageContent> = [
			{
				type: "text",
				text: `Total PDF pages: ${totalPages}. Inspect pages ${start}–${end} below and return strict JSON {"formulaPages": [...], "summary": "..."} listing ONLY the 1-based page numbers in this batch that contain an official formula sheet or reference tables.`,
			},
		];

		for (let pageNum = start; pageNum <= end; pageNum++) {
			signal?.throwIfAborted();
			const pdfPage = await doc.getPage(pageNum);
			try {
				const thumbPng = await renderOpenPdfPage(pdfPage, { dpi: 84, fitLongSide: 840 }, signal);
				content.push({ type: "text", text: `Page ${pageNum} of ${totalPages}:` });
				content.push({
					type: "image",
					data: thumbPng.toString("base64"),
					mimeType: "image/png",
				});
			} finally {
				pdfPage.cleanup();
			}
		}

		const rawReply = await runVisionCompletion(engine, LOCATE_SYSTEM_PROMPT, content, signal);
		const parsed = parseAiLocatedPages(rawReply, totalPages);
		for (const p of parsed.pages) {
			if (p >= start && p <= end) found.add(p);
		}
		if (parsed.summary) summaries.push(parsed.summary);
	}

	const selected = [...found].sort((a, b) => a - b).slice(0, MAX_PDF_IMPORT_PAGES);
	const reason = selected.length > 0
		? `AI visual scan (${totalPages} pages) located formula pages: P.${selected.join(", ")}${summaries[0] ? ` (${summaries[0]})` : ""}`
		: `AI scanned all ${totalPages} pages and found no formula sheet pages`;
	return { pages: selected, reason, model: modelId };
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
		let model: string | undefined;

		if (isAutoPageSpec(pageSpec)) {
			const located = await locateFormulaPagesWithAi(opened.doc, signal);
			selectedPages = located.pages;
			detectionMethod = "ai-vision";
			detectionReason = located.reason;
			model = located.model;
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
				const png = await renderOpenPdfPage(pdfPage, { dpi: 185, fitLongSide: 2048 }, signal);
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
			...(model ? { model } : {}),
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

	const rawText = await runVisionCompletion(engine, EXTRACT_SYSTEM_PROMPT, content, opts.signal);
	const cleaned = stripOuterMarkdownFence(rawText);
	if (!cleaned) {
		throw new Error("Model returned empty transcription.");
	}
	return {
		markdown: cleaned,
		model: `${engine.model.provider}:${engine.model.id}`,
	};
}

const MERGE_SYSTEM_PROMPT = [
	"You are merging multiple Official Exam Formula Sheets from different past exam papers of the SAME university course into ONE unified, clean Markdown + LaTeX (KaTeX-compatible) Official Formula Sheet.",
	"",
	"STRICT RULES:",
	"1. **Strict Verbatim Union Only**: Include EVERY formula, identity, table, and physical/mathematical constant that appears in ANY of the input sheets. NEVER invent, extrapolate, or add formulas that do NOT appear in at least one input sheet.",
	"2. **Deduplicate Cleanly**: Remove exact or trivial duplicates that repeat across multiple years' papers so each formula appears once.",
	"3. **Organize by Topic**: Group related formulas cleanly under concise Markdown headings (`### ...`) and preserve Markdown tables for transform/integral/distribution tables.",
	"4. **Preserve Variants When Different**: If two past papers give slightly different notation or constant rounding for the same formula, keep the clearest canonical form and briefly note the alternate form in parentheses.",
	"5. **Clean Output**: Output ONLY the merged Markdown document — no conversational preamble, no closing commentary, and no outer triple-backtick markdown fence.",
].join("\n");

async function resolveTextEngine(): Promise<PiEngine> {
	const effective = effectiveSettings();
	const candidates = [
		effective.models.strong,
		effective.models.vision,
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
			return piEngineForSpec(spec);
		} catch {
			// try next slot
		}
	}
	throw new Error("No model is configured for merging sheets. Configure a Strong or Vision model in Settings -> Agent.");
}

export async function mergeFormulaMarkdownWithAi(opts: {
	sheets: Array<{ title: string; markdown: string }>;
	courseHint?: string;
	signal?: AbortSignal;
}): Promise<{ markdown: string; model: string }> {
	const nonEmpty = opts.sheets.filter((s) => s.markdown.trim().length > 0);
	if (nonEmpty.length === 0) {
		return { markdown: "", model: "" };
	}
	if (nonEmpty.length === 1) {
		return { markdown: nonEmpty[0]!.markdown.trim(), model: "single-source" };
	}
	const engine = await resolveTextEngine();
	const body = nonEmpty
		.map((s, idx) => `=== Source Sheet ${idx + 1}: ${s.title} ===\n\n${s.markdown.trim()}`)
		.join("\n\n");
	const content: Array<TextContent> = [
		{
			type: "text",
			text: [
				opts.courseHint?.trim() ? `Course: ${opts.courseHint.trim()}` : undefined,
				`Merge and deduplicate the following ${nonEmpty.length} official exam formula sheets from the same course into one unified sheet:`,
				"",
				body,
			].filter((v): v is string => v !== undefined).join("\n"),
		},
	];
	const rawText = await runVisionCompletion(engine, MERGE_SYSTEM_PROMPT, content, opts.signal);
	const cleaned = stripOuterMarkdownFence(rawText);
	if (!cleaned) {
		throw new Error("Model returned empty merged formula sheet.");
	}
	return {
		markdown: cleaned,
		model: `${engine.model.provider}:${engine.model.id}`,
	};
}
