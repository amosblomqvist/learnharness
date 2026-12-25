/**
 * Claude Code transcript replay (src/agent/claude-code/transcript.ts).
 *
 * The CLI makes one model call per input user message, so earlier turns are
 * rendered as labelled text inside the single user message it receives.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { AssistantMessage, Message, SystemMessage, Tool, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";

import { toClaudeInput, toStreamJsonLine } from "../src/agent/claude-code/transcript.ts";

const READ_TOOL: Tool = { name: "read", description: "Read a file", parameters: { type: "object", properties: {} } };
const WRITE_TOOL: Tool = { name: "write", description: "Write a file", parameters: { type: "object", properties: {} } };
const SCREENSHOT_TOOL: Tool = { name: "screenshot", description: "Capture the screen", parameters: { type: "object", properties: {} } };

function system(fields: Partial<SystemMessage>): SystemMessage {
	return { role: "system", content: "", timestamp: 0, ...fields };
}

function user(content: UserMessage["content"]): UserMessage {
	return { role: "user", content, timestamp: 0 };
}

function assistant(content: AssistantMessage["content"]): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "claude-code-cli",
		provider: "claude-code",
		model: "opus",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 0,
	};
}

function toolResult(toolName: string, content: ToolResultMessage["content"], isError = false, toolCallId = `${toolName}-1`): ToolResultMessage {
	return { role: "toolResult", toolCallId, toolName, content, isError, timestamp: 0 };
}

test("system prompt joins all system content, then the live sections", () => {
	const messages: Message[] = [
		system({ content: "You are a tutor.", sections: { goals: "Teach TCP.", style: "Be brief." } }),
		user("hi"),
		system({ content: "The learner switched topics.", sections: { goals: "Teach TLS.", style: null } }),
		user("next"),
	];
	assert.equal(toClaudeInput(messages).systemPrompt, "You are a tutor.\n\nThe learner switched topics.\n\nTeach TLS.");
});

test("tools reflect toolsAdded minus toolsRemoved", () => {
	const messages: Message[] = [
		system({ content: "p", toolsAdded: [READ_TOOL, WRITE_TOOL] }),
		user("hi"),
		system({ toolsRemoved: [{ name: "read" }] }),
		user("next"),
	];
	assert.deepEqual(
		toClaudeInput(messages).tools.map((t) => t.name),
		["write"],
	);
});

test("single user message passes through as text", () => {
	const input = toClaudeInput([system({ content: "p" }), user("what is a socket?")]);
	assert.deepEqual(input.userContent, [{ type: "text", text: "what is a socket?" }]);
});

test("history renders the first learner message unlabelled, then closes a labelled block after each later learner message", () => {
	const messages: Message[] = [
		system({ content: "p", toolsAdded: [READ_TOOL] }),
		user([{ type: "text", text: "open notes.md" }]),
		assistant([
			{ type: "text", text: "Reading it." },
			{ type: "toolCall", id: "read-1", name: "read", arguments: { path: "notes.md" } },
		]),
		toolResult("read", [{ type: "text", text: "# Notes" }]),
		assistant([{ type: "text", text: "It has a heading." }]),
		user("summarise it"),
	];
	const history = [
		"[assistant]\nReading it.",
		'[tool call mcp__learnharness__read] {"path":"notes.md"}',
		"[tool result mcp__learnharness__read]\n# Notes",
		"[assistant]\nIt has a heading.",
		"[user]\nsummarise it",
	].join("\n\n");
	assert.deepEqual(toClaudeInput(messages).userContent, [{ type: "text", text: "open notes.md" }, { type: "text", text: history }]);
});

test("error tool results are marked as errors in the replay", () => {
	const messages: Message[] = [
		system({ content: "p", toolsAdded: [READ_TOOL] }),
		user("open missing.md"),
		assistant([{ type: "toolCall", id: "read-1", name: "read", arguments: { path: "missing.md" } }]),
		toolResult("read", [{ type: "text", text: "ENOENT" }], true),
		user("why?"),
	];
	const history = ['[tool call mcp__learnharness__read] {"path":"missing.md"}', "[tool result mcp__learnharness__read error]\nENOENT", "[user]\nwhy?"].join("\n\n");
	assert.deepEqual(toClaudeInput(messages).userContent, [{ type: "text", text: "open missing.md" }, { type: "text", text: history }]);
});

test("images in user and tool-result content become base64 image blocks", () => {
	const messages: Message[] = [
		system({ content: "p", toolsAdded: [SCREENSHOT_TOOL] }),
		user([
			{ type: "text", text: "look" },
			{ type: "image", data: "AAAA", mimeType: "image/png" },
		]),
		assistant([{ type: "toolCall", id: "screenshot-1", name: "screenshot", arguments: {} }]),
		toolResult("screenshot", [{ type: "image", data: "BBBB", mimeType: "image/jpeg" }]),
		user("compare"),
	];
	assert.deepEqual(toClaudeInput(messages).userContent, [
		{ type: "text", text: "look" },
		{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
		{ type: "text", text: "[tool call mcp__learnharness__screenshot] {}\n\n[tool result mcp__learnharness__screenshot]" },
		{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "BBBB" } },
		{ type: "text", text: "[user]\ncompare" },
	]);
});

test("transcript ending on a tool result renders as history with no trailing user turn", () => {
	const messages: Message[] = [
		system({ content: "p", toolsAdded: [READ_TOOL] }),
		user("open notes.md"),
		assistant([{ type: "toolCall", id: "read-1", name: "read", arguments: { path: "notes.md" } }]),
		toolResult("read", [{ type: "text", text: "# Notes" }]),
	];
	const history = ['[tool call mcp__learnharness__read] {"path":"notes.md"}', "[tool result mcp__learnharness__read]\n# Notes"].join("\n\n");
	assert.deepEqual(toClaudeInput(messages).userContent, [{ type: "text", text: "open notes.md" }, { type: "text", text: history }]);
});

test("a same-name call from a different provider and its result retain their original labels", () => {
	const messages: Message[] = [
		system({ toolsAdded: [READ_TOOL] }),
		user("compare notes"),
		{ ...assistant([{ type: "toolCall", id: "other-1", name: "read", arguments: { path: "a" } }]), api: "openai-completions", provider: "openai" },
		toolResult("read", [{ type: "text", text: "A" }], false, "other-1"),
		assistant([{ type: "toolCall", id: "read-1", name: "read", arguments: { path: "b" } }]),
		toolResult("read", [{ type: "text", text: "B" }]),
	];
	const history = [
		'[tool call read] {"path":"a"}',
		"[tool result read]\nA",
		'[tool call mcp__learnharness__read] {"path":"b"}',
		"[tool result mcp__learnharness__read]\nB",
	].join("\n\n");
	const canonical = JSON.stringify(messages);
	assert.deepEqual(toClaudeInput(messages).userContent, [{ type: "text", text: "compare notes" }, { type: "text", text: history }]);
	assert.equal(JSON.stringify(messages), canonical);
});

test("a replay result gets an MCP label only for a preceding call with the same ID and raw name", () => {
	const messages: Message[] = [
		system({ toolsAdded: [READ_TOOL, WRITE_TOOL] }),
		toolResult("read", [{ type: "text", text: "Before the call" }]),
		assistant([
			{ type: "toolCall", id: "read-1", name: "read", arguments: {} },
			{ type: "toolCall", id: "read-2", name: "read", arguments: {} },
		]),
		toolResult("write", [{ type: "text", text: "Wrong name" }], false, "read-2"),
		toolResult("read", [{ type: "text", text: "No call" }], false, "read-3"),
		toolResult("read", [{ type: "text", text: "Match" }]),
	];
	const expected = [
		"[tool result read]\nBefore the call",
		"[tool call mcp__learnharness__read] {}",
		"[tool call mcp__learnharness__read] {}",
		"[tool result write]\nWrong name",
		"[tool result read]\nNo call",
		"[tool result mcp__learnharness__read]\nMatch",
	].join("\n\n");
	assert.deepEqual(toClaudeInput(messages).userContent, [{ type: "text", text: expected }]);
});

test("unknown, already-namespaced and colliding tool labels stay as recorded", () => {
	const prefixed = "mcp__learnharness__read";
	const messages: Message[] = [
		system({ toolsAdded: [READ_TOOL, { ...READ_TOOL, name: prefixed }] }),
		assistant([
			{ type: "toolCall", id: "read-1", name: "read", arguments: {} },
			{ type: "toolCall", id: "unknown-1", name: "unknown_tool", arguments: {} },
			{ type: "toolCall", id: "external-1", name: "mcp__other__weather", arguments: {} },
			{ type: "toolCall", id: `${prefixed}-1`, name: prefixed, arguments: {} },
		]),
		toolResult("read", [{ type: "text", text: "A" }]),
		toolResult(prefixed, [{ type: "text", text: "B" }]),
	];
	const expected = [
		"[tool call read] {}",
		"[tool call unknown_tool] {}",
		"[tool call mcp__other__weather] {}",
		`[tool call ${prefixed}] {}`,
		"[tool result read]\nA",
		`[tool result ${prefixed}]\nB`,
	].join("\n\n");
	assert.deepEqual(toClaudeInput(messages).userContent, [{ type: "text", text: expected }]);
});

test("a reused call ID is ambiguous and leaves both calls and the result unchanged", () => {
	const call = { type: "toolCall" as const, id: "read-1", name: "read", arguments: {} };
	const messages: Message[] = [system({ toolsAdded: [READ_TOOL] }), assistant([call, { ...call }]), toolResult("read", [])];
	const expected = "[tool call read] {}\n\n[tool call read] {}\n\n[tool result read]";
	assert.deepEqual(toClaudeInput(messages).userContent, [{ type: "text", text: expected }]);
});

test("a call and result without a usable ID retain their original labels", () => {
	const id = " ";
	const messages: Message[] = [
		system({ toolsAdded: [READ_TOOL] }),
		assistant([{ type: "toolCall", id, name: "read", arguments: {} }]),
		toolResult("read", [], false, id),
	];
	assert.deepEqual(toClaudeInput(messages).userContent, [{ type: "text", text: "[tool call read] {}\n\n[tool result read]" }]);
});

test("a previously declared tool no longer exposed by the new child keeps its original name", () => {
	const messages: Message[] = [
		system({ toolsAdded: [READ_TOOL] }),
		user("open notes.md"),
		assistant([{ type: "toolCall", id: "read-1", name: "read", arguments: { path: "notes.md" } }]),
		toolResult("read", [{ type: "text", text: "# Notes" }]),
		system({ toolsRemoved: [{ name: "read" }] }),
		user("next"),
	];
	const history = ['[tool call read] {"path":"notes.md"}', "[tool result read]\n# Notes", "[user]\nnext"].join("\n\n");
	const input = toClaudeInput(messages);
	assert.deepEqual(input.tools, []);
	assert.deepEqual(input.userContent, [{ type: "text", text: "open notes.md" }, { type: "text", text: history }]);
});

test("thinking blocks are omitted from replay", () => {
	const messages: Message[] = [
		user("hi"),
		assistant([
			{ type: "thinking", thinking: "secret plan" },
			{ type: "text", text: "Hello." },
		]),
		user("bye"),
	];
	assert.deepEqual(toClaudeInput(messages).userContent, [{ type: "text", text: "hi" }, { type: "text", text: "[assistant]\nHello.\n\n[user]\nbye" }]);
});

test("replay closes a text block after each learner message", () => {
	const messages: Message[] = [
		user("A"),
		assistant([{ type: "text", text: "x" }]),
		user("B"),
		assistant([{ type: "toolCall", id: "t-1", name: "t", arguments: {} }]),
		toolResult("t", [{ type: "text", text: "r" }]),
		user("C"),
	];
	assert.deepEqual(toClaudeInput(messages).userContent, [
		{ type: "text", text: "A" },
		{ type: "text", text: "[assistant]\nx\n\n[user]\nB" },
		{ type: "text", text: "[tool call t] {}\n\n[tool result t]\nr\n\n[user]\nC" },
	]);
});

test("each replay starts with the previous replay's blocks unchanged, so the CLI's cache entry is reusable", () => {
	const turns: Message[][] = [
		[user([{ type: "text", text: "Teach me TCP." }, { type: "image", data: "AAAA", mimeType: "image/png" }])],
		[assistant([{ type: "text", text: "Lesson one." }, { type: "toolCall", id: "q-1", name: "quiz", arguments: { question: "Q1?" } }]), toolResult("quiz", [{ type: "text", text: "answer one" }])],
		[assistant([{ type: "text", text: "Lesson two." }]), user("why does SYN use a sequence number?")],
		[assistant([{ type: "toolCall", id: "r-1", name: "read", arguments: { path: "notes.md" } }]), toolResult("read", [{ type: "text", text: "# Notes" }]), assistant([{ type: "text", text: "Because..." }]), user("next")],
		[assistant([{ type: "text", text: "Lesson three." }]), user("thanks")],
	];
	let history: Message[] = [];
	let previous: ReturnType<typeof toClaudeInput>["userContent"] | undefined;
	for (const turn of turns) {
		history = [...history, ...turn];
		const current = toClaudeInput(history).userContent;
		// A request that ended on a learner message must reappear block for block.
		if (previous && history[history.length - turn.length - 1]?.role === "user") {
			assert.deepEqual(current.slice(0, previous.length), previous);
		}
		previous = current;
	}
});

test('toStreamJsonLine emits {"type":"user","message":{"role":"user","content":[...]}}', () => {
	assert.deepEqual(JSON.parse(toStreamJsonLine([{ type: "text", text: "hi" }])), {
		type: "user",
		message: { role: "user", content: [{ type: "text", text: "hi" }] },
	});
});
