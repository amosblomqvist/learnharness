/**
 * Regression tests for refusal stop_details propagation in the Claude Code
 * line parser (src/agent/claude-code/cli-events.ts) and stream adapter
 * (src/agent/claude-code/stream.ts).
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";

import type { AssistantMessageEvent, AssistantMessageEventStream, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";

import { parseCliLine } from "../src/agent/claude-code/cli-events.ts";
import { CLAUDE_CODE_MODELS } from "../src/agent/claude-code/provider.ts";
import { createClaudeCodeStreamFunction, type RunClaude } from "../src/agent/claude-code/stream.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/claude-code/fake-claude.mjs", import.meta.url));
const HOLD = JSON.stringify({ fake: "hold" });
const CLEANUP_TIMEOUT_MS = 2000;

type RunCall = {
	args: string[];
	cwd: string;
	child: ChildProcessWithoutNullStreams;
};

function streamEvent(event: object): string {
	return JSON.stringify({ type: "stream_event", event });
}

function getFlagValue(args: string[], flag: string): string {
	const value = args[args.indexOf(flag) + 1];
	assert.ok(args.includes(flag) && value !== undefined, `missing ${flag}`);
	return value;
}

function createFakeRun(t: TestContext, scenario: string[]): { runClaude: RunClaude; calls: RunCall[] } {
	const dir = mkdtempSync(join(tmpdir(), "claude-code-refusal-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));

	const scenarioFile = join(dir, "scenario.jsonl");
	writeFileSync(scenarioFile, `${scenario.join("\n")}\n`);

	const calls: RunCall[] = [];
	const runClaude: RunClaude = (args, options) => {
		const child = spawn(process.execPath, [FAKE_CLAUDE, ...args], {
			cwd: options.cwd,
			env: { ...options.env, FAKE_CLAUDE_SCENARIO: scenarioFile },
			stdio: ["pipe", "pipe", "pipe", "ipc"],
		}) as ChildProcessWithoutNullStreams;
		t.after(() => child.kill("SIGKILL"));
		calls.push({ args, cwd: options.cwd, child });
		return child;
	};

	return { runClaude, calls };
}

async function collectEvents(stream: AssistantMessageEventStream): Promise<AssistantMessageEvent[]> {
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) events.push(event);
	return events;
}

async function runScenario(
	t: TestContext,
	scenario: string[],
	options?: SimpleStreamOptions,
): Promise<{ events: AssistantMessageEvent[]; calls: RunCall[] }> {
	const { runClaude, calls } = createFakeRun(t, scenario);
	const model = CLAUDE_CODE_MODELS[0];
	assert.ok(model);

	const context = normalizeContext({
		systemPrompt: "You are a tutor.",
		messages: [{ role: "user", content: "hi", timestamp: 0 }],
	});
	const events = await collectEvents(createClaudeCodeStreamFunction(runClaude)(model, context, { sessionId: "refusal-test-chat", ...options }));
	return { events, calls };
}

function getErrorMessage(events: AssistantMessageEvent[]): string | undefined {
	const last = events.at(-1);
	assert.ok(last);
	assert.equal(last.type, "error");
	return last.type === "error" ? last.error.errorMessage : undefined;
}

async function waitForRemoval(path: string): Promise<void> {
	const deadline = Date.now() + CLEANUP_TIMEOUT_MS;
	while (existsSync(path)) {
		assert.ok(Date.now() < deadline, `${path} was not removed`);
		await sleep(10);
	}
}

async function assertCleanedUp(call: RunCall): Promise<void> {
	if (call.child.exitCode === null && call.child.signalCode === null) {
		await assert.doesNotReject(once(call.child, "exit", { signal: AbortSignal.timeout(CLEANUP_TIMEOUT_MS) }), "claude CLI process was not killed");
	}
	await waitForRemoval(call.cwd);
	await waitForRemoval(dirname(getFlagValue(call.args, "--system-prompt-file")));
}

test("parseCliLine extracts trimmed stopDetails from message_delta delta.stop_details", () => {
	assert.deepEqual(
		parseCliLine(streamEvent({
			type: "message_delta",
			delta: { stop_reason: "refusal", stop_details: { type: "refusal", category: "  cyber  ", explanation: " Cannot assist with exploits. \n" } },
			usage: { output_tokens: 4 },
		})),
		{
			type: "messageDelta",
			stopReason: "refusal",
			stopDetails: { category: "cyber", explanation: "Cannot assist with exploits." },
			usage: { output: 4 },
		},
	);

	assert.deepEqual(
		parseCliLine(streamEvent({
			type: "message_delta",
			delta: { stop_reason: "refusal", stop_details: { category: "   ", explanation: "  Policy block  " } },
			usage: {},
		})),
		{
			type: "messageDelta",
			stopReason: "refusal",
			stopDetails: { explanation: "Policy block" },
			usage: {},
		},
	);

	assert.deepEqual(
		parseCliLine(streamEvent({
			type: "message_delta",
			delta: { stop_reason: "refusal", stop_details: { category: "  ", explanation: null } },
			usage: {},
		})),
		{
			type: "messageDelta",
			stopReason: "refusal",
			usage: {},
		},
	);
});

test("parseCliLine handles assistant refusal lines without line.error while preserving assistantError", () => {
	assert.deepEqual(
		parseCliLine(JSON.stringify({
			type: "assistant",
			message: {
				stop_reason: "refusal",
				stop_details: { type: "refusal", category: " bio ", explanation: " Restricted topic " },
				content: [],
			},
		})),
		{
			type: "assistantRefusal",
			stopDetails: { category: "bio", explanation: "Restricted topic" },
		},
	);

	assert.deepEqual(
		parseCliLine(JSON.stringify({
			type: "assistant",
			error: null,
			message: {
				stop_reason: "refusal",
				stop_details: null,
				content: [],
			},
		})),
		{ type: "assistantRefusal" },
	);

	assert.deepEqual(
		parseCliLine(JSON.stringify({
			type: "assistant",
			error: "rate_limit",
			message: {
				stop_reason: "refusal",
				stop_details: { category: "cyber", explanation: "Ignored when error string is present" },
				content: [{ type: "text", text: "Rate limited" }],
			},
		})),
		{ type: "assistantError", error: "rate_limit", text: "Rate limited" },
	);
});

test("stream formats refusal with both category and explanation from message_delta", async (t) => {
	const { events, calls } = await runScenario(t, [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({
			type: "message_delta",
			delta: { stop_reason: "refusal", stop_details: { category: "cyber", explanation: "Cannot provide exploit payloads." } },
			usage: {},
		}),
		streamEvent({ type: "message_stop" }),
	]);

	assert.equal(getErrorMessage(events), "The model refused to complete the request (cyber): Cannot provide exploit payloads. Switching to another model may help.");
	assert.equal(calls.length, 1);
	await assertCleanedUp(calls[0]!);
});

test("stream formats refusal with only category", async (t) => {
	const { events, calls } = await runScenario(t, [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({
			type: "message_delta",
			delta: { stop_reason: "refusal", stop_details: { category: "cbrn", explanation: "   " } },
			usage: {},
		}),
		streamEvent({ type: "message_stop" }),
	]);

	assert.equal(getErrorMessage(events), "The model refused to complete the request (cbrn)");
	await assertCleanedUp(calls[0]!);
});

test("a refusal suggests another model only for categories where another model can help", async (t) => {
	const hint = " Switching to another model may help.";
	for (const [stopDetails, expected] of [
		[{ category: "bio" }, `The model refused to complete the request (bio).${hint}`],
		[{ category: "bio", explanation: "This looks like restricted biology" }, `The model refused to complete the request (bio): This looks like restricted biology.${hint}`],
		[{ category: "frontier_llm" }, `The model refused to complete the request (frontier_llm).${hint}`],
		[{ category: "cryptanalysis" }, `The model refused to complete the request (cryptanalysis).${hint}`],
		// Needs a different prompt, not a different model.
		[{ category: "reasoning_extraction" }, "The model refused to complete the request (reasoning_extraction)"],
	] as const) {
		const { events, calls } = await runScenario(t, [
			streamEvent({ type: "message_start", message: { usage: {} } }),
			streamEvent({ type: "message_delta", delta: { stop_reason: "refusal", stop_details: stopDetails }, usage: {} }),
			streamEvent({ type: "message_stop" }),
		]);

		assert.equal(getErrorMessage(events), expected);
		await assertCleanedUp(calls[0]!);
	}
});

test("stream formats refusal with only explanation", async (t) => {
	const { events, calls } = await runScenario(t, [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({
			type: "message_delta",
			delta: { stop_reason: "refusal", stop_details: { explanation: "Safety policy applies." } },
			usage: {},
		}),
		streamEvent({ type: "message_stop" }),
	]);

	assert.equal(getErrorMessage(events), "The model refused to complete the request: Safety policy applies.");
	await assertCleanedUp(calls[0]!);
});

test("stream preserves legacy refusal message when stop_details is absent or empty", async (t) => {
	for (const stopDetails of [undefined, null, {}, { category: " ", explanation: "" }]) {
		const { events, calls } = await runScenario(t, [
			streamEvent({ type: "message_start", message: { usage: {} } }),
			streamEvent({
				type: "message_delta",
				delta: { stop_reason: "refusal", ...(stopDetails !== undefined ? { stop_details: stopDetails } : {}) },
				usage: {},
			}),
			streamEvent({ type: "message_stop" }),
		]);

		assert.equal(getErrorMessage(events), "The model refused to complete the request");
		await assertCleanedUp(calls[0]!);
	}
});

test("stream formats refusal from assistant line when line.error is absent", async (t) => {
	const { events, calls } = await runScenario(t, [
		JSON.stringify({
			type: "assistant",
			message: {
				stop_reason: "refusal",
				stop_details: { type: "refusal", category: "cyber", explanation: "Refused before streaming." },
				content: [],
			},
		}),
		JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "" }),
		HOLD,
	]);

	assert.equal(getErrorMessage(events), "The model refused to complete the request (cyber): Refused before streaming. Switching to another model may help.");
	await assertCleanedUp(calls[0]!);
});

test("assistant refusal before the final stream delta retains refusal details and final usage", async (t) => {
	const { events, calls } = await runScenario(t, [
		streamEvent({ type: "message_start", message: { usage: { input_tokens: 7, output_tokens: 1 } } }),
		streamEvent({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
		streamEvent({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Partial answer" } }),
		JSON.stringify({ type: "assistant", message: { stop_reason: "refusal", stop_details: { category: "policy" }, content: [] } }),
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "refusal", stop_details: { explanation: "Request declined." } }, usage: { output_tokens: 9 } }),
		streamEvent({ type: "message_stop" }),
		HOLD,
	]);

	assert.deepEqual(events.map(event => event.type), ["start", "text_start", "text_delta", "text_end", "error"]);
	assert.equal(getErrorMessage(events), "The model refused to complete the request (policy): Request declined.");
	const last = events.at(-1);
	assert.ok(last?.type === "error");
	assert.equal(last.error.stopReason, "error");
	assert.equal(last.error.usage.input, 7);
	assert.equal(last.error.usage.output, 9);
	assert.equal(last.error.usage.totalTokens, 16);
	assert.equal(calls.length, 1);
	await assertCleanedUp(calls[0]!);
});

test("an assistant refusal stays terminal if the stream ends without message_stop", async (t) => {
	for (const terminator of [
		JSON.stringify({ type: "result", is_error: false }),
		JSON.stringify({ type: "result", is_error: true, result: "Unspecified error" }),
		JSON.stringify({ fake: "exit", code: 1 }),
	]) {
		const { events, calls } = await runScenario(t, [
			streamEvent({ type: "message_start", message: { usage: {} } }),
			JSON.stringify({ type: "assistant", message: { stop_reason: "refusal", stop_details: { explanation: "Request declined." } } }),
			terminator,
			HOLD,
		]);
		assert.equal(getErrorMessage(events), "The model refused to complete the request: Request declined.");
		await assertCleanedUp(calls[0]!);
	}
});

test("messageAbandoned resets captured stopDetails from the abandoned attempt", async (t) => {
	const { events, calls } = await runScenario(t, [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({
			type: "message_delta",
			delta: { stop_reason: "refusal", stop_details: { category: "stale_category", explanation: "Stale explanation" } },
			usage: {},
		}),
		JSON.stringify({
			type: "stream_event",
			event: { type: "message_stop" },
			abandoned_blocks: { api_message_id: "msg_abandoned", from_block_index: 0 },
		}),
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "refusal" }, usage: {} }),
		streamEvent({ type: "message_stop" }),
	]);

	assert.equal(getErrorMessage(events), "The model refused to complete the request");
	await assertCleanedUp(calls[0]!);
});
