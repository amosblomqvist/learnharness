import type { ImageContent, ToolResultMessage } from "@earendil-works/pi-ai";
import { isNeutralTailMarker, type LhMessage, type LhViewMessage } from "@/src/core";

type Content = ToolResultMessage["content"];
type SavedResult = LhMessage & ToolResultMessage;
type Pair = { input: unknown; result: SavedResult };

// Neither an enumerable transcript field nor part of the SDK: only the
// built-in READ renderer receives the original part used as this key.
const storedReadContents = new WeakMap<object, Content>();
const canonicalIndex = new WeakMap<readonly LhMessage[], Map<Content, Pair>>();

export function storedReadContent(part: object): Content | undefined {
	return storedReadContents.get(part);
}

/** Classify record authority, not display order. Unlike delayed question
 * answers, READ results must belong to their own native assistant batch. */
function indexStoredReads(canonical: readonly LhMessage[]): Map<Content, Pair> {
	const indexed = canonicalIndex.get(canonical);
	if (indexed) return indexed;
	const candidates = new Map<Content, Pair>();
	const owners = new WeakMap<Content, SavedResult | null>();
	const batch = new Map<string, { input: unknown; result?: SavedResult | null } | null>();
	const finishBatch = () => {
		for (const pair of batch.values()) {
			if (pair?.result && Array.isArray(pair.result.content) && pair.result.content.some(block => block?.type === "image")) {
				candidates.set(pair.result.content, { input: pair.input, result: pair.result });
			}
		}
		batch.clear();
	};
	for (const message of canonical) {
		if (message.role === "toolResult") {
			if (Array.isArray(message.content)) owners.set(message.content, owners.has(message.content) ? null : message);
			const pair = batch.get(message.toolCallId);
			// Even a mismatched or failed second result makes this occurrence
			// ambiguous. Never let it overwrite the first preview.
			if (pair) pair.result = pair.result === undefined && message.toolName === "read" && message.isError === false ? message : null;
		} else if (!isNeutralTailMarker(message)) {
			finishBatch();
			if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") continue;
			for (const block of message.content) {
				if (block.type !== "toolCall") continue;
				batch.set(block.id, block.name === "read" && !batch.has(block.id) ? { input: block.arguments } : null);
			}
		}
	}
	finishBatch();
	for (const [content, pair] of candidates) if (owners.get(content) !== pair.result) candidates.delete(content);
	// The SessionModel replaces its owned immutable canonical array on adopt;
	// in-flight updates do not make us re-index the whole saved history.
	if (Object.isFrozen(canonical)) canonicalIndex.set(canonical, candidates);
	return candidates;
}

/** Bind fresh projected parts to their exact canonical call and final result.
 * `projectView` retains the argument, content and details references. If the
 * fold selected another occurrence/result (including a live one), do not guess. */
export function bindStoredReadContents(view: readonly LhViewMessage[], canonical: readonly LhMessage[]): void {
	const candidates = indexStoredReads(canonical);
	if (candidates.size === 0) return;
	for (const message of view) for (const part of message.parts) {
		if (part.type !== "tool-read" || part.state !== "output-available" || part.result?.isError !== false) continue;
		const { content, details } = part.result;
		const pair = candidates.get(content);
		if (pair && pair.result.toolCallId === part.toolCallId && pair.input === part.input && pair.result.details === details) {
			storedReadContents.set(part, content);
		}
	}
}

const RASTER_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"]);

function isNativeBase64(value: string): boolean {
	if (!value.length || value.length % 4 !== 0) return false;
	let padding = 0;
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code === 61) {
			padding++;
			if (padding > 2) return false;
			continue;
		}
		if (padding > 0) return false;
		if (!((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 43 || code === 47)) return false;
	}
	return true;
}

/** Only native raster blocks with standard base64 data can become image sources. */
export function toolResultImages(content: unknown): ImageContent[] {
	if (!Array.isArray(content)) return [];
	return content.filter((block): block is ImageContent => {
		if (block === null || typeof block !== "object") return false;
		const { type, data, mimeType } = block as Partial<ImageContent>;
		return type === "image" && typeof mimeType === "string" && RASTER_MIME_TYPES.has(mimeType)
			&& typeof data === "string" && isNativeBase64(data);
	});
}
