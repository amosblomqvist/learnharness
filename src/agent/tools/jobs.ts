import * as fs from "node:fs/promises";
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { formatPdfAbortText, formatPdfToolResult, type JobRecord, type PdfResult } from "../../core/contracts.ts";
import type { JobStore } from "../../core/ports.ts";
import { checkLearnerImage } from "./learner-image.ts";
import { checkPdfPage } from "./pdf-figure.ts";
import { resolveSourcePath } from "./fs-shared.ts";

/**
 * Sub-agent job tools (vision §2.5; W2/W6 kinds + the pi-model protocol).
 * SERVER-EXECUTED:
 * - `research`, `demo`, `visual`: fire-and-forget — create the job record,
 *   fire the background runner via `spawn`, and resolve IMMEDIATELY with an
 *   ack; results arrive later as steer messages (contracts.ts "THE ASYNC
 *   PROTOCOL").
 * - `pdf`: inline-awaited (#1315) — creates the tracked job record for live
 *   progress + cancellation, runs the PDF reader via `spawn`, and awaits its
 *   completion so the grounded brief returns directly in the tool result before
 *   the turn continues.
 */

export interface JobSpawnOptions {
	/** When true (`pdf` tool), the caller awaits the returned Promise directly
	 *  and receives the result inline rather than via a later steer. */
	inline?: boolean;
	/** Foreground turn cancellation signal. */
	signal?: AbortSignal;
}

/** What the job tools need at execute time (injected by the composition root). */
export interface JobToolContext {
	chatId: string;
	/** Creates the job record (deduped by toolCallId). */
	jobStore: JobStore;
	/** Start the runner for a fresh job. Fire-and-forget tools ignore the return
	 *  value; `pdf` awaits the returned Promise when `options.inline` is true. */
	spawn: (
		job: JobRecord,
		input: ResearchInput | DemoInput | VisualInput | PdfInput,
		options?: JobSpawnOptions,
	) => Promise<void> | void;
	/** Search-provider availability, retained for existing composition seams.
	 *  Research dispatch does not depend on it: web_fetch is keyless and
	 *  web_search reports a missing provider as a recoverable tool result. */
	searchAvailable?: () => boolean;
}

export const researchInputSchema = Type.Object({
	question: Type.String({
		description: "The single research question to answer. Make it specific — the researcher sees nothing else of the lesson.",
	}),
	context: Type.Optional(
		Type.String({
			description: "Why you need this / what the lesson needs it for — focuses the brief. One or two sentences.",
		}),
	),
});

export const demoInputSchema = Type.Object({
	title: Type.String({ description: "Short title for the demo card, e.g. 'Damped harmonic oscillator'." }),
	brief: Type.String({
		description:
			"Precise brief for the builder: the concept, the parameters/controls and what each does, the interactions, and the visual style. " +
			"The builder sees NOTHING else of the lesson — include everything it needs, including necessary formulas and constants.",
	}),
});

export const visualInputSchema = Type.Object({
	brief: Type.String({
		description:
			"Precise brief for ONE static figure: exactly what it must show — coordinates, labels, proportions, orientation. " +
			"The maker sees NOTHING else of the lesson; a wrong or vague brief produces a wrong figure. " +
			"With an image: which features to mark and what each label says.",
	}),
	image: Type.Optional(
		Type.String({
			description:
				"Path to one of the learner's image files (jpg, png, gif, webp, bmp) to annotate — the maker draws on top of it " +
				"instead of drawing from scratch.",
		}),
	),
	pdf: Type.Optional(
		Type.Object(
			{
				path: Type.String({ minLength: 1, description: "Path to the learner's PDF (relative or absolute), exactly as they gave it." }),
				page: Type.Integer({ minimum: 1, description: "The 1-based page that holds the figure." }),
			},
			{
				description:
					"A figure on one page of the learner's PDF (lecture slides, a textbook chapter) to annotate — the maker crops it from " +
					"that page and draws on the crop. Never together with image.",
			},
		),
	),
});

export const pdfInputSchema = Type.Object({
	path: Type.String({ description: "Path to the learner's PDF (relative or absolute), exactly as they gave it." }),
	question: Type.String({
		description:
			"What you need from the document — the specific content, explanation, or answer to extract and brief. " +
			"The reader sees NOTHING else of the lesson.",
	}),
});

/**
 * The per-call dispatch: create the job (idempotent by toolCallId), fire the
 * runner, and return the ack. Shared by all three tools — only kind differs.
 */
function dispatch(
	ctx: JobToolContext,
	kind: JobRecord["kind"],
	toolCallId: string,
	ack: string,
	input: ResearchInput | DemoInput | VisualInput | PdfInput,
): string {
	const existing = ctx.jobStore.findJobByToolCallId(ctx.chatId, toolCallId);
	const job = existing ?? ctx.jobStore.createJob({ kind, chatId: ctx.chatId, toolCallId, input });
	if (!existing) ctx.spawn(job, input);
	return `Dispatched (job ${job.id}). ${ack}`;
}

const RESEARCH_ACK =
	"This call is fire-and-forget: continue your turn and keep teaching — do not wait, poll, or mention waiting. " +
	"The researched brief arrives as a new message when ready and the lesson resumes from it; cite its sources when you use them.";
const DEMO_ACK =
	"This call is fire-and-forget: continue your turn and keep teaching — do not wait, poll, or mention waiting. " +
	"The tested demo arrives as a new message when ready and is rendered in the lesson; teach with it then.";
const VISUAL_ACK =
	"This call is fire-and-forget: continue your turn and keep teaching — do not wait, poll, or mention waiting. " +
	"The verified figure arrives as a new message when ready and is rendered in the lesson; reference it then.";

const RESEARCH_DESCRIPTION =
	"Dispatch a background web-research agent: fact verification, current data, or niche specifics you are not certain about. " +
	"The call is ASYNC and fire-and-forget — it resolves immediately and your turn continues; the research brief arrives later " +
	"as a new message and the lesson resumes from it. Cite the brief's sources when you use them. " +
	"NEVER use it for things you know cold, internal reasoning, or math.";
const DEMO_DESCRIPTION =
	"Dispatch a background sub-agent that BUILDS and headlessly TESTS an interactive teaching instrument — a single-file HTML " +
	"demo (parameter sweep, simulation, animation, sampling) rendered live in the lesson. Use it when the concept is DYNAMIC: " +
	"something to sweep, animate, or sample is better experienced than described. " +
	"The call is ASYNC and fire-and-forget — it resolves immediately and your turn continues; the tested demo arrives later " +
	"as a new message. Write a precise brief: concept, controls, interactions, style.";
const VISUAL_DESCRIPTION =
	"Dispatch a background sub-agent that hand-authors ONE precise SVG figure, renders it, LOOKS at the render, and iterates " +
	"until correct. Use it for exact spatial pictures auto-layout diagrams can't do: coordinate geometry, number lines, vectors, " +
	"function plots, physical layouts. For flows/relations/taxonomies write mermaid inline instead. " +
	"Pass `image` (a learner image file) to have the maker annotate that picture — arrows, outlines, labels — instead. " +
	"Pass `pdf` ({ path, page }) to annotate a figure on one page of a learner's PDF: the maker crops it from that page itself; " +
	"name the exact page and describe the figure in the brief so the maker can find it. " +
	"Local image and PDF paths follow File access settings; use ls to discover allowed folders. " +
	"The call is ASYNC and fire-and-forget — it resolves immediately and your turn continues; the verified figure arrives later " +
	"as a new message.";
const PDF_DESCRIPTION =
	"Run a PDF-reading sub-agent that READS a learner-provided PDF on your behalf (triage, targeted extraction, visual page " +
	"reading for equations and diagrams) and returns a brief with page citations directly as the tool result. Use it when the " +
	"learner gives you a PDF path and you need its CONTENT for the lesson. The call waits until the reader finishes (parallel " +
	"pdf calls in one turn run concurrently) so you have the full brief before teaching or checking. For quick looks at plain " +
	"text or image files, use the read tool directly. Local PDF paths follow File access settings; use ls to discover allowed folders.";

/** Bounded wait for inline-awaited PDF reading (10 minutes). Long enough for
 *  multi-page extraction/visual reads while ensuring a stuck reader cannot hold
 *  the turn open forever. */
const PDF_TOOL_TIMEOUT_MS = 10 * 60_000;

function isPdfResult(value: unknown): value is PdfResult {
	if (typeof value !== "object" || value === null) return false;
	const candidate = value as Partial<PdfResult>;
	return (
		typeof candidate.brief === "string" &&
		typeof candidate.path === "string" &&
		typeof candidate.question === "string" &&
		Array.isArray(candidate.pagesConsulted)
	);
}

/** Only reuse a prior job record for the exact same PDF call (kind + input).
 *  Providers that reset tool-call IDs per turn (e.g. `call_0`) must never match
 *  an earlier turn's PDF or research job. Legacy records without saved input
 *  still match on kind + toolCallId. */
function matchesPdfCall(job: JobRecord, input: PdfInput): boolean {
	if (job.kind !== "pdf") return false;
	if (job.input === undefined) return true;
	const saved = job.input as Partial<PdfInput>;
	return saved.path === input.path && saved.question === input.question;
}

async function runInlinePdf(
	ctx: JobToolContext,
	toolCallId: string,
	input: PdfInput,
	signal: AbortSignal | undefined,
): Promise<unknown> {
	// Admission uses the current boundary; the queued reader checks
	// again at job start. Preserve raw args/history and replay IDs.
	// A missing file or a folder fails the CALL, like visual's PDF
	// check, so the teacher corrects the path in the same turn. The
	// path is trimmed as the job runner trims it.
	const found = ctx.jobStore.findJobByToolCallId(ctx.chatId, toolCallId);
	const existing = found && matchesPdfCall(found, input) ? found : null;
	if (!existing) await checkPdfPath(resolveSourcePath(input.path.trim()));
	signal?.throwIfAborted();
	const job = existing ?? ctx.jobStore.createJob({ kind: "pdf", chatId: ctx.chatId, toolCallId, input, inline: true });
	if (!existing) {
		await ctx.spawn(job, input, { inline: true, signal });
		if (signal?.aborted) throw new Error("Operation aborted");
	}
	const settled = ctx.jobStore.getJob?.(job.id) ?? job;
	if (settled.kind === "pdf" && isPdfResult(settled.result)) {
		return { text: formatPdfToolResult(settled.result), details: { ...settled.result, jobId: job.id } };
	}
	if (settled.status === "error") {
		if (settled.error === "Aborted by learner" || settled.delivery?.kind === "abort") {
			return { text: formatPdfAbortText(), details: { aborted: true, jobId: job.id } };
		}
		const failure: PdfResult = {
			path: input.path,
			question: input.question,
			brief: `PDF failed: ${settled.error ?? "unknown error"}`,
			pagesRead: [],
			pagesConsulted: [],
		};
		return { text: formatPdfToolResult(failure), details: { ...failure, jobId: job.id } };
	}
	// Sync unit-test spawn stubs return void immediately without running a worker.
	return `Dispatched (job ${job.id}).`;
}

/** Admission check for the pdf tool: the resolved path must be a file. */
async function checkPdfPath(absolute: string): Promise<void> {
	try {
		if (!(await fs.stat(absolute)).isFile()) throw new Error("it is not a regular file");
	} catch (error) {
		const reason = (error as NodeJS.ErrnoException).code === "ENOENT" ? "no such file" : error instanceof Error ? error.message : String(error);
		throw new Error(`Cannot open PDF ${absolute}: ${reason}`);
	}
}

/**
 * Per-request job tool registry: each tool closes over the composition root's
 * context (chatId + jobStore + the spawn seam), so concurrent chats never
 * share state. chat-handler wires it each turn; tests wire their own.
 *
 * Research remains available without a search-provider key; the role's
 * existing user-toggle filtering still applies outside this registry.
 */
export function jobTools(ctx: JobToolContext): Record<string, AgentTool<any>> {
	return {
		research: {
			name: "research",
			label: "research",
			description: RESEARCH_DESCRIPTION,
			parameters: researchInputSchema,
			execute: serverExecute("research", researchInputSchema, (input, { toolCallId }) =>
				dispatch(ctx, "research", toolCallId, RESEARCH_ACK, input),
			),
		},
		demo: {
			name: "demo",
			label: "demo",
			description: DEMO_DESCRIPTION,
			parameters: demoInputSchema,
			execute: serverExecute("demo", demoInputSchema, (input, { toolCallId }) => dispatch(ctx, "demo", toolCallId, DEMO_ACK, input)),
		},
		visual: {
			name: "visual",
			label: "visual",
			description: VISUAL_DESCRIPTION,
			parameters: visualInputSchema,
			// An unusable image path, PDF or page fails the CALL (no job is
			// created), so the teacher corrects it in the same turn. A blank
			// image path means no image: models fill optional fields with "".
			execute: serverExecute("visual", visualInputSchema, async ({ image, ...rest }, { toolCallId, signal }) => {
				const input: VisualInput = image?.trim() ? { ...rest, image } : rest;
				if (!ctx.jobStore.findJobByToolCallId(ctx.chatId, toolCallId)) {
					if (input.image !== undefined && input.pdf !== undefined) throw new Error("Pass either image or pdf, not both.");
					if (input.image !== undefined) await checkLearnerImage(input.image);
					if (input.pdf !== undefined) await checkPdfPage(input.pdf.path, input.pdf.page, signal);
				}
				signal?.throwIfAborted();
				return dispatch(ctx, "visual", toolCallId, VISUAL_ACK, input);
			}),
		},
		pdf: {
			name: "pdf",
			label: "pdf",
			description: PDF_DESCRIPTION,
			parameters: pdfInputSchema,
			execute: serverExecute(
				"pdf",
				pdfInputSchema,
				(input, { toolCallId, signal }) => runInlinePdf(ctx, toolCallId, input, signal),
				{ timeoutMs: PDF_TOOL_TIMEOUT_MS },
			),
		},
	};
}

export type ResearchInput = Static<typeof researchInputSchema>;
export type DemoInput = Static<typeof demoInputSchema>;
export type VisualInput = Static<typeof visualInputSchema>;
export type PdfInput = Static<typeof pdfInputSchema>;
