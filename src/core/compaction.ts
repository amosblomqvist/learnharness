/**
 * Cutoff selection is a local port of Pi coding-agent 1.4.0 (MIT).
 * Full history stays in the record; toLlmMessages projects [summary] + [messages
 * from the cut onward] on every request. Runs are built fresh from the record and
 * poses end their runs, so compaction always happens between runs.
 * Trigger: min(settings threshold, contextWindow − reserve).
 */

import { citationsToReadableText } from "./citations.ts";
import type { PlanTree } from "./contracts/plan.ts";
import { derivePlanStatusesLh, derivedNodeStatus } from "./contracts/plan.ts";
import { COMPACTED_HISTORY_HEADER } from "./contracts/chat.ts";
import type { LhMessage, LhMarkerMessage } from "./native-messages.ts";
import { newMessageId } from "./native-messages.ts";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Model, ToolResultMessage, SystemMessage } from "@earendil-works/pi-ai";

// Verbatim recent transcript kept after the summary, as insurance against summary loss.
export const KEEP_RECENT_TOKENS = 20_000;

// Subtracted from contextWindow when the window, not the threshold, is the limit.
export const COMPACTION_RESERVE_TOKENS = 16_384;

// The kept tail carries tool results whole; the summary only needs their gist.
const SUMMARY_TOOL_RESULT_TRUNCATE = 2_000;

/** Mirrors pi's calculateContextTokens. */
export function calculateContextTokens(usage: {
	totalTokens?: number;
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
}): number {
	return (
		usage.totalTokens ||
		(usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0)
	);
}

/** Pi 1.4.0's heuristic. Never JSON.stringify the whole message: record scaffolding
 * inflates the estimate ~3x. Supplying a model opts into the same-model Responses
 * output-usage floor. */
export function estimateMessageTokens(message: LhMessage | AgentMessage, model?: Model<Api>): number {
	const content: unknown = (message as { content?: unknown }).content;
	let chars = 0;
	if ((message as { role?: string }).role === "assistant") {
		let hasSignedThinking = false;
		for (const block of (Array.isArray(content) ? content : []) as Array<{
			type: string;
			text?: string;
			thinking?: string;
			thinkingSignature?: string;
			name?: string;
			arguments?: unknown;
		}>) {
			if (block.type === "text") chars += block.text?.length ?? 0;
			else if (block.type === "thinking") {
				chars += block.thinking?.length ?? 0;
				hasSignedThinking ||= typeof block.thinkingSignature === "string" && block.thinkingSignature.length > 0;
			} else if (block.type === "toolCall") chars += (block.name?.length ?? 0) + JSON.stringify(block.arguments ?? {}).length;
		}
		const assistant = message as AssistantMessage;
		const output = assistant.usage?.output;
		// Same-model Responses replay includes opaque reasoning: charge the response's output
		// once, as a size proxy, not its ciphertext length or context-wide usage.
		if (model?.api === "openai-responses" && assistant.api === model.api &&
			assistant.provider === model.provider && assistant.model === model.id && hasSignedThinking &&
			assistant.stopReason !== "error" && assistant.stopReason !== "aborted" &&
			typeof output === "number" && Number.isSafeInteger(output) && output > 0) {
			return Math.max(Math.ceil(chars / 4), output);
		}
	} else {
		chars += textCharsOfContent(content);
		if (message.role === "system") {
			const system = message as SystemMessage;
			for (const section of Object.values(system.sections ?? {})) chars += section?.length ?? 0;
			if (system.toolsAdded) chars += JSON.stringify(system.toolsAdded).length;
		}
	}
	return Math.ceil(chars / 4);
}

// A fixed allowance, not a measurement of reasoning or real vision tokens.
const ESTIMATED_IMAGE_CHARS = 4_800;
function textCharsOfContent(content: unknown): number {
	if (typeof content === "string") return content.length;
	if (!Array.isArray(content)) return 0;
	let chars = 0;
	for (const block of content as Array<string | { type?: string; text?: string }>) {
		if (typeof block === "string") chars += block.length;
		else if (block?.type === "image") chars += ESTIMATED_IMAGE_CHARS;
		else if (block?.type === "text") chars += block.text?.length ?? 0;
	}
	return chars;
}

/** Skips aborted/error messages and all-zero usage. Stops at the newest compaction
 * marker: usage from before a compaction describes the pre-cut context. */
export function lastAssistantUsageIndex(
	messages: readonly (LhMessage | AgentMessage)[],
): number | null {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if ((m as { role?: string }).role === "custom" && (m as LhMarkerMessage).customType === "compaction") return null;
		if ((m as { role?: string }).role !== "assistant") continue;
		const a = m as AssistantMessage & { stopReason?: string };
		if (a.stopReason === "aborted" || a.stopReason === "error") continue;
		if (calculateContextTokens((a.usage ?? {}) as Parameters<typeof calculateContextTokens>[0]) === 0) continue;
		return i;
	}
	return null;
}

export interface ContextTokenEstimate {
	tokens: number;
	/** 0 when unanchored. */
	usageTokens: number;
	/** chars/4 estimate after the anchor (or of everything, unanchored). */
	trailingTokens: number;
	lastUsageIndex: number | null;
}

/** Anchor on the last provider-reported usage and estimate only what came after it;
 * never re-estimate history the provider already counted. */
export function estimateContextTokens(
	messages: readonly (LhMessage | AgentMessage)[],
	model?: Model<Api>,
): ContextTokenEstimate {
	const anchor = lastAssistantUsageIndex(messages);
	if (anchor === null) {
		let trailing = 0;
		for (const m of messages) trailing += estimateMessageTokens(m, model);
		return { tokens: trailing, usageTokens: 0, trailingTokens: trailing, lastUsageIndex: null };
	}
	const anchored = messages[anchor]! as AssistantMessage;
	const usageTokens = calculateContextTokens(anchored.usage as Parameters<typeof calculateContextTokens>[0]);
	let trailing = 0;
	for (let i = anchor + 1; i < messages.length; i++) trailing += estimateMessageTokens(messages[i]!, model);
	return { tokens: usageTokens + trailing, usageTokens, trailingTokens: trailing, lastUsageIndex: anchor };
}

export function estimateTokens(messages: readonly (LhMessage | AgentMessage)[], model?: Model<Api>): number {
	let total = 0;
	for (const m of messages) total += estimateMessageTokens(m, model);
	return total;
}

// Compaction entries are boundaries, not cut candidates; UI-only markers have no context.
function cutMessage(message: LhMessage): LhMessage | null {
	if (message.role !== "custom") return message;
	if (["compaction", "plan-block", "problem-dismissed"].includes(message.customType)) return null;
	if (message.customType === "side-question" && !message.content) return null;
	return message;
}

/** Local port of pi-coding-agent 1.4.0 findCutPoint (MIT). Returns the first kept
 * index; a no-progress cut drops nothing. Keep aligned with estimateMessageTokens
 * when upgrading Pi. */
export function compactionCutIndex(messages: readonly LhMessage[], keepRecentTokens = KEEP_RECENT_TOKENS, model?: Model<Api>): number {
	const previous = activeCompactionOf(messages);
	const previousKept = previous ? keptIndexFor(messages, previous) : -1;
	const start = Math.max(0, previousKept);
	const points: number[] = [];
	for (let i = start; i < messages.length; i++) {
		const message = cutMessage(messages[i]!);
		if (message && (message.role === "user" || message.role === "assistant" || message.role === "custom")) points.push(i);
	}
	if (!points.length) return start;
	let cut = points[0]!;
	let accumulated = 0;
	for (let i = messages.length - 1; i >= start; i--) {
		const message = cutMessage(messages[i]!);
		const tokens = message ? estimateMessageTokens(message, model) : 0;
		if (tokens === 0) continue;
		accumulated += tokens;
		if (accumulated >= keepRecentTokens) {
			cut = points.find((candidate) => candidate >= i) ?? points.at(-1)!;
			break;
		}
	}
	// Never walk backwards across a previous compaction entry.
	while (cut > start) {
		const before = messages[cut - 1]!;
		if ((before.role === "custom" && before.customType === "compaction") || cutMessage(before)) break;
		cut--;
	}
	return cut;
}

/** Never model-visible; the model sees the marker's content. */
export interface CompactionDetails {
	firstKeptMessageId: string;
	tokensBefore: number;
	/** provider:id; provenance only, never a routing input. */
	model?: string;
	/** ISO timestamp. */
	at: string;
}

/** The marker sits at the compaction moment, while the cut it names sits deep in
 * history; the UI renders both places. */
export function newCompactionMarker(summary: string, details: CompactionDetails): LhMarkerMessage {
	return {
		id: newMessageId(),
		role: "custom",
		customType: "compaction",
		content: `${COMPACTED_HISTORY_HEADER}\n\n${summary.trim()}`,
		display: true,
		details,
		timestamp: Date.now(),
	};
}

/** The newest marker with a retained-message id; its summary supersedes older
 * markers even when they sit inside its retained tail. */
export function activeCompactionOf(messages: readonly LhMessage[]): (LhMarkerMessage & { details: CompactionDetails }) | null {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if ((m as { role?: string }).role !== "custom") continue;
		const marker = m as LhMarkerMessage;
		if (marker.customType === "compaction") {
			const details = marker.details as Partial<CompactionDetails>;
			if (typeof details.firstKeptMessageId === "string") {
				return marker as LhMarkerMessage & { details: CompactionDetails };
			}
		}
	}
	return null;
}

/** -1 when the marker names a missing id; callers then render everything. */
export function keptIndexFor(messages: readonly LhMessage[], marker: LhMarkerMessage & { details: CompactionDetails }): number {
	const id = marker.details.firstKeptMessageId;
	for (let i = 0; i < messages.length; i++) {
		if (messages[i]!.id === id) return i;
	}
	return -1;
}

export function serializeForSummary(messages: readonly LhMessage[]): string {
	const lines: string[] = [];
	for (const m of messages) {
		const role = (m as { role?: string }).role;
		if (role === "user") {
			lines.push(`[LEARNER] ${citationsToReadableText((m as { content: string }).content)}`);
		} else if (role === "assistant") {
			const assistant = m as AssistantMessage;
			const blocks: string[] = [];
			for (const b of assistant.content) {
				if (b.type === "text") blocks.push(b.text);
				else if (b.type === "toolCall") blocks.push(`(tool call ${b.name}: ${JSON.stringify(b.arguments)})`);
				// Thinking blocks are skipped; their conclusions land in text.
			}
			if (blocks.length > 0) lines.push(`[TUTOR] ${blocks.join("\n")}`);
		} else if (role === "toolResult") {
			const result = m as ToolResultMessage;
			const text = result.content
				.map((c) => (c.type === "text" ? c.text : JSON.stringify(c)))
				.join("\n");
			lines.push(
				`[RESULT for ${result.toolName}${result.isError ? " (error)" : ""}] ${
					text.length > SUMMARY_TOOL_RESULT_TRUNCATE ? `${text.slice(0, SUMMARY_TOOL_RESULT_TRUNCATE)}…[truncated]` : text
				}`,
			);
		} else if (role === "custom") {
			const marker = m as LhMarkerMessage;
			if (marker.customType === "plan-block") continue;
			if (marker.customType === "side-question" && !marker.content) continue;
			if (marker.customType === "side-question") lines.push(`[LEARNER–HELPER CONVERSATION] ${citationsToReadableText(marker.content)}`);
			else lines.push(`[SYSTEM NOTE] ${marker.customType === "practice-thinking" ? citationsToReadableText(marker.content) : marker.content}`);
		}
	}
	return lines.join("\n\n");
}

/** Null for an empty tree. Statuses are derived from the transcript. */
export function planTreeToText(tree: PlanTree | undefined, messages: readonly LhMessage[]): string | null {
	if (!tree || tree.nodes.length === 0) return null;
	const statuses = derivePlanStatusesLh(tree, messages);
	const byId = new Map(tree.nodes.map((n) => [n.id, n]));
	const lines: string[] = [];
	for (const node of tree.nodes) {
		const status = derivedNodeStatus(statuses, node.id);
		const summary = node.summary ? ` — ${node.summary}` : "";
		lines.push(`- [${status}] ${node.title} (${node.id})${summary}`);
	}
	for (const edge of tree.edges) {
		const from = byId.get(edge.from);
		const to = byId.get(edge.to);
		if (from && to) lines.push(`- ${from.title} → ${to.title} (${from.id} → ${to.id})`);
	}
	return lines.join("\n");
}

export function buildCompactionPrompt(input: {
	spanText: string;
	planTreeText: string | null;
	kind: "teach" | "practice" | "probe";
}): string {
	const planSection =
		input.planTreeText ?? "No plan tree exists in this session (nothing was persisted).";
	return `You are compacting the earlier part of a tutoring session — writing the summary your future self will read INSTEAD of that transcript. Everything before the cut is replaced by what you write; everything after stays verbatim. The learner's transcript below labels the learner as [LEARNER], the tutoring agent as [TUTOR], tool traffic as [RESULT …]/[SYSTEM NOTE].

Write the summary with EXACTLY these sections, in this order:

## The learner's understanding
The most detailed picture you can give of what this learner knows and how that EVOLVED across the session: what they answered and how well (quiz outcomes, correct reasoning, mistakes), their stated or displayed confidence, misconceptions that surfaced, which were corrected and which still stand. This section carries the most weight — future teaching decisions hang on it.

## The teaching arc
How the session progressed: what was covered and in what order, which explanations landed and which didn't, how the learner responded, where the momentum went. Include probe-phase findings if present.

## The plan dependency tree
Reproduce the session's current plan tree verbatim from the structure below — do not drop nodes, edges, or statuses.

${planSection}

## The current moment
What is happening RIGHT NOW at the cut: any question or problem awaiting the learner's answer, any commitment the agent has made that a later turn must honor, and the immediate next step.

Rules: no praise, no filler, no speculation beyond the transcript. Every claim about the learner must be traceable to what they actually said or answered. Keep every identifier (proposition ids, node ids, file paths) exact.

TRANSCRIPT TO SUMMARIZE:

${input.spanText}`;
}
