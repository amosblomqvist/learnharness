import type { ImageContent } from "@earendil-works/pi-ai";
import type { LhMessage } from "./native-messages.ts";
import { QUESTION_TOOLS } from "./pending.ts";

export const SESSION_VIEW_MEDIA_TYPE = "application/vnd.learnharness.session-view+json";

type Result = Extract<LhMessage, { role: "toolResult" }>;
type PackedResult = Omit<Result, "content"> & { content: (Result["content"][number] | number)[] };
export type SessionViewMessage = Exclude<LhMessage, Result> | PackedResult;

// Old or damaged records can have text or no content instead of native blocks.
function hasToolResultBlocks(message: SessionViewMessage): message is PackedResult {
	return message.role === "toolResult" && Array.isArray(message.content);
}

// nativeAnswerContent copies the learner's images from details into model-facing
// blocks. Only the session view can use indices into the same result's details.
function submissionImages(details: unknown): ImageContent[] {
	const images = (details as { images?: Record<string, unknown> } | null)?.images;
	if (!images) return [];
	return ["answer", "thinking", "readingThinking"].flatMap(channel => {
		const entries = images[channel];
		return Array.isArray(entries) ? entries.filter((entry): entry is ImageContent =>
			entry?.type === "image" && typeof entry.data === "string" && typeof entry.mimeType === "string"
			&& Object.keys(entry).length === 3) : [];
	});
}

export function packSessionMessages(messages: readonly LhMessage[]): SessionViewMessage[] {
	return messages.map(message => {
		if (!hasToolResultBlocks(message) || (!message.lhQuestionOccurrence && !QUESTION_TOOLS.some(tool => tool === message.toolName))) return message;
		const images = submissionImages(message.details);
		if (!images.length) return message;
		// Different MIME types can carry the same bytes. Keep separate indexes
		// and use the existing base64 string, not an allocated composite key.
		const byMime = new Map<string, Map<string, number>>();
		for (const [index, image] of images.entries()) {
			let byData = byMime.get(image.mimeType);
			if (!byData) byMime.set(image.mimeType, byData = new Map());
			byData.set(image.data, index);
		}
		return { ...message, content: message.content.map(block => {
			if (block.type !== "image" || Object.keys(block).length !== 3) return block;
			return byMime.get(block.mimeType)?.get(block.data) ?? block;
		}) };
	});
}

export function unpackSessionMessages(messages: readonly SessionViewMessage[]): LhMessage[] {
	return messages.map(message => {
		if (!hasToolResultBlocks(message)) return message;
		let images: ImageContent[] | undefined;
		return { ...message, content: message.content.map(block => {
			if (typeof block !== "number") return block;
			images ??= submissionImages(message.details);
			const image = images[block];
			if (!image) throw new Error("Missing session image reference");
			return { ...image };
		}) };
	});
}
