import type { ImageContent, Message, TextContent, Tool } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { COMPACTED_HISTORY_HEADER } from "../../core/contracts/chat.ts";

export type AcpPromptBlock =
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string };

export type AntigravityInput = {
	systemPrompt: string;
	tools: Tool[];
	prompt: AcpPromptBlock[];
};

export const COLD_REPLAY_MAX_BYTES = 150_000;
export const COLD_REPLAY_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const OMITTED_IMAGE_NOTE = "[earlier image omitted to stay within CLI transfer limit]";

type ReplayPart = string | ImageContent;

function getLabelledParts(label: string, content: string | (TextContent | ImageContent)[]): ReplayPart[] {
	if (typeof content === "string") return [`${label}\n${content}`];
	const text = content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
	const images = content.filter((block) => block.type === "image");
	return [text ? `${label}\n${text}` : label, ...images];
}

function getReplayParts(message: Message): ReplayPart[] {
	switch (message.role) {
		case "system":
			return [];
		case "user":
			return getLabelledParts("[user]", message.content);
		case "assistant":
			return message.content.flatMap((block) => {
				if (block.type === "text") return [`[assistant]\n${block.text}`];
				if (block.type === "toolCall") return [`[tool call ${block.name}] ${JSON.stringify(block.arguments)}`];
				return [];
			});
		case "toolResult": {
			const label = message.isError ? `[tool result ${message.toolName} error]` : `[tool result ${message.toolName}]`;
			return getLabelledParts(label, message.content);
		}
	}
}

function toUnlabelledBlocks(content: string | (TextContent | ImageContent)[]): AcpPromptBlock[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	return content.map((block) =>
		block.type === "text"
			? { type: "text", text: block.text }
			: { type: "image", data: block.data, mimeType: block.mimeType },
	);
}

function partsToBlocks(parts: ReplayPart[]): AcpPromptBlock[] {
	const blocks: AcpPromptBlock[] = [];
	let pendingText: string[] = [];

	const flush = () => {
		if (pendingText.length > 0) {
			blocks.push({ type: "text", text: pendingText.join("\n\n") });
			pendingText = [];
		}
	};

	for (const part of parts) {
		if (typeof part === "string") {
			pendingText.push(part);
		} else {
			flush();
			blocks.push({ type: "image", data: part.data, mimeType: part.mimeType });
		}
	}
	flush();
	return blocks;
}

function pickUniqueHistoryTag(text: string): string {
	let n = 1;
	while (text.includes(`<${n === 1 ? "conversation_history" : `conversation_history_${n}`}>`)
		|| text.includes(`</${n === 1 ? "conversation_history" : `conversation_history_${n}`}>`)) {
		n++;
	}
	return n === 1 ? "conversation_history" : `conversation_history_${n}`;
}

function truncateUtf8Head(text: string, maxBytes: number): string {
	if (maxBytes <= 0) return "";
	if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
	let lo = 0;
	let hi = text.length;
	while (lo < hi) {
		const mid = Math.ceil((lo + hi) / 2);
		if (Buffer.byteLength(text.slice(0, mid), "utf8") <= maxBytes) lo = mid;
		else hi = mid - 1;
	}
	return text.slice(0, lo);
}

function truncateUtf8Tail(text: string, maxBytes: number): string {
	if (maxBytes <= 0) return "";
	if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
	let lo = 0;
	let hi = text.length;
	while (lo < hi) {
		const mid = Math.floor((lo + hi) / 2);
		if (Buffer.byteLength(text.slice(mid), "utf8") <= maxBytes) hi = mid;
		else lo = mid + 1;
	}
	return text.slice(hi);
}

const SINGLE_PROMPT_OMISSION_BANNER = "\n\n[earlier content omitted to stay within CLI transfer limit]\n\n";
const COMPACTION_TRANSCRIPT_MARKER = "\nTRANSCRIPT TO SUMMARIZE:\n";

/**
 * Bound a single oversized user prompt (for example a compaction summarizer prompt)
 * while preserving leading instructions / plan trees AND the most recent tail.
 */
function truncatePreservingHeadAndTail(text: string, maxBytes: number): string {
	if (maxBytes <= 0) return "";
	if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
	const bannerBytes = Buffer.byteLength(SINGLE_PROMPT_OMISSION_BANNER, "utf8");
	if (maxBytes <= bannerBytes + 64) return truncateUtf8Head(text, maxBytes);

	const usable = maxBytes - bannerBytes;
	let headBudget = Math.min(Math.floor(usable * 0.3), 32_768);
	const markerIdx = text.indexOf(COMPACTION_TRANSCRIPT_MARKER);
	if (markerIdx >= 0) {
		const headerEnd = markerIdx + COMPACTION_TRANSCRIPT_MARKER.length;
		const headerBytes = Buffer.byteLength(text.slice(0, headerEnd), "utf8");
		// Preserve the full compaction instructions + verbatim plan tree, plus a slice of
		// any leading prior compaction summary immediately after the marker.
		headBudget = Math.min(Math.floor(usable * 0.45), Math.max(headBudget, headerBytes + 12_288));
	}

	const head = truncateUtf8Head(text, headBudget);
	const headBytes = Buffer.byteLength(head, "utf8");
	const tailBudget = Math.max(0, usable - headBytes);
	const remainder = text.slice(head.length);
	const tail = truncateUtf8Tail(remainder, tailBudget);
	return `${head}${SINGLE_PROMPT_OMISSION_BANNER}${tail}`;
}

/** Format incremental messages (new user turn or resumed tool results) into ACP prompt blocks. */
export function toAcpPromptBlocks(messages: readonly Message[]): AcpPromptBlock[] {
	const conversation = messages.filter((m) => m.role !== "system");
	if (conversation.length === 1 && conversation[0]?.role === "user") {
		return toUnlabelledBlocks(conversation[0].content);
	}
	return partsToBlocks(conversation.flatMap(getReplayParts));
}

/**
 * Format a cold replay under agy CLI's transfer ceiling (`COLD_REPLAY_MAX_BYTES`),
 * always retaining any compaction summary head and the latest learner/tool tail
 * while trimming older history chronologically.
 */
export function toColdReplayPromptBlocks(
	messages: readonly Message[],
	maxBytes: number = COLD_REPLAY_MAX_BYTES,
	maxImageBytes: number = COLD_REPLAY_MAX_IMAGE_BYTES,
): AcpPromptBlock[] {
	const conversation = messages.filter((m) => m.role !== "system");
	if (conversation.length === 0) return [];
	if (conversation.length === 1 && conversation[0]?.role === "user") {
		const blocks = toUnlabelledBlocks(conversation[0].content);
		let remaining = maxBytes;
		return blocks.map((block) => {
			if (block.type !== "text") return block;
			const trimmed = truncatePreservingHeadAndTail(block.text, remaining);
			remaining = Math.max(0, remaining - Buffer.byteLength(trimmed, "utf8"));
			return { ...block, text: trimmed };
		});
	}

	const allParts = conversation.flatMap(getReplayParts);
	const rawJoined = allParts.filter((p): p is string => typeof p === "string").join("\n\n");
	const tag = pickUniqueHistoryTag(rawJoined);
	const openTag = `<${tag}>\n`;
	const closeTag = `\n</${tag}>\nContinue using only the declared MCP tools.`;
	const wrapperBytes = Buffer.byteLength(openTag + closeTag, "utf8") + 4;
	const budgetForEntries = Math.max(512, maxBytes - wrapperBytes);

	const OMISSION_BANNER = "[earlier conversation omitted to stay within CLI transfer limit]\n\n";
	const reserveBanner = Buffer.byteLength(OMISSION_BANNER, "utf8") + 2;

	// Pin a leading compaction summary so cold replays after compaction never drop it
	// when the retained recent tail expands beyond `maxBytes` (common in multi-byte UTF-8).
	let pinnedHead: string | null = null;
	let pinnedHeadBytes = 0;
	let tailStartIndex = 0;
	const firstPart = allParts[0];
	if (typeof firstPart === "string" && firstPart.includes(COMPACTED_HISTORY_HEADER)) {
		const maxHeadBytes = Math.max(256, Math.floor((budgetForEntries - reserveBanner) * 0.4));
		pinnedHead = Buffer.byteLength(firstPart, "utf8") <= maxHeadBytes
			? firstPart
			: `${truncateUtf8Head(firstPart, Math.max(128, maxHeadBytes - 24))}\n...[summary truncated]`;
		pinnedHeadBytes = Buffer.byteLength(pinnedHead, "utf8") + 2;
		tailStartIndex = 1;
	}
	const tailBudget = Math.max(256, budgetForEntries - pinnedHeadBytes);

	// Walk backwards so the most recent messages/tool results are ALWAYS preserved first.
	const kept: ReplayPart[] = [];
	let usedTextBytes = 0;
	let usedImageBytes = 0;
	let omittedOlder = false;

	for (let i = allParts.length - 1; i >= tailStartIndex; i--) {
		const part = allParts[i]!;
		if (typeof part !== "string") {
			const imageBytes = Buffer.byteLength(part.data, "utf8");
			if (usedImageBytes === 0 || usedImageBytes + imageBytes <= maxImageBytes) {
				kept.push(part);
				usedImageBytes += imageBytes;
			} else {
				const noteBytes = Buffer.byteLength(OMITTED_IMAGE_NOTE, "utf8") + 2;
				if (usedTextBytes + noteBytes <= tailBudget - reserveBanner) {
					kept.push(OMITTED_IMAGE_NOTE);
					usedTextBytes += noteBytes;
				}
			}
			continue;
		}
		const sepBytes = kept.some((k) => typeof k === "string") ? 2 : 0;
		const partBytes = Buffer.byteLength(part, "utf8");
		if (usedTextBytes + sepBytes + partBytes <= tailBudget - reserveBanner) {
			kept.push(part);
			usedTextBytes += sepBytes + partBytes;
		} else {
			if (!kept.some((k) => typeof k === "string")) {
				// Even the newest single entry exceeds budget: keep a bounded slice of its head/tail.
				const tail = truncateUtf8Tail(part, Math.max(256, tailBudget - reserveBanner - 16));
				kept.push(truncateUtf8Head("...\n" + tail, tailBudget - reserveBanner));
			}
			omittedOlder = true;
			break;
		}
	}

	kept.reverse();
	const prefixParts: ReplayPart[] = [openTag];
	if (pinnedHead !== null) prefixParts.push(pinnedHead);
	if (omittedOlder) prefixParts.push(OMISSION_BANNER);
	return partsToBlocks([...prefixParts, ...kept, closeTag]);
}

export function toAntigravityInput(messages: Message[]): AntigravityInput {
	return {
		systemPrompt: getCurrentSystemPrompt(messages),
		tools: getCurrentTools(messages),
		prompt: toColdReplayPromptBlocks(messages),
	};
}
