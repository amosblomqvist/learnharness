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

function toImageBlock(image: ImageContent): ClaudeContentBlock {
	return { type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } };
}

function getLabelledParts(label: string, content: string | (TextContent | ImageContent)[]): ReplayPart[] {
	if (typeof content === "string") return [`${label}\n${content}`];

	const parts: ReplayPart[] = [];
	let prefix = label;
	let pendingText: string[] = [];
	const flush = () => {
		const text = pendingText.join("\n");
		if (prefix || text) parts.push(text ? (prefix ? `${prefix}\n${text}` : text) : prefix);
		prefix = "";
		pendingText = [];
	};
	for (const block of content) {
		if (block.type === "text") pendingText.push(block.text);
		else {
			flush();
			parts.push(block);
		}
	}
	flush();
	return parts;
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

// Keep a leading user message's original blocks and end a segment at each later projected user.
// This preserves an earlier user-ending replay's blocks on append if its content and tool labels
// still render the same. Tool names depend on the full history, and an open text tail can grow.
//
// `resumeAfter` counts messages the resumed CLI session already holds. The CLI drops calls that
// were still unanswered when it stopped, so those are sent again with their results.
function toUserContent(conversation: Message[], tools: Tool[], resumeAfter: number): ClaudeContentBlock[] {
	const first = conversation[resumeAfter];
	const last = conversation[resumeAfter - 1];
	const unanswered = last?.role === "assistant" ? { ...last, content: last.content.filter((block) => block.type === "toolCall") } : undefined;
	const leadsWithUser = first?.role === "user" && !unanswered?.content.length;
	const blocks: ClaudeContentBlock[] = leadsWithUser ? toUnlabelledBlocks(first.content) : [];
	const names = getReplayToolNames(conversation, tools);
	let pending: ReplayPart[] = unanswered ? getReplayParts(unanswered, resumeAfter - 1, names) : [];

	const flush = () => {
		blocks.push(...toContentBlocks(pending));
		pending = [];
	};

	for (const [index, message] of conversation.entries()) {
		if (index < resumeAfter || (leadsWithUser && index === resumeAfter)) continue;
		pending.push(...getReplayParts(message, index, names));
		if (message.role === "user") flush();
	}

	flush();

	return blocks;
}

export function toClaudeInput(messages: Message[], resumeAfter = 0): ClaudeInput {
	const conversation = messages.filter((message) => message.role !== "system");
	const tools = getCurrentTools(messages);

	return {
		systemPrompt: getCurrentSystemPrompt(messages),
		tools,
		userContent: toUserContent(conversation, tools, resumeAfter),
	};
}

export function toStreamJsonLine(content: ClaudeContentBlock[]): string {
	return JSON.stringify({ type: "user", message: { role: "user", content } });
}
