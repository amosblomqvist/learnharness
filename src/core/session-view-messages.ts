import type { ImageContent } from "@earendil-works/pi-ai";
import type { LhMessage } from "./native-messages.ts";

type ToolResult = Extract<LhMessage, { role: "toolResult" }>;
type ViewResult = Omit<ToolResult, "content"> & { content: (ToolResult["content"][number] | number)[] };
export type SessionViewMessage = Exclude<LhMessage, ToolResult> | ViewResult;
export const SESSION_VIEW_MEDIA_TYPE = "application/vnd.learnharness.session-view+json";

// The record stores submission images for both provider replay and the learner's
// answer/thinking UI. On the wire an integer content block points into these channels.
function submissionImages(details: unknown): ImageContent[] {
	const images = (details as { images?: Record<string, unknown> } | null)?.images;
	if (!images) return [];
	return ["answer", "thinking", "readingThinking", "submission"].flatMap(channel => {
		const entries = images[channel];
		return Array.isArray(entries) ? entries.filter((image): image is ImageContent =>
			image?.type === "image" && typeof image.data === "string" && typeof image.mimeType === "string"
			&& Object.keys(image).length === 3) : [];
	});
}

export function packSessionMessages(messages: readonly LhMessage[]): SessionViewMessage[] {
	return messages.map(message => {
		if (message.role === "assistant" && message.content.some(b => b.type === "thinking" && "thinkingSignature" in b)) {
			return { ...message, content: message.content.map(block => {
				if (block.type !== "thinking") return block;
				const { thinkingSignature: _signature, ...visible } = block;
				return visible;
			}) };
		}
		if (message.role !== "toolResult" || !message.content.some(b => b.type === "image")) return message;
		const images = submissionImages(message.details);
		if (!images.length) return message;
		return { ...message, content: message.content.map(block => {
			if (block.type !== "image" || Object.keys(block).length !== 3) return block;
			const index = images.findIndex(image => image.mimeType === block.mimeType && image.data === block.data);
			return index < 0 ? block : index;
		}) };
	});
}

export function unpackSessionMessages(messages: readonly SessionViewMessage[]): LhMessage[] {
	return messages.map(message => {
		if (message.role !== "toolResult") return message;
		let images: ImageContent[] | undefined;
		return { ...message, content: message.content.map(block => {
			if (typeof block !== "number") return block;
			images ??= submissionImages(message.details);
			const image = images[block];
			if (!image) throw new Error("Missing session image reference");
			return image;
		}) };
	});
}
