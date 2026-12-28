import type { ImageContent, Message, TextContent, Tool } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";

import { CLAUDE_CODE_API, CLAUDE_CODE_PROVIDER } from "./constants.ts";
import { toolNameToMcp } from "./tool-bridge.ts";

export type ClaudeContentBlock =
	| { type: "text"; text: string }
	| { type: "image"; source: { type: "base64"; media_type: string; data: string } };

export type ClaudeInput = {
	systemPrompt: string;
	tools: Tool[];
	userContent: ClaudeContentBlock[];
};

type ReplayPart = string | ImageContent;

/**
 * Leads every multi-message replay. The replay writes earlier tool calls as
 * `[tool call NAME] {json}` text, and a model reading its own history in that
 * shape can imitate it: it writes the call as reply text instead of calling
 * the tool, and the learner sees raw JSON where a question card should be.
 * The note marks the records as history. `textToolCallGuard` (teacher-agent)
 * catches any reply that still copies the shape.
 */
export const REPLAY_PREAMBLE =
	"[replay note] This is the conversation so far, replayed as text. " +
	"Lines labelled [tool call NAME] and [tool result NAME] are records of tool calls that already ran. " +
	"They are history, not a format to write: to call a tool now, call it through the tool interface. " +
	"Never write a [tool call ...] line in your reply; the learner would see it as raw text.";

function toImageBlock(image: ImageContent): ClaudeContentBlock {
	return { type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } };
}

function getLabelledParts(label: string, content: string | (TextContent | ImageContent)[]): ReplayPart[] {
	if (typeof content === "string") return [`${label}\n${content}`];

	const text = content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
	const images = content.filter((block) => block.type === "image");

	return [text ? `${label}\n${text}` : label, ...images];
}

type ReplayToolName = { messageIndex: number; raw: string; mcp: string };

function getReplayToolNames(conversation: Message[], tools: Tool[]): Map<string, ReplayToolName> {
	const exposed = new Map(tools.map((tool) => [tool.name, toolNameToMcp(tool.name)]));
	const originalNames = new Set<string>();
	const seenCallIds = new Set<string>();
	const names = new Map<string, ReplayToolName>();

	for (const [messageIndex, message] of conversation.entries()) {
		if (message.role === "toolResult") originalNames.add(message.toolName);
		if (message.role !== "assistant") continue;
		const fromClaude = message.api === CLAUDE_CODE_API && message.provider === CLAUDE_CODE_PROVIDER;
		for (const call of message.content) {
			if (call.type !== "toolCall") continue;
			originalNames.add(call.name);
			if (typeof call.id !== "string" || !call.id.trim()) continue;
			if (seenCallIds.has(call.id)) {
				names.delete(call.id);
				continue;
			}
			seenCallIds.add(call.id);
			if (!fromClaude || call.name.startsWith("mcp__")) continue;
			const mcp = exposed.get(call.name);
			if (mcp) names.set(call.id, { messageIndex, raw: call.name, mcp });
		}
	}

	// Do not make a rewritten label indistinguishable from an existing literal name.
	for (const [id, name] of names) if (originalNames.has(name.mcp)) names.delete(id);
	return names;
}

function getReplayParts(message: Message, messageIndex: number, names: ReadonlyMap<string, ReplayToolName>): ReplayPart[] {
	switch (message.role) {
		case "system":
			return [];

		case "user":
			return getLabelledParts("[user]", message.content);

		case "assistant":
			return message.content.flatMap((block) => {
				if (block.type === "text") return [`[assistant]\n${block.text}`];
				if (block.type === "toolCall") {
					const name = names.get(block.id)?.mcp ?? block.name;
					return [`[tool call ${name}] ${JSON.stringify(block.arguments)}`];
				}
				return [];
			});

		case "toolResult": {
			const call = names.get(message.toolCallId);
			const toolName = call && call.messageIndex < messageIndex && call.raw === message.toolName ? call.mcp : message.toolName;
			const label = message.isError ? `[tool result ${toolName} error]` : `[tool result ${toolName}]`;
			return getLabelledParts(label, message.content);
		}
	}
}

function toContentBlocks(parts: ReplayPart[]): ClaudeContentBlock[] {
	const blocks: ClaudeContentBlock[] = [];
	let pendingText: string[] = [];

	const flushText = () => {
		if (pendingText.length > 0) blocks.push({ type: "text", text: pendingText.join("\n\n") });
		pendingText = [];
	};

	for (const part of parts) {
		if (typeof part === "string") {
			pendingText.push(part);
		} else {
			flushText();
			blocks.push(toImageBlock(part));
		}
	}

	flushText();

	return blocks;
}

function toUnlabelledBlocks(content: string | (TextContent | ImageContent)[]): ClaudeContentBlock[] {
	if (typeof content === "string") return [{ type: "text", text: content }];

	return content.map((block) => (block.type === "text" ? { type: "text", text: block.text } : toImageBlock(block)));
}

function toUserContent(conversation: Message[], tools: Tool[]): ClaudeContentBlock[] {
	const [first] = conversation;
	if (conversation.length === 1 && first?.role === "user") return toUnlabelledBlocks(first.content);

	const names = getReplayToolNames(conversation, tools);
	return toContentBlocks([REPLAY_PREAMBLE, ...conversation.flatMap((message, index) => getReplayParts(message, index, names))]);
}

export function toClaudeInput(messages: Message[]): ClaudeInput {
	const conversation = messages.filter((message) => message.role !== "system");
	const tools = getCurrentTools(messages);

	return {
		systemPrompt: getCurrentSystemPrompt(messages),
		tools,
		userContent: toUserContent(conversation, tools),
	};
}

export function toStreamJsonLine(content: ClaudeContentBlock[]): string {
	return JSON.stringify({ type: "user", message: { role: "user", content } });
}
