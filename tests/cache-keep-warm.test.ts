import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	CACHE_WARMING_MAX_IDLE_AGE_MS,
	createAssistantMessageEventStream,
	getCacheWarmingDelayMs,
	getCacheWarmingRequestOptions,
	getPromptCacheTtlMs,
	isCacheWarmingReplayable,
	normalizeContext,
	type Api,
	type AssistantMessage,
	type CacheRetention,
	type Model,
	type StreamFunction,
	type StreamOptions,
	type Usage,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { TurnUsage } from "../src/core/contracts.ts";

// Isolation first: every runtime import below reads these. No ambient auth,
// data or network — the only "provider" is the scripted fetch further down.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-keep-warm-"));
const originalEnv = process.env, originalFetch = globalThis.fetch;
process.env = { PATH: originalEnv.PATH, HOME: directory, NODE_ENV: "test", NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT, LH_DATA_DIR: directory, LH_AUTH_FILE: path.join(directory, "auth.json"), ANTHROPIC_API_KEY: "fixture-api-key" };
fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}");
globalThis.fetch = async () => { throw new Error("CLOSED: unexpected network request"); };
const { anthropicApiKeyRoute, createKeepWarmScheduler, installKeepWarmScheduler } = await import("../src/server/cache-keep-warm.ts");
type KeepWarmDeps = import("../src/server/cache-keep-warm.ts").KeepWarmDeps;
type KeepWarmScheduler = import("../src/server/cache-keep-warm.ts").KeepWarmScheduler;
const { captureRequests } = await import("../src/agent/keep-warm.ts");
type CapturedRequest = import("../src/agent/keep-warm.ts").CapturedRequest;
const { piEngineForSpec, piModels } = await import("../src/agent/models.ts");
after(() => { process.env = originalEnv; globalThis.fetch = originalFetch; fs.rmSync(directory, { recursive: true, force: true }); });

const T0 = Date.parse("2026-12-02T10:00:00Z");
const SECOND = 1000, MINUTE = 60 * SECOND;
const CHAT = "chat_fixture";

function catalogModel(id: string): Model<Api> {
	const model = piModels().getModel("anthropic", id);
	assert.ok(model, id);
	return model;
}
const fable = () => catalogModel("claude-fable-5-2");

// ─── Pi's keep-warm primitives, pinned: an upgrade that changes them fails here ───

test("Pi pin: a keep-warm ping is the request's own options with maxTokens 1, no retries, no thread continuation", () => {
	const signal = new AbortController().signal;
	const options = { sessionId: "s", maxTokens: 128_000, maxRetries: 3, temperature: 0.2, reasoning: "high" as const };
	assert.deepEqual(getCacheWarmingRequestOptions(options, signal), { ...options, maxTokens: 1, disableContinuation: true, maxRetries: 0, signal });
});

test("Pi pin: replayability, TTL, delay and the 30-minute idle horizon", () => {
	assert.equal(isCacheWarmingReplayable(fable(), { reasoning: "high" }), true, "adaptive thinking ignores max_tokens");
	assert.equal(isCacheWarmingReplayable(catalogModel("claude-sonnet-4-5"), { reasoning: "high" }), false, "budget thinking derives from max_tokens");
	assert.equal(isCacheWarmingReplayable(catalogModel("claude-sonnet-4-5"), {}), true);
	assert.equal(getPromptCacheTtlMs(fable(), {}), 5 * MINUTE);
	assert.equal(getPromptCacheTtlMs(fable(), { cacheRetention: "short" }), 5 * MINUTE);
	assert.equal(getPromptCacheTtlMs(fable(), { cacheRetention: "long" }), 60 * MINUTE);
	assert.equal(getPromptCacheTtlMs(fable(), { cacheRetention: "none" }), undefined);
	assert.equal(getCacheWarmingDelayMs(5 * MINUTE), 270 * SECOND);
	assert.equal(CACHE_WARMING_MAX_IDLE_AGE_MS, 30 * MINUTE);
});

test("plan 3.1: only an Anthropic first-party API key route is eligible", () => {
	const env = { ANTHROPIC_API_KEY: "sk-ant-api03-fixture" };
	assert.equal(anthropicApiKeyRoute(fable(), env), true);
	assert.equal(anthropicApiKeyRoute(fable(), {}), false);
	assert.equal(anthropicApiKeyRoute(fable(), { ANTHROPIC_API_KEY: "sk-ant-oat01-fixture" }), false, "an OAuth token spends plan quota");
	assert.equal(anthropicApiKeyRoute(fable(), { ...env, ANTHROPIC_OAUTH_TOKEN: "t" }), false, "Pi prefers the OAuth token");
	assert.equal(anthropicApiKeyRoute(fable(), { ...env, ANTHROPIC_AUTH_TOKEN: "t" }), false);
	assert.equal(anthropicApiKeyRoute({ ...fable(), baseUrl: "https://proxy.example" }, env), false);
	assert.equal(anthropicApiKeyRoute({ ...fable(), provider: "openrouter" }, env), false);
	assert.equal(anthropicApiKeyRoute(piModels().getModel("openai", "gpt-4o-mini")!, env), false);
});

// ─── Fixtures: a fake clock and a scripted inner stream function ───

function fakeClock(start = T0) {
	let now = start;
	let nextId = 1;
	const timers = new Map<number, { at: number; fire: () => void }>();
	return {
		now: () => now,
		set: (value: number) => { now = value; },
		setTimer: (fire: () => void, ms: number) => { const id = nextId++; timers.set(id, { at: now + ms, fire }); return id; },
		clearTimer: (id: unknown) => { timers.delete(id as number); },
		pending: () => [...timers.values()].map((timer) => timer.at).sort((a, b) => a - b),
		/** Jump to the earliest timer (or `at`, if later) and fire it. */
		async fireNext(at?: number) {
			const [id, timer] = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0] ?? [];
			assert.ok(timer, "a timer is pending");
			timers.delete(id!);
			now = Math.max(now, at ?? timer.at);
			timer.fire();
			await settle();
		},
	};
}
const settle = async () => { for (let i = 0; i < 25; i++) await new Promise((resolve) => setImmediate(resolve)); };

interface Scripted {
	usage?: Partial<Usage>;
	stopReason?: AssistantMessage["stopReason"];
	responseModel?: string;
	status?: number;
	/** Resolve only when released (an in-flight ping). */
	hold?: Promise<void>;
}

function assistant(model: Model<Api>, step: Scripted, at: number): AssistantMessage {
	return {
		role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
		...(step.responseModel ? { responseModel: step.responseModel } : {}),
		usage: { input: 2, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, ...step.usage },
		stopReason: step.stopReason ?? "toolUse", timestamp: at,
		...(step.stopReason === "error" ? { errorMessage: "scripted failure" } : {}),
	};
}

function scriptedStream(steps: Scripted[], now: () => number) {
	const calls: Array<{ model: Model<Api>; context: unknown; options: StreamOptions | undefined }> = [];
	const streamFn: StreamFunction = (model, context, options) => {
		calls.push({ model, context, options });
		const step = steps.shift() ?? {};
		const stream = createAssistantMessageEventStream();
		const at = now();
		void (async () => {
			await step.hold;
			if (step.status !== undefined) await options?.onResponse?.({ status: step.status, headers: {} }, model);
			const message = assistant(model, step, at);
			if (message.stopReason === "error" || message.stopReason === "aborted") stream.push({ type: "error", reason: message.stopReason, error: message });
			else stream.push({ type: "done", reason: message.stopReason as "stop", message });
		})();
		return stream;
	};
	return { streamFn, calls };
}

interface Harness {
	clock: ReturnType<typeof fakeClock>;
	scheduler: KeepWarmScheduler;
	deps: KeepWarmDeps;
	recorded: TurnUsage[];
	logs: string[];
	state: { enabled: boolean; compacting: boolean; retention: CacheRetention | undefined; model: Model<Api>; level: string | undefined; anchor: string | undefined; eligible: boolean };
	calls: ReturnType<typeof scriptedStream>["calls"];
	/** Dispatch one conversation request through the capture wrapper. */
	request(options?: StreamOptions): Promise<AssistantMessage>;
}

function harness(steps: Scripted[], over: { model?: Model<Api>; level?: string } = {}): Harness {
	const clock = fakeClock();
	const model = over.model ?? fable();
	const state: Harness["state"] = { enabled: true, compacting: false, retention: undefined, model, level: over.level ?? "high", anchor: "msg_last", eligible: true };
	const recorded: TurnUsage[] = [], logs: string[] = [];
	const deps: KeepWarmDeps = {
		now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
		eligible: () => state.eligible,
		enabled: () => state.enabled,
		retention: () => state.retention,
		conversation: () => ({ provider: state.model.provider, id: state.model.id, level: state.level as never }),
		compacting: () => state.compacting,
		anchorMessageId: () => state.anchor,
		record: (_chatId, usage) => { recorded.push(usage); },
		log: (line) => { logs.push(line); },
	};
	const scheduler = createKeepWarmScheduler(deps);
	const { streamFn, calls } = scriptedStream(steps, clock.now);
	const engine = captureRequests({ model, streamFn, level: (over.level ?? "high") as never }, (request) => scheduler.noteRequest(CHAT, request), clock.now);
	const context = normalizeContext({ systemPrompt: "Stable instructions", messages: [{ role: "user", content: "teach", timestamp: 1 }] });
	return {
		clock, scheduler, deps, recorded, logs, state, calls,
		request: (options = { sessionId: CHAT }) => engine.streamFn(model, context, options).result(),
	};
}

const prefixStep = (cacheRead: number, cacheWrite: number): Scripted => ({ usage: { cacheRead, cacheWrite } });
const pingOk = (cacheRead = 50_000): Scripted => ({ usage: { input: 2, output: 1, cacheRead, cacheWrite: 0 }, stopReason: "length", status: 200 });

// ─── Capture ───

test("capture reports the engine's own stream function, the exact request and its start, without disturbing the stream", async () => {
	const seen: CapturedRequest[] = [];
	const { streamFn } = scriptedStream([prefixStep(0, 40_000)], () => T0);
	const model = fable();
	const engine = captureRequests({ model, streamFn, level: "high" }, (request) => seen.push(request), () => T0 + 5);
	const context = normalizeContext({ messages: [{ role: "user", content: "x", timestamp: 1 }] });
	const options = { sessionId: CHAT };
	const message = await engine.streamFn(model, context, options).result();
	assert.equal(seen.length, 1);
	assert.equal(seen[0]!.streamFn, streamFn, "replays bypass the wrapper");
	assert.equal(seen[0]!.context, context);
	assert.equal(seen[0]!.options, options);
	assert.equal(seen[0]!.model, model);
	assert.equal(seen[0]!.level, "high");
	assert.equal(seen[0]!.startedAt, T0 + 5);
	assert.equal(await seen[0]!.result, message);
	const throwing = captureRequests({ model, streamFn: scriptedStream([{}], () => T0).streamFn }, () => { throw new Error("sink failure"); });
	assert.equal((await throwing.streamFn(model, context, options).result()).stopReason, "toolUse", "a failing sink never fails the real request");
});

// ─── Schedule ───

test("arms at settle: pings at lastStart + 270 s, then every 270 s, only until settle + 30 min; each ping is a keep-warm TurnUsage", async () => {
	const h = harness([prefixStep(10_000, 40_000), ...Array.from({ length: 10 }, () => pingOk())]);
	await h.request();
	h.clock.set(T0 + 30 * SECOND); // the turn settled 30 s after its last request started
	await h.scheduler.arm(CHAT);
	assert.deepEqual(h.clock.pending(), [T0 + 270 * SECOND]);
	const pingStarts: number[] = [];
	while (h.clock.pending().length) {
		await h.clock.fireNext();
		pingStarts.push(h.clock.now());
	}
	assert.deepEqual(pingStarts, [1, 2, 3, 4, 5, 6].map((n) => T0 + n * 270 * SECOND), "the next one (1890 s) would pass settle + 30 min");
	assert.equal(h.recorded.length, 6);
	assert.deepEqual(h.recorded[0], { ...h.recorded[0], kind: "keep-warm", messageId: "msg_last", model: "anthropic:claude-fable-5-2" });
	assert.deepEqual(h.recorded[0]!.steps, [{ inputTokens: 2, outputTokens: 1, cacheReadTokens: 50_000, cacheWriteTokens: 0, cacheWrite1hTokens: 0, reasoningTokens: 0 }]);
	assert.equal(h.scheduler.status(CHAT), undefined);
	assert.match(h.logs.at(-1)!, /stopped after 6 pings: 30 minutes have passed/);
	assert.equal(h.scheduler.requestCount(CHAT), 1, "pings are not conversation requests");
});

test("the ping replays the captured request object: same model and context, Pi's warming options, a fresh signal, no debug observer", async () => {
	const h = harness([prefixStep(0, 50_000), pingOk()]);
	const turnSignal = new AbortController().signal;
	const observer = () => undefined;
	await h.request({ sessionId: CHAT, signal: turnSignal, onProviderStreamEvent: observer, maxRetryDelayMs: 5 } as StreamOptions);
	await h.scheduler.arm(CHAT);
	await h.clock.fireNext();
	const [real, ping] = h.calls;
	assert.equal(ping!.model, real!.model);
	assert.equal(ping!.context, real!.context, "never rebuilt");
	const options = ping!.options as StreamOptions & { disableContinuation?: boolean; onProviderStreamEvent?: unknown };
	assert.equal(options.maxTokens, 1);
	assert.equal(options.maxRetries, 0);
	assert.equal(options.disableContinuation, true);
	assert.equal(options.sessionId, CHAT);
	assert.equal(options.maxRetryDelayMs, 5);
	assert.notEqual(options.signal, turnSignal);
	assert.equal(options.onProviderStreamEvent, undefined);
	assert.equal(typeof options.onResponse, "function");
});

test("a newer conversation request cancels the timer; an in-flight ping finishes and is recorded (plan 3.5)", async () => {
	let release!: () => void;
	const hold = new Promise<void>((resolve) => { release = resolve; });
	const h = harness([prefixStep(0, 50_000), { ...pingOk(), hold }, prefixStep(50_000, 900)]);
	await h.request();
	await h.scheduler.arm(CHAT);
	await h.clock.fireNext();
	assert.equal(h.scheduler.status(CHAT)?.inFlight, true);
	await h.request(); // the learner answered: the next turn's first request
	assert.equal(h.scheduler.status(CHAT), undefined);
	assert.deepEqual(h.clock.pending(), []);
	release();
	await settle();
	assert.equal(h.recorded.length, 1, "the in-flight ping still counts");
	assert.deepEqual(h.clock.pending(), [], "and schedules nothing");
	assert.equal(h.scheduler.requestCount(CHAT), 2);
});

test("a settle without a newer request keeps the schedule; a turn that is only preparing never stops it", async () => {
	const h = harness([prefixStep(0, 50_000), pingOk(), pingOk()]);
	await h.request();
	await h.scheduler.arm(CHAT);
	await h.clock.fireNext();
	const scheduled = h.clock.pending();
	// e.g. plugin grading claimed the turn and failed: settle again, no request.
	await h.scheduler.arm(CHAT);
	assert.deepEqual(h.clock.pending(), scheduled);
	await h.clock.fireNext();
	assert.equal(h.recorded.length, 2);
});

test("stop conditions at fire time: compaction, deletion, switch-off, model or retention change", async () => {
	const cases: Array<[string, (state: Harness["state"]) => void, RegExp]> = [
		["compaction", (state) => { state.compacting = true; }, /compacting/],
		["deleted", (state) => { state.anchor = undefined; }, /no longer exists/],
		["switched off", (state) => { state.enabled = false; }, /switched off/],
		["model", (state) => { state.model = catalogModel("claude-opus-5-5"); }, /model changed/],
		["retention", (state) => { state.retention = "long"; }, /retention setting changed/],
		["credential", (state) => { state.eligible = false; }, /no longer an Anthropic API key/],
	];
	for (const [name, change, reason] of cases) {
		const h = harness([prefixStep(0, 50_000), pingOk()]);
		await h.request();
		await h.scheduler.arm(CHAT);
		change(h.state);
		await h.clock.fireNext();
		assert.equal(h.calls.length, 1, `${name}: no ping`);
		assert.match(h.logs.at(-1)!, reason, name);
		assert.equal(h.scheduler.status(CHAT), undefined, name);
	}
});

test("plan 3.7: a thinking change stops warming only for models without mid-conversation effort", async () => {
	const midConvo = harness([prefixStep(0, 50_000), pingOk()]);
	await midConvo.request();
	await midConvo.scheduler.arm(CHAT);
	midConvo.state.level = "low";
	await midConvo.clock.fireNext();
	assert.equal(midConvo.recorded.length, 1, "Fable 5.2 carries effort in messages: the prefix is unchanged");

	const opus48 = catalogModel("claude-opus-4-8");
	assert.notEqual((opus48.compat as { supportsMidConvoEffort?: boolean }).supportsMidConvoEffort, true);
	const inRequest = harness([prefixStep(0, 50_000), pingOk()], { model: opus48 });
	await inRequest.request();
	await inRequest.scheduler.arm(CHAT);
	inRequest.state.level = "low";
	await inRequest.clock.fireNext();
	assert.equal(inRequest.recorded.length, 0);
	assert.match(inRequest.logs.at(-1)!, /thinking level changed/);
});

test("not armed: compaction kicked at settle, a fallback answer (plan 3.8), nothing cached, an unfinished request, a non-replayable model, keep-warm off", async () => {
	const kicked = harness([prefixStep(0, 50_000)]);
	await kicked.request();
	kicked.state.compacting = true;
	await kicked.scheduler.arm(CHAT);
	assert.deepEqual(kicked.clock.pending(), []);

	const fallback = harness([{ ...prefixStep(0, 50_000), responseModel: "claude-opus-5" }]);
	await fallback.request();
	await fallback.scheduler.arm(CHAT);
	assert.deepEqual(fallback.clock.pending(), []);
	assert.match(fallback.logs.at(-1)!, /fallback model \(claude-opus-5\)/);

	for (const step of [prefixStep(0, 0), { ...prefixStep(0, 50_000), stopReason: "aborted" as const }, { ...prefixStep(0, 50_000), stopReason: "error" as const }]) {
		const h = harness([step]);
		await h.request();
		await h.scheduler.arm(CHAT);
		assert.deepEqual(h.clock.pending(), [], JSON.stringify(step));
	}

	const budget = harness([prefixStep(0, 50_000)], { model: catalogModel("claude-sonnet-4-5") });
	await budget.request();
	await budget.scheduler.arm(CHAT);
	assert.deepEqual(budget.clock.pending(), []);
	assert.match(budget.logs.at(-1)!, /replay would not match/);

	for (const change of [(state: Harness["state"]) => { state.enabled = false; }, (state: Harness["state"]) => { state.eligible = false; }]) {
		const h = harness([prefixStep(0, 50_000)]);
		change(h.state);
		await h.request();
		await h.scheduler.arm(CHAT);
		assert.deepEqual(h.clock.pending(), []);
		assert.deepEqual(h.logs, [], "ineligible or switched-off sessions log nothing");
	}
});

test("a ping that reads < 90% of the expected prefix, or is answered by a fallback model, is recorded and ends the window", async () => {
	const short = harness([prefixStep(10_000, 40_000), pingOk(44_000)]);
	await short.request();
	await short.scheduler.arm(CHAT);
	await short.clock.fireNext();
	assert.equal(short.recorded.length, 1);
	assert.deepEqual(short.clock.pending(), []);
	assert.match(short.logs.at(-1)!, /read only 44\.0k of 50\.0k/);

	const fallback = harness([prefixStep(0, 50_000), { ...pingOk(), responseModel: "claude-opus-5" }]);
	await fallback.request();
	await fallback.scheduler.arm(CHAT);
	await fallback.clock.fireNext();
	assert.equal(fallback.recorded.length, 1);
	assert.deepEqual(fallback.clock.pending(), []);
	assert.match(fallback.logs.at(-1)!, /fallback model/);
});

test("an overdue timer (laptop sleep) never fires at or past lastStart + TTL − 10 s", async () => {
	const h = harness([prefixStep(0, 50_000), pingOk()]);
	await h.request();
	await h.scheduler.arm(CHAT);
	await h.clock.fireNext(T0 + 290 * SECOND);
	assert.equal(h.calls.length, 1, "no ping");
	assert.match(h.logs.at(-1)!, /fired too late/);
	// Settling after the entry already expired arms nothing.
	const late = harness([prefixStep(0, 50_000)]);
	await late.request();
	late.clock.set(T0 + 295 * SECOND);
	await late.scheduler.arm(CHAT);
	assert.deepEqual(late.clock.pending(), []);
});

test("errors: one retry after a transient failure; HTTP 400 trips a per-model breaker; billed errors are recorded", async () => {
	const transient = harness([prefixStep(0, 50_000), { stopReason: "error", usage: { input: 0, output: 0 } }, pingOk()]);
	await transient.request();
	await transient.scheduler.arm(CHAT);
	await transient.clock.fireNext();
	assert.deepEqual(transient.clock.pending(), [T0 + 277 * SECOND], "network error, nothing billed: retry about 7 s later");
	await transient.clock.fireNext();
	assert.equal(transient.recorded.length, 1, "the retry succeeded; the failed attempt was never billed");
	assert.deepEqual(transient.clock.pending(), [T0 + 277 * SECOND + 270 * SECOND]);

	const twice = harness([prefixStep(0, 50_000), { stopReason: "error", status: 529, usage: { input: 0, output: 0 } }, { stopReason: "error", status: 529, usage: { input: 0, output: 0 } }]);
	await twice.request();
	await twice.scheduler.arm(CHAT);
	await twice.clock.fireNext();
	await twice.clock.fireNext();
	assert.deepEqual(twice.clock.pending(), [], "only one retry");
	assert.match(twice.logs.at(-1)!, /ping failed/);

	const noTime = harness([prefixStep(0, 50_000), { stopReason: "error", status: 503, usage: { input: 0, output: 0 } }]);
	await noTime.request();
	await noTime.scheduler.arm(CHAT);
	await noTime.clock.fireNext(T0 + 285 * SECOND);
	assert.deepEqual(noTime.clock.pending(), []);
	assert.match(noTime.logs.at(-1)!, /no time left to retry/);

	const billed = harness([prefixStep(0, 50_000), { stopReason: "error", status: 500, usage: { input: 2, cacheRead: 50_000, output: 0 } }]);
	await billed.request();
	await billed.scheduler.arm(CHAT);
	await billed.clock.fireNext();
	assert.equal(billed.recorded.length, 1, "a billed error is recorded");
	assert.deepEqual(billed.clock.pending(), [], "and not retried");

	const rejected = harness([prefixStep(0, 50_000), { stopReason: "error", status: 400, usage: { input: 0, output: 0 } }, prefixStep(0, 50_000)]);
	await rejected.request();
	await rejected.scheduler.arm(CHAT);
	await rejected.clock.fireNext();
	assert.match(rejected.logs.at(-1)!, /HTTP 400.*off for it until the app restarts/);
	await rejected.request();
	await rejected.scheduler.arm(CHAT);
	assert.deepEqual(rejected.clock.pending(), [], "the breaker holds for this model in this process");
	assert.match(rejected.logs.at(-1)!, /rejected a keep-warm ping earlier/);
});

// ─── The real Anthropic adapter, offline: the ping body is the real body except max_tokens ───

test("through the app's own Anthropic engine, the ping body equals the real request body except max_tokens", async () => {
	const bodies: Array<Record<string, unknown>> = [];
	const sse = (usage: Record<string, number>, stopReason: string) => [
		{ type: "message_start", message: { id: `msg_${bodies.length}`, type: "message", role: "assistant", model: "claude-fable-5-2", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 2, output_tokens: 1, ...usage } } },
		{ type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } },
		{ type: "message_stop" },
	].map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
	globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
		bodies.push(JSON.parse(String(init?.body)));
		const text = bodies.length === 1 ? sse({ cache_read_input_tokens: 5_772, cache_creation_input_tokens: 331 }, "tool_use") : sse({ cache_read_input_tokens: 6_103, cache_creation_input_tokens: 0 }, "max_tokens");
		return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
	}) as typeof fetch;
	try {
		const clock = fakeClock();
		const recorded: TurnUsage[] = [];
		const engine = piEngineForSpec({ provider: "anthropic", id: "claude-fable-5-2", thinkingLevel: "high" }, false, undefined, () => undefined);
		const scheduler = createKeepWarmScheduler({
			now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
			eligible: (model) => anthropicApiKeyRoute(model), enabled: () => true, retention: () => undefined,
			conversation: () => ({ provider: "anthropic", id: "claude-fable-5-2", level: engine.level }),
			compacting: () => false, anchorMessageId: () => "msg_last", record: (_id, usage) => { recorded.push(usage); }, log: () => undefined,
		});
		const wrapped = captureRequests(engine, (request) => scheduler.noteRequest(CHAT, request), clock.now);
		const tool = { name: "quiz", description: "Ask a question.", parameters: Type.Object({ q: Type.String() }) };
		const context = normalizeContext({
			systemPrompt: "Stable teacher instructions. ".repeat(200),
			tools: [tool],
			messages: [
				{ role: "user", content: "Teach me Bayes.", timestamp: 1 },
				{ role: "assistant", content: [{ type: "thinking", thinking: "", thinkingSignature: "sig" }, { type: "toolCall", id: "call_1", name: "quiz", arguments: { q: "P(A|B)?" } }],
					api: "anthropic-messages", provider: "anthropic", model: "claude-fable-5-2", providerThinkingLevel: "high",
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					stopReason: "toolUse", timestamp: 2 },
				{ role: "toolResult", toolCallId: "call_1", toolName: "quiz", content: [{ type: "text", text: "Learner answered: P(B|A)P(A)/P(B)" }], isError: false, timestamp: 3 },
			],
		} as never);
		const real = await wrapped.streamFn(engine.model, context, { sessionId: CHAT, signal: new AbortController().signal }).result();
		assert.equal(real.stopReason, "toolUse", real.errorMessage);
		await scheduler.arm(CHAT);
		assert.deepEqual(clock.pending(), [T0 + 270 * SECOND]);
		await clock.fireNext();
		assert.equal(bodies.length, 2);
		const [realBody, pingBody] = bodies;
		assert.equal(realBody!.max_tokens, 128_000);
		assert.equal(pingBody!.max_tokens, 1);
		assert.equal(pingBody!.stream, true);
		assert.equal(JSON.stringify({ ...pingBody, max_tokens: undefined }), JSON.stringify({ ...realBody, max_tokens: undefined }), "byte-identical apart from max_tokens");
		assert.equal((JSON.stringify(realBody).match(/"cache_control"/g) ?? []).length, 3, "system, last tool, last message");
		assert.equal(recorded.length, 1);
		assert.equal(recorded[0]!.steps[0]!.cacheReadTokens, 6_103);
		assert.deepEqual(clock.pending(), [T0 + 540 * SECOND], "a full read keeps warming");
	} finally {
		globalThis.fetch = async () => { throw new Error("CLOSED: unexpected network request"); };
	}
});

test("chat-handler wiring: every conversation request is captured for keep-warm, and the settled turn arms it", async () => {
	const { createProvider, createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } = await import("@earendil-works/pi-ai");
	const { handleChatInput } = await import("../src/server/chat-handler.ts");
	const { chatStore } = await import("../src/store/chats.ts");
	const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
	const { runningTurn } = await import("../src/server/turn-runs.ts");
	const { writeSettings } = await import("../src/store/settings.ts");
	const id = "keep-warm-wiring-fixture";
	const faux = createFauxCore({});
	const entry = { ...faux.getModel(), provider: id, id: "chat-model" };
	piModels().setProvider(createProvider({ id, models: [entry], auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } }, api: { stream: faux.streamSimple, streamSimple: faux.streamSimple } }));
	writeSettings({ version: 1, graph: { enabled: false }, models: { strong: { model: { provider: id, id: "chat-model" } } } });
	const noted: Array<{ chatId: string; request: CapturedRequest }> = [];
	const armed: string[] = [];
	installKeepWarmScheduler({
		noteRequest: (chatId, request) => { noted.push({ chatId, request }); },
		arm: async (chatId) => { armed.push(chatId); },
		stop: () => undefined, status: () => undefined, requestCount: () => noted.length,
	});
	try {
		const chat = chatStore.createChat("Synthetic keep-warm wiring test");
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("again", {}, { id: "keep-warm-again" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("done")]),
		]);
		const response = await handleChatInput(chat.id, { type: "text", text: "offline" }, (options) => createTeacherAgent(undefined, {
			...options,
			tools: { again: { name: "again", label: "again", description: "fixture", parameters: Type.Object({}), execute: async () => ({ content: [{ type: "text", text: "done" }], details: {} }) } },
		}));
		assert.equal(response.status, 200, await response.clone().text());
		const handle = runningTurn(chat.id);
		if (handle) await new Response(handle.subscribe()).text();
		await settle();
		assert.deepEqual(noted.map((call) => call.chatId), [chat.id, chat.id], "one capture per model request of the turn");
		assert.equal(noted[1]!.request.model.id, "chat-model");
		assert.ok((await noted[1]!.request.result)?.content.some((block) => block.type === "text"), "the captured result is the turn's last response");
		assert.deepEqual(armed, [chat.id], "armed once, at settle");
	} finally {
		installKeepWarmScheduler(undefined);
		piModels().deleteProvider(id);
	}
});
