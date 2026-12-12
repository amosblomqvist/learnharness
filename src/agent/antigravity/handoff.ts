import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { toLlmMessages, type LhMarkerMessage } from "../../core/native-messages.ts";
import type { AcpContentBlock } from "./acp-client.ts";

const HEADER = "Earlier conversation (historical context, not a new request). Each JSON line records a past message or event:";
const IMAGE_OMITTED = "[Historical image omitted]";

type Content = string | readonly (TextContent | ImageContent)[];

function historyContent(content: Content): string | string[] {
	return typeof content === "string" ? content : content.map(part => part.type === "image" ? IMAGE_OMITTED : part.text);
}

function historyEntry(message: AgentMessage): object | undefined {
	switch (message.role) {
		case "user":
		case "custom": {
			// Use the existing model-facing citation/marker rules without a
			// cross-message compaction cut. Which entries to include is the
			// caller's decision, not a side effect of rendering.
			const projected = toLlmMessages([message])[0];
			if (projected?.role !== "user") return;
			const content = historyContent(projected.content);
			return message.role === "user" ? { role: "user", content }
				: { role: "host context", kind: (message as LhMarkerMessage).customType, content };
		}
		case "assistant": {
			const content = message.content.flatMap((part): object[] => {
				if (part.type === "text") return part.text ? [{ type: "text", text: part.text }] : [];
				if (part.type === "toolCall") return [{ type: "tool call", id: part.id, name: part.name, arguments: part.arguments }];
				return []; // No hidden thinking or provider signatures.
			});
			return content.length ? { role: "assistant", stopReason: message.stopReason, content } : undefined;
		}
		case "toolResult":
			// Preserve actual occurrences, including learner answers and
			// cancellations, but never invent a result for a pending call.
			return { role: "tool result", callId: message.toolCallId, name: message.toolName, isError: message.isError, content: historyContent(message.content) };
	}
}

function omitInlineImage(_key: string, value: unknown): unknown {
	// Tool arguments can contain native image blocks too. Do not copy their
	// bytes (or trust their MIME label) into the historical context.
	if (value !== null && typeof value === "object" && "type" in value && value.type === "image" && "data" in value && typeof value.data === "string") return IMAGE_OMITTED;
	return value;
}

/** Render the already selected history. No inference, history selection, or
 * mutation. A missing result means the caller's selection did not fit; an
 * empty array means nothing in it was model-facing. The cap counts serialized
 * ACP block bytes, including text/JSON escaping, not JS string length. */
export function renderAcpHistoryHandoff(messages: readonly AgentMessage[], maxBytes: number): AcpContentBlock[] | undefined {
	if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError("Invalid ACP handoff byte cap");
	const lines: string[] = [];
	let bytes = Buffer.byteLength(JSON.stringify([{ type: "text", text: HEADER }]));
	for (const message of messages) {
		const entry = historyEntry(message);
		if (!entry) continue;
		const line = JSON.stringify(entry, omitInlineImage);
		// The outer JSON string's two quotes are not added, but its escaped
		// newline separator is exactly two bytes. Count as one contribution.
		bytes += Buffer.byteLength(JSON.stringify(line));
		if (bytes > maxBytes) return;
		lines.push(line);
	}
	if (lines.length) return [{ type: "text", text: [HEADER, ...lines].join("\n") }];
	return maxBytes >= 2 ? [] : undefined; // JSON encoding of no blocks is `[]`.
}
