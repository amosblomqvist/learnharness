import type { CallUsage } from "./chat.ts";
import type { LhMessage, LhMarkerMessage } from "../native-messages.ts";
import { newHandoffMessage } from "../native-messages.ts";

export type JobKind = "research" | "demo" | "visual" | "pdf";
export type JobResult = ResearchResult | DemoResult | VisualResult | PdfResult;
export type JobStatus = "running" | "done" | "error";

export interface JobRecord {
	id: string;
	kind: JobKind;
	chatId: string;
	toolCallId: string;
	/** Saved before spawn. */
	input: unknown;
	/** Independent of the worker's outcome; absent until a notice is owed. */
	delivery?: { kind: "result" | "abort" | "failure"; status: "pending" | "delivered" };
	/** Worker computation only; a pending delivery does not keep it running. */
	status: JobStatus;
	/** e.g. `web_search: "sigma.js v3"`. */
	activity: string;
	createdAt: string;
	updatedAt: string;
	result?: unknown;
	error?: string;
	/** Absent on old jobs and before the first step; show "—", never zero. */
	usage?: JobUsage;
}

/** A token field no call reported stays undefined; never read missing usage as zero cost. */
export interface JobUsage {
	/** "provider:id". */
	model: string;
	inputTokens: number | undefined;
	outputTokens: number | undefined;
	cacheReadTokens: number | undefined;
	cacheWriteTokens: number | undefined;
	reasoningTokens: number | undefined;
	cacheWrite1hTokens?: number;
	/** Absent on older jobs; never backfill from the totals. */
	calls?: CallUsage[];
	/** Model calls made so far. */
	steps: number;
	/** Used for current context size, not the cumulative totals. */
	lastStep?: CallUsage;
}

export interface UsageStepLike {
	inputTokens?: number | undefined;
	inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number; cacheWrite1hTokens?: number } | undefined;
	outputTokens?: number | undefined;
	outputTokenDetails?: { reasoningTokens?: number } | undefined;
}

export function piUsageToStep(usage: {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cacheWrite1h?: number;
	reasoning?: number;
}): UsageStepLike {
	return {
		inputTokens: usage.input,
		outputTokens: usage.output,
		inputTokenDetails: { cacheReadTokens: usage.cacheRead, cacheWriteTokens: usage.cacheWrite, cacheWrite1hTokens: usage.cacheWrite1h ?? 0 },
		outputTokenDetails: usage.reasoning !== undefined ? { reasoningTokens: usage.reasoning } : undefined,
	};
}

/** A field stays undefined until some call reports it; after that, unreported calls add 0. */
export function accumulateJobUsage(
	total: JobUsage | undefined,
	model: string,
	step: UsageStepLike,
): JobUsage {
	const add = (a: number | undefined, b: number | undefined): number | undefined =>
		a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
	const call: CallUsage = {
		inputTokens: step.inputTokens,
		outputTokens: step.outputTokens,
		cacheReadTokens: step.inputTokenDetails?.cacheReadTokens,
		cacheWriteTokens: step.inputTokenDetails?.cacheWriteTokens,
		cacheWrite1hTokens: step.inputTokenDetails?.cacheWrite1hTokens,
		reasoningTokens: step.outputTokenDetails?.reasoningTokens,
	};
	return {
		model,
		inputTokens: add(total?.inputTokens, step.inputTokens),
		outputTokens: add(total?.outputTokens, step.outputTokens),
		cacheReadTokens: add(total?.cacheReadTokens, step.inputTokenDetails?.cacheReadTokens),
		cacheWriteTokens: add(total?.cacheWriteTokens, step.inputTokenDetails?.cacheWriteTokens),
		reasoningTokens: add(total?.reasoningTokens, step.outputTokenDetails?.reasoningTokens),
		cacheWrite1hTokens: ((total?.cacheWriteTokens ?? 0) > 0 && total?.cacheWrite1hTokens === undefined) ||
			((call.cacheWriteTokens ?? 0) > 0 && call.cacheWrite1hTokens === undefined)
			? undefined : add(total?.cacheWrite1hTokens, call.cacheWrite1hTokens),
		steps: (total?.steps ?? 0) + 1,
		...(!total || total.calls ? { calls: [...(total?.calls ?? []), call] } : {}),
		lastStep: call,
	};
}

// Job tools ack immediately and the teacher's turn continues; the result arrives later as a steer marker.
// Delivery completes only when that marker is saved in the transcript. No job part is ever pending, so the composer never waits on jobs.

export interface ResearchToolInput {
	question: string;
	context?: string;
}

export interface ResearchResult {
	brief: string;
	/** Rendered as links, so only http(s) URLs belong here; older records may hold other schemes. */
	sources: { title: string; url: string }[];
}

export function isWebSourceUrl(url: string): boolean {
	try {
		const { protocol } = new URL(url);
		return protocol === "http:" || protocol === "https:";
	} catch {
		return false;
	}
}

export interface DemoToolInput {
	title: string;
	brief: string;
}

export interface DemoResult {
	title: string;
	/** Self-contained single file, rendered in a sandboxed iframe. */
	html: string;
	/** The builder ran the demo headlessly before delivery. */
	tested: true;
	notes?: string;
}

export interface VisualToolInput {
	brief: string;
	/** A learner image to annotate instead of drawing from scratch. */
	image?: string;
	/** Never set together with image. */
	pdf?: { path: string; page: number };
}

export interface VisualResult {
	/** Annotation SVGs keep a placeholder for the learner image; `image` identifies the snapshot. */
	svg: string;
	notes?: string;
	/** path is absolute. From a PDF: page is 1-based; crop is in page fractions from the top-left, absent for the whole page. */
	image?: { path: string; snapshotId: string; page?: number; crop?: { x: number; y: number; width: number; height: number } };
}

// Rendered page images never leave the reader's context; the teacher gets text only.
export interface PdfToolInput {
	/** Relative or absolute. */
	path: string;
	question: string;
}

export interface PdfResult {
	path: string;
	question: string;
	/** Starts with "PDF failed:" on failure. */
	brief: string;
	/** Pages actually extracted or rendered; search-hit snippets don't count. */
	pagesRead: number[];
	/** Every page whose content entered the loop, search hits included. */
	pagesConsulted: number[];
}

// Only a marker's `content` reaches the model; `details` (artifact, abort badge) are UI-only.

export interface SubagentResultMeta {
	jobId: string;
	kind: JobKind;
	toolCallId: string;
	/** Abort steers only, so the teacher's promised result doesn't hang silently. */
	aborted?: true;
	/** Delivery or recovery failure, not a learner abort. */
	failure?: string;
}

export interface SubagentArtifactData {
	kind: JobKind;
	result: JobResult;
	ui?: { inverted?: boolean };
}

export interface SteerDetails extends SubagentResultMeta {
	result: JobResult;
	/** View preference only: never reaches the model or exports. */
	ui?: { inverted?: boolean };
}

export function setSteerUiInverted(
	messages: readonly LhMessage[],
	messageId: string,
	inverted: boolean,
): LhMessage[] {
	return messages.map((m) => {
		if (m.id !== messageId) return m;
		const d = (m as LhMarkerMessage).details as Partial<SteerDetails> | undefined;
		if (!d || (d.kind !== "demo" && d.kind !== "visual")) return m;
		return { ...m, details: { ...d, ui: { ...d.ui, inverted } } } as LhMessage;
	});
}

export type SteerMessage = LhMarkerMessage;

export function isSubagentFailure(
	kind: JobKind,
	result: JobResult,
): boolean {
	if (kind === "research") {
		const r = result as ResearchResult;
		return r.sources.length === 0 && /^Research failed:/i.test(r.brief);
	}
	if (kind === "demo") {
		const r = result as DemoResult;
		return typeof r.html !== "string" || r.html.length === 0;
	}
	if (kind === "pdf") {
		const r = result as PdfResult;
		return /^PDF failed:/i.test(r.brief);
	}
	const r = result as VisualResult;
	return typeof r.svg !== "string" || r.svg.length === 0;
}

function steerText(kind: JobKind, result: JobResult): string {
	if (isSubagentFailure(kind, result)) {
		if (kind === "research")
			return `${(result as ResearchResult).brief}\n\nContinue with what you can establish and flag the uncertainty to the learner.`;
		if (kind === "demo")
			return `The demo "${(result as DemoResult).title}" could not be built: ${
				(result as DemoResult).notes ?? "unknown reason"
			}. Fall back to explaining in prose; if the brief was the problem, re-call demo with a tighter one.`;
		if (kind === "pdf")
			return `${(result as PdfResult).brief}\n\nContinue with what you can establish from the session and flag the gap to the learner.`;
		return `The figure could not be made: ${(result as VisualResult).notes ?? "unknown reason"}. Fall back to prose or mermaid, or re-call visual with a tighter brief.`;
	}
	if (kind === "research")
		return `Research complete — the researcher's full brief follows. Weave it into the lesson and cite its sources when you use its findings:\n\n${(result as ResearchResult).brief}`;
	if (kind === "pdf")
		return `PDF reading complete — the reader's brief on "${(result as PdfResult).path}" follows, with page citations. Weave it into the lesson and cite pages when you use it:\n\n${(result as PdfResult).brief}`;
	if (kind === "demo")
		return `The demo "${(result as DemoResult).title}" is built, headlessly tested, and rendered in the lesson. Builder notes: ${
			(result as DemoResult).notes ?? "(none)"
		}.\nTeach with it — reference its controls by name and point the learner at what to try.`;
	if ((result as VisualResult).image)
		return `The annotated image is drawn, verified by inspection, and rendered in the lesson. Maker notes: ${
			(result as VisualResult).notes ?? "(none)"
		}.\nReference its marks as you teach.`;
	return `The figure is drawn, verified by inspection, and rendered in the lesson. Maker notes: ${
		(result as VisualResult).notes ?? "(none)"
	}.\nReference its elements as you teach.`;
}

// The id is deterministic per job, so re-delivery is idempotent.
export function buildSubagentSteer(
	job: Pick<JobRecord, "id" | "kind" | "toolCallId">,
	result: JobResult,
): SteerMessage {
	return {
		id: `steer_${job.id}`,
		role: "custom",
		customType: "subagent-steer",
		content: steerText(job.kind, result),
		display: true,
		details: {
			jobId: job.id,
			kind: job.kind,
			toolCallId: job.toolCallId,
			result,
		},
		timestamp: Date.now(),
	};
}

// Shares the result steer's id, so exactly one of them delivers.
export function buildAbortSteer(
	job: Pick<JobRecord, "id" | "kind" | "toolCallId">,
): SteerMessage {
	const meta = { jobId: job.id, kind: job.kind, toolCallId: job.toolCallId, aborted: true } as const;
	return {
		id: `steer_${job.id}`,
		role: "custom",
		customType: "subagent-abort",
		content: abortText(job.kind),
		display: true,
		details: meta,
		timestamp: Date.now(),
	};
}

export function buildJobFailureSteer(
	job: Pick<JobRecord, "id" | "kind" | "toolCallId">,
	failure: string,
): SteerMessage {
	return {
		id: `steer_${job.id}`, role: "custom", customType: "subagent-abort", display: true,
		content: `Background job recovery or delivery failed: ${failure}. No worker outcome can be asserted. Acknowledge the failure and continue without waiting for this result.`,
		details: { jobId: job.id, kind: job.kind, toolCallId: job.toolCallId, failure },
		timestamp: Date.now(),
	};
}

function abortText(kind: JobKind): string {
	if (kind === "research")
		return "Research aborted — the learner aborted the research job, so no brief is coming. Acknowledge it in one line and continue teaching without it (or offer to re-dispatch it).";
	if (kind === "demo")
		return "The demo job was aborted by the learner — no demo is coming. Acknowledge it in one line and teach the topic in prose instead (a re-dispatch is fine if the learner wants it).";
	if (kind === "pdf")
		return "The PDF reading job was aborted by the learner — no brief is coming. Acknowledge it in one line and continue without it (a re-dispatch is fine if the learner wants it).";
	return "The figure job was aborted by the learner — no figure is coming. Acknowledge it in one line and teach without it (a re-dispatch is fine if the learner wants it).";
}

// One handoff per chat (deterministic id); it carries no artifact because the assessment is already in the transcript.
export function buildProbeHandoffSteer(chatId: string): SteerMessage {
	return newHandoffMessage(chatId);
}

// Every steer id is deterministic per event, so presence in the transcript means delivered.
export function steerDelivered(messages: LhMessage[], steerId: string): boolean {
	return messages.some((m) => m.id === steerId);
}

