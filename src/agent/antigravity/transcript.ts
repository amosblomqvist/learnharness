import type { AssistantMessage, ImageContent, Message, TextContent, ToolCall, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import type { AcpContentBlock } from "./acp-client.ts";

function pushText(blocks: AcpContentBlock[], text: string): void {
	if (!text) return;
	const last = blocks[blocks.length - 1];
	if (last?.type === "text") {
		last.text += text;
	} else {
		blocks.push({ type: "text", text });
	}
}

function appendUserContent(blocks: AcpContentBlock[], content: UserMessage["content"]): void {
	if (typeof content === "string") {
		pushText(blocks, content);
		return;
	}
	for (const part of content) {
		if (part.type === "text") {
			pushText(blocks, part.text);
		} else if (part.type === "image") {
			blocks.push({ type: "image", data: part.data, mimeType: part.mimeType });
		}
	}
}

function formatAssistantMessage(message: AssistantMessage): string {
	const parts: string[] = [];
	for (const block of message.content) {
		if (block.type === "text" && block.text) {
			parts.push(block.text);
		} else if (block.type === "toolCall") {
			const call = block as ToolCall;
			parts.push(`[Tool call: ${call.name}(${JSON.stringify(call.arguments)})]`);
		}
	}
	return parts.join("\n");
}

function appendToolResult(blocks: AcpContentBlock[], message: ToolResultMessage): void {
	const header = `[Tool result for ${message.toolName}${message.isError ? " (error)" : ""}]:\n`;
	pushText(blocks, header);
	for (const part of message.content as Array<TextContent | ImageContent>) {
		if (part.type === "text") {
			pushText(blocks, part.text + "\n");
		} else if (part.type === "image") {
			blocks.push({ type: "image", data: part.data, mimeType: part.mimeType });
		}
	}
}

/**
 * Convert a LearnHarness transcript into ACP prompt ContentBlocks.
 * Single user turn passes through cleanly; multi-turn history is formatted as
 * labelled transcript sections so fresh/replayed ACP sessions preserve context
 * and attached images.
 */
export function hasAcpPromptContent(blocks: readonly AcpContentBlock[]): boolean {
	return blocks.some((block) => block.type === "image" || (block.type === "text" && block.text.trim().length > 0));
}

export function ensureNonEmptyAcpPrompt(blocks: readonly AcpContentBlock[]): AcpContentBlock[] {
	return hasAcpPromptContent(blocks) ? [...blocks] : [{ type: "text", text: "Continue." }];
}

export function toAcpPromptBlocks(messages: readonly Message[]): AcpContentBlock[] {
	if (messages.length === 1 && messages[0]?.role === "user") {
		const blocks: AcpContentBlock[] = [];
		appendUserContent(blocks, messages[0].content);
		return hasAcpPromptContent(blocks) ? blocks : [];
	}

	const blocks: AcpContentBlock[] = [];
	for (const message of messages) {
		if (message.role === "user") {
			const userBlocks: AcpContentBlock[] = [];
			appendUserContent(userBlocks, message.content);
			if (hasAcpPromptContent(userBlocks)) {
				pushText(blocks, (blocks.length > 0 ? "\n\n" : "") + "User:\n");
				for (const block of userBlocks) {
					if (block.type === "text") pushText(blocks, block.text);
					else blocks.push(block);
				}
			}
		} else if (message.role === "assistant") {
			const text = formatAssistantMessage(message);
			if (text) {
				pushText(blocks, (blocks.length > 0 ? "\n\n" : "") + "Assistant:\n" + text);
			}
		} else if (message.role === "toolResult") {
			pushText(blocks, blocks.length > 0 ? "\n\n" : "");
			appendToolResult(blocks, message);
		}
	}

	return hasAcpPromptContent(blocks) ? blocks : [];
}
