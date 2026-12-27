import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { createAppAgent } from "../app-agent.ts";
import type { AssistantMessage, Message, ToolResultMessage, Usage, Tool } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import { processImage, type ProcessImageResult } from "../image-processing/index.ts";
import { Type } from "typebox";
import { resolveSourcePath } from "../tools/fs-shared.ts";
import { APP_IDENTITY, piEngineFor, type PiEngine, type ThinkingLevel } from "../models.ts";
import { ANTIGRAVITY_PROVIDER } from "../antigravity/constants.ts";
import { closeLiveAcpSession, commitLiveAcpSession, type RunAcpBinary } from "../antigravity/acp-agent.ts";
import { providerEventObserver, type ProviderEventObserver } from "../provider-events.ts";
import { backgroundCaptureStream, createBackgroundCapture, type BackgroundCapture } from "../background-capture.ts";
import { acquireNativeWorkerRequest, createWorkerRequestScope } from "../worker-request-admission.ts";
import { guardSavedWorkStream, savedWorkAvailable, savedWorkRevoked } from "../saved-work-consumption.ts";
import type { PdfResult, PdfToolInput } from "../../core/contracts.ts";
import { getHeadless, type HeadlessApi } from "./headless.ts";
import { openPdfReadSession, parsePageSpec, type PdfReadSession, type PdfTaskLoader } from "./pdf-ops.ts";

/**
 * The pdf-reader sub-agent (sources v0, 2026-09): reads a learner-provided
 * PDF on the teacher's behalf — a hand-rolled loop like the visual-maker's
 * (image-in-the-loop can't ride the execute-tool plumbing: rendered pages
 * are shown to THIS agent's eyes, never delivered onward — user-decided).
 *
 * System prompt = the pdf-reader skill's reading doctrine, verbatim in
 * strategy: triage with pdf_info FIRST, then size-based strategy — short
 * PDFs render all pages, medium render flagged (math/image-heavy) pages,
 * long ones search for targeted lookups before reading anything at length.
 *
 * Its final text IS the brief (researcher idiom), with (p. N) citations;
 * runPdfJob wraps it into PdfResult with pagesConsulted tracked by the loop.
 */

const INSTRUCTIONS = `You are a PDF reading specialist. You work for a teacher agent inside a learning
application: given a PDF path and a question, read the document on the teacher's behalf and
produce a focused brief that the teacher can teach from, with page citations.

You operate in an isolated context. The task gives you the PDF path and the question — that is
everything you know.

Reading doctrine — always in this order:
1. TRIAGE FIRST: call pdf_info. It returns page count, the document Outline (TOC) if present,
   and per-page signals (text_length, image_count, vector_ops / [vector-fig], math_density).
   Never read or render anything before this.
2. Pick a strategy by document size:
   - SHORT (≤ 10 pages): extract the full text; render every page that has meaningful
     math_density, images, or [vector-fig] (you read equations and diagrams visually, not as extracted text).
   - MEDIUM (11-40 pages): extract promising pages; render only flagged pages (math-, image-,
     or [vector-fig]-heavy, or where extraction looks thin).
   - LONG (> 40 pages): if pdf_info returned an Outline (TOC), jump directly to the relevant
     chapter/section page range first; otherwise (or to pinpoint terms) call pdf_search first;
     extract and render only the relevant pages. Never read a long document front-to-back.
3. When a page is marked [vector-fig], or when the extracted text looks math- or diagram-heavy
   or garbled, RENDER that page and read it visually before drawing conclusions from it.
4. Render DPI guidance: 100 for text-dominant pages, 150 the default, 200 for dense small
   print (math details, fine diagrams).

Tool outputs may be error strings (file unreadable, invalid regex, no hits). Adapt: narrow the
page spec, change the query, lower DPI. If the document genuinely cannot answer the question,
say so in the brief instead of inventing content.

Your FINAL assistant message is your entire deliverable — it must stand alone, in this format:
2-6 sentences (or short sections) answering the teacher's question from the document, each
claim cited as (p. N). End with a line "Pages consulted: N, N, …" listing every page you
extracted or rendered.`;

/** Rendered pages per pdf_render call — the skill renders selectively; a
 *  batch cap keeps one over-eager call from flooding the vision context. */
const RENDER_BATCH_CAP = 6;
/** Extract output ceiling — narrow the spec instead of dumping a book. */
const EXTRACT_CAP = 24_000;

export interface PdfReaderOptions {
	engine?: PiEngine;
	abortSignal?: AbortSignal;
	onUsage?: (usage: Usage) => void;
	onActivity?: (line: string) => void;
	headless?: HeadlessApi;
	/** Optional assistant-turn cap; omitted = no turn-count limit. */
	maxIterations?: number;
	/** Debug: raw provider-event recording key (LH_PROVIDER_EVENTS=1). */
	chatId?: string;
	/** Test seam for Antigravity ACP pdf-reader runs. */
	runAcp?: RunAcpBinary;
	/** Server-internal loading-task seam for lifecycle tests. */
	loadTask?: PdfTaskLoader;
}

export interface PdfReaderInput extends PdfToolInput {}

/** The wire declarations (pi-ai Tool, TypeBox parameters). This loop owns
 *  execution itself — pdf_info/pdf_extract run via the plain pdfInfoText/
 *  pdfExtractText bodies below, pdf_search/pdf_render dispatch inline in
 *  the loop (search hits must join the citation set; renders feed the
 *  image-in-the-loop message) — so the declarations carry no execute.
 *  dpi/context_lines/literal carry the old zod `.default()`s as schema
 *  descriptions + loop-side ??-fills (the loop reads them via numOr). */
export function createPdfTools(_pdfPath: string): Record<string, Tool> {
	return {
		pdf_info: {
			name: "pdf_info",
			description: "Metadata, document Outline (TOC), and per-page triage signals for the PDF (page count, text length, image count, vector ops, math density). ALWAYS call this first.",
			parameters: Type.Object({}),
		},
		pdf_extract: {
			name: "pdf_extract",
			description: "Extract text from pages (spec: 'all', '1-5', '1,3,7', '3'). Use pdf_info first; narrow the spec for big documents.",
			parameters: Type.Object({
				pages: Type.String({ description: "Page spec, e.g. 'all', '1-5', '1,3,7'" }),
			}),
		},
		pdf_render: {
			name: "pdf_render",
			description:
				"Render pages to images and show them to you for visual reading (equations, diagrams, layout). DPI: 100 text, 150 default, 200 dense small print. Max 6 pages per call.",
			parameters: Type.Object({
				pages: Type.String({ description: "Page spec, e.g. '1-3' or '2,5,8'" }),
				dpi: Type.Optional(
					Type.Integer({ minimum: 72, maximum: 300, description: "Render DPI (100 text / 150 default / 200 dense)" }),
				),
			}),
		},
		pdf_search: {
			name: "pdf_search",
			description: "Search the PDF's text by keyword or regex (case-insensitive); returns hits with context lines. Use for long documents before reading anything at length.",
			parameters: Type.Object({
				query: Type.String({ description: "Keyword or regex" }),
				context_lines: Type.Optional(
					Type.Integer({ minimum: 0, maximum: 8, description: "Context lines around each hit (default 3)" }),
				),
				literal: Type.Optional(Type.Boolean({ description: "true = treat the query literally (no regex; default false)" })),
			}),
		},
	};
}

/** pdf_info's body (the loop's dispatch target): the triage readout. */
async function pdfInfoText(session: PdfReadSession): Promise<string> {
	const info = await session.info();
	const lines = [
		`File: ${info.path}`,
		`Pages: ${info.page_count} (mean text length/page: ${info.mean_text_length})`,
	];
	if (info.outline.length > 0) {
		lines.push("Outline (TOC):");
		for (const entry of info.outline) {
			const indent = "  ".repeat(entry.level);
			const pageSuffix = entry.page !== null ? ` (p. ${entry.page})` : "";
			lines.push(`${indent}- ${entry.title}${pageSuffix}`);
		}
		if (info.outline_truncated) {
			lines.push(`[Outline truncated at ${info.outline.length} entries]`);
		}
	}
	for (const p of info.pages) {
		const vecFlag = p.has_vector_figures ? " [vector-fig]" : "";
		lines.push(
			`p${p.page}: len=${p.text_length} img=${p.image_count} vec=${p.vector_ops} math=${p.math_density.toFixed(2)}${vecFlag}`,
		);
	}
	return lines.join("\n");
}

/** pdf_extract's body: capped text extraction with the narrow-the-spec notice. */
async function pdfExtractText(session: PdfReadSession, pages: string): Promise<string> {
	const text = await session.extract(pages);
	if (text.length > EXTRACT_CAP) {
		return `${text.slice(0, EXTRACT_CAP)}\n\n[Output truncated at ${EXTRACT_CAP} chars — narrow the page spec and extract in smaller batches.]`;
	}
	return text;
}

function toolText(toolCallId: string, toolName: string, value: string): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: value }],
		isError: value.startsWith("ERROR:"),
		timestamp: Date.now(),
	};
}

/** Doctrine gate (the visual-maker's unlooked-finish rule, ported): never
 *  deliver a brief that consulted nothing — an unread PDF brief is made-up
 *  content, exactly the class of failure the gate exists for. */
const UNREAD_FINISH_MESSAGE =
	"You finished without consulting any page of the PDF — your brief would be invention, not reading. Extract or render the relevant pages first, then write the brief from what you actually saw.";

export async function runPdfReaderAgent(
	input: PdfReaderInput,
	opts: PdfReaderOptions = {},
): Promise<PdfResult> {
	const initialAssertCurrent = opts.engine?.assertDispatch;
	const maxIterations = opts.maxIterations;
	let pdfPath = input.path;
	let opened: PdfReadSession | null = null;
	let openError: string | null = null;
	const openSignal = opts.abortSignal && opts.engine?.acpAuthoritySignal
		? AbortSignal.any([opts.abortSignal, opts.engine.acpAuthoritySignal])
		: (opts.abortSignal ?? opts.engine?.acpAuthoritySignal);
	// Source denial is an ordinary upfront PDF failure, before parsing,
	// rendering or any model request (including direct reader invocations).
	// Check saved-session revocation before touching the filesystem or parsing.
	initialAssertCurrent?.();
	try {
		pdfPath = resolveSourcePath(input.path);
		const stat = await fs.stat(pdfPath);
		if (!stat.isFile()) {
			openError = "not a regular file";
		} else if (stat.size === 0) {
			openError = "file is empty";
		} else {
			initialAssertCurrent?.();
			opened = await openPdfReadSession(pdfPath, { signal: openSignal, loadTask: opts.loadTask });
		}
	} catch (err) {
		initialAssertCurrent?.();
		if (opts.abortSignal?.aborted || (err instanceof Error && err.name === "AbortError")) {
			return { path: pdfPath, question: input.question, brief: "PDF failed: the reader crashed — aborted", pagesRead: [], pagesConsulted: [] };
		}
		openError = err instanceof Error ? err.message : String(err);
	}
	if (openError || !opened) {
		return { path: pdfPath, question: input.question, brief: `PDF failed: ${openError ?? "unable to open PDF"}`, pagesRead: [], pagesConsulted: [] };
	}

	const session = opened;
	/** Every page the reader extracted or rendered (the citation set). */
	const consulted = new Set<number>();
	/** Pages genuinely READ — extract or render output entered the loop.
	 *  Search-hit context lines consult but don't read (the "78 pages
	 *  consulted" overstatement split, sources v1 2026-09-19). */
	const read = new Set<number>();
	let finalText = "";
	let nudged = false;
	let captureError: unknown;
	let capture: BackgroundCapture | undefined;
	let requests: ReturnType<typeof createWorkerRequestScope> | undefined;
	let assertCurrent: (() => void) | undefined = initialAssertCurrent;

	// Zero-leak window: outer try/finally starts immediately after openPdfReadSession
	// so even setup failures or revocation right after open always close the session.
	try {
		assertCurrent?.();
		const headless = opts.headless ?? getHeadless();
		// No Chrome gate (Wave E, 2026-10-10): pdf_render is native now
		// (pdfjs paints into @napi-rs/canvas in-process) — the whole pdf-reader
		// runs browser-free; text tools always worked without one.

		const tools = createPdfTools(pdfPath);
		const toolDeclarations = Object.values(tools);
		const engine = opts.engine ?? piEngineFor("pdfReader");
		// BYOK (owner, 2026-09-22): the level rides the injected engine — no
		// factory pin to consult (engine.level is the resolved/clamped value).
		const reasoning = engine.level;
		const sessionId = randomUUID();
		assertCurrent = engine.assertDispatch;
		assertCurrent?.();
		capture = createBackgroundCapture({ role: "pdfReader", runId: sessionId, sourceId: opts.chatId });
		requests = createWorkerRequestScope(engine.streamFn, opts.abortSignal, assertCurrent);
		const streamEngine = { ...engine, streamFn: guardSavedWorkStream(backgroundCaptureStream(requests.streamFn, capture, assertCurrent), assertCurrent) };
		const prompt = [
			`PDF path: ${pdfPath}`,
			`Question (what the teacher needs from this document): ${input.question || "(no question — give a structural overview)"}`,
			"",
			"Read the document per your doctrine, then produce your final brief in the required format.",
		].join("\n");

		let messages: Message[] = [{ role: "user", content: prompt, timestamp: Date.now() }];

		// The task owns tool execution and the citation ledger. Both frontends
		// use these same operations; only the image carrier is transport-specific.
		type RenderedPage = { page: number; image: ProcessImageResult };
		type ToolOutcome = { kind: "text"; text: string } | { kind: "render"; dpi: number; images: RenderedPage[] };
		const pageBlocks = (pages: RenderedPage[]) => pages.flatMap(({ page, image }) => image.ok
			? [
				{ type: "text" as const, text: [`Page ${page}`, ...image.hints].join("\n") },
				{ type: "image" as const, data: image.data, mimeType: image.mimeType },
			]
			: [{ type: "text" as const, text: `Page ${page}: ${image.message}` }]);
		const executeTool = async (name: string, args: Record<string, unknown>): Promise<ToolOutcome> => {
			assertCurrent?.();
			switch (name) {
				case "pdf_info": {
					opts.onActivity?.("pdf_info: triaging");
					assertCurrent?.();
					const text = await pdfInfoText(session);
					assertCurrent?.();
					return { kind: "text", text };
				}
				case "pdf_extract": {
					const spec = String(args.pages ?? "all");
					opts.onActivity?.(`pdf_extract: ${spec}`);
					assertCurrent?.();
					const text = await pdfExtractText(session, spec);
					assertCurrent?.();
					for (const page of parsePageSpec(spec, session.numPages)) {
						consulted.add(page);
						read.add(page);
					}
					return { kind: "text", text };
				}
				case "pdf_search": {
					const query = String(args.query ?? "");
					const contextLines = numOr(args.context_lines, 3);
					const literal = Boolean(args.literal);
					opts.onActivity?.(`pdf_search: "${query}"`);
					// Search-hit context lines count as consultation, not reading.
					assertCurrent?.();
					const { hits } = await session.search(query, { contextLines, literal });
					assertCurrent?.();
					for (const h of hits) consulted.add(h.page);
					const cap = hits.slice(0, 40);
					const text = cap.length === 0
						? "No hits."
						: cap.map((h) => `=== Page ${h.page}, line ${h.line} ===\n${h.context}`).join("\n") +
							(hits.length > cap.length ? `\n\n[${hits.length - cap.length} more hits — narrow the query.]` : "");
					return { kind: "text", text };
				}
				case "pdf_render": {
					const spec = String(args.pages ?? "1");
					const dpi = numOr(args.dpi, 150);
					const wanted = parsePageSpec(spec, session.numPages).slice(0, RENDER_BATCH_CAP);
					opts.onActivity?.(`pdf_render: ${spec} @${dpi}dpi`);
					if (wanted.length === 0) return { kind: "text", text: "ERROR: no pages rendered (spec matched nothing?)" };
					const resize = engine.model.inputLimits?.images?.resize;
					const rawFit = Math.max(resize?.maxWidth ?? 2000, resize?.maxHeight ?? 2000);
					// Bound the canvas before allocation; processImage enforces the
					// model's individual width, height and byte constraints afterward.
					const fitLongSide = Number.isFinite(rawFit) && rawFit > 0 ? Math.min(2048, rawFit) : 2000;
					assertCurrent?.();
					const pages = await headless.renderPdfPages(pdfPath, wanted, { dpi, fitLongSide });
					assertCurrent?.();
					if (pages.length === 0) return { kind: "text", text: "ERROR: no pages rendered (spec matched nothing?)" };
					const images: RenderedPage[] = [];
					for (const p of pages) {
						const image = await processImage(p.png, "image/png", { resizeOptions: resize });
						opts.abortSignal?.throwIfAborted();
						assertCurrent?.();
						images.push({ page: p.page, image });
						if (image.ok) {
							consulted.add(p.page);
							read.add(p.page);
						}
					}
					return { kind: "render", dpi, images };
				}
				default: return { kind: "text", text: `ERROR: unknown tool "${name}"` };
			}
		};

		try {
			if (engine.model.provider === ANTIGRAVITY_PROVIDER) {
				const assertNativeCurrent = () => {
					opts.abortSignal?.throwIfAborted();
					engine.acpAuthoritySignal?.throwIfAborted();
					assertCurrent?.();
				};
				assertNativeCurrent();
				const acpSessionKey = `pdf-reader:${sessionId}`;
				const labels = { pdf_info: "PDF Info", pdf_extract: "PDF Extract", pdf_search: "PDF Search", pdf_render: "PDF Render" };
				const agentTools: AgentTool<any, any>[] = Object.entries(labels).map(([name, label]) => ({
					...tools[name]!, label,
					execute: async (_id, args: Record<string, unknown>) => {
						const outcome = await executeTool(name, args ?? {});
						assertCurrent?.();
						if (outcome.kind === "text") return { content: [{ type: "text", text: outcome.text }], details: null, isError: outcome.text.startsWith("ERROR:") };
						return {
							content: [
								{ type: "text", text: `Rendered ${outcome.images.length} page(s) at ${outcome.dpi} DPI (${outcome.images.map((pg) => `p${pg.page}`).join(", ")}). Read the images carefully (equations, diagrams, layout).` },
								...pageBlocks(outcome.images),
							],
							details: null,
						};
					},
				}));
				let turns = 0;
				const agent = createAppAgent({
					identity: APP_IDENTITY,
					sessionId,
					initialState: {
						systemPrompt: INSTRUCTIONS,
						model: engine.model,
						thinkingLevel: reasoning,
						tools: agentTools,
						messages: messages as AgentMessage[],
					},
					streamFn: streamEngine.streamFn,
					...(opts.chatId ? { onProviderStreamEvent: providerEventObserver(opts.chatId, "job:pdfReader") } : {}),
					prepareRequest: (request) => {
						opts.abortSignal?.throwIfAborted();
						assertCurrent?.();
						capture?.begin(request.model, request.context, request.thinkingLevel);
					},
					finishTurn: () => {
						turns++;
						if (maxIterations !== undefined && turns >= maxIterations) return { action: "end" };
					},
				}, {
					chatId: acpSessionKey,
					authority: assertCurrent ? { assertCurrent, signal: engine.acpAuthoritySignal } : undefined,
					acquireRequest: acquireNativeWorkerRequest,
					onUsage: (usage) => opts.onUsage?.(usage),
					runAcp: opts.runAcp,
				});
				const onAbort = () => agent.abort();
				opts.abortSignal?.addEventListener("abort", onAbort, { once: true });
				let errorMessage: string | undefined;
				let aborted = false;
				agent.subscribe((event: AgentEvent) => {
					if (event.type !== "message_end") return;
					const role = (event.message as { role?: string }).role;
					if (role === "assistant") {
						const m = event.message as AssistantMessage;
						capture?.reply(m);
						if (m.stopReason === "aborted") aborted = true;
						else if (m.stopReason === "error") errorMessage = m.errorMessage ?? "the model call failed";
					} else if (role === "toolResult") {
						capture?.toolResult(event.message as ToolResultMessage);
					}
				});
				try {
					await agent.continue();
					assertNativeCurrent();
					if (aborted) {
						const err = new Error("aborted");
						err.name = "AbortError";
						throw err;
					}
					if (errorMessage !== undefined) throw new Error(errorMessage);
					if (consulted.size === 0 && !nudged && (maxIterations === undefined || turns < maxIterations)) {
						if (!commitLiveAcpSession(acpSessionKey, agent.state.messages)) throw new Error("Antigravity PDF reader's native continuation is not synchronized");
						nudged = true;
						await agent.prompt({
							role: "user",
							content: UNREAD_FINISH_MESSAGE,
							timestamp: Date.now(),
						});
						assertNativeCurrent();
						if (aborted) {
							const err = new Error("aborted");
							err.name = "AbortError";
							throw err;
						}
						if (errorMessage !== undefined) throw new Error(errorMessage);
					}
					const assistants = agent.state.messages.filter((m) => (m as { role?: string }).role === "assistant") as AssistantMessage[];
					const last = assistants[assistants.length - 1];
					finalText = last
						? last.content
							.filter((c): c is { type: "text"; text: string } => c.type === "text")
							.map((c) => c.text)
							.join("")
							.trim()
						: "";
					return {
						path: pdfPath,
						question: input.question,
						brief: finalText || "(no brief text)",
						pagesRead: [...read].sort((a, b) => a - b),
						pagesConsulted: [...consulted].sort((a, b) => a - b),
					};
				} finally {
					opts.abortSignal?.removeEventListener("abort", onAbort);
					await closeLiveAcpSession(acpSessionKey);
					assertNativeCurrent();
				}
			}

			for (let iteration = 0; maxIterations === undefined || iteration < maxIterations; iteration++) {
				const result = await streamOnce(
					streamEngine,
					INSTRUCTIONS,
					messages,
					toolDeclarations,
					sessionId,
					reasoning,
					opts.abortSignal,
					opts.chatId ? providerEventObserver(opts.chatId, "job:pdfReader") : undefined,
					capture,
				);
				// Money channel: each iteration is one model call.
				opts.onUsage?.(result.usage);
				assertCurrent?.();
				messages = [...messages, result];

				const toolCalls = result.content.filter(
					(c): c is Extract<typeof c, { type: "toolCall" }> => c.type === "toolCall",
				);
				if (toolCalls.length === 0) {
					finalText = result.content
						.filter((c): c is { type: "text"; text: string } => c.type === "text")
						.map((c) => c.text)
						.join("")
						.trim();
					// The gate stays on CONSULTED, not read: search-hit context
					// lines are genuine consultation (anti-fabrication duty) — a
					// search-only brief is honest. pagesRead is the UI's honest
					// count, not a delivery gate.
					if (consulted.size === 0 && !nudged) {
						nudged = true;
						messages = [
							...messages,
							{ role: "user", content: UNREAD_FINISH_MESSAGE, timestamp: Date.now() },
						];
						continue;
					}
					return { path: pdfPath, question: input.question, brief: finalText || "(no brief text)", pagesRead: [...read].sort((a, b) => a - b), pagesConsulted: [...consulted].sort((a, b) => a - b) };
				}

				const toolResults: ToolResultMessage[] = [];
				/** Rendered pages this batch, appended as images AFTER the tool
				 *  results — the visual-maker's image-in-the-loop idiom. */
				let renderedImages: RenderedPage[] | null = null;

				for (const call of toolCalls) {
					try {
						const outcome = await executeTool(call.name, (call.arguments ?? {}) as Record<string, unknown>);
						assertCurrent?.();
						if (outcome.kind === "text") toolResults.push(toolText(call.id, call.name, outcome.text));
						else {
							renderedImages = [...(renderedImages ?? []), ...outcome.images];
							toolResults.push(toolText(call.id, call.name,
								`Rendered ${outcome.images.length} page(s) at ${outcome.dpi} DPI — processed images or explicit omission notes follow below. Read the images carefully (equations, diagrams, layout).`));
						}
					} catch (err) {
						assertCurrent?.();
						const msg = err instanceof Error ? err.message : String(err);
						toolResults.push(toolText(call.id, call.name, `ERROR: ${msg}`));
					}
				}

				assertCurrent?.();
				for (const result of toolResults) capture?.toolResult(result);
				messages = [...messages, ...toolResults];
				if (renderedImages) {
					messages = [
						...messages,
						{
							role: "user",
							content: [
								{
									type: "text",
									text: `The rendered page(s), in order (${renderedImages.map((p) => `p${p.page}`).join(", ")}):`,
								},
								...pageBlocks(renderedImages),
							],
							timestamp: Date.now(),
						},
					];
				}
			}
		} catch (err) {
			captureError = err;
			assertCurrent?.();
			const msg = err instanceof Error ? err.message : String(err);
			return { path: pdfPath, question: input.question, brief: `PDF failed: the reader crashed — ${msg}`, pagesRead: [...read].sort((a, b) => a - b), pagesConsulted: [...consulted].sort((a, b) => a - b) };
		}
	} catch (err) {
		captureError = err;
		throw err;
	} finally {
		await session.close().catch(() => {});
		requests?.close();
		capture?.finish(savedWorkAvailable(assertCurrent) ? captureError : savedWorkRevoked());
	}

	// Iteration limit: deliver whatever was honestly consulted (never invention).
	assertCurrent?.();
	return {
		path: pdfPath,
		question: input.question,
		brief: finalText || `PDF failed: iteration limit (${maxIterations}) reached without a brief.`,
		pagesRead: [...read].sort((a, b) => a - b),
		pagesConsulted: [...consulted].sort((a, b) => a - b),
	};
}

// ─── small helpers ───────────────────────────────────────────────────────────

function numOr(v: unknown, dflt: number): number {
	return typeof v === "number" && Number.isFinite(v) ? v : dflt;
}

/** One raw model call (no agent loop): the visual-maker's streamOnce,
 *  duplicated here because its module keeps it private. */
async function streamOnce(
	engine: PiEngine,
	systemPrompt: string,
	messages: Message[],
	tools: Tool[],
	sessionId: string,
	reasoning: ThinkingLevel | undefined,
	abortSignal?: AbortSignal,
	onProviderStreamEvent?: ProviderEventObserver,
	capture?: BackgroundCapture,
): Promise<AssistantMessage> {
	// 0.87.1: provider-facing contexts are TranscriptContexts — the prompt
	// and tool declarations fold into a leading system message.
	// normalizeContext is the library's only Context→TranscriptContext entry.
	const stream = engine.streamFn(engine.model, normalizeContext({ systemPrompt, messages, tools }), {
		sessionId,
		reasoning: reasoning && reasoning !== "off" ? reasoning : undefined,
		signal: abortSignal,
		onProviderStreamEvent: onProviderStreamEvent as never,
	} as never);
	for await (const event of stream) {
		engine.assertDispatch?.();
		if (event.type === "done") { capture?.reply(event.message); return event.message; }
		if (event.type === "error") {
			capture?.reply(event.error);
			if (event.reason === "aborted") {
				const err = new Error("aborted");
				const abortedErr = err as Error & { name: string };
				abortedErr.name = "AbortError";
				throw abortedErr;
			}
			throw new Error(event.error.errorMessage ?? "the model call failed");
		}
	}
	throw new Error("the model stream ended without a result");
}