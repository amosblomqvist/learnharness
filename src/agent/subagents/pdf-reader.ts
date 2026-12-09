import { randomUUID } from "node:crypto";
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
import type { PdfResult, PdfToolInput } from "../../core/contracts.ts";
import { getHeadless, type HeadlessApi } from "./headless.ts";
import { pdfExtract, pdfInfo, pdfProbe, pdfSearch, type PdfSearchHit } from "./pdf-ops.ts";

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
1. TRIAGE FIRST: call pdf_info. It returns page count plus per-page signals (text_length,
   image_count, math_density). Never read or render anything before this.
2. Pick a strategy by document size:
   - SHORT (≤ 10 pages): extract the full text; render every page that has meaningful
     math_density or images (you read equations and diagrams visually, not as extracted text).
   - MEDIUM (11-40 pages): extract promising pages; render only flagged pages (math- or
     image-heavy, or where extraction looks thin).
   - LONG (> 40 pages): pdf_search for the question's key terms first; extract and render only
     the pages that hit. Never read a long document front-to-back.
3. When the extracted text of a page looks math- or diagram-heavy, or garbled, RENDER that
   page and read it visually before drawing conclusions from it.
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
			description: "Metadata + per-page triage signals for the PDF (page count, text length, image count, math density). ALWAYS call this first.",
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
async function pdfInfoText(pdfPath: string): Promise<string> {
	const info = await pdfInfo(pdfPath);
	const lines = [
		`File: ${info.path}`,
		`Pages: ${info.page_count} (mean text length/page: ${info.mean_text_length})`,
		...info.pages.map(
			(p) =>
				`p${p.page}: len=${p.text_length} img=${p.image_count} math=${p.math_density.toFixed(2)}`,
		),
	];
	return lines.join("\n");
}

/** pdf_extract's body: capped text extraction with the narrow-the-spec notice. */
async function pdfExtractText(pdfPath: string, pages: string): Promise<string> {
	const text = await pdfExtract(pdfPath, pages);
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
	const maxIterations = opts.maxIterations;
	let pdfPath = input.path;
	let openError: string | null;
	// Source denial is an ordinary upfront PDF failure, before parsing,
	// rendering or any model request (including direct reader invocations).
	try {
		pdfPath = resolveSourcePath(input.path);
		openError = await probeReadable(pdfPath);
	} catch (err) {
		openError = err instanceof Error ? err.message : String(err);
	}
	if (openError) {
		return { path: pdfPath, question: input.question, brief: `PDF failed: ${openError}`, pagesRead: [], pagesConsulted: [] };
	}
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
	const capture = createBackgroundCapture({ role: "pdfReader", runId: sessionId, sourceId: opts.chatId });
	const requests = createWorkerRequestScope(engine.streamFn, opts.abortSignal);
	const streamEngine = { ...engine, streamFn: backgroundCaptureStream(requests.streamFn, capture) };
	const prompt = [
		`PDF path: ${pdfPath}`,
		`Question (what the teacher needs from this document): ${input.question || "(no question — give a structural overview)"}`,
		"",
		"Read the document per your doctrine, then produce your final brief in the required format.",
	].join("\n");

	let messages: Message[] = [{ role: "user", content: prompt, timestamp: Date.now() }];
	/** Every page the reader extracted or rendered (the citation set). */
	const consulted = new Set<number>();
	/** Pages genuinely READ — extract or render output entered the loop.
	 *  Search-hit context lines consult but don't read (the "78 pages
	 *  consulted" overstatement split, sources v1 2026-09-19). */
	const read = new Set<number>();
	let finalText = "";
	let nudged = false;
	let captureError: unknown;

	try {
		if (engine.model.provider === ANTIGRAVITY_PROVIDER) {
			opts.abortSignal?.throwIfAborted();
			const acpSessionKey = `pdf-reader:${sessionId}`;
			const agentTools: AgentTool<any, any>[] = [
				{
					...tools.pdf_info!,
					label: "PDF Info",
					execute: async () => {
						opts.onActivity?.("pdf_info: triaging");
						const r = await pdfInfoText(pdfPath);
						return { content: [{ type: "text", text: String(r) }], details: null };
					},
				},
				{
					...tools.pdf_extract!,
					label: "PDF Extract",
					execute: async (_id, params: Record<string, unknown>) => {
						const spec = String(params?.pages ?? "all");
						opts.onActivity?.(`pdf_extract: ${spec}`);
						const r = await pdfExtractText(pdfPath, spec);
						for (const pg of specNumbers(spec, Infinity)) {
							consulted.add(pg);
							read.add(pg);
						}
						return { content: [{ type: "text", text: String(r) }], details: null };
					},
				},
				{
					...tools.pdf_search!,
					label: "PDF Search",
					execute: async (_id, params: Record<string, unknown>) => {
						const query = String(params?.query ?? "");
						const contextLines = numOr(params?.context_lines, 3);
						const literal = Boolean(params?.literal);
						opts.onActivity?.(`pdf_search: "${query}"`);
						const { hits } = await pdfSearch(pdfPath, query, { contextLines, literal });
						for (const h of hits) consulted.add(h.page);
						const cap = hits.slice(0, 40);
						const body =
							cap.length === 0
								? "No hits."
								: cap.map((h) => `=== Page ${h.page}, line ${h.line} ===\n${h.context}`).join("\n")
									+ (hits.length > cap.length ? `\n\n[${hits.length - cap.length} more hits — narrow the query.]` : "");
						return { content: [{ type: "text", text: body }], details: null };
					},
				},
				{
					...tools.pdf_render!,
					label: "PDF Render",
					execute: async (_id, params: Record<string, unknown>) => {
						const spec = String(params?.pages ?? "1");
						const dpi = numOr(params?.dpi, 150);
						const wanted = specNumbers(spec, RENDER_BATCH_CAP);
						opts.onActivity?.(`pdf_render: ${spec} @${dpi}dpi`);
						const pages = await headless.renderPdfPages(pdfPath, wanted, { dpi });
						if (pages.length === 0) {
							throw new Error("ERROR: no pages rendered (spec matched nothing?)");
						}
						const processed: { page: number; image: ProcessImageResult }[] = [];
						for (const pg of pages) {
							const image = await processImage(pg.png, "image/png", { resizeOptions: engine.model.inputLimits?.images?.resize });
							opts.abortSignal?.throwIfAborted();
							processed.push({ page: pg.page, image });
							if (image.ok) {
								consulted.add(pg.page);
								read.add(pg.page);
							}
						}
						return {
							content: [
								{
									type: "text",
									text: `Rendered ${pages.length} page(s) at ${dpi} DPI (${processed.map((pg) => `p${pg.page}`).join(", ")}). Read the images carefully (equations, diagrams, layout).`,
								},
								...processed.flatMap(({ page, image }) => image.ok
									? [
										{ type: "text" as const, text: [`Page ${page}`, ...image.hints].join("\n") },
										{ type: "image" as const, data: image.data, mimeType: image.mimeType },
									]
									: [{ type: "text" as const, text: `Page ${page}: ${image.message}` }]),
							],
							details: null,
						};
					},
				},
			];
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
					capture?.begin(request.model, request.context, request.thinkingLevel);
				},
				finishTurn: () => {
					turns++;
					if (maxIterations !== undefined && turns >= maxIterations) return { action: "end" };
				},
			}, {
				chatId: acpSessionKey,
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
				if (aborted || opts.abortSignal?.aborted) {
					const err = new Error("aborted");
					err.name = "AbortError";
					throw err;
				}
				if (errorMessage !== undefined) throw new Error(errorMessage);
				if (consulted.size === 0 && !nudged && (maxIterations === undefined || turns < maxIterations)) {
					commitLiveAcpSession(acpSessionKey, agent.state.messages);
					nudged = true;
					await agent.prompt({
						role: "user",
						content: UNREAD_FINISH_MESSAGE,
						timestamp: Date.now(),
					});
					if (aborted || opts.abortSignal?.aborted) {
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
			let renderedImages: { page: number; image: ProcessImageResult }[] | null = null;

			for (const call of toolCalls) {
				const args = (call.arguments ?? {}) as Record<string, unknown>;
				try {
					if (call.name === "pdf_info") {
						opts.onActivity?.("pdf_info: triaging");
						const r = await pdfInfoText(pdfPath);
						toolResults.push(toolText(call.id, call.name, String(r)));
					} else if (call.name === "pdf_extract") {
						const spec = String(args.pages ?? "all");
						opts.onActivity?.(`pdf_extract: ${spec}`);
						const r = await pdfExtractText(pdfPath, spec);
						toolResults.push(toolText(call.id, call.name, String(r)));
						for (const p of specNumbers(spec, Infinity)) {
							consulted.add(p);
							read.add(p);
						}
					} else if (call.name === "pdf_search") {
						const query = String(args.query ?? "");
						const contextLines = numOr(args.context_lines, 3);
						const literal = Boolean(args.literal);
						opts.onActivity?.(`pdf_search: "${query}"`);
						// Direct call (not the tool's execute): the loop needs the hits'
						// pages — a hit's context lines ARE consultation, so they join
						// the citation set (the unread-finish gate counts them).
						const { hits } = await pdfSearch(pdfPath, query, { contextLines, literal });
						for (const h of hits) consulted.add(h.page);
						const cap = hits.slice(0, 40);
						const body =
							cap.length === 0
								? "No hits."
								: cap.map((h) => `=== Page ${h.page}, line ${h.line} ===\n${h.context}`).join("\n") +
									(hits.length > cap.length ? `\n\n[${hits.length - cap.length} more hits — narrow the query.]` : "");
						toolResults.push(toolText(call.id, call.name, body));
					} else if (call.name === "pdf_render") {
						const spec = String(args.pages ?? "1");
						const dpi = numOr(args.dpi, 150);
						const wanted = specNumbers(spec, RENDER_BATCH_CAP);
						opts.onActivity?.(`pdf_render: ${spec} @${dpi}dpi`);
						const resize = engine.model.inputLimits?.images?.resize;
						const rawFit = Math.max(resize?.maxWidth ?? 2000, resize?.maxHeight ?? 2000);
						// Limit the canvas before allocation; the shared image processor still
						// enforces the model's individual width, height and byte constraints.
						const fitLongSide = Number.isFinite(rawFit) && rawFit > 0 ? Math.min(2048, rawFit) : 2000;
						const pages = await headless.renderPdfPages(pdfPath, wanted, { dpi, fitLongSide });
						const processed: { page: number; image: ProcessImageResult }[] = [];
						for (const p of pages) {
							const image = await processImage(p.png, "image/png", { resizeOptions: engine.model.inputLimits?.images?.resize });
							opts.abortSignal?.throwIfAborted();
							processed.push({ page: p.page, image });
							// Only images actually delivered to the model count as read.
							if (image.ok) {
								consulted.add(p.page);
								read.add(p.page);
							}
						}
						if (pages.length === 0) {
							toolResults.push(toolText(call.id, call.name, "ERROR: no pages rendered (spec matched nothing?)"));
						} else {
							renderedImages = [...(renderedImages ?? []), ...processed];
							toolResults.push(
								toolText(
									call.id,
									call.name,
									`Rendered ${pages.length} page(s) at ${dpi} DPI — processed images or explicit omission notes follow below. Read the images carefully (equations, diagrams, layout).`,
								),
							);
						}
					} else {
						toolResults.push(toolText(call.id, call.name, `ERROR: unknown tool "${call.name}"`));
					}
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					toolResults.push(toolText(call.id, call.name, `ERROR: ${msg}`));
				}
			}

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
							...renderedImages.flatMap(({ page, image }) => image.ok
								? [
									{ type: "text" as const, text: [`Page ${page}`, ...image.hints].join("\n") },
									{ type: "image" as const, data: image.data, mimeType: image.mimeType },
								]
								: [{ type: "text" as const, text: `Page ${page}: ${image.message}` }]),
						],
						timestamp: Date.now(),
					},
				];
			}
		}
	} catch (err) {
		captureError = err;
		const msg = err instanceof Error ? err.message : String(err);
		return { path: pdfPath, question: input.question, brief: `PDF failed: the reader crashed — ${msg}`, pagesRead: [...read].sort((a, b) => a - b), pagesConsulted: [...consulted].sort((a, b) => a - b) };
	} finally {
		requests.close();
		capture?.finish(captureError);
	}

	// Iteration limit: deliver whatever was honestly consulted (never invention).
	return {
		path: pdfPath,
		question: input.question,
		brief: finalText || `PDF failed: iteration limit (${maxIterations}) reached without a brief.`,
		pagesRead: [...read].sort((a, b) => a - b),
		pagesConsulted: [...consulted].sort((a, b) => a - b),
	};
}

// ─── small helpers ───────────────────────────────────────────────────────────

/** Parse a page spec into concrete page numbers, capped. */
function specNumbers(spec: string, cap: number): number[] {
	// total = Infinity: bounds come from the document at execution time; the
	// cap alone protects the batch.
	const parts = spec.trim().toLowerCase() === "all" ? [`${cap}`] : spec.split(",");
	const out = new Set<number>();
	for (const part of parts) {
		const p = part.trim();
		if (!p) continue;
		if (p.includes("-")) {
			const [s, e] = p.split("-", 2) as [string, string];
			const start = Math.max(1, parseInt(s, 10) || 1);
			const end = Math.min(parseInt(e, 10) || start, start + cap - 1);
			for (let pg = start; pg <= end && out.size < cap; pg++) out.add(pg);
		} else {
			const pg = parseInt(p, 10);
			if (Number.isFinite(pg) && pg >= 1 && out.size < cap) out.add(pg);
		}
	}
	return [...out].sort((a, b) => a - b);
}

function numOr(v: unknown, dflt: number): number {
	return typeof v === "number" && Number.isFinite(v) ? v : dflt;
}

/** Cheap upfront readability probe — real parsing happens inside the tools. */
async function probeReadable(pdfPath: string): Promise<string | null> {
	try {
		const fs = await import("node:fs/promises");
		const stat = await fs.stat(pdfPath);
		if (!stat.isFile()) return "not a regular file";
		if (stat.size === 0) return "file is empty";
		// parse probe: pdfProbe throws pdfjs's precise error for garbage files
		await pdfProbe(pdfPath);
		return null;
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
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