import type { GraphNode } from "./contracts/graph.ts";
import type { LhViewMessage, LhViewPart } from "./view.ts";
import { posedPluginQuestionOfPart } from "./tool-parts.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import { normalizeQuizType } from "./question-core.ts";

/** Message-granular graph links (owner, 2026-10-13). Persisted provenance and
 * native IDs already carry everything needed; only the render seam is new. */
export function messageAnchorId(messageId: string): string {
	return `message-${messageId}`;
}

/** A tool call's place in the transcript. Every tool card has one, so a link can
 * land on a call that sits in a message without prose (no message anchor). */
export function toolCallAnchorId(toolCallId: string): string {
	return `tool-${toolCallId}`;
}

/** The DOM anchor a session hash names: a message or a tool call. */
export function anchorIdFromHash(hash: string): string | null {
	const messageId = messageIdFromHash(hash);
	if (messageId) return messageAnchorId(messageId);
	try {
		const anchor = decodeURIComponent(hash.replace(/^#/, ""));
		return anchor.startsWith("tool-") && anchor.length > "tool-".length ? anchor : null;
	} catch {
		return null;
	}
}

/** A session link, optionally to one tool call. */
export function sessionHref(chatId: string, toolCallId?: string): string {
	return `/chat/${encodeURIComponent(chatId)}${toolCallId ? `#${encodeURIComponent(toolCallAnchorId(toolCallId))}` : ""}`;
}

export function messageIdFromHash(hash: string): string | null {
	try {
		const anchor = decodeURIComponent(hash.replace(/^#/, ""));
		return anchor.startsWith("message-") && anchor.length > "message-".length
			? anchor.slice("message-".length)
			: null;
	} catch {
		return null;
	}
}

/** Old empty anchors do not mask a later real one. Ledger order, not date or
 * lexical order, selects the FIRST recorded message in this source. */
export function propositionSessionHref(node: Pick<GraphNode, "provenance">, chatId: string): string {
	const messageId = node.provenance.find((p) => p.chatId === chatId && p.messageId !== "")?.messageId;
	return `/chat/${encodeURIComponent(chatId)}${messageId ? `#${encodeURIComponent(messageAnchorId(messageId))}` : ""}`;
}

/** projectView's text-part identity is <native message ID>-t<text index>.
 * Assistant GROUP IDs cannot identify an individual extraction source. */
export function textPartMessageId(partId: string | undefined): string | null {
	return partId?.match(/^(.*)-t\d+$/)?.[1] || null;
}

/** Keep the graph's native-message anchor on its first prose block. Plan
 * links can also target a later block, through the same scroll/highlight. */
export function sourceTextJumpId(part: Pick<LhViewPart, "id" | "text">, first: ReadonlyMap<string, string>): string | undefined {
	const source = textPartMessageId(part.id);
	if (!source || typeof part.text !== "string" || !part.text.trim()) return undefined;
	return first.get(source) === part.id ? source : `plan:${part.id}`;
}

/** A prediction introduces a passage; a check follows one. Stop at a new
 * exchange or assessment rather than borrowing unrelated tutor prose. */
export function firstTeachingStepByNode(messages: readonly LhViewMessage[]): Map<string, string> {
	const first = firstSourceTextParts(messages);
	const steps = new Map<string, string>();
	const legacy = new Map<string, string>();
	const record = (nodeId: string, target: string) => { if (!steps.has(nodeId)) steps.set(nodeId, target); };
	let preceding: string | undefined;
	let predicting: string | undefined;
	for (const message of messages) {
		if (message.role !== "assistant") {
			// These dividers split a view group, not the underlying exchange.
			if (message.parts.length === 1 && ["data-compaction", "data-compaction-cut"].includes(message.parts[0]!.type)) continue;
			preceding = predicting = undefined;
			continue;
		}
		for (const part of message.parts) {
			if (part.type === "text") {
				const target = sourceTextJumpId(part, first);
				if (target) {
					if (predicting) record(predicting, target);
					predicting = undefined;
					preceding = target;
				}
				continue;
			}
			if (!part.sourceMessageId || part.state === "output-error" || part.state === "input-streaming") continue;
			const plugin = posedPluginQuestionOfPart(part);
			if (!plugin && (part.pluginQuestion || !QUESTION_TOOLS.some(tool => part.type === `tool-${tool}`))) continue;
			const input = plugin?.variant === "teach" ? plugin.input
				: !part.pluginQuestion && (part.type === "tool-quiz" || part.type === "tool-explain") ? part.input : undefined;
			const tag = input as { nodeId?: unknown; type?: unknown } | undefined;
			predicting = undefined;
			const nodeId = tag?.nodeId;
			if (typeof nodeId === "string" && nodeId) {
				const role = normalizeQuizType(tag?.type);
				if (role === "predict") predicting = nodeId;
				else if (role === "check") {
					if (preceding) record(nodeId, preceding);
				} else if (!legacy.has(nodeId)) legacy.set(nodeId, part.sourceMessageId);
			}
			preceding = undefined;
		}
	}
	for (const [nodeId, target] of legacy) record(nodeId, target);
	return steps;
}

/** One DOM anchor per native teacher message, at its first non-empty prose
 * block. Empty text blocks and intervening tools/thinking do not steal it. */
export function firstSourceTextParts(messages: readonly LhViewMessage[]): Map<string, string> {
	const first = new Map<string, string>();
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		for (const part of message.parts) {
			if (part.type !== "text" || typeof part.text !== "string" || !part.text.trim() || !part.id) continue;
			const messageId = textPartMessageId(part.id);
			if (messageId && !first.has(messageId)) first.set(messageId, part.id);
		}
	}
	return first;
}
