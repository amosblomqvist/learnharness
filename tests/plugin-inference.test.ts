import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { createModels, normalizeContext, type AssistantMessage, type AssistantMessageEvent, type SimpleStreamOptions, type TranscriptContext } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { Agent } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { createPluginInference, type PluginInferenceDeps } from "../src/server/plugin-inference.ts";
import { createPluginAgentService } from "../src/agent/plugin-agents.ts";
import { createPluginAgentRecordStore } from "../src/store/plugin-agent-records.ts";
import { createPluginWorkerService } from "../src/agent/plugin-workers.ts";
import { createPluginTaskRecordStore } from "../src/store/plugin-task-records.ts";
import { runSubagent } from "../src/agent/subagents/pi-run.ts";
import type { ModelCatalogResponse } from "../src/core/contracts/models.ts";
import type { PluginAgentService, PluginAgentSnapshot, PluginModelSpec } from "../src/core/plugin-agents.ts";
import type { PluginInferenceOptions, PluginInferenceRequest } from "../src/core/plugins.ts";
import { usageWasAdmitted, type SubscriptionDispatchLifecycle } from "../src/agent/subscription-request-cycle.ts";
import { CLAUDE_CODE_PROVIDER } from "../src/agent/claude-code/constants.ts";
import { ANTIGRAVITY_PROVIDER } from "../src/agent/antigravity/constants.ts";
import { CLAUDE_CODE_MODELS, createClaudeCodeProvider } from "../src/agent/claude-code/provider.ts";
import { createClaudeCodeStreamFunction } from "../src/agent/claude-code/stream.ts";

const spec = { provider: "fixture", id: "explicit-model", thinkingLevel: "medium" } as const;
const usage = () => ({ input: 3, output: 4, cacheRead: 1, cacheWrite: 0, totalTokens: 8, cost: { input: 0.1, output: 0.2, cacheRead: 0.01, cacheWrite: 0, total: 0.31 } });
function output(model: PluginModelSpec = spec): AssistantMessage {
	return { role: "assistant", api: "fixture" as never, provider: model.provider, model: model.id, timestamp: 1, usage: usage(), stopReason: "toolUse", responseId: "native-response",
		content: [{ type: "thinking", thinking: "Reasoning", thinkingSignature: "native-signature" }, { type: "toolCall", id: "native-call", name: "plugin_tool", arguments: { task: "native arguments" } }, { type: "text", text: "Response", textSignature: "native-text-signature" }] };
}
function listing(model: PluginModelSpec = spec): ModelCatalogResponse {
	return { models: [{ provider: model.provider, id: model.id, name: "Explicit fixture model", reasoning: true, input: ["text"], supportedLevels: ["off", "medium"], cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 }],
		providers: [{ id: model.provider, envVar: "FIXTURE_KEY", keyPresent: true }], defaults: { model }, rolePins: { researcher: { model }, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null }, slots: { strong: { model }, cheap: null, vision: null } };
}
function request(model: PluginModelSpec = spec): PluginInferenceRequest {
	return { model, purpose: "background", context: { systemPrompt: "Plugin task instructions", messages: [{ role: "user", content: "Explicit task", timestamp: 1 }] } };
}
function deferred<T = void>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	const promise = new Promise<T>((r) => { resolve = r; });
	return { promise, resolve };
}
type Dispatch = { model: PluginModelSpec; background: boolean; context: TranscriptContext; options: SimpleStreamOptions; lifecycle?: SubscriptionDispatchLifecycle };
function fixture(t: TestContext, customize?: { model?: PluginModelSpec; admitted?: boolean; produce?: (stream: AssistantMessageEventStream, call: Dispatch) => void }) {
	const directory = mkdtempSync(join(tmpdir(), "lh-plugin-inference-test-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const signal = new AbortController();
	const model = customize?.model ?? spec;
	const catalog = listing(model);
	const calls: Dispatch[] = [];
	let keyPresent = true;
	const deps: PluginInferenceDeps = {
		catalog: () => catalog,
		providerKeyPresent: () => keyPresent,
		engineForSpec: (pin, background, lifecycle) => ({
			model: { api: "fixture", provider: pin.provider, id: pin.id } as never,
			level: pin.thinkingLevel ?? "medium",
			streamFn: (_model, context, options) => {
				const stream = new AssistantMessageEventStream();
				const call: Dispatch = { model: pin, background, context, options: options ?? {}, lifecycle };
				calls.push(call);
				if (lifecycle) {
					const scope = { accountId: "fixture-account", epoch: 1, authorityRevision: 1, selectedModelId: pin.id };
					lifecycle.captured(scope);
					if (customize?.admitted === false) lifecycle.noDispatch("background");
					else lifecycle.beforeDispatch(scope);
				}
				if (customize?.produce) customize.produce(stream, call);
				else {
					const m = output(pin);
					stream.push({ type: "start", partial: m });
					stream.push({ type: "done", reason: "toolUse", message: m });
					stream.end();
				}
				return stream;
			},
		}),
	};
	const adapter = createPluginInference({ signal: signal.signal, dataDirectory: directory }, deps);
	t.after(() => signal.abort());
	return { directory, signal, deps, adapter, calls, catalog, removeKey: () => { keyPresent = false; } };
}
const ledger = (directory: string) => existsSync(join(directory, "usage.jsonl")) ? readFileSync(join(directory, "usage.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
const collect = async (events: AsyncIterable<AssistantMessageEvent>) => { const all = []; for await (const event of events) all.push(event); return all; };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("catalog is the host's client-safe last-known projection, with defaults, slots and role pins", async (t) => {
	const f = fixture(t);
	const catalog = await f.adapter.inference.catalog();
	assert.deepEqual(catalog, f.catalog);
	catalog.models.length = 0;
	assert.equal((await f.adapter.inference.catalog()).models.length, 1);
	assert.equal(f.calls.length, 0);
	assert.deepEqual(readdirSync(f.directory), []);
});

test("complete preserves native tool calls/signatures and appends per-model plugin-local usage only", async (t) => {
	const f = fixture(t);
	const final = await f.adapter.inference.complete(request());
	assert.deepEqual(final, output());
	assert.equal(f.calls.length, 1);
	assert.equal(f.calls[0]?.background, true);
	assert.equal(f.calls[0]?.options.reasoning, "medium");
	assert(f.calls[0]?.context.messages.some((m) => m.role === "system" && m.content === "Plugin task instructions"));
	assert.deepEqual(readdirSync(f.directory), ["usage.jsonl"]);
	const rows = ledger(f.directory);
	assert.equal(rows.length, 1);
	assert.deepEqual(rows[0].model, spec);
	assert.deepEqual(rows[0].usage, usage());
	assert(!readFileSync(join(f.directory, "usage.jsonl"), "utf8").includes("Explicit task"));
	assert(!readFileSync(join(f.directory, "usage.jsonl"), "utf8").includes("native-signature"));
	await f.adapter.inference.complete({ ...request(), purpose: "user" });
	assert.equal(f.calls[1]?.background, false);
	assert.equal(ledger(f.directory).length, 2);
});

test("one-shot calls own distinct unsaved routing ids across stream/complete and user/background purposes", async (t) => {
	const f = fixture(t);
	await Promise.all([
		f.adapter.inference.complete({ ...request(), purpose: "user" }),
		f.adapter.inference.complete(request()),
		collect(f.adapter.inference.stream({ ...request(), purpose: "user" })),
		collect(f.adapter.inference.stream(request())),
	]);
	assert.equal(f.calls.length, 4);
	const ids = f.calls.map((call) => call.options.sessionId);
	for (const id of ids) assert.match(id ?? "", /^[0-9a-f-]{36}$/);
	assert.equal(new Set(ids).size, 4);
	assert.deepEqual(f.calls.map((call) => call.background).sort(), [false, false, true, true]);
	assert.deepEqual(readdirSync(f.directory), ["usage.jsonl"], "routing ids create no persisted conversations");
	for (const id of ids) assert(!readFileSync(join(f.directory, "usage.jsonl"), "utf8").includes(id!));
});

test("one-shot Claude Code calls never receive a reusable session id", async (t) => {
	const pin = { ...spec, provider: CLAUDE_CODE_PROVIDER };
	const f = fixture(t, { model: pin });
	await f.adapter.inference.complete({ ...request(pin), purpose: "user" });
	await collect(f.adapter.inference.stream(request(pin)));
	assert.equal(f.calls.length, 2);
	for (const call of f.calls) assert.equal(call.options.sessionId, undefined);
});

test("Antigravity rejects raw plugin stream and complete before discovery or engine access", async (t) => {
	const pin = { ...spec, provider: ANTIGRAVITY_PROVIDER };
	const f = fixture(t, { model: pin });
	const forbidden = () => { throw new Error("Raw inference must not access connection state"); };
	const adapter = createPluginInference({ signal: f.signal.signal, dataDirectory: f.directory }, {
		catalog: forbidden, prepareModel: forbidden, providerKeyPresent: forbidden, engineForSpec: forbidden,
	});
	for (const purpose of ["user", "background"] as const) {
		const req = { ...request(pin), purpose };
		await assert.rejects(adapter.inference.complete(req), /not available for raw plugin inference/);
		await assert.rejects(collect(adapter.inference.stream(req)), /not available for raw plugin inference/);
	}
	assert.deepEqual(ledger(f.directory), []);
	assert.equal(f.calls.length, 0);
});

test("Antigravity managed selection permits only native model/thinking controls and presents no raw transport", async (t) => {
	const pin = { ...spec, provider: ANTIGRAVITY_PROVIDER };
	const f = fixture(t, { model: pin });
	await assert.rejects(f.adapter.engineFor(pin, "user", { temperature: 0.5 }), /native|Antigravity managed tasks/);
	const managed = await f.adapter.engineFor(pin, "user", { reasoning: "medium" });
	assert.equal(managed.model.provider, ANTIGRAVITY_PROVIDER);
	const final = await managed.streamFn(managed.model, normalizeContext(request(pin).context), {}).result();
	assert.equal(final.stopReason, "error");
	assert.equal(f.calls.length, 0, "even a fixture engine cannot expose a raw Antigravity transport through the managed adapter");
});

test("stream forwards native events without text-only conversion; native error states are returned by complete", async (t) => {
	const events: AssistantMessageEvent[] = [];
	const expected = { ...output(), stopReason: "error" as const, errorMessage: "Native provider quota error" };
	const f = fixture(t, { produce(stream) {
		const start = { type: "start" as const, partial: output() };
		const end = { type: "error" as const, reason: "error" as const, error: structuredClone(expected) };
		events.push(start, end); stream.push(start); stream.push(end); stream.end();
	} });
	const streamed = await collect(f.adapter.inference.stream(request()));
	assert.deepEqual(streamed, events);
	assert.deepEqual(await f.adapter.inference.complete(request()), expected);
	assert.equal(ledger(f.directory).length, 2, "admitted provider errors retain reported usage");
});

test("every model is explicit and available: missing, unknown, removed keys and fallback engines reject", async (t) => {
	const f = fixture(t);
	await assert.rejects(f.adapter.inference.complete({ ...request(), model: undefined as never }), /explicit model/);
	await assert.rejects(f.adapter.engineFor({ provider: "", id: "" }, "user"), /explicit model/);
	await assert.rejects(f.adapter.engineFor({ provider: "unknown", id: spec.id }, "user"), /Unknown model provider/);
	await assert.rejects(f.adapter.engineFor({ provider: spec.provider, id: "missing" }, "background"), /Selected model unavailable/);
	await assert.rejects(f.adapter.engineFor(spec, "automatic" as never), /purpose/);
	await assert.rejects(f.adapter.engineFor({ ...spec, thinkingLevel: "guess" as never }, "user"), /thinkingLevel/);
	const fallback = createPluginInference({ signal: f.signal.signal, dataDirectory: f.directory }, { ...f.deps, engineForSpec: () => ({ model: { provider: "another-provider", id: "another-model" } as never, streamFn: () => { throw new Error("must not run"); } }) });
	await assert.rejects(fallback.engineFor(spec, "user"), /explicitly selected model/);
	f.removeKey();
	await assert.rejects(f.adapter.engineFor(spec, "user"), (error: unknown) => (error as { code?: string }).code === "provider_key_missing");
	assert.equal(f.calls.length, 0);
	assert.deepEqual(ledger(f.directory), []);
});

test("a retired model in plugin-owned settings is refused until the plugin saves a replacement", async (t) => {
	const directory = mkdtempSync(join(tmpdir(), "lh-plugin-retired-model-"));
	const key = process.env.OPENROUTER_API_KEY;
	process.env.OPENROUTER_API_KEY = "fixture-openrouter-key";
	const controller = new AbortController();
	t.after(() => {
		controller.abort();
		if (key === undefined) delete process.env.OPENROUTER_API_KEY;
		else process.env.OPENROUTER_API_KEY = key;
		rmSync(directory, { recursive: true, force: true });
	});
	const adapter = createPluginInference({ signal: controller.signal, dataDirectory: directory });
	const settingsFile = join(directory, "settings.json");
	const readPin = () => (JSON.parse(readFileSync(settingsFile, "utf8")) as { model: PluginModelSpec }).model;
	const retired = { provider: "openrouter", id: "recursive/flint-v1.0:free" };
	writeFileSync(settingsFile, JSON.stringify({ model: retired }));
	await assert.rejects(adapter.inference.complete(request(readPin())), /Selected model unavailable in host catalog/);
	assert.deepEqual(readPin(), retired, "inference does not rewrite a plugin's saved settings");
	assert.deepEqual(readdirSync(directory), ["settings.json"], "refusal does not record usage");

	const pick = (await adapter.inference.catalog()).models.find(({ provider, id }) => provider === "openrouter" && id === "recursive/flint-v1.1:free");
	assert.ok(pick);
	const repicked = { provider: pick.provider, id: pick.id };
	writeFileSync(settingsFile, JSON.stringify({ model: repicked }));
	const { model } = await adapter.engineFor(readPin(), "background");
	assert.deepEqual({ provider: model.provider, id: model.id }, repicked);
});

test("runtime rejects unsupported transport/auth/deferred options and invalid numeric values", async (t) => {
	const f = fixture(t);
	for (const key of ["apiKey", "headers", "signal", "fetch", "env", "onPayload", "onResponse", "onProviderStreamEvent", "samplingParams", "deferred", "transport", "sessionId", "identity", "telemetry"]) {
		await assert.rejects(f.adapter.inference.complete({ ...request(), options: { [key]: "unsupported" } as PluginInferenceOptions }), new RegExp(`Unsupported plugin inference option: ${key}`));
	}
	for (const options of [{ temperature: NaN }, { temperature: -1 }, { maxTokens: 0 }, { maxTokens: 1.5 }, { timeoutMs: Infinity }, { timeoutMs: 0 }, { maxRetries: -1 }, { maxRetries: 0.2 }, { maxRetryDelayMs: -1 }, { thinkingBudgets: { high: -1 } }, { thinkingBudgets: { max: 100 } }, { cacheRetention: "forever" }, { toolChoice: "required" }]) {
		await assert.rejects(f.adapter.inference.complete({ ...request(), options: options as PluginInferenceOptions }), /Invalid/);
	}
	await assert.rejects(f.adapter.inference.complete({ ...request(), options: { reasoning: "high" } }), /model.thinkingLevel/);
	assert.equal(f.calls.length, 0);
});

test("allowed generation settings are forwarded without host sampling defaults; model thinking remains authoritative", async (t) => {
	const f = fixture(t);
	const options: PluginInferenceOptions = { temperature: 0.7, maxTokens: 128, cacheRetention: "none", reasoning: "medium", thinkingBudgets: { medium: 64 }, toolChoice: "none", timeoutMs: 1000, maxRetries: 0, maxRetryDelayMs: 0, metadata: { request: "plugin-task" } };
	await f.adapter.inference.complete({ ...request(), options });
	const { sessionId, ...forwarded } = f.calls[0]!.options;
	assert.match(sessionId ?? "", /^[0-9a-f-]{36}$/);
	assert.deepEqual({ ...forwarded, signal: undefined }, { ...options, signal: undefined });
	await f.adapter.inference.complete(request());
	assert.equal(f.calls[1]?.options.temperature, undefined);
	assert.equal(f.calls[1]?.options.maxTokens, undefined);
});

test("ChatGPT/native subscription admission gates denied usage and preserves background policy with no fallback", async (t) => {
	for (const provider of ["chatgpt", "xai-subscription"]) {
		const pin = { ...spec, provider };
		const f = fixture(t, { model: pin, admitted: false, produce(stream) {
			const failure = { ...output(pin), stopReason: "error" as const, errorMessage: "Background consent disabled. No API-key fallback was used." };
			stream.push({ type: "error", reason: "error", error: failure }); stream.end();
		} });
		const final = await f.adapter.inference.complete(request(pin));
		assert.equal(final.stopReason, "error");
		assert.match(final.errorMessage!, /Background consent disabled/);
		assert.equal(f.calls.length, 1);
		assert.equal(f.calls[0]?.background, true);
		assert.equal(f.calls[0]?.model.provider, provider);
		assert.deepEqual(ledger(f.directory), []);
	}
});

test("managed-agent usage checks original admission identity before cloning (including ChatGPT lifecycle denial)", async (t) => {
	for (const admitted of [false, true]) {
		const pin = { ...spec, provider: "chatgpt" };
		const f = fixture(t, { model: pin, admitted, produce(stream) {
			const failure = { ...output(pin), stopReason: "error" as const, errorMessage: admitted ? "Admitted provider error" : "Denied before dispatch" };
			stream.push({ type: "error", reason: "error", error: failure }); stream.end();
		} });
		const service = createPluginAgentService({ store: createPluginAgentRecordStore(join(f.directory, "agents")), engineFor: f.adapter.engineFor, onUsage: f.adapter.onUsage, signal: f.signal.signal });
		t.after(() => service.dispose());
		service.register({ id: "helper", instructions: "Test", model: pin });
		const { id } = service.create("helper");
		await service.send(id, "Explicit plugin task", { requestId: "one", purpose: "background" });
		await new Promise<void>((resolve, reject) => {
			let unsubscribe: (() => void) | undefined;
			const timeout = setTimeout(() => { unsubscribe?.(); reject(new Error("managed call did not settle")); }, 3000);
			unsubscribe = service.subscribe(id, (s) => { if (s.status !== "running") { clearTimeout(timeout); queueMicrotask(() => { unsubscribe?.(); resolve(); }); } });
		});
		assert.equal(service.get(id).status, "error");
		assert.equal(ledger(f.directory).length, admitted ? 1 : 0);
	}
});

test("activation and caller abort cancel in-flight waits and disable future work without usage writes", async (t) => {
	for (const mode of ["caller", "activation"]) {
		const entered = deferred();
		let transportSignal: AbortSignal | undefined;
		const f = fixture(t, { produce(_stream, call) { transportSignal = call.options.signal; entered.resolve(); /* Deliberately uncooperative producer: no terminal event. */ } });
		const caller = new AbortController();
		const completed = f.adapter.inference.complete({ ...request(), signal: caller.signal });
		await entered.promise;
		if (mode === "caller") caller.abort(); else f.signal.abort();
		const final = await completed;
		assert.equal(final.stopReason, "aborted");
		assert.equal(transportSignal?.aborted, true);
		assert.deepEqual(ledger(f.directory), []);
		if (mode === "activation") {
			await assert.rejects(f.adapter.inference.catalog(), /cancelled or disabled/);
			await assert.rejects(f.adapter.engineFor(spec, "user"), /cancelled or disabled/);
			await assert.rejects(f.adapter.inference.complete(request()), /cancelled or disabled/);
		}
	}
});

test("early stream return aborts its transport, ends native iterator waits and never records partial usage", async (t) => {
	let transportSignal: AbortSignal | undefined;
	const f = fixture(t, { produce(stream, call) { transportSignal = call.options.signal; stream.push({ type: "start", partial: output() }); } });
	for await (const event of f.adapter.inference.stream(request())) { assert.equal(event.type, "start"); break; }
	assert.equal(transportSignal?.aborted, true);
	assert.deepEqual(ledger(f.directory), []);
	await tick();
});

test("activation abort closes an SDK source even while the plugin is paused between iterator pulls", async (t) => {
	let native: AssistantMessageEventStream | undefined;
	const f = fixture(t, { produce(stream) { native = stream; stream.push({ type: "start", partial: output() }); } });
	const iterator = f.adapter.inference.stream(request())[Symbol.asyncIterator]();
	assert.equal((await iterator.next()).value?.type, "start");
	f.signal.abort();
	assert.equal((await native!.result()).stopReason, "aborted", "native result wait is settled without another plugin pull");
	native!.push({ type: "done", reason: "toolUse", message: output() });
	assert.equal((await native!.result()).stopReason, "aborted", "late producer output cannot revive a cancelled source");
	await iterator.return?.();
	assert.deepEqual(ledger(f.directory), []);
});

test("managed engines forward the host session id but not transport callbacks or credentials", async (t) => {
	const f = fixture(t);
	const engine = await f.adapter.engineFor(spec, "user");
	const privateOptions = { apiKey: "secret-not-forwarded", headers: { Authorization: "secret-not-forwarded" }, sessionId: "host-session-1", identity: { attribution: { name: "not-forwarded", url: "https://invalid.example" } }, fetch: () => { throw new Error("must not be invoked"); }, onPayload: () => { throw new Error("must not be invoked"); }, onResponse: () => { throw new Error("must not be invoked"); }, onProviderStreamEvent: () => { throw new Error("must not be invoked"); }, maxTokens: 64 };
	await collect(engine.streamFn(engine.model, normalizeContext({ messages: [] }), privateOptions as never));
	assert.equal(f.calls[0]?.options.maxTokens, 64);
	assert.equal(f.calls[0]?.options.sessionId, "host-session-1");
	for (const key of ["apiKey", "headers", "identity", "fetch", "onPayload", "onResponse", "onProviderStreamEvent"]) assert(!(key in f.calls[0]!.options));
	assert.equal(ledger(f.directory).length, 0, "managed engine usage is written only by its host callback");
});

for (const sessionId of [undefined, "", null, 123]) test(`managed engines omit invalid or absent host session id ${JSON.stringify(sessionId)}`, async t => {
	const f = fixture(t);
	const engine = await f.adapter.engineFor(spec, "user");
	await collect(engine.streamFn(engine.model, normalizeContext({ messages: [] }), { sessionId } as never));
	assert(!Object.hasOwn(f.calls[0]!.options, "sessionId"));
});

test("managed plugin conversations retain host identity across sends and restart without sharing sessions", { timeout: 3000 }, async t => {
	const f = fixture(t, { produce(stream) {
		const m = { ...output(), stopReason: "stop" as const, content: [{ type: "text" as const, text: "Done" }] };
		stream.push({ type: "done", reason: "stop", message: m }); stream.end();
	} });
	const store = createPluginAgentRecordStore(join(f.directory, "agents"));
	const create = () => createPluginAgentService({ store, engineFor: f.adapter.engineFor });
	const definition = { id: "session-check", instructions: "Offline", model: spec };
	let service = create();
	t.after(() => service.dispose());
	service.register(definition);
	const first = service.create(definition.id).id, second = service.create(definition.id).id;
	assert.notEqual(first, second);
	const send = async (id: string, requestId: string) => {
		await service.send(id, "Offline", { requestId });
		await new Promise<void>(resolve => {
			const unsubscribe = service.subscribe(id, snapshot => {
				if (snapshot.status !== "running") queueMicrotask(() => { unsubscribe(); resolve(); });
			});
		});
		assert.equal(service.get(id).status, "idle");
	};
	await send(first, "first-send");
	await send(second, "separate-session");
	await send(first, "second-send");
	await service.dispose();
	service = create();
	service.register(definition);
	assert.equal(f.calls.length, 3, "restoring conversations does not replay requests");
	await send(first, "after-restart");
	assert.deepEqual(f.calls.map(call => call.options.sessionId), [first, second, first, first]);
});

test("held managed engines inherit activation cancellation and revalidate provider availability at dispatch", async (t) => {
	const f = fixture(t);
	const engine = await f.adapter.engineFor(spec, "background");
	f.removeKey();
	const denied = await collect(engine.streamFn(engine.model, normalizeContext({ messages: [] }), {}));
	assert.equal(denied.at(-1)?.type, "error");
	assert.equal(f.calls.length, 0);
	f.signal.abort();
	const cancelled = await collect(engine.streamFn(engine.model, normalizeContext({ messages: [] }), {}));
	assert.equal(cancelled.at(-1)?.type, "error");
	assert.equal((cancelled.at(-1) as { error: AssistantMessage }).error.stopReason, "aborted");
	f.adapter.onUsage(spec, usage());
	assert.deepEqual(ledger(f.directory), []);
});

test("dispatch-time host refusals retain safe Error.message while cancellation remains explicitly aborted", async (t) => {
	const f = fixture(t);
	const engine = await f.adapter.engineFor(spec, "user");
	f.removeKey();
	const refused = await collect(engine.streamFn(engine.model, normalizeContext({ messages: [] }), {}));
	assert.match((refused.at(-1) as { error: AssistantMessage }).error.errorMessage!, /key is set.*Settings/);
	for (const thrown of [new Error("Selected connection disconnected mid-run; reconnect explicitly"), "opaque non-Error refusal"]) {
		const adapter = createPluginInference({ signal: f.signal.signal, dataDirectory: f.directory }, {
			...f.deps, providerKeyPresent: () => true,
			engineForSpec(model, background, lifecycle) {
				if (lifecycle) throw thrown;
				return f.deps.engineForSpec(model, background);
			},
		});
		const held = await adapter.engineFor(spec, "user");
		const events = await collect(held.streamFn(held.model, normalizeContext({ messages: [] }), {}));
		const final = (events.at(-1) as { error: AssistantMessage }).error;
		assert.equal(final.stopReason, "error");
		assert.equal(final.errorMessage, thrown instanceof Error ? thrown.message : "Plugin inference transport failed or ended without a terminal response");
	}
	f.signal.abort();
	const aborted = await collect(engine.streamFn(engine.model, normalizeContext({ messages: [] }), {}));
	assert.equal((aborted.at(-1) as { error: AssistantMessage }).error.stopReason, "aborted");
	assert.equal((aborted.at(-1) as { error: AssistantMessage }).error.errorMessage, "Plugin inference cancelled or disabled");
	await assert.rejects(f.adapter.engineFor(spec, "user"), (error: unknown) => error instanceof Error && error.name === "AbortError");
});

test("native SDK Agent executes a tool batch then continues through PluginStream.result without losing admitted usage identity", { timeout: 3000 }, async (t) => {
	const nativeUsage: AssistantMessage["usage"][] = [];
	const f = fixture(t, { produce(stream, call) {
		const m = call.context.messages.some((message) => message.role === "toolResult")
			? { ...output(), stopReason: "stop" as const, content: [{ type: "text" as const, text: "Tool result received", textSignature: "final-native-signature" }] }
			: output();
		nativeUsage.push(m.usage);
		stream.push({ type: "start", partial: m });
		stream.push({ type: "done", reason: m.stopReason as "toolUse" | "stop", message: m }); stream.end();
	} });
	const engine = await f.adapter.engineFor(spec, "user");
	let executions = 0;
	const agent = new Agent({ streamFn: engine.streamFn, initialState: { model: engine.model, thinkingLevel: engine.level, systemPrompt: "SDK loop fixture", tools: [{
		name: "plugin_tool", label: "Fixture", description: "Test native tool execution", parameters: Type.Object({ task: Type.String() }),
		execute: async (id, input) => { executions++; assert.equal(id, "native-call"); assert.deepEqual(input, { task: "native arguments" }); return { content: [{ type: "text", text: "Native tool completed" }], details: {} }; },
	}] } });
	let observations = 0;
	agent.subscribe((event) => {
		if (event.type !== "message_end" || event.message.role !== "assistant") return;
		assert.equal(event.message.usage, nativeUsage[observations], "SDK result retains the original usage object");
		assert(usageWasAdmitted(event.message.usage));
		f.adapter.onUsage(spec, event.message.usage); observations++;
	});
	await agent.prompt("Explicit SDK task");
	await agent.waitForIdle();
	assert.equal(executions, 1);
	assert.equal(observations, 2);
	assert.equal(f.calls.length, 2);
	assert(f.calls[1]?.context.messages.some((message) => message.role === "toolResult" && message.toolCallId === "native-call"));
	const assistants = agent.state.messages.filter((message) => message.role === "assistant");
	assert.deepEqual(assistants[0]?.content, output().content, "native tool call and signatures survive SDK round trip");
	assert.equal(assistants.at(-1)?.stopReason, "stop");
	assert.equal(ledger(f.directory).length, 2);
});

test("SDK subscription tool continuation preserves original admitted and denied usage identities independently", { timeout: 3000 }, async (t) => {
	const pin = { ...spec, provider: "chatgpt" };
	const nativeUsage: AssistantMessage["usage"][] = [];
	const f = fixture(t, { model: pin, admitted: false, produce(stream, call) {
		const continuation = call.context.messages.some((message) => message.role === "toolResult");
		if (!continuation) call.lifecycle!.beforeDispatch({ accountId: "fixture-account", epoch: 1, authorityRevision: 1, selectedModelId: pin.id });
		const m = continuation ? { ...output(pin), stopReason: "error" as const, errorMessage: "Background consent revoked before continuation" } : output(pin);
		nativeUsage.push(m.usage);
		if (continuation) stream.push({ type: "error", reason: "error", error: m });
		else { stream.push({ type: "start", partial: m }); stream.push({ type: "done", reason: "toolUse", message: m }); }
		stream.end();
	} });
	const engine = await f.adapter.engineFor(pin, "background");
	const agent = new Agent({ streamFn: engine.streamFn, initialState: { model: engine.model, thinkingLevel: engine.level, tools: [{ name: "plugin_tool", label: "Fixture", description: "Fixture", parameters: Type.Object({ task: Type.String() }), execute: async () => ({ content: [{ type: "text", text: "Completed" }], details: {} }) }] } });
	let observed = 0;
	agent.subscribe((event) => {
		if (event.type !== "message_end" || event.message.role !== "assistant") return;
		assert.equal(event.message.usage, nativeUsage[observed]);
		assert.equal(usageWasAdmitted(event.message.usage), observed === 0);
		f.adapter.onUsage(pin, event.message.usage); observed++;
	});
	await agent.prompt("Explicit background task");
	assert.equal(observed, 2);
	assert.equal(f.calls.length, 2);
	assert.equal(agent.state.messages.at(-1)?.role, "assistant");
	assert.equal((agent.state.messages.at(-1) as AssistantMessage).errorMessage, "Background consent revoked before continuation");
	assert.equal(ledger(f.directory).length, 1, "denied continuation never becomes a billed line");
});

test("managed accounting write failures are visible without logging request content; onUsage itself throws", { timeout: 3000 }, async (t) => {
	const f = fixture(t, { produce(stream) {
		const m = { ...output(), stopReason: "stop" as const, content: [{ type: "text" as const, text: "Native success" }] };
		stream.push({ type: "start", partial: m }); stream.push({ type: "done", reason: "stop", message: m }); stream.end();
	} });
	const blocked = join(f.directory, "not-a-directory"); writeFileSync(blocked, "fixture");
	const broken = createPluginInference({ signal: f.signal.signal, dataDirectory: blocked }, f.deps);
	assert.throws(() => broken.onUsage(spec, usage()), /EEXIST|ENOTDIR/);
	const errors = t.mock.method(console, "error", () => {});
	const service = createPluginAgentService({ store: createPluginAgentRecordStore(join(f.directory, "agents")), engineFor: broken.engineFor, onUsage: broken.onUsage });
	t.after(() => service.dispose());
	service.register({ id: "helper", instructions: "Fixture", model: spec });
	const { id } = service.create("helper");
	await service.send(id, "Private plugin request contents", { requestId: "one" });
	await new Promise<void>((resolve) => {
		let unsubscribe: (() => void) | undefined;
		unsubscribe = service.subscribe(id, (snapshot) => { if (snapshot.status !== "running") queueMicrotask(() => { unsubscribe?.(); resolve(); }); });
	});
	assert.equal(service.get(id).status, "idle", "accounting failure does not erase an already committed native response");
	assert.equal(errors.mock.callCount(), 1);
	assert.deepEqual(errors.mock.calls[0]?.arguments, ["[plugin-agents] Plugin accounting failure", { definitionId: "helper", sessionId: id }]);
	assert(!JSON.stringify(errors.mock.calls).includes("Private plugin request contents"));
	assert(!existsSync(join(f.directory, "usage.jsonl")));
});

test("incomplete transport streams become explicit errors; usage persistence failures are not reported as success", async (t) => {
	const f = fixture(t, { produce(stream) { stream.push({ type: "start", partial: output() }); stream.end(); } });
	assert.equal((await f.adapter.inference.complete(request())).stopReason, "error");
	const g = fixture(t);
	writeFileSync(join(g.directory, "usage.jsonl"), "existing ledger\n");
	// A directory supplied where a file is required fails writes without invoking
	// any real host storage or relying on platform permission behavior.
	const blocked = join(g.directory, "not-a-directory"); writeFileSync(blocked, "fixture");
	const broken = createPluginInference({ signal: g.signal.signal, dataDirectory: blocked }, g.deps);
	await assert.rejects(broken.inference.complete(request()), /EEXIST|ENOTDIR/);
	assert.equal(readFileSync(join(g.directory, "usage.jsonl"), "utf8"), "existing ledger\n");
});

test("bound worker generation options survive every native runner turn with one host session id", async t => {
	const f = fixture(t, { produce(stream, dispatched) {
		const m = f.calls.length === 1 ? output(dispatched.model) : { ...output(dispatched.model), stopReason: "stop" as const, content: [{ type: "text" as const, text: "Finished" }] };
		stream.push({ type: "done", reason: m.stopReason as "toolUse" | "stop", message: m }); stream.end();
	} });
	const bound: PluginInferenceOptions = { temperature: 0.3, maxTokens: 77, cacheRetention: "long", maxRetries: 0, metadata: { tag: "original" } };
	const engine = await f.adapter.engineFor(spec, "background", bound);
	bound.maxTokens = 999; bound.metadata!.tag = "mutated";
	const result = await runSubagent([{ name: "plugin_tool", label: "Fixture", description: "Fixture", parameters: Type.Object({ task: Type.String() }), execute: async () => ({ content: [], details: null }) }], {
		engine, prompt: "Explicit task", systemPrompt: "Use the tool then finish", maxTurns: 3,
		onUsage: value => { assert(usageWasAdmitted(value)); f.adapter.onUsage(spec, value); },
	});
	assert.equal(result.text, "Finished"); assert.equal(f.calls.length, 2); assert.equal(ledger(f.directory).length, 2);
	const sessionId = f.calls[0]!.options.sessionId;
	assert.match(String(sessionId), /^[0-9a-f-]{36}$/);
	for (const call of f.calls) {
		assert.equal(call.background, true); assert.equal(call.options.temperature, 0.3); assert.equal(call.options.maxTokens, 77); assert.equal(call.options.cacheRetention, "long");
		assert.deepEqual(call.options.metadata, { tag: "original" }); assert.equal(call.options.reasoning, "medium"); assert.equal(call.options.maxRetries, 0);
		assert.equal(call.options.sessionId, sessionId); assert.equal(call.options.apiKey, undefined); assert.equal(call.options.headers, undefined); assert(call.options.signal instanceof AbortSignal);
	}
});

test("engine option binding rejects unsupported transport fields and reasoning overrides before dispatch", async t => {
	const f = fixture(t);
	for (const key of ["sessionId", "identity", "apiKey", "headers", "fetch", "onPayload", "onResponse", "onProviderStreamEvent", "signal"]) {
		await assert.rejects(f.adapter.engineFor(spec, "user", { [key]: "plugin-controlled" } as never), new RegExp(`Unsupported plugin inference option: ${key}`));
	}
	await assert.rejects(f.adapter.engineFor(spec, "user", { temperature: NaN }), /Invalid/);
	await assert.rejects(f.adapter.engineFor(spec, "user", { reasoning: "high" }), /thinkingLevel/);
	assert.equal(f.calls.length, 0);
});

test("Claude Code explicit pins retain host availability gating without forwarding private session or auth options", async t => {
	const pin = { provider: "claude-code", id: "sonnet", thinkingLevel: "medium" } as const;
	const f = fixture(t, { model: pin });
	const final = await f.adapter.inference.complete({ ...request(pin), purpose: "user" });
	assert.equal(final.provider, pin.provider); assert.equal(final.model, pin.id); assert.equal(f.calls.length, 1);
	assert.equal(f.calls[0]!.background, false);
	assert.equal(f.calls[0]!.options.apiKey, undefined); assert.equal(f.calls[0]!.options.sessionId, undefined);
	f.removeKey();
	await assert.rejects(f.adapter.inference.complete(request(pin)), /Claude Code is unavailable.*Settings/);
	assert.equal(f.calls.length, 1, "unavailable CLI never dispatches or falls back to an API provider");
});

const cliEvent = (event: object) => JSON.stringify({ type: "stream_event", event });
const cliStart = cliEvent({ type: "message_start", message: { usage: {} } });
const cliReply = JSON.stringify({ fake: "reply" });
function cliCall(id: string, name = "lookup", args: object = {}, wait = true) {
	return [cliStart,
		cliEvent({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name: `mcp__learnharness__${name}`, input: {} } }),
		cliEvent({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(args) } }),
		cliEvent({ type: "content_block_stop", index: 0 }),
		cliEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
		cliEvent({ type: "message_stop" }),
		JSON.stringify({ fake: wait ? "call" : "start-call", id, name, arguments: args }),
	];
}

/** A stand-in CLI: the first child follows the scenario, later children just reply. */
function claudeFixture(t: TestContext, first: string[]) {
	const directory = mkdtempSync(join(tmpdir(), "lh-plugin-claude-test-"));
	const pin = { provider: CLAUDE_CODE_PROVIDER, id: "sonnet", thinkingLevel: "medium" } as const;
	const model = CLAUDE_CODE_MODELS.find((candidate) => candidate.id === pin.id)!;
	const calls: { child: ChildProcessWithoutNullStreams; closed: Promise<void>; input: string }[] = [];
	const activation = new AbortController();
	t.after(async () => {
		activation.abort();
		for (const { child, closed } of calls) {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
			await closed;
		}
		rmSync(directory, { recursive: true, force: true });
	});
	const stream = createClaudeCodeStreamFunction((args, options) => {
		const scenario = join(directory, `scenario-${calls.length}.jsonl`);
		const input = join(directory, `input-${calls.length}.jsonl`);
		writeFileSync(scenario, (calls.length ? [cliReply] : first).join("\n") + "\n");
		const child = spawn(process.execPath, [fileURLToPath(new URL("./fixtures/claude-code/fake-claude.mjs", import.meta.url)), ...args], {
			cwd: options.cwd, env: { ...options.env, NODE_ENV: "test", FAKE_CLAUDE_SCENARIO: scenario, FAKE_CLAUDE_STDIN: input },
			stdio: ["pipe", "pipe", "pipe", "ipc"],
		}) as ChildProcessWithoutNullStreams;
		const closed = new Promise<void>(resolve => { child.once("close", () => resolve()); });
		calls.push({ child, closed, input });
		return child;
	});
	const models = createModels();
	models.setProvider(createClaudeCodeProvider(stream));
	const engineForSpec = () => ({ model, level: "medium" as const, streamFn: models.streamSimple.bind(models) });
	const { engineFor } = createPluginInference({ signal: activation.signal, dataDirectory: directory }, {
		catalog: () => listing(pin), providerKeyPresent: () => true, engineForSpec,
	});
	const agents = () => createPluginAgentService({ store: createPluginAgentRecordStore(join(directory, "agents")), engineFor, signal: activation.signal });
	const workers = () => createPluginWorkerService({ store: createPluginTaskRecordStore(join(directory, "tasks")), engineFor, signal: activation.signal });
	return { pin, calls, agents, workers };
}

async function agentSettled(service: PluginAgentService, id: string, signal: AbortSignal): Promise<PluginAgentSnapshot> {
	signal.throwIfAborted();
	let unsubscribe: (() => void) | undefined;
	let cancel!: () => void;
	try {
		return await new Promise<PluginAgentSnapshot>((resolve, reject) => {
			cancel = () => reject(signal.reason);
			signal.addEventListener("abort", cancel, { once: true });
			unsubscribe = service.subscribe(id, snapshot => { if (snapshot.status !== "running") resolve(snapshot); });
		});
	} finally {
		unsubscribe?.();
		signal.removeEventListener("abort", cancel);
	}
}

const lookup = { name: "lookup", label: "Lookup", description: "Fixture", parameters: Type.Object({}) };
const found = { content: [{ type: "text" as const, text: "Found" }], details: null };

test("a plugin agent keeps one Claude process across tool steps", { timeout: 15_000 }, async (t) => {
	const f = claudeFixture(t, [...cliCall("first"), ...cliCall("second"), cliReply]);
	const service = f.agents();
	let executions = 0;
	service.register({ id: "helper", instructions: "Fixture", model: f.pin, tools: [{ ...lookup, execute: async () => { executions++; return found; } }] });
	const { id } = service.create("helper");
	await service.send(id, "Go", { requestId: "one" });
	const result = await agentSettled(service, id, t.signal);
	assert.equal(result.status, "idle");
	assert.equal(executions, 2);
	assert.equal(f.calls.length, 1);
	await f.calls[0]!.closed;
	assert.match(JSON.stringify(result.messages.at(-1)), /Found \| Found/);
});

test("a plugin agent closes Claude at a learner pause and replays the answer in a fresh child", { timeout: 15_000 }, async (t) => {
	const f = claudeFixture(t, cliCall("ask"));
	const service = f.agents();
	service.register({ id: "helper", instructions: "Fixture", model: f.pin, tools: [{ ...lookup, kind: "input" }] });
	const { id } = service.create("helper");
	await service.send(id, "Go", { requestId: "one" });
	assert.equal((await agentSettled(service, id, t.signal)).status, "waiting");
	assert.equal(f.calls.length, 1);
	await f.calls[0]!.closed;
	await service.answer(id, "ask", "Learner answer", { requestId: "two" });
	assert.equal((await agentSettled(service, id, t.signal)).status, "idle");
	assert.equal(f.calls.length, 2);
	await f.calls[1]!.closed;
	assert.match(readFileSync(f.calls[1]!.input, "utf8"), /\[tool result mcp__learnharness__lookup\].*Learner answer/);
});

test("Claude's failure after an admitted plugin tool is visible only to that run", { timeout: 15_000 }, async (t) => {
	for (const endRun of [false, true]) await t.test(endRun ? "pause then run again" : "continue the same run", async (t) => {
		const f = claudeFixture(t, [...cliCall("one", "lookup", {}, false), JSON.stringify({ fake: "wait-for-message" }), cliStart]);
		const service = f.agents();
		let executions = 0;
		service.register({ id: "helper", instructions: "Fixture", model: f.pin, tools: [{ ...lookup, endRun, execute: async () => {
			executions++;
			const { child, closed } = f.calls[0]!;
			child.send("emit an unexpected next response while waiting for the result");
			await closed; // Force the CLI's failure and close to precede the tool's return.
			return found;
		} }] });
		const { id } = service.create("helper");
		await service.send(id, "Go", { requestId: "one" });
		const result = await agentSettled(service, id, t.signal);
		assert.equal(f.calls.length, 1);
		if (endRun) {
			assert.equal(result.status, "idle");
			await service.run(id, { requestId: "two" });
			assert.equal((await agentSettled(service, id, t.signal)).status, "idle");
			assert.equal(f.calls.length, 2);
			await f.calls[1]!.closed;
			assert.match(readFileSync(f.calls[1]!.input, "utf8"), /\[tool result mcp__learnharness__lookup\].*Found/);
		} else {
			assert.equal(result.status, "error");
			assert.match(result.error ?? "", /moved on while harness tool calls were waiting/);
		}
		assert.equal(executions, 1, "fresh replay must not execute a settled tool again");
	});
});

test("a managed worker reuses Claude through submit_result and retires it without another model request", { timeout: 15_000 }, async (t) => {
	const f = claudeFixture(t, [...cliCall("first"), ...cliCall("second"), ...cliCall("submit", "submit_result", { result: "Done" })]);
	const service = f.workers();
	let executions = 0;
	service.register({ id: "helper", instructions: "Fixture", resultSchema: Type.String(), tools: () => [{ ...lookup, execute: async () => { executions++; return found; } }] });
	const { id } = service.start("helper", { requestId: "one", input: null, prompt: "Go", purpose: "background", model: f.pin });
	assert.deepEqual(await service.wait(id, t.signal), { id, status: "succeeded", result: "Done" });
	assert.equal(executions, 2);
	assert.equal(f.calls.length, 1);
	await f.calls[0]!.closed;
});

test("cancelling a managed worker retires Claude while a tool is blocked", { timeout: 15_000 }, async (t) => {
	const f = claudeFixture(t, [...cliCall("first"), cliReply]);
	const service = f.workers();
	const entered = deferred(), release = deferred();
	t.after(() => release.resolve());
	service.register({ id: "helper", instructions: "Fixture", resultSchema: Type.String(), tools: () => [{ ...lookup, execute: async () => {
		entered.resolve(); await release.promise; return found;
	} }] });
	const { id } = service.start("helper", { requestId: "one", input: null, prompt: "Go", purpose: "background", model: f.pin });
	await entered.promise;
	const { child, closed } = f.calls[0]!;
	assert.equal(child.killed, false, "the process should still be parked inside the tool");
	service.cancel(id);
	assert.equal((await service.wait(id, t.signal)).status, "cancelled");
	await closed;
	assert.equal(f.calls.length, 1);
});
