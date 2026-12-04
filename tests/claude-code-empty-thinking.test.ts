import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import type { AssistantMessageEvent, Tool } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";

import { parseCliLine } from "../src/agent/claude-code/cli-events.ts";
import { CLAUDE_CODE_MODELS } from "../src/agent/claude-code/provider.ts";
import { createClaudeCodeStreamFunction, type RunClaude } from "../src/agent/claude-code/stream.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { projectView, type LiveTurnState } from "../src/core/view.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/claude-code/fake-claude.mjs", import.meta.url));
const READ_TOOL: Tool = { name: "read", description: "Read a file", parameters: { type: "object", properties: {} } };

function streamEvent(event: object): string {
	return JSON.stringify({ type: "stream_event", event });
}

function assistantMessage(id: string, content: Array<{ type: "thinking"; thinking: string } | { type: "text"; text: string }>): LhMessage {
	return {
		id,
		role: "assistant",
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
		timestamp: 2,
		content,
	} as unknown as LhMessage;
}

const USER_MESSAGE = { id: "u0", role: "user", content: "hi", timestamp: 1 } as unknown as LhMessage;

async function collectEvents(stream: AsyncIterable<AssistantMessageEvent>): Promise<AssistantMessageEvent[]> {
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) events.push(event);
	return events;
}

function runFakeScenario(t: TestContext, scenario: string[]): Promise<AssistantMessageEvent[]> {
	const dir = mkdtempSync(join(tmpdir(), "claude-code-empty-thinking-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const scenarioFile = join(dir, "scenario.jsonl");
	writeFileSync(scenarioFile, `${scenario.join("\n")}\n`);

	const runClaude: RunClaude = (args, options) => {
		const child = spawn(process.execPath, [FAKE_CLAUDE, ...args], {
			cwd: options.cwd,
			env: { ...options.env, FAKE_CLAUDE_SCENARIO: scenarioFile },
			stdio: ["pipe", "pipe", "pipe", "ipc"],
		}) as ChildProcessWithoutNullStreams;
		t.after(() => child.kill("SIGKILL"));
		return child;
	};

	const model = CLAUDE_CODE_MODELS[0];
	assert.ok(model);
	const context = normalizeContext({
		systemPrompt: "You are a tutor.",
		messages: [{ role: "user", content: "hi", timestamp: 0 }],
		tools: [READ_TOOL],
	});
	return collectEvents(createClaudeCodeStreamFunction(runClaude)(model, context, { sessionId: "empty-thinking-test" }));
}

test("projectView hides empty and whitespace thinking blocks on settled assistant messages", () => {
	const settled = assistantMessage("a1", [
		{ type: "thinking", thinking: "" },
		{ type: "thinking", thinking: "Considering edge cases" },
		{ type: "thinking", thinking: "   \n\t " },
		{ type: "text", text: "Final answer." },
	]);

	const view = projectView([USER_MESSAGE, settled]);
	assert.equal(view.length, 2);
	const reasoningParts = view[1]!.parts.filter((part) => part.type === "reasoning");
	assert.equal(reasoningParts.length, 1);
	assert.equal(reasoningParts[0]!.text, "Considering edge cases");
	const textParts = view[1]!.parts.filter((part) => part.type === "text");
	assert.equal(textParts.length, 1);
	assert.equal(textParts[0]!.text, "Final answer.");
});

test("projectView omits a settled assistant message containing only empty thinking blocks", () => {
	const onlyEmptyThinking = assistantMessage("a_only_empty", [
		{ type: "thinking", thinking: "" },
		{ type: "thinking", thinking: "   " },
	]);

	const view = projectView([USER_MESSAGE, onlyEmptyThinking]);
	assert.equal(view.length, 1);
	assert.equal(view[0]!.role, "user");
});

test("projectView keeps empty thinking part and empty-arrived fallback while message is streaming", () => {
	const live: LiveTurnState = {
		executions: new Map(),
		inFlight: true,
		streamingIds: new Set(["a_streaming", "a_arrived_empty"]),
	};

	const streamingEmptyThinking = assistantMessage("a_streaming", [{ type: "thinking", thinking: "" }]);
	const viewWithBlock = projectView([USER_MESSAGE, streamingEmptyThinking], live);
	assert.equal(viewWithBlock.length, 2);
	const reasoning = viewWithBlock[1]!.parts.filter((part) => part.type === "reasoning");
	assert.equal(reasoning.length, 1);
	assert.equal(reasoning[0]!.text, "");

	const arrivedEmpty = assistantMessage("a_arrived_empty", []);
	const viewArrivedEmpty = projectView([USER_MESSAGE, arrivedEmpty], live);
	assert.equal(viewArrivedEmpty.length, 2);
	const fallbackReasoning = viewArrivedEmpty[1]!.parts.filter((part) => part.type === "reasoning");
	assert.equal(fallbackReasoning.length, 1);
	assert.equal(fallbackReasoning[0]!.text, "");
});

test("parseCliLine preserves non-empty initial thinking and text on content_block_start", () => {
	assert.deepEqual(
		parseCliLine(
			streamEvent({
				type: "content_block_start",
				index: 0,
				content_block: { type: "thinking", thinking: "Initial thought" },
			}),
		),
		{ type: "blockStart", index: 0, block: { type: "thinking", thinking: "Initial thought" } },
	);

	assert.deepEqual(
		parseCliLine(
			streamEvent({
				type: "content_block_start",
				index: 1,
				content_block: { type: "text", text: "Hello " },
			}),
		),
		{ type: "blockStart", index: 1, block: { type: "text", text: "Hello " } },
	);

	assert.deepEqual(
		parseCliLine(
			streamEvent({
				type: "content_block_start",
				index: 2,
				content_block: { type: "thinking", thinking: "" },
			}),
		),
		{ type: "blockStart", index: 2, block: { type: "thinking" } },
	);
});

test("createClaudeCodeStreamFunction preserves initial content_block thinking/text and emits initial deltas", async (t) => {
	const events = await runFakeScenario(t, [
		streamEvent({ type: "message_start", message: { usage: { input_tokens: 3, output_tokens: 1 } } }),
		streamEvent({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "First thought" } }),
		streamEvent({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: " continues." } }),
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "content_block_start", index: 1, content_block: { type: "text", text: "Hello " } }),
		streamEvent({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "world!" } }),
		streamEvent({ type: "content_block_stop", index: 1 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } }),
		streamEvent({ type: "message_stop" }),
	]);

	assert.deepEqual(
		events.map((event) => event.type),
		[
			"start",
			"thinking_start",
			"thinking_delta",
			"thinking_delta",
			"thinking_end",
			"text_start",
			"text_delta",
			"text_delta",
			"text_end",
			"done",
		],
	);

	const thinkingDeltas = events.filter((event) => event.type === "thinking_delta").map((event) => event.delta);
	assert.deepEqual(thinkingDeltas, ["First thought", " continues."]);

	const textDeltas = events.filter((event) => event.type === "text_delta").map((event) => event.delta);
	assert.deepEqual(textDeltas, ["Hello ", "world!"]);

	const done = events.at(-1);
	assert.ok(done?.type === "done");
	assert.deepEqual(done.message.content, [
		{ type: "thinking", thinking: "First thought continues." },
		{ type: "text", text: "Hello world!" },
	]);
});

test("start-only thinking and text survive without subsequent content deltas", async (t) => {
	const events = await runFakeScenario(t, [
		streamEvent({ type: "message_start", message: { usage: { input_tokens: 3, output_tokens: 1 } } }),
		streamEvent({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "Whole thought" } }),
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "content_block_start", index: 1, content_block: { type: "text", text: "Whole answer" } }),
		streamEvent({ type: "content_block_stop", index: 1 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } }),
		streamEvent({ type: "message_stop" }),
	]);

	assert.deepEqual(
		events.map((event) => event.type),
		["start", "thinking_start", "thinking_delta", "thinking_end", "text_start", "text_delta", "text_end", "done"],
	);
	const done = events.at(-1);
	assert.ok(done?.type === "done");
	assert.deepEqual(done.message.content, [
		{ type: "thinking", thinking: "Whole thought" },
		{ type: "text", text: "Whole answer" },
	]);
});
