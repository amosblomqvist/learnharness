import type { GraphNode } from "./contracts/graph.ts";
import type { LhViewMessage } from "./view.ts";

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
