import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionCacheReadShare, sessionWriteAmortization } from "../src/core/prices.ts";
import type { CallUsage, TurnUsage } from "../src/core/contracts.ts";

const step = (over: Partial<CallUsage> = {}): CallUsage => ({
	inputTokens: 100, outputTokens: 50, cacheReadTokens: 0,
	cacheWriteTokens: 0, reasoningTokens: 20, ...over,
});
const turn = (steps: CallUsage[], model = "fixture:model"): TurnUsage => ({
	id: "turn", messageId: "message", at: "2026-10-30T00:00:00Z", model, steps,
});

test("prompt-from-cache share weights every call by input tokens, not call percentages", () => {
	const turns = [
		turn([step({ inputTokens: 10, cacheReadTokens: 90 }), step({ inputTokens: 900 })]),
		turn([step({ inputTokens: 100, cacheReadTokens: 900 })], "unknown:unpriced"),
	];
	const before = structuredClone(turns);
	assert.equal(sessionCacheReadShare({ turns }), 990 / 2000);
	assert.deepEqual(turns, before, "the derived metric never mutates saved usage");
});

test("cache writes count once; output, reasoning and the one-hour subset do not inflate the denominator", () => {
	const turns = [turn([step({ inputTokens: 100, cacheReadTokens: 600,
		cacheWriteTokens: 300, cacheWrite1hTokens: 200, outputTokens: 50_000, reasoningTokens: 40_000 })])];
	assert.equal(sessionCacheReadShare({ turns }), 0.6);
	assert.equal(sessionCacheReadShare({ turns: [turn([step({ inputTokens: 0, cacheReadTokens: 100 })])] }), 1);
});

test("no recorded cache reads means hidden, not a fabricated zero-percent rate", () => {
	assert.equal(sessionCacheReadShare({}), null);
	assert.equal(sessionCacheReadShare({ turns: [] }), null);
	assert.equal(sessionCacheReadShare({ turns: [turn([])] }), null);
	for (const usage of [
		step({ cacheReadTokens: undefined, cacheWriteTokens: undefined }),
		step(), step({ cacheWriteTokens: 100 }), step({ inputTokens: 0 }),
	]) assert.equal(sessionCacheReadShare({ turns: [turn([usage])] }), null);
});

test("missing historical cache buckets contribute no recorded reuse, without requiring pricing or a catalog model", () => {
	assert.equal(sessionCacheReadShare({ turns: [
		turn([step({ inputTokens: 100, cacheReadTokens: undefined, cacheWriteTokens: undefined })]),
		turn([step({ inputTokens: 0, cacheReadTokens: 100, cacheWriteTokens: undefined })], "claude-code:opus"),
	] }), 0.5);
});

test("missing required input, invalid counts and overflow never produce a displayed rate", () => {
	const valid = step({ cacheReadTokens: 100 });
	assert.equal(sessionCacheReadShare({ turns: [turn([valid, step({ inputTokens: undefined })])] }), null);
	for (const field of ["inputTokens", "cacheReadTokens", "cacheWriteTokens"] as const) {
		for (const value of [-1, NaN, Infinity]) {
			assert.equal(sessionCacheReadShare({ turns: [turn([valid, step({ [field]: value })])] }), null);
		}
	}
	assert.equal(sessionCacheReadShare({ turns: [turn([step({ inputTokens: Number.MAX_VALUE, cacheReadTokens: Number.MAX_VALUE })])] }), null);
});

test("write amortization is reads per written token over the same calls (the console's Write amort.)", () => {
	const turns = [
		turn([step({ inputTokens: 4, cacheWriteTokens: 1000 }), step({ inputTokens: 2, cacheReadTokens: 1000, cacheWriteTokens: 200 })]),
		turn([step({ inputTokens: 3, cacheReadTokens: 1200, cacheWriteTokens: 300, cacheWrite1hTokens: 300 })]),
	];
	assert.equal(sessionWriteAmortization({ turns }), 2200 / 1500, "the one-hour subset is not counted twice");
	assert.equal(sessionWriteAmortization({}), null);
	assert.equal(sessionWriteAmortization({ turns: [turn([step({ cacheReadTokens: 500 })])] }), null, "no writes: hidden, not infinite");
	assert.equal(sessionWriteAmortization({ turns: [turn([step({ cacheWriteTokens: 100 }), step({ cacheReadTokens: -1 })])] }), null);
	assert.equal(sessionWriteAmortization({ turns: [turn([step({ cacheWriteTokens: 100 })])] }), 0, "writes without reads are a real 0x");
});

test("both ratios include keep-warm pings and every other recorded call (plan 3.11)", () => {
	const conversation = turn([step({ inputTokens: 10, cacheWriteTokens: 1000 })]);
	const ping: TurnUsage = { ...turn([step({ inputTokens: 2, outputTokens: 1, cacheReadTokens: 1000 })]), id: "ping", kind: "keep-warm" };
	assert.equal(sessionCacheReadShare({ turns: [conversation] }), null);
	assert.equal(sessionCacheReadShare({ turns: [conversation, ping] }), 1000 / 2012);
	assert.equal(sessionWriteAmortization({ turns: [conversation, ping] }), 1);
});
