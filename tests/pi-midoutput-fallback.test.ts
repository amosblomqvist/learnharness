/**
 * Mid-output server-side model fallback (plan 8b). Anthropic can hand a Fable turn to its fallback
 * model after output began; pi-ai 1.7.0 threw "unsupported mid-output model fallback", and
 * scripts/patch-pi.mjs (postinstall) patches its adapter to continue instead.
 *
 * The adapter cases drive the REAL installed (patched) adapter through the app's engine with SSE
 * streams built in Anthropic's documented wire shape (the `fallback` block and `usage.iterations` as
 * typed by @anthropic-ai/sdk 0.129.0, which Pi pins). Credentials are fixtures and fetch is CLOSED:
 * the only transport is the fake passed to the adapter. The script cases run the CLI on temp copies.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { normalizeContext, type AssistantMessage, type AssistantMessageEvent, type Context } from "@earendil-works/pi-ai";
import { piEngineForSpec } from "../src/agent/models.ts";
import { callUsageSteps } from "../src/core/fallback-usage.ts";
import { projectView } from "../src/core/view.ts";
import { callCost } from "../src/server/pricing.ts";
import { MARKER, MARKER_V1, PI_ADAPTER, patchPiSource, patchPiSourceV1, unpatchPiSource } from "../scripts/patch-pi.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(ROOT, "scripts", "patch-pi.mjs");
const INSTALLED = path.join(ROOT, PI_ADAPTER);
const FABLE = "claude-fable-5-2";
const FABLE_5 = "claude-fable-5";
const OPUS_4_8 = "claude-opus-4-8";
const OPUS = "claude-opus-5";

type Rates = { input: number; output: number; cacheRead: number; cacheWrite: number };
type SseEvent = { type: string } & Record<string, unknown>;
type Engine = ReturnType<typeof piEngineForSpec>;

const fallbackRates = (engine: Engine, model: string) =>
	(engine.model.compat as { allowedFallbackModels?: Array<{ model: string; cost: Rates }> } | undefined)
		?.allowedFallbackModels?.find((fallback) => fallback.model === model)?.cost;

const engine = piEngineForSpec({ provider: "anthropic", id: FABLE, thinkingLevel: "high" });
const fableRates: Rates = engine.model.cost;
const opusRates = fallbackRates(engine, OPUS);

// --- Anthropic SSE fixtures -------------------------------------------------------------------

/** One attempt's token usage. Every attempt below has its own numbers, so no assertion can pass on
 *  the wrong attempt's tokens or rates. */
interface AttemptUsage {
	input_tokens: number;
	output_tokens: number;
	cache_read_input_tokens: number;
	cache_creation_input_tokens: number;
	cache_creation: { ephemeral_5m_input_tokens: number; ephemeral_1h_input_tokens: number } | null;
}
/** Top-level usage covers only the attempt that produced the message (the fallback's). */
const SERVED: AttemptUsage = {
	input_tokens: 1500, output_tokens: 300, cache_read_input_tokens: 4000, cache_creation_input_tokens: 700,
	cache_creation: { ephemeral_5m_input_tokens: 500, ephemeral_1h_input_tokens: 200 },
};
/** The requested model's attempt that declined mid-output; message_start reports its input side. */
const DECLINED: AttemptUsage = {
	input_tokens: 900, output_tokens: 80, cache_read_input_tokens: 2000, cache_creation_input_tokens: 500,
	cache_creation: { ephemeral_5m_input_tokens: 400, ephemeral_1h_input_tokens: 100 },
};

const messageStart = (model: string, usage: AttemptUsage = { ...DECLINED, output_tokens: 1 }): SseEvent => ({
	type: "message_start",
	message: { id: "msg_fixture", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage },
});
const start = (index: number, contentBlock: Record<string, unknown>): SseEvent => ({ type: "content_block_start", index, content_block: contentBlock });
const delta = (index: number, value: Record<string, unknown>): SseEvent => ({ type: "content_block_delta", index, delta: value });
const stop = (index: number): SseEvent => ({ type: "content_block_stop", index });
const thinking = (index: number, text: string, signature: string, open = false): SseEvent[] => [
	start(index, { type: "thinking", thinking: "", signature: "" }),
	delta(index, { type: "thinking_delta", thinking: text }),
	delta(index, { type: "signature_delta", signature }),
	...(open ? [] : [stop(index)]),
];
const redactedThinking = (index: number): SseEvent[] => [start(index, { type: "redacted_thinking", data: "opaque-declined" }), stop(index)];
const toolUse = (index: number, id: string, json: string, open = false): SseEvent[] => [
	start(index, { type: "tool_use", id, name: "quiz", input: {} }),
	delta(index, { type: "input_json_delta", partial_json: json }),
	...(open ? [] : [stop(index)]),
];
const text = (index: number, value: string, open = false): SseEvent[] => [
	start(index, { type: "text", text: "" }),
	delta(index, { type: "text_delta", text: value }),
	...(open ? [] : [stop(index)]),
];
const fallback = (index: number, from = FABLE, to = OPUS): SseEvent[] => [
	start(index, { type: "fallback", from: { model: from }, to: { model: to }, trigger: { type: "refusal", category: null } }),
	stop(index),
];
const declinedEntry = (model: string, usage: AttemptUsage) => ({ type: "message", model, ...usage });
const servedEntry = (model: string) => ({ type: "fallback_message", model, ...SERVED });
/** The default iterations of a Fable 5.2 → Opus 5 turn: the declined attempt, then the served one. */
const ITERATIONS = [declinedEntry(FABLE, DECLINED), servedEntry(OPUS)];
const end = (usage: Record<string, unknown> = { ...SERVED, iterations: ITERATIONS }): SseEvent[] => [
	{ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
	{ type: "message_stop" },
];

// --- driving the adapter ----------------------------------------------------------------------

interface Run { message: AssistantMessage; events: AssistantMessageEvent[]; body: Record<string, unknown> }

async function run(events: SseEvent[], using: Engine = engine, history: Context["messages"] = [{ role: "user", content: "这连线题看不懂啊", timestamp: 1 }]): Promise<Run> {
	const bodies: Record<string, unknown>[] = [];
	const fakeFetch: typeof fetch = async (input, init) => {
		const request = new Request(input, init);
		assert.equal(new URL(request.url).origin, "https://api.anthropic.com");
		assert.equal(bodies.length, 0, "one request per turn");
		bodies.push(JSON.parse(await request.text()) as Record<string, unknown>);
		const data = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
		return new Response(data, { status: 200, headers: { "content-type": "text/event-stream" } });
	};
	const previousEnv = process.env;
	const previousFetch = globalThis.fetch;
	globalThis.fetch = async () => { throw new Error("CLOSED: unexpected fetch"); };
	process.env = { NODE_ENV: "test", HOME: "/nonexistent/pi-midoutput-fallback-home", ANTHROPIC_API_KEY: "fixture-not-a-key" };
	try {
		const context = normalizeContext({
			systemPrompt: "You teach.",
			messages: history,
		} as Context);
		const stream = using.streamFn(using.model, context as never, { apiKey: "fixture-not-a-key", fetch: fakeFetch } as never);
		const seen: AssistantMessageEvent[] = [];
		// Each event's partial is the live message; snapshot its content when the event is read.
		for await (const event of stream) {
			const partial = "partial" in event ? event.partial : undefined;
			seen.push(partial ? { ...event, partial: { ...partial, content: structuredClone(partial.content) } } as AssistantMessageEvent : event);
		}
		const message = await stream.result();
		assert.equal(bodies.length, 1);
		return { message, events: seen, body: bodies[0]! };
	} finally {
		process.env = previousEnv;
		globalThis.fetch = previousFetch;
	}
}

type Cost = { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };

/** Anthropic's rates for one attempt; a 1h cache write costs twice the base input rate. */
function priced(rates: Rates, usage: AttemptUsage): Cost {
	const long = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
	const cost = {
		input: rates.input * usage.input_tokens / 1_000_000,
		output: rates.output * usage.output_tokens / 1_000_000,
		cacheRead: rates.cacheRead * usage.cache_read_input_tokens / 1_000_000,
		cacheWrite: (rates.cacheWrite * (usage.cache_creation_input_tokens - long) + rates.input * 2 * long) / 1_000_000,
		total: 0,
	};
	cost.total = cost.input + cost.output + cost.cacheRead + cost.cacheWrite;
	return cost;
}

function sum(...costs: Cost[]): Cost {
	const total: Cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
	for (const cost of costs) for (const key of Object.keys(total) as Array<keyof Cost>) total[key] += cost[key];
	return total;
}

function assertCost(message: AssistantMessage, expected: Cost) {
	for (const key of ["input", "output", "cacheRead", "cacheWrite", "total"] as const) {
		const actual = message.usage.cost[key];
		assert.ok(Math.abs(actual - expected[key]) < 1e-12, `cost.${key}: ${actual} != ${expected[key]}`);
	}
}

/** Tokens are always the served attempt's top-level numbers (context accounting reads them). */
function assertServedTokens(message: AssistantMessage) {
	assert.equal(message.usage.input, SERVED.input_tokens);
	assert.equal(message.usage.output, SERVED.output_tokens);
	assert.equal(message.usage.cacheRead, SERVED.cache_read_input_tokens);
	assert.equal(message.usage.cacheWrite, SERVED.cache_creation_input_tokens);
	assert.equal(message.usage.cacheWrite1h, SERVED.cache_creation!.ephemeral_1h_input_tokens);
}

const declinedAttempt = (model: string, usage: AttemptUsage) => ({
	model, input: usage.input_tokens, output: usage.output_tokens, cacheRead: usage.cache_read_input_tokens,
	cacheWrite: usage.cache_creation_input_tokens, cacheWrite1h: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
});
const fallbackOf = (message: AssistantMessage) => (message.usage as { lhFallback?: unknown }).lhFallback;
const seamsOf = (message: AssistantMessage) => (message as { lhSeams?: number[] }).lhSeams;

function assertNoError(result: Run) {
	assert.equal(result.message.errorMessage, undefined);
	assert.equal(result.message.stopReason, "stop");
	assert.equal(result.events.some((event) => event.type === "error"), false);
}

/** [type, contentIndex] of the events from the last text_start on, without the final `done`. */
function tailFromLastTextStart(result: Run) {
	const tail = result.events.slice(result.events.findLastIndex((event) => event.type === "text_start"));
	return tail.filter((event) => event.type !== "done").map((event) => [event.type, "contentIndex" in event ? event.contentIndex : -1]);
}

describe("Pi Anthropic adapter: mid-output model fallback (patched)", () => {
	it("the installed adapter carries the patch and the catalog pins Fable 5.2's fallback", () => {
		const installed = readFileSync(INSTALLED, "utf8");
		assert.ok(installed.includes(MARKER), `pi-ai is not patched: run node scripts/patch-pi.mjs (${INSTALLED})`);
		assert.equal(patchPiSource(installed), undefined, "every patched edit is present exactly once");
		assert.ok(opusRates, "Fable 5.2 lists claude-opus-5 as an allowed fallback with its own rates");
		for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) assert.notEqual(opusRates[key], fableRates[key], key);
	});

	it("thinking (Fable) → fallback → thinking + text (Opus): drops the declined thinking, answers as Opus at Opus rates", async () => {
		const result = await run([
			messageStart(FABLE),
			...thinking(0, "fable reasoning", "sig-fable"),
			...fallback(1),
			...thinking(2, "opus reasoning", "sig-opus"),
			...text(3, "Opus answer."),
			...end(),
		]);
		assertNoError(result);
		assert.equal(result.body.model, FABLE);
		assert.deepEqual(result.body.fallbacks, [{ model: OPUS }]);
		assert.deepEqual(result.message.content, [
			{ type: "thinking", thinking: "opus reasoning", thinkingSignature: "sig-opus" },
			{ type: "text", text: "Opus answer." },
		]);
		assert.equal(result.message.model, FABLE);
		assert.equal(result.message.responseModel, OPUS);
		// Tokens stay the served attempt's; the declined attempt is added to the cost at Fable's rates.
		assertServedTokens(result.message);
		assertCost(result.message, sum(priced(opusRates!, SERVED), priced(fableRates, DECLINED)));
		// The declined attempt and the served model are exposed for the app's own accounting; the seam
		// is where the fallback model's output begins (its thinking is the first block after it).
		assert.deepEqual(fallbackOf(result.message), { served: OPUS, declined: [declinedAttempt(FABLE, DECLINED)] });
		assert.deepEqual(seamsOf(result.message), [0]);
		// Streaming bookkeeping: blocks after the boundary index into the pruned content.
		const afterBoundary = result.events.filter((event) => event.type === "thinking_start" || event.type === "text_start").slice(1);
		assert.deepEqual(afterBoundary.map((event) => [event.type, "contentIndex" in event ? event.contentIndex : -1]), [["thinking_start", 0], ["text_start", 1]]);
		// Partials are read after their push, so only check what holds from the boundary on.
		for (const event of result.events.slice(result.events.indexOf(afterBoundary[0]!))) {
			if ("partial" in event) assert.ok(!JSON.stringify(event.partial.content).includes("fable reasoning"), `${event.type} still shows the declined thinking`);
		}
		const ends = result.events.filter((event) => event.type === "thinking_end");
		assert.deepEqual(ends.map((event) => event.type === "thinking_end" ? [event.contentIndex, event.content] : []), [[0, "fable reasoning"], [0, "opus reasoning"]]);
	});

	it("without usage.iterations the cost is the served attempt at the fallback model's rates", async () => {
		const result = await run([
			messageStart(FABLE),
			...thinking(0, "fable reasoning", "sig-fable"),
			...fallback(1),
			...thinking(2, "opus reasoning", "sig-opus"),
			...text(3, "Opus answer."),
			...end({ ...SERVED }),
		]);
		assertNoError(result);
		assert.equal(result.message.responseModel, OPUS);
		assertServedTokens(result.message);
		assertCost(result.message, priced(opusRates!, SERVED));
		assert.deepEqual(fallbackOf(result.message), { served: OPUS, declined: [] });
	});

	it("a message_delta without input_tokens (a proxy) never bills the declined attempt twice", async () => {
		const result = await run([
			messageStart(FABLE),
			...thinking(0, "fable reasoning", "sig-fable"),
			...fallback(1),
			...text(2, "Opus answer."),
			...end({ output_tokens: SERVED.output_tokens, iterations: ITERATIONS }),
		]);
		assertNoError(result);
		assert.equal(result.message.responseModel, OPUS);
		// Pi keeps message_start's input side (the declined attempt's); it is priced once, at Opus rates.
		assert.equal(result.message.usage.input, DECLINED.input_tokens);
		assert.equal(result.message.usage.output, SERVED.output_tokens);
		assertCost(result.message, priced(opusRates!, { ...DECLINED, output_tokens: SERVED.output_tokens }));
		assert.deepEqual(fallbackOf(result.message), { served: OPUS, declined: [] });
	});

	it("text (Fable) → fallback → text (Opus): keeps both text blocks in order", async () => {
		const result = await run([
			messageStart(FABLE),
			...text(0, "The two resistors are in "),
			...fallback(1),
			...text(2, "series, so their resistances add."),
			...end(),
		]);
		assertNoError(result);
		assert.deepEqual(result.message.content, [
			{ type: "text", text: "The two resistors are in " },
			{ type: "text", text: "series, so their resistances add." },
		]);
		assert.equal(result.message.responseModel, OPUS);
		assertCost(result.message, sum(priced(opusRates!, SERVED), priced(fableRates, DECLINED)));
		// The seam sits between the two texts: the fallback's output begins at content index 1, and the
		// streaming partials carry it from the moment the fallback block arrived.
		assert.deepEqual(seamsOf(result.message), [1]);
		const secondStart = result.events.find((event) => event.type === "text_start" && event.contentIndex === 1);
		assert.deepEqual(secondStart && "partial" in secondStart ? seamsOf(secondStart.partial) : undefined, [1]);
	});

	it("drops the declined redacted thinking and tool call, so the declined model's tool never runs", async () => {
		const result = await run([
			messageStart(FABLE),
			...redactedThinking(0),
			...toolUse(1, "toolu_declined", "{\"question\":1}"),
			...fallback(2),
			...text(3, "Opus answer."),
			...end(),
		]);
		assertNoError(result);
		assert.deepEqual(result.message.content, [{ type: "text", text: "Opus answer." }]);
		assert.equal(result.message.responseModel, OPUS);
		assertCost(result.message, sum(priced(opusRates!, SERVED), priced(fableRates, DECLINED)));
		assert.deepEqual(seamsOf(result.message), [0]);
	});

	it("keeps open-block bookkeeping consistent: a kept block still open at the boundary is re-pointed, a dropped one is forgotten", async () => {
		const result = await run([
			messageStart(FABLE),
			...text(0, "First, "),
			...thinking(1, "fable reasoning", "sig-fable", true),
			...text(2, "then ", true),
			...fallback(3),
			...text(4, "the answer."),
			delta(1, { type: "thinking_delta", thinking: " late" }),
			stop(1),
			delta(2, { type: "text_delta", text: "more " }),
			stop(2),
			...end(),
		]);
		assertNoError(result);
		assert.deepEqual(result.message.content, [
			{ type: "text", text: "First, " },
			{ type: "text", text: "then more " },
			{ type: "text", text: "the answer." },
		]);
		// From the fallback model's block on: the late events for the declined thinking emit nothing.
		assert.deepEqual(tailFromLastTextStart(result), [["text_start", 2], ["text_delta", 2], ["text_end", 2], ["text_delta", 1], ["text_end", 1]]);
	});

	it("a declined tool call still open at the boundary emits nothing afterwards", async () => {
		const result = await run([
			messageStart(FABLE),
			...text(0, "Let me pose one. "),
			...toolUse(1, "toolu_open", "{\"question\":", true),
			...fallback(2),
			...text(3, "Opus answer."),
			delta(1, { type: "input_json_delta", partial_json: "1}" }),
			stop(1),
			...end(),
		]);
		assertNoError(result);
		assert.deepEqual(result.message.content, [
			{ type: "text", text: "Let me pose one. " },
			{ type: "text", text: "Opus answer." },
		]);
		assert.deepEqual(tailFromLastTextStart(result), [["text_start", 1], ["text_delta", 1], ["text_end", 1]]);
		assert.equal(result.events.some((event) => event.type === "toolcall_end"), false);
	});

	it("a second hop after the first emptied the partial still counts as mid-output (Fable 5 → Opus 4.8 → Opus 5)", async () => {
		const fable5 = piEngineForSpec({ provider: "anthropic", id: FABLE_5, thinkingLevel: "high" });
		const opus48Rates = fallbackRates(fable5, OPUS_4_8);
		const opus5Rates = fallbackRates(fable5, OPUS);
		assert.ok(opus48Rates && opus5Rates, "Fable 5 lists Opus 4.8 and Opus 5 as allowed fallbacks");
		const declinedOpus48: AttemptUsage = { input_tokens: 1100, output_tokens: 0, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0, cache_creation: null };
		const result = await run([
			messageStart(FABLE_5),
			...thinking(0, "fable reasoning", "sig-fable"),
			...fallback(1, FABLE_5, OPUS_4_8),
			...fallback(2, OPUS_4_8, OPUS),
			...text(3, "Opus answer."),
			...end({ ...SERVED, iterations: [declinedEntry(FABLE_5, DECLINED), declinedEntry(OPUS_4_8, declinedOpus48), servedEntry(OPUS)] }),
		], fable5);
		assertNoError(result);
		assert.deepEqual(result.body.fallbacks, [{ model: OPUS_4_8 }, { model: OPUS }]);
		assert.deepEqual(result.message.content, [{ type: "text", text: "Opus answer." }]);
		assert.equal(result.message.responseModel, OPUS);
		assertServedTokens(result.message);
		assertCost(result.message, sum(priced(opus5Rates, SERVED), priced(fable5.model.cost, DECLINED), priced(opus48Rates, declinedOpus48)));
		assert.deepEqual(fallbackOf(result.message), { served: OPUS, declined: [declinedAttempt(FABLE_5, DECLINED), declinedAttempt(OPUS_4_8, declinedOpus48)] });
		assert.deepEqual(seamsOf(result.message), [0]);
	});

	it("a chain that kept text across both hops records one seam per hop and prices every attempt at its own rates", async () => {
		const fable5 = piEngineForSpec({ provider: "anthropic", id: FABLE_5, thinkingLevel: "high" });
		const opus48Rates = fallbackRates(fable5, OPUS_4_8)!;
		const opus5Rates = fallbackRates(fable5, OPUS)!;
		const declinedOpus48: AttemptUsage = { input_tokens: 1100, output_tokens: 40, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0, cache_creation: null };
		const result = await run([
			messageStart(FABLE_5),
			...text(0, "One "),
			...fallback(1, FABLE_5, OPUS_4_8),
			...text(2, "two "),
			...fallback(3, OPUS_4_8, OPUS),
			...text(4, "three."),
			...end({ ...SERVED, iterations: [declinedEntry(FABLE_5, DECLINED), declinedEntry(OPUS_4_8, declinedOpus48), servedEntry(OPUS)] }),
		], fable5);
		assertNoError(result);
		assert.deepEqual(result.message.content.map((block) => block.type === "text" ? block.text : block.type), ["One ", "two ", "three."]);
		assert.deepEqual(seamsOf(result.message), [1, 2]);
		assertCost(result.message, sum(priced(opus5Rates, SERVED), priced(fable5.model.cost, DECLINED), priced(opus48Rates, declinedOpus48)));
	});

	it("resolves a declined attempt's model: the entry's, else the fallback block's from, else the requested model", async () => {
		const fable5 = piEngineForSpec({ provider: "anthropic", id: FABLE_5, thinkingLevel: "high" });
		const opus48Rates = fallbackRates(fable5, OPUS_4_8)!;
		const opus5Rates = fallbackRates(fable5, OPUS)!;
		const declinedOpus48: AttemptUsage = { input_tokens: 1100, output_tokens: 0, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0, cache_creation: null };
		const nullModel = (entry: Record<string, unknown>) => ({ ...entry, model: null });
		const result = await run([
			messageStart(OPUS, SERVED),
			...fallback(0, FABLE_5, OPUS_4_8),
			...fallback(1, OPUS_4_8, OPUS),
			...text(2, "Opus answer."),
			...end({ ...SERVED, iterations: [nullModel(declinedEntry(FABLE_5, DECLINED)), nullModel(declinedEntry(OPUS_4_8, declinedOpus48)), servedEntry(OPUS)] }),
		], fable5);
		assertNoError(result);
		assert.deepEqual((fallbackOf(result.message) as { declined: Array<{ model: string }> }).declined.map((attempt) => attempt.model), [FABLE_5, OPUS_4_8]);
		assertCost(result.message, sum(priced(opus5Rates, SERVED), priced(fable5.model.cost, DECLINED), priced(opus48Rates, declinedOpus48)));
		// No usable from-model either: the requested model's attempt.
		const bare = await run([
			messageStart(OPUS, SERVED),
			{ type: "content_block_start", index: 0, content_block: { type: "fallback", from: null, to: { model: OPUS } } },
			stop(0),
			...text(1, "Opus answer."),
			...end({ ...SERVED, iterations: [nullModel(declinedEntry(FABLE, DECLINED)), servedEntry(OPUS)] }),
		]);
		assertNoError(bare);
		assert.deepEqual((fallbackOf(bare.message) as { declined: Array<{ model: string }> }).declined.map((attempt) => attempt.model), [FABLE]);
	});

	it("iterations without a final fallback_message entry record no declined attempt; non-message entries are skipped", async () => {
		const noFinal = await run([
			messageStart(FABLE),
			...text(0, "Before. "),
			...fallback(1),
			...text(2, "After."),
			...end({ ...SERVED, iterations: [declinedEntry(FABLE, DECLINED)] }),
		]);
		assertNoError(noFinal);
		assert.equal((fallbackOf(noFinal.message) as { declined?: unknown[] } | undefined)?.declined?.length ?? 0, 0);
		const compaction = { type: "compaction", input_tokens: 5, output_tokens: 5 };
		const mixed = await run([
			messageStart(FABLE),
			...text(0, "Before. "),
			...fallback(1),
			...text(2, "After."),
			...end({ ...SERVED, iterations: [compaction, declinedEntry(FABLE, DECLINED), servedEntry(OPUS)] }),
		]);
		assertNoError(mixed);
		assert.deepEqual((fallbackOf(mixed.message) as { declined: Array<{ model: string }> }).declined.map((attempt) => attempt.model), [FABLE]);
	});

	it("a chain whose middle hop thought: the dropped thinking shifts content indexes, the earlier seam stays, the view joins every text", async () => {
		const fable5 = piEngineForSpec({ provider: "anthropic", id: FABLE_5, thinkingLevel: "high" });
		const result = await run([
			messageStart(FABLE_5),
			...text(0, "One "),
			...fallback(1, FABLE_5, OPUS_4_8),
			...thinking(2, "middle hop reasoning", "sig-mid"),
			...text(3, "two "),
			...fallback(4, OPUS_4_8, OPUS),
			...text(5, "three."),
			...end({ ...SERVED, iterations: [declinedEntry(FABLE_5, DECLINED), declinedEntry(OPUS_4_8, DECLINED), servedEntry(OPUS)] }),
		], fable5);
		assertNoError(result);
		const view = projectView([{ id: "m1", ...result.message } as never]);
		const joined = view[0]!.parts.filter((part) => part.type === "text").map((part) => part.text);
		assert.deepEqual(joined, ["One two three."]);
	});

	it("a pre-output fallback: answered as Opus, and the declined attempt (which ran and is billed) is recorded and priced at Fable rates", async () => {
		const result = await run([
			messageStart(OPUS, SERVED),
			...fallback(0),
			...text(1, "Opus answer."),
			...end({ ...SERVED, iterations: [declinedEntry(FABLE, { ...DECLINED, output_tokens: 0 }), servedEntry(OPUS)] }),
		]);
		assertNoError(result);
		assert.deepEqual(result.message.content, [{ type: "text", text: "Opus answer." }]);
		assert.equal(result.message.responseModel, OPUS);
		assertServedTokens(result.message);
		const declined = { ...DECLINED, output_tokens: 0 };
		assertCost(result.message, sum(priced(opusRates!, SERVED), priced(fableRates, declined)));
		assert.deepEqual(fallbackOf(result.message), { served: OPUS, declined: [declinedAttempt(FABLE, declined)] });
		assert.equal(seamsOf(result.message), undefined, "nothing was shown before the fallback, so no seam");
	});

	it("the app's saved steps from the adapter's message add up to the cost the adapter reports", async () => {
		const result = await run([messageStart(FABLE), ...text(0, "The two resistors are in "), ...fallback(1), ...text(2, "series."), ...end()]);
		const steps = callUsageSteps(result.message.usage, `anthropic:${FABLE}`);
		assert.deepEqual(steps.map((step) => [step.model, step.fallbackDeclined === true]), [[`anthropic:${FABLE}`, true], [`anthropic:${OPUS}`, false]]);
		const total = steps.reduce((sum, step) => sum + callCost(step, `anthropic:${FABLE}`)!, 0);
		assert.ok(Math.abs(total - result.message.usage.cost.total) < 1e-12, `${total} != ${result.message.usage.cost.total}`);
	});

	it("an ordinary turn carries neither a seam nor a fallback record", async () => {
		const result = await run([messageStart(FABLE, SERVED), ...text(0, "Fable answer."), ...end({ ...SERVED, iterations: [{ type: "message", ...SERVED }] })]);
		assertNoError(result);
		assert.equal(result.message.responseModel, undefined);
		assert.equal(fallbackOf(result.message), undefined);
		assert.equal(seamsOf(result.message), undefined);
		assertCost(result.message, priced(fableRates, SERVED));
	});

	it("never sends the seam or fallback record back: Pi's conversion reads only the content blocks", async () => {
		const first = await run([messageStart(FABLE), ...text(0, "The two resistors are in "), ...fallback(1), ...text(2, "series."), ...end()]);
		assert.deepEqual(seamsOf(first.message), [1]);
		const second = await run([messageStart(FABLE, SERVED), ...text(0, "Yes."), ...end({ ...SERVED, iterations: [{ type: "message", ...SERVED }] })], engine, [
			{ role: "user", content: "q", timestamp: 1 },
			first.message,
			{ role: "user", content: "and then?", timestamp: 3 },
		]);
		assertNoError(second);
		const echoed = (second.body.messages as Array<{ role: string; content: unknown }>).find((message) => message.role === "assistant");
		assert.deepEqual(echoed?.content, [{ type: "text", text: "The two resistors are in " }, { type: "text", text: "series." }]);
		assert.ok(!JSON.stringify(second.body).includes("lhSeams") && !JSON.stringify(second.body).includes("lhFallback"));
	});
});

describe("scripts/patch-pi.mjs", () => {
	const installed = readFileSync(INSTALLED, "utf8");
	const original = unpatchPiSource(installed)!;
	const v1 = patchPiSourceV1(original);

	function withDir(check: (dir: string) => void) {
		const dir = mkdtempSync(path.join(tmpdir(), "lh-patch-pi-"));
		try {
			check(dir);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
	function withCopy(source: string, check: (file: string) => void) {
		withDir((dir) => {
			const file = path.join(dir, "anthropic-messages.js");
			writeFileSync(file, source);
			check(file);
		});
	}
	const cli = (file: string, script = SCRIPT) => spawnSync(process.execPath, [script, file], { encoding: "utf8" });

	it("is the root postinstall", () => {
		const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
		assert.equal(pkg.scripts.postinstall, "node scripts/patch-pi.mjs");
	});

	it("patches Pi 1.7.0's source into exactly the installed file, then recognises it as patched", () => {
		assert.ok(original && !original.includes(MARKER) && !original.includes(MARKER_V1));
		assert.ok(original.includes(`throw new Error("Anthropic performed an unsupported mid-output model fallback");`));
		withCopy(original, (file) => {
			const first = cli(file);
			assert.equal(first.status, 0, first.stderr);
			assert.match(first.stdout, /: patched \(/);
			assert.equal(readFileSync(file, "utf8"), installed);
			const second = cli(file);
			assert.equal(second.status, 0, second.stderr);
			assert.match(second.stdout, /: already patched \(/);
			assert.equal(readFileSync(file, "utf8"), installed);
		});
	});

	it("upgrades an installed v1 copy in place to exactly the v2 file, and is idempotent afterwards", () => {
		assert.ok(v1.includes(MARKER_V1) && !v1.includes(MARKER));
		assert.notEqual(v1, installed);
		withCopy(v1, (file) => {
			const first = cli(file);
			assert.equal(first.status, 0, first.stderr);
			assert.match(first.stdout, /: patched \(/);
			assert.equal(readFileSync(file, "utf8"), installed);
			assert.ok(!readFileSync(file, "utf8").includes(MARKER_V1));
			const second = cli(file);
			assert.equal(second.status, 0, second.stderr);
			assert.match(second.stdout, /: already patched \(/);
			assert.equal(readFileSync(file, "utf8"), installed);
		});
	});

	it("refuses a v1 copy whose edits were changed, and leaves it alone", () => {
		const drifted = v1.replace("lhDeclinedModels.add(declinedModel);", "lhDeclinedModels.add(String(declinedModel));");
		assert.notEqual(drifted, v1);
		withCopy(drifted, (file) => {
			const result = cli(file);
			assert.equal(result.status, 1);
			assert.match(result.stderr, /marked as patched, but these edits differ: fallback block; review the Pi upgrade/);
			assert.equal(readFileSync(file, "utf8"), drifted);
		});
	});

	it("still runs when the checkout is reached through a junction or symlink", () => {
		withDir((dir) => {
			const real = path.join(dir, "real");
			mkdirSync(path.join(real, "scripts"), { recursive: true });
			copyFileSync(SCRIPT, path.join(real, "scripts", "patch-pi.mjs"));
			const link = path.join(dir, "link");
			symlinkSync(real, link, "junction");
			const file = path.join(dir, "anthropic-messages.js");
			writeFileSync(file, original);
			const result = cli(file, path.join(link, "scripts", "patch-pi.mjs"));
			assert.equal(result.status, 0, result.stderr);
			assert.match(result.stdout, /: patched \(/);
			assert.equal(readFileSync(file, "utf8"), installed);
			rmSync(link, { recursive: false, force: true });
		});
	});

	it("refuses source text it does not know and leaves the file alone", () => {
		const upgraded = original.replace("unsupported mid-output model fallback", "unsupported mid-stream model fallback");
		assert.notEqual(upgraded, original);
		withCopy(upgraded, (file) => {
			const result = cli(file);
			assert.equal(result.status, 1);
			assert.match(result.stderr, /pinned source text was not found for: fallback block; review the Pi upgrade/);
			assert.equal(readFileSync(file, "utf8"), upgraded);
		});
	});

	it("refuses a marked file whose edits differ, and a missing file", () => {
		const drifted = installed.replace("lhFallbackFrom.push(typeof declinedModel", "lhFallbackFrom.push(typeof String(declinedModel)");
		assert.notEqual(drifted, installed);
		withCopy(drifted, (file) => {
			const result = cli(file);
			assert.equal(result.status, 1);
			assert.match(result.stderr, /marked as patched, but these edits differ: fallback block; review the Pi upgrade/);
			assert.equal(readFileSync(file, "utf8"), drifted);
		});
		const missing = cli(path.join(tmpdir(), "lh-patch-pi-missing", "anthropic-messages.js"));
		assert.equal(missing.status, 1);
		assert.match(missing.stderr, /file not found; review the Pi upgrade/);
	});
});
