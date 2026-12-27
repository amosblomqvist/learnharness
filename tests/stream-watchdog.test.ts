import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { getEventListeners, once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { afterEach, beforeEach, type TestContext } from "node:test";

import { Agent, type AgentEvent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import {
	createFauxCore,
	createProvider,
	normalizeContext,
	type Api,
	type AssistantMessage,
	type AssistantMessageEvent,
	type JsonObject,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type StreamFunction,
	type Tool,
	type ToolResultMessage,
} from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";

import {
	configureProviderSource,
	piEngineForSpec,
	piModels,
} from "../src/agent/models.ts";
import {
	DEFAULT_FIRST_EVENT_TIMEOUT_MS,
	DEFAULT_IDLE_EVENT_TIMEOUT_MS,
	defaultFirstEventTimeoutMs,
	HIGH_THINKING_FIRST_EVENT_TIMEOUT_MS,
	markStreamWatchdogWrapped,
	reportStreamActivity,
	streamWatchdog,
	type WatchdogTimer,
} from "../src/agent/stream-watchdog.ts";
import { createPluginInference } from "../src/server/plugin-inference.ts";
import {
	configureWorkerRequestAdmission,
	createWorkerRequestScope,
} from "../src/agent/worker-request-admission.ts";
import { SubscriptionRequestCycle, usageWasAdmitted } from "../src/agent/subscription-request-cycle.ts";
import { createTeacherAgent } from "../src/agent/teacher-agent.ts";
import { runPiTurn } from "../src/server/pi/ui-stream.ts";
import { CLAUDE_CODE_API } from "../src/agent/claude-code/constants.ts";
import { CLAUDE_CODE_MODELS } from "../src/agent/claude-code/provider.ts";
import { createClaudeCodeStreamFunction, type ClaudeStreamOptions, type RunClaude } from "../src/agent/claude-code/stream.ts";
import { guardSavedWorkStream } from "../src/agent/saved-work-consumption.ts";
import { retryDrops } from "../src/core/input-events.ts";
import { newMessageId, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";

const POOL_KEY = Symbol.for("lh.worker-request-admission.pool.v1");
const poolGlobals = globalThis as typeof globalThis & { [POOL_KEY]?: { active: number; limit: number; queue: unknown[] } };
let previousPool: typeof poolGlobals[typeof POOL_KEY];

beforeEach(() => {
	previousPool = poolGlobals[POOL_KEY];
	delete poolGlobals[POOL_KEY];
});

afterEach(() => {
	const state = poolGlobals[POOL_KEY];
	poolGlobals[POOL_KEY] = previousPool;
	assert.equal(state?.active ?? 0, 0, "no worker admission permits leaked");
	assert.equal(state?.queue.length ?? 0, 0, "no worker admission queue entries leaked");
});

const MODEL = { api: "fixture", provider: "fixture", id: "synthetic" } as unknown as Model<Api>;
const CONTEXT = normalizeContext({ messages: [] });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

interface FakeTimerEntry extends WatchdogTimer {
	id: number;
	dueAt: number;
	callback: () => void;
	cleared: boolean;
	unreffed: boolean;
}

class FakeClock {
	now = 0;
	scheduleCount = 0;
	private nextId = 1;
	private readonly timers = new Map<number, FakeTimerEntry>();
	private readonly scheduleWaiters: Array<() => void> = [];

	readonly setTimeoutFn = (callback: () => void, ms: number): WatchdogTimer => {
		const id = this.nextId++;
		this.scheduleCount++;
		const entry: FakeTimerEntry = {
			id,
			dueAt: this.now + ms,
			callback,
			cleared: false,
			unreffed: false,
			unref() { entry.unreffed = true; },
		};
		this.timers.set(id, entry);
		for (const notify of this.scheduleWaiters.splice(0)) notify();
		return entry;
	};

	waitForScheduleCount(target: number): Promise<void> {
		if (this.scheduleCount >= target) return Promise.resolve();
		return new Promise<void>((resolve) => {
			const check = () => {
				if (this.scheduleCount >= target) resolve();
				else this.scheduleWaiters.push(check);
			};
			this.scheduleWaiters.push(check);
		});
	}

	readonly clearTimeoutFn = (handle: WatchdogTimer): void => {
		const entry = handle as FakeTimerEntry;
		entry.cleared = true;
		this.timers.delete(entry.id);
	};

	get activeCount(): number {
		return this.timers.size;
	}

	get allTimers(): FakeTimerEntry[] {
		return [...this.timers.values()];
	}

	advance(ms: number): void {
		const target = this.now + ms;
		while (true) {
			let earliest: FakeTimerEntry | undefined;
			for (const entry of this.timers.values()) {
				if (entry.dueAt <= target && (!earliest || entry.dueAt < earliest.dueAt)) {
					earliest = entry;
				}
			}
			if (!earliest) break;
			this.now = earliest.dueAt;
			this.timers.delete(earliest.id);
			if (!earliest.cleared) earliest.callback();
		}
		this.now = target;
	}
}

function makeMessage(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
	return {
		role: "assistant",
		api: MODEL.api,
		provider: MODEL.provider,
		model: MODEL.id,
		timestamp: 1,
		content: [],
		stopReason: "stop",
		usage: {
			input: 10,
			output: 5,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 15,
			cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03 },
		},
		...overrides,
	};
}

async function collect(stream: AsyncIterable<AssistantMessageEvent>): Promise<AssistantMessageEvent[]> {
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) events.push(event);
	return events;
}

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/claude-code/fake-claude.mjs", import.meta.url));
const HOLD = JSON.stringify({ fake: "hold" });
const REPLY = JSON.stringify({ fake: "reply" });
const CHECKPOINT = JSON.stringify({ fake: "checkpoint" });
const WAIT_FOR_MESSAGE = JSON.stringify({ fake: "wait-for-message" });
const READ_TOOL: Tool = { name: "read", description: "Read a file", parameters: { type: "object", properties: {} } };
const HI: Message = { role: "user", content: "hi", timestamp: 0 };
const SESSION_ID = "watchdog-claude-test";

function streamEvent(event: object): string {
	return JSON.stringify({ type: "stream_event", event });
}

function callTool(call: { id: string; name: string; arguments: JsonObject }): string {
	return JSON.stringify({ fake: "call", ...call });
}

function toToolResult(call: { id: string; name: string }, text: string): ToolResultMessage {
	return { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text }], isError: false, timestamp: 1 };
}

function claudeModel(): Model<Api> {
	const first = CLAUDE_CODE_MODELS[0];
	assert.ok(first);
	return first;
}

function createFakeClaudeRun(t: TestContext, scenario: string[]): { runClaude: RunClaude; children: ChildProcessWithoutNullStreams[] } {
	const dir = mkdtempSync(join(tmpdir(), "watchdog-claude-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const scenarioFile = join(dir, "scenario.jsonl");
	writeFileSync(scenarioFile, `${scenario.join("\n")}\n`);

	const children: ChildProcessWithoutNullStreams[] = [];
	const runClaude: RunClaude = (args, options) => {
		const child = spawn(process.execPath, [FAKE_CLAUDE, ...args], {
			cwd: options.cwd,
			env: { ...options.env, FAKE_CLAUDE_SCENARIO: scenarioFile },
			stdio: ["pipe", "pipe", "pipe", "ipc"],
		}) as ChildProcessWithoutNullStreams;
		t.after(() => child.kill("SIGKILL"));
		children.push(child);
		return child;
	};
	return { runClaude, children };
}

async function waitForExit(child: ChildProcessWithoutNullStreams): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return;
	await once(child, "exit");
}

// ---------------------------------------------------------------------------
// Two-phase timing, `start` handling, progress vs content, validation & idempotency
// ---------------------------------------------------------------------------

test("start event does not narrow first-event timeout to idle timeout; content transitions to idle phase", async () => {
	assert.equal(DEFAULT_FIRST_EVENT_TIMEOUT_MS, 120_000);
	assert.equal(DEFAULT_IDLE_EVENT_TIMEOUT_MS, 60_000);

	const clock = new FakeClock();
	let source!: AssistantMessageEventStream;
	let innerSignal!: AbortSignal;

	const wrapped = streamWatchdog((_model, _context, options) => {
		source = new AssistantMessageEventStream();
		innerSignal = options!.signal!;
		return source;
	}, {
		firstEventTimeoutMs: 120_000,
		idleEventTimeoutMs: 60_000,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const stream = wrapped(MODEL, CONTEXT);
	const eventsPromise = collect(stream);
	await tick();

	assert.equal(clock.activeCount, 1);
	assert.equal(clock.allTimers[0]?.unreffed, true, "watchdog timer should be unreffed");

	// Emit `start` at t=0 — MUST NOT narrow 120s phase to 60s
	const partial = makeMessage({ stopReason: "pending", content: [] });
	source.push({ type: "start", partial });
	await tick();

	// Advance past idleEventTimeoutMs (60s) to 95s — MUST NOT stall
	clock.advance(95_000);
	await tick();
	assert.equal(innerSignal.aborted, false, "must survive past idle timeout when only `start` was emitted");

	// Report `progress` at 95s — resets first-event timer WITHOUT narrowing to 60s
	reportStreamActivity(innerSignal, "progress");
	clock.advance(95_000);
	await tick();
	assert.equal(innerSignal.aborted, false, "progress activity keeps first-event 120s budget");

	// Emit first thinking_delta — transitions to 60s idle phase
	partial.content.push({ type: "thinking", thinking: "deep thought" });
	source.push({ type: "thinking_start", contentIndex: 0, partial });
	source.push({ type: "thinking_delta", contentIndex: 0, delta: "deep thought", partial });
	await tick();

	// Advance 50s (< 60s) then emit text_delta — resets 60s idle timer
	clock.advance(50_000);
	await tick();
	assert.equal(innerSignal.aborted, false);
	partial.content.push({ type: "text", text: "hello" });
	source.push({ type: "text_delta", contentIndex: 1, delta: "hello", partial });
	await tick();

	// Advance 50s again (< 60s since last delta) — still alive
	clock.advance(50_000);
	await tick();
	assert.equal(innerSignal.aborted, false);

	// Now go silent past 60s (another 15s -> 65s total since last delta) -> MUST stall!
	clock.advance(15_000);
	await tick();

	assert.equal(innerSignal.aborted, true, "inner signal aborted on idle stall");
	assert.equal(clock.activeCount, 0, "timer cleared after stall");

	const [events, result] = await Promise.all([eventsPromise, stream.result()]);
	assert.equal(result.stopReason, "error");
	assert.match(result.errorMessage ?? "", /Stream stalled: timed out after 60s with no stream activity/);
	const terminal = events.at(-1);
	assert.equal(terminal?.type, "error");
	if (terminal?.type === "error") {
		assert.equal(terminal.reason, "error");
		assert.equal(terminal.error.errorMessage, result.errorMessage);
	}
});

test("streamWatchdog is idempotent for default options, allows explicit re-wrap, and validates timeouts", () => {
	const base: StreamFunction = () => new AssistantMessageEventStream();
	const onceWrapped = streamWatchdog(base);
	assert.equal(streamWatchdog(onceWrapped), onceWrapped, "default options wrap is idempotent");
	const customWrapped = streamWatchdog(onceWrapped, { firstEventTimeoutMs: 5000, idleEventTimeoutMs: 2000 });
	assert.notEqual(customWrapped, onceWrapped, "explicit options allow custom re-wrapping");

	for (const bad of [0, -100, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
		assert.throws(() => streamWatchdog(base, { firstEventTimeoutMs: bad }), RangeError);
		assert.throws(() => streamWatchdog(base, { idleEventTimeoutMs: bad }), RangeError);
	}
});

// ---------------------------------------------------------------------------
// Dead streams, unclosed toolCall filtering, uncooperative iterator, empty end()
// ---------------------------------------------------------------------------

test("silent stream stalls after firstEventTimeoutMs and aborts inner signal", async () => {
	const clock = new FakeClock();
	let innerSignal!: AbortSignal;

	const wrapped = streamWatchdog((_model, _context, options) => {
		innerSignal = options!.signal!;
		return new AssistantMessageEventStream();
	}, {
		firstEventTimeoutMs: 120_000,
		idleEventTimeoutMs: 60_000,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const stream = wrapped(MODEL, CONTEXT);
	const eventsPromise = collect(stream);
	await tick();

	clock.advance(120_000);
	const [events, result] = await Promise.all([eventsPromise, stream.result()]);

	assert.equal(innerSignal.aborted, true);
	assert.equal(clock.activeCount, 0);
	assert.equal(result.stopReason, "error");
	assert.match(result.errorMessage ?? "", /Stream stalled: timed out waiting for initial response after 120s/);
	const terminal = events.at(-1);
	assert.equal(terminal?.type, "error");
	if (terminal?.type === "error") assert.equal(terminal.reason, "error");
});

test("mid-toolCall stall with uncooperative iterator filters unclosed toolCall, preserves usage & completed blocks, with no unhandled rejections", async () => {
	const clock = new FakeClock();
	const unhandled: unknown[] = [];
	const onUnhandled = (reason: unknown) => unhandled.push(reason);
	process.on("unhandledRejection", onUnhandled);

	try {
		let innerSignal!: AbortSignal;
		let rejectStuckNext!: (err: Error) => void;
		const usage = {
			input: 42,
			output: 17,
			cacheRead: 3,
			cacheWrite: 1,
			totalTokens: 63,
			cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 },
		};
		const partial = makeMessage({
			stopReason: "pending",
			usage,
			content: [
				{ type: "text", text: "Checking..." },
				{ type: "toolCall", id: "call_done", name: "read", arguments: { path: "a.ts" } },
				{ type: "toolCall", id: "call_partial", name: "write", arguments: { path: "b.ts" } },
			],
		});

		const scriptedEvents: AssistantMessageEvent[] = [
			{ type: "start", partial },
			{ type: "text_end", contentIndex: 0, content: "Checking...", partial },
			{ type: "toolcall_start", contentIndex: 1, partial },
			{ type: "toolcall_end", contentIndex: 1, toolCall: partial.content[1] as Extract<AssistantMessage["content"][number], { type: "toolCall" }>, partial },
			{ type: "toolcall_start", contentIndex: 2, partial },
			{ type: "toolcall_delta", contentIndex: 2, delta: '{"path":"b', partial },
		];

		// Uncooperative stream: iterator.next() hangs forever even after abort/end, then rejects late
		const wrapped = streamWatchdog((_model, _context, options) => {
			innerSignal = options!.signal!;
			const fake = new AssistantMessageEventStream();
			let idx = 0;
			fake[Symbol.asyncIterator] = () => ({
				next() {
					if (idx < scriptedEvents.length) {
						return Promise.resolve({ value: scriptedEvents[idx++]!, done: false });
					}
					return new Promise<IteratorResult<AssistantMessageEvent>>((_resolve, reject) => {
						rejectStuckNext = reject;
					});
				},
				return() {
					return Promise.resolve({ value: undefined, done: true });
				},
			}) as unknown as AsyncGenerator<AssistantMessageEvent>;
			return fake;
		}, {
			firstEventTimeoutMs: 120_000,
			idleEventTimeoutMs: 60_000,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});

		const stream = wrapped(MODEL, CONTEXT);
		const eventsPromise = collect(stream);
		await tick();
		await tick();

		clock.advance(60_000);
		const [events, result] = await Promise.all([eventsPromise, stream.result()]);

		// Trigger late rejection on stuck next() after stall settled — must NOT cause unhandledRejection
		rejectStuckNext(new Error("late socket reset"));
		await tick();
		await tick();

		assert.equal(unhandled.length, 0, "no unhandled promise rejections from uncooperative iterator");
		assert.equal(innerSignal.aborted, true);
		assert.equal(result.stopReason, "error");
		assert.deepEqual(result.usage, usage, "preserves prior partial usage");
		assert.equal(result.content.length, 2, "unclosed toolCall at index 2 omitted while completed blocks preserved");
		assert.equal(result.content[0]?.type, "text");
		assert.equal(result.content[1]?.type, "toolCall");
		if (result.content[1]?.type === "toolCall") {
			assert.equal(result.content[1].id, "call_done");
		}
		const terminal = events.at(-1);
		assert.equal(terminal?.type, "error");
	} finally {
		process.off("unhandledRejection", onUnhandled);
	}
});

test("empty source.end() without terminal event produces synthetic error instead of hanging", async () => {
	const clock = new FakeClock();
	let source!: AssistantMessageEventStream;

	const wrapped = streamWatchdog(() => {
		source = new AssistantMessageEventStream();
		return source;
	}, {
		firstEventTimeoutMs: 120_000,
		idleEventTimeoutMs: 60_000,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const stream = wrapped(MODEL, CONTEXT);
	const eventsPromise = collect(stream);
	await tick();

	source.end(); // No terminal done/error event and no result passed!
	const [events, result] = await Promise.all([eventsPromise, stream.result()]);

	assert.equal(clock.activeCount, 0);
	assert.equal(result.stopReason, "error");
	const terminal = events.at(-1);
	assert.equal(terminal?.type, "error");
});

// ---------------------------------------------------------------------------
// Pre-aborted fast path, sync throw, sync caller abort during innerFn,
// caller abort vs stall, zero auto-retries & retryDrops compatibility
// ---------------------------------------------------------------------------

test("pre-aborted signal never invokes innerFn, starts 0 timers, and marks usage unadmitted", async () => {
	const clock = new FakeClock();
	let invoked = 0;
	const wrapped = streamWatchdog(() => {
		invoked++;
		return new AssistantMessageEventStream();
	}, {
		firstEventTimeoutMs: 120_000,
		idleEventTimeoutMs: 60_000,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const caller = new AbortController();
	caller.abort();

	const stream = wrapped(MODEL, CONTEXT, { signal: caller.signal });
	assert.equal(invoked, 0);
	assert.equal(clock.activeCount, 0);

	const [events, result] = await Promise.all([collect(stream), stream.result()]);
	assert.equal(result.stopReason, "aborted");
	assert.equal(usageWasAdmitted(result.usage), false);
	const terminal = events.at(-1);
	assert.equal(terminal?.type, "error");
	if (terminal?.type === "error") assert.equal(terminal.reason, "aborted");
});

test("synchronous innerFn throw cleans up timers and resolves both for-await and result() with error", async () => {
	const clock = new FakeClock();
	const wrapped = streamWatchdog(() => {
		throw new Error("missing credentials");
	}, {
		firstEventTimeoutMs: 120_000,
		idleEventTimeoutMs: 60_000,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const stream = wrapped(MODEL, CONTEXT);
	assert.equal(clock.activeCount, 0, "timer cleaned up immediately on sync throw");

	const [events, result] = await Promise.all([collect(stream), stream.result()]);
	assert.equal(result.stopReason, "error");
	assert.match(result.errorMessage ?? "", /missing credentials/);
	const terminal = events.at(-1);
	assert.equal(terminal?.type, "error");
});

test("synchronous caller abort during innerFn cleans up timers, stops source, and returns aborted", async () => {
	const clock = new FakeClock();
	const caller = new AbortController();
	let innerSignal!: AbortSignal;
	let ended = false;

	const wrapped = streamWatchdog((_model, _context, options) => {
		innerSignal = options!.signal!;
		const source = new AssistantMessageEventStream();
		const origEnd = source.end.bind(source);
		source.end = (msg) => { ended = true; origEnd(msg); };
		caller.abort();
		return source;
	}, {
		firstEventTimeoutMs: 120_000,
		idleEventTimeoutMs: 60_000,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const stream = wrapped(MODEL, CONTEXT, { signal: caller.signal });
	const [events, result] = await Promise.all([collect(stream), stream.result()]);

	assert.equal(clock.activeCount, 0);
	assert.equal(innerSignal.aborted, true);
	assert.equal(ended, true);
	assert.equal(result.stopReason, "aborted");
	assert.equal(events.at(-1)?.type, "error");
});

test("caller abort before timeout preserves native abort usage; stall stays error even if inner pushes aborted", async () => {
	// Part A: caller abort with native usage first-refusal
	{
		const clock = new FakeClock();
		const caller = new AbortController();
		const nativeAbortUsage = {
			input: 99,
			output: 12,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 111,
			cost: { input: 0.5, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.7 },
		};
		const wrapped = streamWatchdog((_model, _context, options) => {
			const source = new AssistantMessageEventStream();
			options?.signal?.addEventListener("abort", () => {
				const nativeAbort = makeMessage({ stopReason: "aborted", errorMessage: "Cancelled by provider", usage: nativeAbortUsage });
				source.push({ type: "error", reason: "aborted", error: nativeAbort });
				source.end();
			}, { once: true });
			return source;
		}, {
			firstEventTimeoutMs: 120_000,
			idleEventTimeoutMs: 60_000,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});

		const stream = wrapped(MODEL, CONTEXT, { signal: caller.signal });
		const eventsPromise = collect(stream);
		await tick();

		caller.abort();
		const [events, result] = await Promise.all([eventsPromise, stream.result()]);
		assert.equal(clock.activeCount, 0);
		assert.equal(result.stopReason, "aborted");
		assert.deepEqual(result.usage, nativeAbortUsage, "native abort usage preserved");
		const terminal = events.at(-1);
		assert.equal(terminal?.type, "error");
		if (terminal?.type === "error") assert.equal(terminal.reason, "aborted");
	}

	// Part B: stall wins with stopReason: "error" even if inner abort handler pushes "aborted"
	{
		const clock = new FakeClock();
		const wrapped = streamWatchdog((_model, _context, options) => {
			const source = new AssistantMessageEventStream();
			options?.signal?.addEventListener("abort", () => {
				const innerAbort = makeMessage({ stopReason: "aborted", errorMessage: "Inner saw abort" });
				source.push({ type: "error", reason: "aborted", error: innerAbort });
				source.end();
			}, { once: true });
			return source;
		}, {
			firstEventTimeoutMs: 120_000,
			idleEventTimeoutMs: 60_000,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});

		const stream = wrapped(MODEL, CONTEXT);
		const eventsPromise = collect(stream);
		await tick();

		clock.advance(120_000);
		const [events, result] = await Promise.all([eventsPromise, stream.result()]);
		assert.equal(result.stopReason, "error", "inner aborted event MUST NOT overwrite stall error");
		assert.match(result.errorMessage ?? "", /Stream stalled: timed out/);
		const terminal = events.at(-1);
		assert.equal(terminal?.type, "error");
		if (terminal?.type === "error") assert.equal(terminal.reason, "error");
	}
});

test("Agent loop stops on stall with 0 auto-retries and retryDrops accepts the failed message", async () => {
	const clock = new FakeClock();
	let calls = 0;

	const wrapped = streamWatchdog(() => {
		calls++;
		return new AssistantMessageEventStream();
	}, {
		firstEventTimeoutMs: 1000,
		idleEventTimeoutMs: 500,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const agent = new Agent({
		initialState: { systemPrompt: "test", model: MODEL, tools: [] },
		streamFn: wrapped,
	});

	const promptPromise = agent.prompt("hello");
	await tick();
	clock.advance(1000);
	await promptPromise;

	assert.equal(calls, 1, "Agent loop must not auto-retry on stall");
	const assistant = agent.state.messages.find((m): m is AssistantMessage => m.role === "assistant");
	assert.ok(assistant);
	assert.equal(assistant.stopReason, "error");
	assert.match(assistant.errorMessage ?? "", /Stream stalled: timed out/);

	// Verify manual Retry flow (retryDrops) accepts the stalled assistant message
	const failedId = newMessageId();
	const transcript: LhMessage[] = [
		newUserMessage("hello"),
		{ ...assistant, id: failedId },
	];
	const dropped = retryDrops(transcript);
	assert.equal(dropped.has(failedId), true);
});

// ---------------------------------------------------------------------------
// Timer cleanup, paused-iterator .result(), result-only delta reset,
// early return()/end(), WorkerRequestStream queue & multi-turn handoff
// ---------------------------------------------------------------------------

test("normal completion clears timers without aborting inner signal; post-done end()/return() are no-ops", async () => {
	const clock = new FakeClock();
	let source!: AssistantMessageEventStream;
	let innerSignal!: AbortSignal;

	const wrapped = streamWatchdog((_model, _context, options) => {
		source = new AssistantMessageEventStream();
		innerSignal = options!.signal!;
		return source;
	}, {
		firstEventTimeoutMs: 120_000,
		idleEventTimeoutMs: 60_000,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const stream = wrapped(MODEL, CONTEXT);
	const eventsPromise = collect(stream);
	await tick();

	const finalMsg = makeMessage({ content: [{ type: "text", text: "ok" }] });
	source.push({ type: "done", reason: "stop", message: finalMsg });
	source.end();

	const [, result] = await Promise.all([eventsPromise, stream.result()]);
	assert.equal(result, finalMsg);
	assert.equal(clock.activeCount, 0);
	assert.equal(innerSignal.aborted, false, "normal completion must NOT abort inner signal");

	// Calling end() after normal completion must NOT abort inner signal either
	stream.end();
	assert.equal(innerSignal.aborted, false);
});

test("caller abort racing with normal source completion still yields terminal done event", async () => {
	const clock = new FakeClock();
	const caller = new AbortController();
	let source!: AssistantMessageEventStream;

	const wrapped = streamWatchdog(() => {
		source = new AssistantMessageEventStream();
		return source;
	}, {
		firstEventTimeoutMs: 120_000,
		idleEventTimeoutMs: 60_000,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const stream = wrapped(MODEL, CONTEXT, { signal: caller.signal });
	const iterator = stream[Symbol.asyncIterator]();

	source.push({ type: "start", partial: makeMessage({ stopReason: "pending" }) });
	const first = await iterator.next();
	assert.equal(first.done, false);
	assert.equal(first.value.type, "start");

	// Resolve source.result() and abort callerSignal in the same synchronous turn
	// so finishNormal() sets this.final before handleCallerAbort()'s microtask wakes events().
	const doneMsg = makeMessage({ stopReason: "stop", content: [{ type: "text", text: "finished" }] });
	source.push({ type: "done", reason: "stop", message: doneMsg });
	caller.abort();
	await tick();

	const remaining: AssistantMessageEvent[] = [];
	while (true) {
		const step = await iterator.next();
		if (step.done) break;
		remaining.push(step.value);
	}
	const result = await stream.result();

	assert.equal(result, doneMsg);
	assert.equal(clock.activeCount, 0);
	assert.equal(remaining.length, 1);
	assert.deepEqual(remaining[0], { type: "done", reason: "stop", message: doneMsg });
});

test("stream.end(doneMessage) yields a single terminal done event for stop, length, and toolUse", async () => {
	for (const reason of ["stop", "length", "toolUse"] as const) {
		const clock = new FakeClock();
		const wrapped = streamWatchdog(() => new AssistantMessageEventStream(), {
			firstEventTimeoutMs: 120_000,
			idleEventTimeoutMs: 60_000,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});

		const stream = wrapped(MODEL, CONTEXT);
		const eventsPromise = collect(stream);
		await tick();

		const doneMsg = makeMessage({ stopReason: reason, content: [{ type: "text", text: reason }] });
		stream.end(doneMsg);

		const [events, result] = await Promise.all([eventsPromise, stream.result()]);
		assert.equal(result, doneMsg);
		assert.equal(clock.activeCount, 0);
		assert.equal(events.length, 1, `expected one terminal done event for stopReason=${reason}`);
		assert.deepEqual(events[0], { type: "done", reason, message: doneMsg });
	}
});

test("result-only consumer (no explicit for-await) resets timer on active deltas and completes", async () => {
	const clock = new FakeClock();
	let source!: AssistantMessageEventStream;

	const wrapped = streamWatchdog(() => {
		source = new AssistantMessageEventStream();
		return source;
	}, {
		firstEventTimeoutMs: 120_000,
		idleEventTimeoutMs: 60_000,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const stream = wrapped(MODEL, CONTEXT);
	const resultPromise = stream.result();
	await tick();

	const partial = makeMessage({ stopReason: "pending", content: [{ type: "text", text: "" }] });
	source.push({ type: "start", partial });
	await tick();

	// 4 deltas spaced 40s apart = 160s total (> 60s idle timeout)
	for (let i = 0; i < 4; i++) {
		clock.advance(40_000);
		source.push({ type: "text_delta", contentIndex: 0, delta: `chunk-${i}`, partial });
		await tick();
	}

	const finalMsg = makeMessage({ content: [{ type: "text", text: "done" }] });
	source.push({ type: "done", reason: "stop", message: finalMsg });
	source.end();

	const result = await resultPromise;
	assert.equal(result.stopReason, "stop");
	assert.equal(clock.activeCount, 0);
});

test("early iterator.return() and early stream.end() clear timers and abort inner signal immediately", async () => {
	// Early unstarted iterator.return()
	{
		const clock = new FakeClock();
		let innerSignal!: AbortSignal;
		const wrapped = streamWatchdog((_m, _c, options) => {
			innerSignal = options!.signal!;
			return new AssistantMessageEventStream();
		}, {
			firstEventTimeoutMs: 120_000,
			idleEventTimeoutMs: 60_000,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});
		const stream = wrapped(MODEL, CONTEXT);
		const iterator = stream[Symbol.asyncIterator]();
		assert.equal(clock.activeCount, 1);
		await iterator.return?.();
		assert.equal(clock.activeCount, 0, "early unstarted return() clears timer");
		assert.equal(innerSignal.aborted, true, "early unstarted return() aborts inner");
	}

	// Early mid-stream break from for-await
	{
		const clock = new FakeClock();
		let source!: AssistantMessageEventStream;
		let innerSignal!: AbortSignal;
		const wrapped = streamWatchdog((_m, _c, options) => {
			source = new AssistantMessageEventStream();
			innerSignal = options!.signal!;
			return source;
		}, {
			firstEventTimeoutMs: 120_000,
			idleEventTimeoutMs: 60_000,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});
		const stream = wrapped(MODEL, CONTEXT);
		const partial = makeMessage({ stopReason: "pending" });
		source.push({ type: "start", partial });
		for await (const event of stream) {
			assert.equal(event.type, "start");
			break;
		}
		assert.equal(clock.activeCount, 0, "mid-stream break clears timer");
		assert.equal(innerSignal.aborted, true, "mid-stream break aborts inner");
	}

	// Early stream.end()
	{
		const clock = new FakeClock();
		let innerSignal!: AbortSignal;
		const wrapped = streamWatchdog((_m, _c, options) => {
			innerSignal = options!.signal!;
			return new AssistantMessageEventStream();
		}, {
			firstEventTimeoutMs: 120_000,
			idleEventTimeoutMs: 60_000,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});
		const stream = wrapped(MODEL, CONTEXT);
		assert.equal(clock.activeCount, 1);
		stream.end();
		assert.equal(clock.activeCount, 0, "early end() clears timer");
		assert.equal(innerSignal.aborted, true, "early end() aborts inner");
		assert.equal((await stream.result()).stopReason, "aborted");
	}
});

test("queued WorkerRequestStream requests do not start watchdog timer until admitted", async () => {
	configureWorkerRequestAdmission(() => 1);
	const clock = new FakeClock();
	const sources: AssistantMessageEventStream[] = [];

	const watched = streamWatchdog(() => {
		const source = new AssistantMessageEventStream();
		sources.push(source);
		return source;
	}, {
		firstEventTimeoutMs: 1000,
		idleEventTimeoutMs: 500,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const scope = createWorkerRequestScope(watched);
	try {
		const first = scope.streamFn(MODEL, CONTEXT);
		const second = scope.streamFn(MODEL, CONTEXT);
		const firstResult = first.result();
		const secondResult = second.result();
		await tick();

		assert.equal(sources.length, 1, "only first request admitted");
		assert.equal(clock.activeCount, 1, "only admitted request has a watchdog timer");

		// Keep first alive with activity for 2500ms (> 1000ms firstEventTimeoutMs!)
		const partial = makeMessage({ stopReason: "pending", content: [{ type: "text", text: "" }] });
		for (let i = 0; i < 6; i++) {
			clock.advance(400);
			sources[0]!.push({ type: "text_delta", contentIndex: 0, delta: "x", partial });
			await tick();
		}

		// Finish first -> second now admitted with fresh full 1000ms budget
		sources[0]!.push({ type: "done", reason: "stop", message: makeMessage() });
		sources[0]!.end();
		assert.equal((await firstResult).stopReason, "stop");
		await tick();

		assert.equal(sources.length, 2, "second request admitted after first finishes");
		clock.advance(900); // < 1000ms fresh firstEventTimeoutMs
		sources[1]!.push({ type: "done", reason: "stop", message: makeMessage() });
		sources[1]!.end();
		assert.equal((await secondResult).stopReason, "stop");
		assert.equal(clock.activeCount, 0);
	} finally {
		scope.close();
	}
});

test("paused-iterator .result() resolves toolUse and iterator.return() retires parked Claude child; multi-turn handoff survives tool wait > firstEventTimeoutMs", { timeout: 10_000 }, async (t) => {
	const heldRead = { id: "toolu_wd_read", name: "read", arguments: { path: "notes.md" } };
	const toolUseLines = [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: heldRead.id, name: "mcp__learnharness__read", input: {} } }),
		streamEvent({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(heldRead.arguments) } }),
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
		streamEvent({ type: "message_stop" }),
	];

	// Part A: paused-iterator .result() resolves toolUse without deadlock and iterator.return() retires child
	{
		const clock = new FakeClock();
		const { runClaude, children } = createFakeClaudeRun(t, [...toolUseLines, callTool(heldRead), HOLD]);
		const watchedClaude = streamWatchdog(createClaudeCodeStreamFunction(runClaude), {
			firstEventTimeoutMs: 1000,
			idleEventTimeoutMs: 500,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});
		const scope = createWorkerRequestScope(watchedClaude);
		t.after(() => scope.close());

		const stream = scope.streamFn(claudeModel(), normalizeContext({ messages: [HI], tools: [READ_TOOL] }), { sessionId: SESSION_ID });
		const iterator = stream[Symbol.asyncIterator]();
		const msg = await stream.result();
		assert.equal(msg.stopReason, "toolUse");
		assert.equal(clock.activeCount, 0, "watchdog timer cleared on toolUse completion");
		assert.equal(children.length, 1);
		assert.equal(children[0]!.signalCode, null, "parked child stays alive after toolUse");

		await iterator.return?.();
		await waitForExit(children[0]!);
	}

	// Part B: multi-turn parked Claude child survives tool wait > firstEventTimeoutMs and reuses same child
	{
		const clock = new FakeClock();
		const { runClaude, children } = createFakeClaudeRun(t, [...toolUseLines, callTool(heldRead), REPLY]);
		const watchedClaude = streamWatchdog(createClaudeCodeStreamFunction(runClaude), {
			firstEventTimeoutMs: 1000,
			idleEventTimeoutMs: 500,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});
		const scope = createWorkerRequestScope(watchedClaude);
		t.after(() => scope.close());

		const turn1 = scope.streamFn(claudeModel(), normalizeContext({ messages: [HI], tools: [READ_TOOL] }), { sessionId: SESSION_ID });
		const turn1Events = await collect(turn1);
		const turn1Msg = await turn1.result();
		assert.equal(turn1Msg.stopReason, "toolUse");
		assert.equal(turn1Events.at(-1)?.type, "done");
		assert.equal(children.length, 1);
		assert.equal(children[0]!.signalCode, null, "child parked for worker continuation");

		// Simulate slow tool execution lasting longer than firstEventTimeoutMs (5000ms > 1000ms)
		clock.advance(5000);
		assert.equal(children[0]!.signalCode, null, "parked child not killed by watchdog during tool execution");

		const turn2 = scope.streamFn(
			claudeModel(),
			normalizeContext({ messages: [HI, turn1Msg, toToolResult(heldRead, "hello-from-tool")], tools: [READ_TOOL] }),
			{ sessionId: SESSION_ID },
		);
		const turn2Msg = await turn2.result();
		assert.equal(turn2Msg.stopReason, "stop");
		assert.equal(children.length, 1, "turn 2 reused the parked child via forwardWorkerContinuation");
		const textBlock = turn2Msg.content.find((b) => b.type === "text");
		assert.equal(textBlock?.type === "text" ? textBlock.text : "", "hello-from-tool");
		assert.equal(clock.activeCount, 0);
	}
});

// ---------------------------------------------------------------------------
// Claude Code buffered toolInputDelta regression & hung CLI child kill
// ---------------------------------------------------------------------------

test("Claude Code buffered toolInputDelta chunks keep watchdog alive past idleEventTimeoutMs", { timeout: 10_000 }, async (t) => {
	const clock = new FakeClock();
	const call = { id: "toolu_wd_big", name: "read", arguments: { path: "very/long/path.ts", extra: "123456" } };
	const jsonChunks = [
		'{"path":"very/',
		'long/',
		'path.ts",',
		'"extra":"123',
		'456"}',
	];

	const scenario: string[] = [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: call.id, name: "mcp__learnharness__read", input: {} } }),
		CHECKPOINT,
		WAIT_FOR_MESSAGE,
	];
	for (const chunk of jsonChunks) {
		scenario.push(
			streamEvent({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: chunk } }),
			CHECKPOINT,
			WAIT_FOR_MESSAGE,
		);
	}
	scenario.push(
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
		streamEvent({ type: "message_stop" }),
		callTool(call),
		HOLD,
	);

	const { runClaude, children } = createFakeClaudeRun(t, scenario);
	const watchedClaude = streamWatchdog(createClaudeCodeStreamFunction(runClaude), {
		firstEventTimeoutMs: 120_000,
		idleEventTimeoutMs: 60_000,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const stream = watchedClaude(claudeModel(), normalizeContext({ messages: [HI], tools: [READ_TOOL] }), { sessionId: SESSION_ID });
	const resultPromise = stream.result();

	// Wait for child to spawn
	while (children.length === 0) await tick();
	const child = children[0]!;

	// Advance 45s (< 60s idle timeout) between each chunk: 6 * 45s = 270s total (> 60s idle timeout!)
	// Wait for the watchdog timer to actually re-arm on each chunk so there is no stdout-vs-IPC race.
	let expectedSchedules = 2; // 1 initial arm + 1 for blockStart(toolUse)
	for (let i = 0; i <= jsonChunks.length; i++) {
		await Promise.all([once(child, "message"), clock.waitForScheduleCount(expectedSchedules)]);
		clock.advance(45_000);
		expectedSchedules++;
		child.send({ release: i });
	}

	const result = await resultPromise;
	assert.equal(result.stopReason, "toolUse", "buffered toolInputDelta kept watchdog alive without stalling");
	assert.equal(clock.activeCount, 0);
});

test("hanging Claude CLI child triggers stall error and kills child process", { timeout: 10_000 }, async (t) => {
	const clock = new FakeClock();
	const { runClaude, children } = createFakeClaudeRun(t, [CHECKPOINT, HOLD]);
	const watchedClaude = streamWatchdog(createClaudeCodeStreamFunction(runClaude), {
		firstEventTimeoutMs: 120_000,
		idleEventTimeoutMs: 60_000,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const stream = watchedClaude(claudeModel(), normalizeContext({ messages: [HI] }), { sessionId: SESSION_ID });
	const eventsPromise = collect(stream);

	while (children.length === 0) await tick();
	const child = children[0]!;
	await once(child, "message"); // child is running and silent

	clock.advance(120_000);
	const [events, result] = await Promise.all([eventsPromise, stream.result()]);

	assert.equal(result.stopReason, "error");
	assert.match(result.errorMessage ?? "", /Stream stalled: timed out/);
	assert.equal(events.at(-1)?.type, "error");
	await waitForExit(child);
	assert.equal(clock.activeCount, 0);
});

// ---------------------------------------------------------------------------
// High-thinking 240s budget, piEngineForSpec/plugin-inference wiring,
// custom single-lookup, and result-only source.end / rejected result races
// ---------------------------------------------------------------------------

test("high/xhigh/max reasoning defaults first-event timeout to 240s while medium/low/omitted stay 120s", async () => {
	assert.equal(HIGH_THINKING_FIRST_EVENT_TIMEOUT_MS, 240_000);
	assert.equal(defaultFirstEventTimeoutMs("high"), 240_000);
	assert.equal(defaultFirstEventTimeoutMs("xhigh"), 240_000);
	assert.equal(defaultFirstEventTimeoutMs("max"), 240_000);
	assert.equal(defaultFirstEventTimeoutMs("medium"), 120_000);
	assert.equal(defaultFirstEventTimeoutMs(undefined), 120_000);

	const marked = markStreamWatchdogWrapped((() => new AssistantMessageEventStream()) as StreamFunction);
	assert.equal(markStreamWatchdogWrapped(marked), marked, "markStreamWatchdogWrapped is idempotent");
	assert.equal(streamWatchdog(marked), marked, "marked outer wrapper stays idempotent under streamWatchdog");

	for (const reasoning of ["high", "xhigh", "max"] as const) {
		const clock = new FakeClock();
		let innerSignal!: AbortSignal;
		const wrapped = streamWatchdog((_model, _context, options) => {
			innerSignal = options!.signal!;
			return new AssistantMessageEventStream();
		}, {
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});

		const stream = wrapped(MODEL, CONTEXT, { reasoning } as SimpleStreamOptions);
		const eventsPromise = collect(stream);
		await tick();

		clock.advance(120_000);
		await tick();
		assert.equal(innerSignal.aborted, false, `reasoning=${reasoning} must not stall at 120s`);
		assert.equal(clock.activeCount, 1);

		clock.advance(119_999);
		await tick();
		assert.equal(innerSignal.aborted, false, `reasoning=${reasoning} must stay alive until 240s`);

		clock.advance(1);
		const [events, result] = await Promise.all([eventsPromise, stream.result()]);
		assert.equal(innerSignal.aborted, true);
		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage ?? "", /after 240s/);
		assert.equal(events.at(-1)?.type, "error");
		assert.equal(clock.activeCount, 0);
	}

	for (const reasoning of [undefined, "medium", "low"] as const) {
		const clock = new FakeClock();
		const wrapped = streamWatchdog(() => new AssistantMessageEventStream(), {
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});

		const stream = wrapped(MODEL, CONTEXT, reasoning ? { reasoning } as SimpleStreamOptions : {});
		const eventsPromise = collect(stream);
		await tick();

		clock.advance(120_000);
		const [, result] = await Promise.all([eventsPromise, stream.result()]);
		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage ?? "", /after 120s/);
		assert.equal(clock.activeCount, 0);
	}
});

test("piEngineForSpec arms 240s for high-effort engines without caller options.reasoning, uses single getModel in custom mode, and stays idempotent", async (t) => {
	// Part A: built-in provider + plugin-inference one-shot stream without options.reasoning
	{
		const providerId = "watchdog-high-native-fixture";
		const faux = createFauxCore({});
		const modelEntry: Model<Api> = { ...faux.getModel(), provider: providerId, id: "reasoner-high", reasoning: true };
		const seenReasoning: Array<string | undefined> = [];
		const streamImpl: StreamFunction = (_m, _c, options) => {
			seenReasoning.push((options as SimpleStreamOptions | undefined)?.reasoning);
			const s = new AssistantMessageEventStream();
			const doneMsg = makeMessage({ provider: providerId, model: modelEntry.id, content: [{ type: "text", text: "ok" }] });
			setImmediate(() => {
				s.push({ type: "done", reason: "stop", message: doneMsg });
				s.end();
			});
			return s;
		};
		piModels().setProvider(createProvider({
			id: providerId,
			models: [modelEntry],
			auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } },
			api: { stream: streamImpl, streamSimple: streamImpl },
		}));
		t.after(() => piModels().deleteProvider(providerId));

		const engine = piEngineForSpec({ provider: providerId, id: modelEntry.id, thinkingLevel: "high" });
		assert.equal(engine.level, "high");
		assert.equal(streamWatchdog(engine.streamFn), engine.streamFn, "piEngineForSpec streamFn must stay idempotent under streamWatchdog");

		const armedDelays: number[] = [];
		const origSetTimeout = globalThis.setTimeout;
		t.mock.method(globalThis, "setTimeout", ((cb: (...args: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
			if (typeof ms === "number") armedDelays.push(ms);
			return origSetTimeout(cb, ms, ...rest);
		}) as typeof setTimeout);

		const direct = engine.streamFn(engine.model, CONTEXT, {});
		await direct.result();
		assert.equal(seenReasoning.at(-1), "high");
		assert.ok(armedDelays.includes(240_000), `expected 240000ms timer for direct high engine call, got ${JSON.stringify(armedDelays)}`);
		assert.ok(!armedDelays.includes(120_000), `must not arm 120000ms timer for high engine, got ${JSON.stringify(armedDelays)}`);

		// Also exercise plugin-inference stream() omitting request.options.reasoning
		armedDelays.length = 0;
		const pluginDir = mkdtempSync(join(tmpdir(), "lh-watchdog-plugin-"));
		t.after(() => rmSync(pluginDir, { recursive: true, force: true }));
		const ac = new AbortController();
		t.after(() => ac.abort());
		const adapter = createPluginInference({ signal: ac.signal, dataDirectory: pluginDir }, {
			catalog: () => ({
				models: [{
					provider: providerId,
					id: modelEntry.id,
					name: "Reasoner High",
					reasoning: true,
					input: ["text"],
					supportedLevels: ["off", "medium", "high"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: 8192,
					maxTokens: 1024,
				}],
				providers: [{ id: providerId, envVar: "FIXTURE_KEY", keyPresent: true }],
				defaults: { model: { provider: providerId, id: modelEntry.id } },
				rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null },
				slots: { strong: null, cheap: null, vision: null },
			}),
			providerKeyPresent: () => true,
			engineForSpec: (pin, background, lifecycle) => piEngineForSpec(pin, background, lifecycle),
		});
		const final = await adapter.inference.complete({
			model: { provider: providerId, id: modelEntry.id, thinkingLevel: "high" },
			purpose: "background",
			context: { messages: [{ role: "user", content: "hi", timestamp: 1 }] },
		});
		assert.equal(final.stopReason, "stop");
		assert.ok(armedDelays.includes(240_000), `expected 240000ms timer via plugin-inference, got ${JSON.stringify(armedDelays)}`);
		assert.ok(!armedDelays.includes(120_000), `must not arm 120000ms timer via plugin-inference, got ${JSON.stringify(armedDelays)}`);
	}

	// Part B: custom provider single getModel() lookup + 240s budget
	{
		const customId = "watchdog-high-custom-fixture";
		const faux = createFauxCore({});
		const modelEntry: Model<Api> = { ...faux.getModel(), provider: customId, id: "custom-reasoner", reasoning: true };
		const seenReasoning: Array<string | undefined> = [];
		const streamImpl: StreamFunction = (_m, _c, options) => {
			seenReasoning.push((options as SimpleStreamOptions | undefined)?.reasoning);
			const s = new AssistantMessageEventStream();
			const doneMsg = makeMessage({ provider: customId, model: modelEntry.id, content: [{ type: "text", text: "custom-ok" }] });
			setImmediate(() => {
				s.push({ type: "done", reason: "stop", message: doneMsg });
				s.end();
			});
			return s;
		};
		const customProvider = createProvider({
			id: customId,
			models: [modelEntry],
			auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } },
			api: { stream: streamImpl, streamSimple: streamImpl },
		});
		configureProviderSource({
			isCustom: (id) => id === customId,
			sync: (models) => { models.setProvider(customProvider); },
		});
		t.after(() => {
			configureProviderSource({ isCustom: () => false, sync: () => {} });
			piModels().deleteProvider(customId);
		});

		const engine = piEngineForSpec({ provider: customId, id: modelEntry.id, thinkingLevel: "high" });
		assert.equal(streamWatchdog(engine.streamFn), engine.streamFn, "custom piEngineForSpec streamFn must stay idempotent");

		const models = piModels();
		let getModelCalls = 0;
		const origGetModel = models.getModel.bind(models);
		t.mock.method(models, "getModel", (provider: string, id: string) => {
			if (provider === customId && id === modelEntry.id) getModelCalls++;
			return origGetModel(provider, id);
		});

		const armedDelays: number[] = [];
		const origSetTimeout = globalThis.setTimeout;
		t.mock.method(globalThis, "setTimeout", ((cb: (...args: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
			if (typeof ms === "number") armedDelays.push(ms);
			return origSetTimeout(cb, ms, ...rest);
		}) as typeof setTimeout);

		const res = await engine.streamFn(engine.model, CONTEXT, {}).result();
		assert.equal(res.stopReason, "stop");
		assert.equal(seenReasoning.at(-1), "high");
		assert.equal(getModelCalls, 1, "custom mode must call piModels().getModel() exactly once per request");
		assert.ok(armedDelays.includes(240_000), `expected 240000ms timer for custom high engine, got ${JSON.stringify(armedDelays)}`);
		assert.ok(!armedDelays.includes(120_000), `must not arm 120000ms timer for custom high engine, got ${JSON.stringify(armedDelays)}`);
	}
});

test("result-only source.end(msg) and iterator-vs-result microtask race emit terminal done or error events", async () => {
	// Part A: standard AssistantMessageEventStream result-only source.end(msg)
	for (const stopReason of ["stop", "error"] as const) {
		const clock = new FakeClock();
		let source!: AssistantMessageEventStream;
		const wrapped = streamWatchdog(() => {
			source = new AssistantMessageEventStream();
			return source;
		}, {
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});

		const stream = wrapped(MODEL, CONTEXT);
		const eventsPromise = collect(stream);
		await tick();

		const finalMsg = makeMessage({
			stopReason,
			content: [{ type: "text", text: stopReason }],
			...(stopReason === "error" ? { errorMessage: "upstream provider failure" } : {}),
		});
		source.end(finalMsg);

		const [events, result] = await Promise.all([eventsPromise, stream.result()]);
		assert.equal(result, finalMsg);
		assert.equal(clock.activeCount, 0);
		assert.equal(events.length, 1);
		assert.deepEqual(
			events[0],
			stopReason === "stop"
				? { type: "done", reason: "stop", message: finalMsg }
				: { type: "error", reason: "error", error: finalMsg },
		);
	}

	// Part B: race where source iterator finishes before a chained source.result() settles
	{
		const clock = new FakeClock();
		const doneMsg = makeMessage({ stopReason: "stop", content: [{ type: "text", text: "raced-done" }] });
		const wrapped = streamWatchdog(() => {
			const fake = new AssistantMessageEventStream();
			fake[Symbol.asyncIterator] = () => ({
				next: () => Promise.resolve({ value: undefined, done: true }),
				return: () => Promise.resolve({ value: undefined, done: true }),
			}) as unknown as AsyncGenerator<AssistantMessageEvent>;
			fake.result = () => Promise.resolve().then(() => Promise.resolve(doneMsg));
			return fake;
		}, {
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});

		const stream = wrapped(MODEL, CONTEXT);
		const [events, result] = await Promise.all([collect(stream), stream.result()]);
		assert.equal(result, doneMsg);
		assert.equal(clock.activeCount, 0);
		assert.equal(events.length, 1);
		assert.deepEqual(events[0], { type: "done", reason: "stop", message: doneMsg });
	}
});

test("rejected source.result() finalizes cleanly via finalizeFailure with zero unhandled rejections", async () => {
	const unhandled: unknown[] = [];
	const onUnhandled = (reason: unknown) => unhandled.push(reason);
	process.on("unhandledRejection", onUnhandled);

	try {
		// Part A: iterator finishes synchronously while source.result() rejects on next microtask
		{
			const clock = new FakeClock();
			const wrapped = streamWatchdog(() => {
				const fake = new AssistantMessageEventStream();
				fake[Symbol.asyncIterator] = () => ({
					next: () => Promise.resolve({ value: undefined, done: true }),
					return: () => Promise.resolve({ value: undefined, done: true }),
				}) as unknown as AsyncGenerator<AssistantMessageEvent>;
				fake.result = () => Promise.resolve().then(() => Promise.reject(new Error("upstream transport crash")));
				return fake;
			}, {
				setTimeoutFn: clock.setTimeoutFn,
				clearTimeoutFn: clock.clearTimeoutFn,
			});

			const stream = wrapped(MODEL, CONTEXT);
			const [events, result] = await Promise.all([collect(stream), stream.result()]);
			await tick();
			await tick();

			assert.equal(unhandled.length, 0, "no unhandled rejection on raced source.result() failure");
			assert.equal(clock.activeCount, 0);
			assert.equal(result.stopReason, "error");
			assert.equal(result.errorMessage, "upstream transport crash");
			assert.equal(events.length, 1);
			assert.equal(events[0]?.type, "error");
			if (events[0]?.type === "error") {
				assert.equal(events[0].error.errorMessage, "upstream transport crash");
			}
		}

		// Part B: source.result() returns immediately rejected promise while iterator stays pending
		{
			const clock = new FakeClock();
			const wrapped = streamWatchdog(() => {
				const fake = new AssistantMessageEventStream();
				fake.result = () => Promise.reject(new Error("immediate result failure"));
				return fake;
			}, {
				setTimeoutFn: clock.setTimeoutFn,
				clearTimeoutFn: clock.clearTimeoutFn,
			});

			const stream = wrapped(MODEL, CONTEXT);
			const [events, result] = await Promise.all([collect(stream), stream.result()]);
			await tick();
			await tick();

			assert.equal(unhandled.length, 0, "no unhandled rejection on immediate rejected source.result()");
			assert.equal(clock.activeCount, 0);
			assert.equal(result.stopReason, "error");
			assert.equal(result.errorMessage, "immediate result failure");
			assert.equal(events.at(-1)?.type, "error");
		}

		// Part C: source.result() throws synchronously
		{
			const clock = new FakeClock();
			const wrapped = streamWatchdog(() => {
				const fake = new AssistantMessageEventStream();
				fake.result = () => { throw new Error("sync result getter failure"); };
				return fake;
			}, {
				setTimeoutFn: clock.setTimeoutFn,
				clearTimeoutFn: clock.clearTimeoutFn,
			});

			const stream = wrapped(MODEL, CONTEXT);
			const [events, result] = await Promise.all([collect(stream), stream.result()]);
			await tick();

			assert.equal(unhandled.length, 0, "no unhandled rejection on synchronous source.result() throw");
			assert.equal(clock.activeCount, 0, "timer cleaned up when source.result() throws synchronously");
			assert.equal(result.stopReason, "error");
			assert.equal(result.errorMessage, "sync result getter failure");
			assert.equal(events.at(-1)?.type, "error");
		}
	} finally {
		process.off("unhandledRejection", onUnhandled);
	}
});

// ---------------------------------------------------------------------------
// TURN-1: Pre-dispatch WatchdogStream abort/timeout racing ahead of noDispatch()
// ---------------------------------------------------------------------------

for (const trigger of ["stall-timeout", "caller-abort"] as const) {
	for (const mode of ["staged-auto", "inrun-mixed"] as const) {
		test(`TURN-1: pre-dispatch WatchdogStream ${trigger} before noDispatch() strips/restores automatic steers and clears held events (${mode})`, { timeout: 5000 }, async () => {
			const clock = new FakeClock();
			const seed = newUserMessage("Initial learner");
			const auto = {
				id: "auto-turn1",
				role: "custom" as const,
				customType: "subagent-steer" as const,
				content: "Automatic background steer",
				details: { jobId: "job-turn1" },
				display: true,
				timestamp: 2,
			};
			const learner = { ...newUserMessage("Late learner message"), id: "learner-turn1" };
			const staged = mode === "staged-auto";
			const initialMessages = staged ? [seed, auto] : [seed];
			const purpose = { background: staged };
			const scope = { accountId: "acct-1", epoch: 1, authorityRevision: 1, selectedModelId: MODEL.id };

			let restored = 0;
			let committedStaged = 0;
			let usageCount = 0;
			let finalMessages: AgentMessage[] = [];
			let leaseStarted!: () => void;
			const leaseReached = new Promise<void>((resolve) => { leaseStarted = resolve; });
			let releaseHungLease!: () => void;
			const hungLease = new Promise<void>((resolve) => { releaseHungLease = resolve; });

			const cycle = new SubscriptionRequestCycle({
				initialMessages,
				staged: staged ? [auto] : undefined,
				foregroundOwed: !staged,
				purpose,
				scopeCurrent: () => true,
				commitStaged: () => { committedStaged++; },
				restoreAutomatic: (automaticIds, retainedIds) => {
					restored++;
					assert.ok(automaticIds.has(auto.id), "unadmitted automatic steer must be restored");
					assert.ok(!retainedIds.has(auto.id), "unadmitted automatic steer must not be retained");
					agent.clearSteeringQueue();
				},
			});

			// Simulates chatGPTStream/nativeSubscriptionStream awaiting a hung IPC lease
			// before calling beforeDispatch() or noDispatch().
			const watched = streamWatchdog((_model, _context, options) => {
				const out = new AssistantMessageEventStream();
				void (async () => {
					cycle.captured(scope);
					leaseStarted();
					await hungLease;
					// Late teardown after WatchdogStream has already settled must not commit or crash.
					if (options?.signal?.aborted) {
						cycle.noDispatch("all");
					}
					out.end();
				})();
				return out;
			}, {
				firstEventTimeoutMs: 1000,
				idleEventTimeoutMs: 500,
				setTimeoutFn: clock.setTimeoutFn,
				clearTimeoutFn: clock.clearTimeoutFn,
			});

			const agent = createTeacherAgent(undefined, {
				engine: { model: MODEL, streamFn: watched },
				messages: initialMessages,
				chatId: "turn1-regression",
				tools: {},
				callPurpose: purpose,
				requestCycle: cycle,
				onUsage: () => { usageCount++; },
			});
			if (!staged) {
				agent.steer(auto);
				agent.steer(learner);
			}

			let settleDone!: () => void;
			const finished = new Promise<void>((resolve) => { settleDone = resolve; });
			const handle = runPiTurn({
				agent,
				requestCycle: cycle,
				onFinish: (messages) => {
					finalMessages = messages;
					settleDone();
				},
			});
			const wirePromise = new Response(handle.subscribe()).text();

			await leaseReached;
			assert.equal(cycle.committed, false);
			assert.equal(cycle.deniedBeforeDispatch, false);

			if (trigger === "stall-timeout") {
				clock.advance(1000);
			} else {
				handle.abort();
			}

			await finished;
			const wire = await wirePromise;
			const wireEvents = wire
				.split("\n\n")
				.filter((line) => line.startsWith("data: {"))
				.map((line) => JSON.parse(line.slice(6)) as AgentEvent);

			// Watchdog settled before provider ever called noDispatch()
			assert.equal(cycle.deniedBeforeDispatch, false, "race reproduced: noDispatch had not run before settle");
			assert.equal(cycle.committed, false);
			assert.equal(cycle.dispatched, false);
			assert.equal(await cycle.admission, false, "uncommitted pre-dispatch failure must resolve admission false");
			assert.equal(committedStaged, 0, "staged automatic prefix must never commit");
			assert.equal(restored, 1, "restoreAutomatic must run once even without noDispatch()");
			assert.equal(usageCount, 0, "no phantom usage may be recorded");
			assert.equal(finalMessages.some((m) => (m as { id?: string }).id === auto.id), false, "unadmitted automatic steer must not leak to onFinish");
			assert.equal(finalMessages.some((m) => m.role === "assistant"), false, "uncommitted synthetic error/abort must not leak to onFinish");
			if (!staged) {
				assert.equal(finalMessages.filter((m) => (m as { id?: string }).id === learner.id).length, 1, "learner steer must remain retained");
			}
			assert.equal(wire.includes(`"id":"${auto.id}"`), false, "unadmitted automatic steer must not appear on wire");
			assert.equal(wireEvents.filter((e) => e.type === "agent_start").length, 1);
			assert.equal(wireEvents.filter((e) => e.type === "agent_end").length, 1);
			assert.throws(() => cycle.beforeDispatch(scope), /Subscription admission cancelled/, "settled cycle must refuse late beforeDispatch");

			releaseHungLease();
			await tick();
			assert.equal(clock.activeCount, 0);
		});
	}
}

test("TURN-1: multi-step tool turn preserves committed step 1 while stripping/restoring uncommitted step 2 automatic steer on WatchdogStream stall", { timeout: 5000 }, async () => {
	const clock = new FakeClock();
	const seed = newUserMessage("Run tool");
	const auto = {
		id: "auto-step2",
		role: "custom" as const,
		customType: "subagent-steer" as const,
		content: "Late step-2 automatic steer",
		details: { jobId: "job-step2" },
		display: true,
		timestamp: 2,
	};
	const purpose = { background: false };
	const scope = { accountId: "acct-1", epoch: 1, authorityRevision: 1, selectedModelId: MODEL.id };

	let step = 0;
	let restored = 0;
	let usageCount = 0;
	let finalMessages: AgentMessage[] = [];
	let step2Started!: () => void;
	const step2Reached = new Promise<void>((resolve) => { step2Started = resolve; });

	const cycle = new SubscriptionRequestCycle({
		initialMessages: [seed],
		foregroundOwed: true,
		purpose,
		scopeCurrent: () => true,
		restoreAutomatic: (automaticIds, retainedIds) => {
			restored++;
			assert.ok(automaticIds.has(auto.id));
			assert.ok(!retainedIds.has(auto.id));
			agent.clearSteeringQueue();
		},
	});

	const watched = streamWatchdog(() => {
		step++;
		const out = new AssistantMessageEventStream();
		if (step === 1) {
			cycle.captured(scope);
			cycle.beforeDispatch(scope);
			const toolMsg = makeMessage({
				stopReason: "toolUse",
				content: [{ type: "toolCall", id: "call_step1", name: "ping", arguments: {} }],
			});
			queueMicrotask(() => {
				out.push({ type: "start", partial: toolMsg });
				out.push({ type: "done", reason: "toolUse", message: toolMsg });
				out.end();
			});
			return out;
		}
		// Step 2: hang pre-dispatch without calling beforeDispatch() or noDispatch()
		cycle.captured(scope);
		step2Started();
		return out;
	}, {
		firstEventTimeoutMs: 1000,
		idleEventTimeoutMs: 500,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const agent = createTeacherAgent(undefined, {
		engine: { model: MODEL, streamFn: watched },
		messages: [seed],
		chatId: "turn1-step2",
		tools: {
			ping: {
				name: "ping",
				label: "ping",
				description: "test tool",
				parameters: Type.Object({}),
				execute: async () => {
					agent.steer(auto);
					return { content: [{ type: "text" as const, text: "pong" }], details: {} };
				},
			},
		},
		callPurpose: purpose,
		requestCycle: cycle,
		onUsage: () => { usageCount++; },
	});

	let settleDone!: () => void;
	const finished = new Promise<void>((resolve) => { settleDone = resolve; });
	const handle = runPiTurn({
		agent,
		requestCycle: cycle,
		onFinish: (messages) => {
			finalMessages = messages;
			settleDone();
		},
	});
	const wirePromise = new Response(handle.subscribe()).text();

	await step2Reached;
	assert.equal(cycle.committed, false, "step 2 is not committed");
	assert.equal(cycle.dispatched, true, "step 1 was committed");
	clock.advance(1000);

	await finished;
	const wire = await wirePromise;
	assert.equal(await cycle.admission, true, "step 1 admission stays true");
	assert.equal(restored, 1, "step 2 automatic steer restored");
	assert.equal(usageCount, 1, "only committed step 1 recorded usage");
	assert.equal(finalMessages.filter((m) => m.role === "assistant").length, 1, "committed step 1 assistant retained, uncommitted step 2 error stripped");
	assert.equal(finalMessages.filter((m) => m.role === "toolResult").length, 1, "completed step 1 toolResult retained");
	assert.equal(finalMessages.some((m) => (m as { id?: string }).id === auto.id), false, "step 2 automatic steer stripped");
	assert.equal(wire.includes(`"id":"${auto.id}"`), false, "step 2 automatic steer never leaked to wire");
	assert.equal(clock.activeCount, 0);
});

// ---------------------------------------------------------------------------
// PROV-4: Interactive Claude Code abort propagation & zero listener leaks
// ---------------------------------------------------------------------------

async function waitForRemoval(targetPath: string, timeoutMs = 3000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (existsSync(targetPath)) {
		if (Date.now() >= deadline) break;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

test("PROV-4: interactive WatchdogStream Claude Code abort during tool execution kills parked child and deletes temp dirs immediately", { timeout: 10_000 }, async (t) => {
	const clock = new FakeClock();
	const heldRead = { id: "toolu_prov4_abort", name: "read", arguments: { path: "notes.md" } };
	const toolUseLines = [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: heldRead.id, name: "mcp__learnharness__read", input: {} } }),
		streamEvent({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(heldRead.arguments) } }),
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
		streamEvent({ type: "message_stop" }),
	];

	const { runClaude: baseRunClaude, children } = createFakeClaudeRun(t, [...toolUseLines, callTool(heldRead), HOLD]);
	const turnDirs: Array<{ cwd: string; privateDir: string }> = [];
	const runClaude: RunClaude = (args, options) => {
		const mcpIdx = args.indexOf("--mcp-config");
		assert.ok(mcpIdx >= 0 && args[mcpIdx + 1]);
		turnDirs.push({ cwd: options.cwd, privateDir: dirname(args[mcpIdx + 1]!) });
		return baseRunClaude(args, options);
	};

	// Interactive path: streamWatchdog directly wraps Claude Code WITHOUT WorkerRequestStream.
	const watchedClaude = streamWatchdog(createClaudeCodeStreamFunction(runClaude), {
		firstEventTimeoutMs: 1000,
		idleEventTimeoutMs: 500,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const controller = new AbortController();
	const turn1 = watchedClaude(
		claudeModel(),
		normalizeContext({ messages: [HI], tools: [READ_TOOL] }),
		{ sessionId: `${SESSION_ID}-prov4-abort`, signal: controller.signal },
	);
	const events = await collect(turn1);
	const turn1Msg = await turn1.result();

	assert.equal(turn1Msg.stopReason, "toolUse");
	assert.equal(events.at(-1)?.type, "done");
	assert.equal(clock.activeCount, 0, "watchdog timer cleared after toolUse");
	assert.equal(children.length, 1);
	assert.equal(children[0]!.signalCode, null, "child parked waiting for tool result");
	assert.equal(turnDirs.length, 1);
	assert.equal(existsSync(turnDirs[0]!.cwd), true, "cwd temp dir exists while parked");
	assert.equal(existsSync(turnDirs[0]!.privateDir), true, "private temp dir exists while parked");
	assert.equal(getEventListeners(controller.signal, "abort").length, 1, "exactly one handoff abort listener on callerSignal");

	// Tool wait exceeding watchdog timeout must NOT kill parked child
	clock.advance(5000);
	assert.equal(children[0]!.signalCode, null, "watchdog must not abort parked child during tool execution");

	// Aborting interactive turn during tool execution must immediately kill child and clean temp dirs
	controller.abort(new Error("user stopped turn"));
	await waitForExit(children[0]!);
	await waitForRemoval(turnDirs[0]!.cwd);
	await waitForRemoval(turnDirs[0]!.privateDir);

	assert.equal(existsSync(turnDirs[0]!.cwd), false, "cwd temp dir removed immediately on interactive abort");
	assert.equal(existsSync(turnDirs[0]!.privateDir), false, "private temp dir removed immediately on interactive abort");
	assert.equal(getEventListeners(controller.signal, "abort").length, 0, "no abort listeners retained after abort");
});

test("PROV-4: interactive multi-turn Claude Code session reuses parked child across 4 tool rounds with zero abort listener accumulation", { timeout: 10_000 }, async (t) => {
	const clock = new FakeClock();
	const calls = [1, 2, 3, 4].map((i) => ({ id: `toolu_prov4_r${i}`, name: "read", arguments: { path: `step-${i}.md` } }));
	const scenario: string[] = [];
	for (const call of calls) {
		scenario.push(
			streamEvent({ type: "message_start", message: { usage: {} } }),
			streamEvent({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: call.id, name: "mcp__learnharness__read", input: {} } }),
			streamEvent({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.arguments) } }),
			streamEvent({ type: "content_block_stop", index: 0 }),
			streamEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
			streamEvent({ type: "message_stop" }),
			callTool(call),
		);
	}
	scenario.push(REPLY);

	const { runClaude, children } = createFakeClaudeRun(t, scenario);
	const watchedClaude = streamWatchdog(createClaudeCodeStreamFunction(runClaude), {
		firstEventTimeoutMs: 1000,
		idleEventTimeoutMs: 500,
		setTimeoutFn: clock.setTimeoutFn,
		clearTimeoutFn: clock.clearTimeoutFn,
	});

	const controller = new AbortController();
	const sessionId = `${SESSION_ID}-prov4-multi`;
	const history: Message[] = [HI];

	for (let i = 0; i < calls.length; i++) {
		const stream = watchedClaude(
			claudeModel(),
			normalizeContext({ messages: history, tools: [READ_TOOL] }),
			{ sessionId, signal: controller.signal },
		);
		const events = await collect(stream);
		const msg = await stream.result();
		assert.equal(msg.stopReason, "toolUse", `round ${i + 1} settles toolUse`);
		assert.equal(events.at(-1)?.type, "done");
		assert.equal(children.length, 1, `round ${i + 1} reuses the single parked child`);
		assert.equal(children[0]!.signalCode, null, `child stays parked after round ${i + 1}`);
		assert.equal(
			getEventListeners(controller.signal, "abort").length,
			1,
			`round ${i + 1} must retain exactly 1 abort listener (no accumulation)`,
		);
		history.push(msg, toToolResult(calls[i]!, `res-${i + 1}`));
	}

	const finalStream = watchedClaude(
		claudeModel(),
		normalizeContext({ messages: history, tools: [READ_TOOL] }),
		{ sessionId, signal: controller.signal },
	);
	const finalMsg = await finalStream.result();
	assert.equal(finalMsg.stopReason, "stop");
	assert.equal(children.length, 1, "final round reused the same parked child");
	const textBlock = finalMsg.content.find((b) => b.type === "text");
	assert.equal(textBlock?.type === "text" ? textBlock.text : "", "res-1 | res-2 | res-3 | res-4");
	await waitForExit(children[0]!);
	assert.equal(getEventListeners(controller.signal, "abort").length, 0, "all abort listeners cleaned up after final stop");
	assert.equal(clock.activeCount, 0);
});

test("PROV-4: interactive paused-iterator return retires parked child, nested watchdogs propagate abort, and stateless toolUse retains zero listeners", { timeout: 10_000 }, async (t) => {
	const heldRead = { id: "toolu_prov4_paused", name: "read", arguments: { path: "notes.md" } };
	const toolUseLines = [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: heldRead.id, name: "mcp__learnharness__read", input: {} } }),
		streamEvent({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(heldRead.arguments) } }),
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
		streamEvent({ type: "message_stop" }),
	];

	// Part A: interactive paused-iterator .result() + iterator.return() retires undelivered parked child
	{
		const clock = new FakeClock();
		const { runClaude, children } = createFakeClaudeRun(t, [...toolUseLines, callTool(heldRead), HOLD]);
		const watchedClaude = streamWatchdog(createClaudeCodeStreamFunction(runClaude), {
			firstEventTimeoutMs: 1000,
			idleEventTimeoutMs: 500,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});
		const controller = new AbortController();
		const stream = watchedClaude(
			claudeModel(),
			normalizeContext({ messages: [HI], tools: [READ_TOOL] }),
			{ sessionId: `${SESSION_ID}-prov4-paused`, signal: controller.signal },
		);
		const it = stream[Symbol.asyncIterator]();
		const msg = await stream.result();
		assert.equal(msg.stopReason, "toolUse");
		assert.equal(children[0]!.signalCode, null);
		assert.equal(getEventListeners(controller.signal, "abort").length, 1);

		await it.return?.();
		await waitForExit(children[0]!);
		assert.equal(getEventListeners(controller.signal, "abort").length, 0);
	}

	// Part B: nested streamWatchdog wrappers compose continuation handoff without WorkerRequestStream
	{
		const clock = new FakeClock();
		const { runClaude, children } = createFakeClaudeRun(t, [...toolUseLines, callTool(heldRead), HOLD]);
		const innerWrapped = streamWatchdog(createClaudeCodeStreamFunction(runClaude), {
			firstEventTimeoutMs: 2000,
			idleEventTimeoutMs: 1000,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});
		const outerWrapped = streamWatchdog(innerWrapped, {
			firstEventTimeoutMs: 1000,
			idleEventTimeoutMs: 500,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});
		const controller = new AbortController();
		const stream = outerWrapped(
			claudeModel(),
			normalizeContext({ messages: [HI], tools: [READ_TOOL] }),
			{ sessionId: `${SESSION_ID}-prov4-nested`, signal: controller.signal },
		);
		await collect(stream);
		assert.equal(children.length, 1);
		assert.equal(children[0]!.signalCode, null);
		assert.equal(getEventListeners(controller.signal, "abort").length, 1);

		controller.abort();
		await waitForExit(children[0]!);
		assert.equal(getEventListeners(controller.signal, "abort").length, 0);
	}

	// Part C: stateless HTTP-style toolUse retains zero abort listeners across 20 rounds
	{
		const clock = new FakeClock();
		const wrapped = streamWatchdog(() => {
			const source = new AssistantMessageEventStream();
			const msg = makeMessage({
				stopReason: "toolUse",
				content: [{ type: "toolCall", id: "call_stateless", name: "read", arguments: {} }],
			});
			queueMicrotask(() => {
				source.push({ type: "done", reason: "toolUse", message: msg });
				source.end();
			});
			return source;
		}, {
			firstEventTimeoutMs: 1000,
			idleEventTimeoutMs: 500,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});
		const controller = new AbortController();
		for (let i = 0; i < 20; i++) {
			const stream = wrapped(MODEL, CONTEXT, { signal: controller.signal });
			const events = await collect(stream);
			assert.equal(events.at(-1)?.type, "done");
			assert.equal(getEventListeners(controller.signal, "abort").length, 0, `round ${i + 1} stateless toolUse must leave 0 abort listeners`);
		}
		assert.equal(clock.activeCount, 0);
	}
});

test("WatchdogStream cascades abort to parked Claude child when WorkerRequestStream or guardSavedWorkStream revokes authority on toolUse", { timeout: 10_000 }, async (t) => {
	const heldRead = { id: "toolu_revoked_handoff", name: "read", arguments: { path: "notes.md" } };
	const toolUseLines = [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: heldRead.id, name: "mcp__learnharness__read", input: {} } }),
		streamEvent({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(heldRead.arguments) } }),
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
		streamEvent({ type: "message_stop" }),
	];

	// Part A: WorkerRequestStream declines handoff because assertDispatch was revoked
	// right before finish(). WatchdogStream must cascade callerSignal abort inward on
	// post-completion end() so the parked Claude child exits instead of leaking.
	{
		const clock = new FakeClock();
		const { runClaude, children } = createFakeClaudeRun(t, [...toolUseLines, callTool(heldRead), HOLD]);
		const watchedClaude = streamWatchdog(createClaudeCodeStreamFunction(runClaude), {
			firstEventTimeoutMs: 1000,
			idleEventTimeoutMs: 500,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});
		let checks = 0;
		// First check is in WorkerRequestStream.start() (admitted); second check is
		// in WorkerRequestStream.finish() via savedWorkAvailable() (revoked!).
		const assertDispatch = () => {
			checks++;
			if (checks >= 2) throw new DOMException("Session revoked", "AbortError");
		};
		const scope = createWorkerRequestScope(watchedClaude, undefined, assertDispatch);
		t.after(() => scope.close());

		const stream = scope.streamFn(
			claudeModel(),
			normalizeContext({ messages: [HI], tools: [READ_TOOL] }),
			{ sessionId: `${SESSION_ID}-revoked-worker` },
		);
		const events = await collect(stream);
		assert.equal(events.at(-1)?.type, "done");
		assert.equal(children.length, 1);
		assert.ok(checks >= 2, "expected WorkerRequestStream to re-check assertDispatch on handoff");
		await waitForExit(children[0]!);
		assert.equal(clock.activeCount, 0);
	}

	// Part B: guardSavedWorkStream wrapping WatchdogStream directly revokes authority
	// as the terminal done event arrives; explicit source.end() retires the parked child.
	{
		const clock = new FakeClock();
		const { runClaude, children } = createFakeClaudeRun(t, [...toolUseLines, callTool(heldRead), HOLD]);
		const watchedClaude = streamWatchdog(createClaudeCodeStreamFunction(runClaude), {
			firstEventTimeoutMs: 1000,
			idleEventTimeoutMs: 500,
			setTimeoutFn: clock.setTimeoutFn,
			clearTimeoutFn: clock.clearTimeoutFn,
		});
		let revoked = false;
		const guarded = guardSavedWorkStream(watchedClaude, () => {
			if (revoked) throw new DOMException("Session revoked", "AbortError");
		});
		const controller = new AbortController();
		const stream = guarded(
			claudeModel(),
			normalizeContext({ messages: [HI], tools: [READ_TOOL] }),
			{ sessionId: `${SESSION_ID}-revoked-guard`, signal: controller.signal },
		);
		await assert.rejects(async () => {
			for await (const event of stream) {
				if (event.type === "done") revoked = true;
			}
		}, { name: "AbortError" });
		assert.equal(children.length, 1);
		await waitForExit(children[0]!);
		assert.equal(getEventListeners(controller.signal, "abort").length, 0);
		assert.equal(clock.activeCount, 0);
	}
});

test("piEngineForSpec preserves #1745 dispatch authority (fetch, Codex SSE, Bedrock sessionSignal, Claude assertDispatch) through streamWatchdog", async (t) => {
	// Part A: HTTP provider fetch guard + Codex transportPolicy
	{
		const providerId = "watchdog-authority-codex-fixture";
		const faux = createFauxCore({});
		const modelEntry = { ...faux.getModel(), api: "openai-codex-responses" as Api, provider: providerId, id: "codex-fixture" };
		const seenTransports: Array<unknown> = [];
		let fetchRevoked = false;
		let innerFetchCalls = 0;
		const streamImpl: StreamFunction = (_m, _c, options) => {
			seenTransports.push((options as SimpleStreamOptions & { transport?: unknown })?.transport);
			const s = new AssistantMessageEventStream();
			const doneMsg = makeMessage({ provider: providerId, model: modelEntry.id, content: [{ type: "text", text: "ok" }] });
			void (async () => {
				try {
					await options?.fetch?.("https://example.invalid/v1/responses", {});
					s.push({ type: "done", reason: "stop", message: doneMsg });
					s.end();
				} catch (err) {
					const errMsg = makeMessage({
						provider: providerId,
						model: modelEntry.id,
						stopReason: "error",
						errorMessage: err instanceof Error ? err.message : String(err),
					});
					s.push({ type: "error", reason: "error", error: errMsg });
					s.end();
				}
			})();
			return s;
		};
		piModels().setProvider(createProvider({
			id: providerId,
			models: [modelEntry],
			auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } },
			api: { stream: streamImpl, streamSimple: streamImpl },
		}));
		t.after(() => piModels().deleteProvider(providerId));

		const assertDispatch = () => {
			if (fetchRevoked) throw new DOMException("Revoked", "AbortError");
		};
		const savedEngine = piEngineForSpec({ provider: providerId, id: modelEntry.id }, true, undefined, undefined, assertDispatch, undefined, "saved-binding");
		assert.equal(savedEngine.assertDispatch, assertDispatch);
		const callerFetch = (async () => {
			innerFetchCalls++;
			return new Response("ok");
		}) as typeof fetch;

		const okRes = await savedEngine.streamFn(savedEngine.model, CONTEXT, { fetch: callerFetch }).result();
		assert.equal(okRes.stopReason, "stop");
		assert.equal(innerFetchCalls, 1);
		assert.equal(seenTransports.at(-1), "sse");

		fetchRevoked = true;
		const revokedRes = await savedEngine.streamFn(savedEngine.model, CONTEXT, { fetch: callerFetch }).result();
		assert.equal(revokedRes.stopReason, "error");
		assert.equal(innerFetchCalls, 1, "revoked assertDispatch must block caller fetch");

		fetchRevoked = false;
		const nativeEngine = piEngineForSpec({ provider: providerId, id: modelEntry.id }, true, undefined, undefined, assertDispatch, undefined, "native");
		const nativeRes = await nativeEngine.streamFn(nativeEngine.model, CONTEXT, { fetch: callerFetch }).result();
		assert.equal(nativeRes.stopReason, "stop");
		assert.equal(seenTransports.at(-1), undefined, "native transportPolicy must not force SSE");
	}

	// Part B: Bedrock sessionSignal aborts inner WatchdogStream signal synchronously + onPayload invokes assertDispatch
	{
		const providerId = "watchdog-authority-bedrock-fixture";
		const faux = createFauxCore({});
		const modelEntry = { ...faux.getModel(), api: "bedrock-converse-stream" as Api, provider: providerId, id: "bedrock-fixture" };
		let innerSignal!: AbortSignal;
		let onPayloadChecked = false;
		const streamImpl: StreamFunction = (_m, _c, options) => {
			innerSignal = options!.signal!;
			const s = new AssistantMessageEventStream();
			void (async () => {
				try {
					await options?.onPayload?.({ hello: "world" }, modelEntry);
					onPayloadChecked = true;
				} catch {
					// ignored if revoked
				}
			})();
			return s;
		};
		piModels().setProvider(createProvider({
			id: providerId,
			models: [modelEntry],
			auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } },
			api: { stream: streamImpl, streamSimple: streamImpl },
		}));
		t.after(() => piModels().deleteProvider(providerId));

		const sessionController = new AbortController();
		let payloadChecks = 0;
		const engine = piEngineForSpec(
			{ provider: providerId, id: modelEntry.id },
			true,
			undefined,
			undefined,
			() => { payloadChecks++; },
			sessionController.signal,
		);
		const stream = engine.streamFn(engine.model, CONTEXT, {});
		await tick();
		assert.equal(onPayloadChecked, true);
		assert.equal(payloadChecks, 1);
		assert.equal(innerSignal.aborted, false);

		sessionController.abort();
		assert.equal(innerSignal.aborted, true, "aborting Bedrock sessionSignal must synchronously abort inner signal through WatchdogStream");
		const res = await stream.result();
		assert.equal(res.stopReason, "aborted");
	}

	// Part C: Claude Code api receives assertDispatch through WatchdogStream
	{
		const providerId = "watchdog-authority-claude-fixture";
		const faux = createFauxCore({});
		const modelEntry = { ...faux.getModel(), api: CLAUDE_CODE_API as Api, provider: providerId, id: "claude-fixture" };
		let receivedAssertDispatch: (() => void) | undefined;
		const streamImpl: StreamFunction = (_m, _c, options) => {
			receivedAssertDispatch = (options as ClaudeStreamOptions | undefined)?.assertDispatch;
			const s = new AssistantMessageEventStream();
			const doneMsg = makeMessage({ provider: providerId, model: modelEntry.id, content: [{ type: "text", text: "ok" }] });
			setImmediate(() => {
				s.push({ type: "done", reason: "stop", message: doneMsg });
				s.end();
			});
			return s;
		};
		piModels().setProvider(createProvider({
			id: providerId,
			models: [modelEntry],
			auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } },
			api: { stream: streamImpl, streamSimple: streamImpl },
		}));
		t.after(() => piModels().deleteProvider(providerId));

		const assertDispatch = () => {};
		const engine = piEngineForSpec({ provider: providerId, id: modelEntry.id }, true, undefined, undefined, assertDispatch);
		const res = await engine.streamFn(engine.model, CONTEXT, {}).result();
		assert.equal(res.stopReason, "stop");
		assert.equal(receivedAssertDispatch, assertDispatch);
	}
});
