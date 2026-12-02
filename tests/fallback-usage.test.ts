/**
 * A server-side model fallback is billed as two attempts (the declined one at its model's rates, the
 * served one at the fallback's). The patched Pi adapter exposes both on `usage.lhFallback`; every
 * place that saves a call goes through core/fallback-usage.ts, and read-time pricing prices each step
 * with its own model. Rates come from the Pi catalog; nothing is hard-coded.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calculateCost, type Usage } from "@earendil-works/pi-ai";
import { piModels } from "../src/agent/models.ts";
import type { ChatRecord, TurnUsage } from "../src/core/contracts.ts";
import { sessionCacheReadShare, sessionWriteAmortization } from "../src/core/prices.ts";
import { accumulateJobUsage } from "../src/core/contracts/jobs.ts";
import { billedCalls, callUsageSteps, jobUsageSteps, usageFallback } from "../src/core/fallback-usage.ts";
import { callCost, jobCost, sessionCost, turnCost } from "../src/server/pricing.ts";

const TURN = "anthropic:claude-fable-5-2";
const fable = piModels().getModel("anthropic", "claude-fable-5-2")!;
const opusRates = (fable.compat as { allowedFallbackModels?: Array<{ model: string; cost: typeof fable.cost }> } | undefined)
	?.allowedFallbackModels?.find((entry) => entry.model === "claude-opus-5")?.cost;
const opus = { ...fable, id: "claude-opus-5", cost: opusRates! };

const served = { input: 1500, output: 300, cacheRead: 4000, cacheWrite: 700, cacheWrite1h: 200 };
const declined = { model: "claude-fable-5-2", input: 900, output: 80, cacheRead: 2000, cacheWrite: 500, cacheWrite1h: 100 };
const usageOf = (extra: Record<string, unknown> = {}): Usage => ({
	...served, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, ...extra,
});
const priceOf = (model: typeof fable, tokens: typeof served) => calculateCost(model, { ...tokens, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }).total;
const fallbackUsage = usageOf({ lhFallback: { served: "claude-opus-5", declined: [declined] } });
const turnOf = (steps: TurnUsage["steps"]): TurnUsage => ({ id: "t1", messageId: "m1", at: "2026-01-01T00:00:00.000Z", model: TURN, steps });

describe("core/fallback-usage", () => {
	it("catalog: Fable 5.2 lists Opus 5 at different rates", () => {
		assert.ok(opusRates);
		assert.notEqual(opusRates.output, fable.cost.output);
	});

	it("an ordinary call is one step with no model and no marker", () => {
		assert.deepEqual(callUsageSteps(usageOf({ reasoning: 7 }), TURN), [{
			inputTokens: 1500, outputTokens: 300, cacheReadTokens: 4000, cacheWriteTokens: 700, cacheWrite1hTokens: 200, reasoningTokens: 7,
		}]);
		assert.deepEqual(callUsageSteps({ ...usageOf(), cacheWrite1h: undefined }, TURN)[0]!.cacheWrite1hTokens, 0);
		assert.equal(usageFallback(usageOf()), undefined);
	});

	it("a fallback call is the declined attempt, then the served call with its own model", () => {
		const steps = callUsageSteps(fallbackUsage, TURN);
		assert.deepEqual(steps, [
			{ inputTokens: 900, outputTokens: 80, cacheReadTokens: 2000, cacheWriteTokens: 500, cacheWrite1hTokens: 100, reasoningTokens: 0, model: "anthropic:claude-fable-5-2", fallbackDeclined: true },
			{ inputTokens: 1500, outputTokens: 300, cacheReadTokens: 4000, cacheWriteTokens: 700, cacheWrite1hTokens: 200, reasoningTokens: 0, model: "anthropic:claude-opus-5" },
		]);
	});

	it("the served model is set only when it differs from the turn's; declined steps always carry theirs", () => {
		const same = callUsageSteps(usageOf({ lhFallback: { served: "claude-fable-5-2", declined: [declined] } }), TURN);
		assert.equal(same[1]!.model, undefined);
		assert.equal(same[0]!.model, TURN);
		const none = callUsageSteps(usageOf({ lhFallback: { served: "claude-opus-5", declined: [] } }), TURN);
		assert.equal(none.length, 1);
		assert.equal(none[0]!.model, "anthropic:claude-opus-5");
		assert.equal(none[0]!.fallbackDeclined, undefined);
	});

	it("ignores a malformed record instead of inventing steps", () => {
		for (const bad of [null, "x", { declined: "no" }, { declined: [{ model: "", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 }] }, { declined: [{ model: "m", input: -1, output: 1, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 }] }]) {
			assert.equal(usageFallback(usageOf({ lhFallback: bad })), undefined, JSON.stringify(bad));
			assert.equal(callUsageSteps(usageOf({ lhFallback: bad }), TURN).length, 1);
		}
		assert.equal(billedCalls(usageOf(), "no-colon").length, 1);
		assert.equal(billedCalls(fallbackUsage, "bare-model")[1]!.model, "claude-opus-5");
	});

	it("prices the served call at the fallback's rates and the declined attempt at the requested model's: the sum Anthropic bills", () => {
		const steps = callUsageSteps(fallbackUsage, TURN);
		const expected = priceOf(opus, served) + priceOf(fable, declined);
		assert.ok(Math.abs(turnCost(turnOf(steps))! - expected) < 1e-12);
		assert.ok(Math.abs(callCost(steps[1]!, TURN)! - priceOf(opus, served)) < 1e-12);
		assert.ok(Math.abs(callCost(steps[0]!, TURN)! - priceOf(fable, declined)) < 1e-12);
		// Without the per-step models the turn would be priced at Fable for both: a different number.
		assert.notEqual(turnCost(turnOf(steps.map(({ model: _model, fallbackDeclined: _declined, ...rest }) => rest))), turnCost(turnOf(steps)));
		// The session fold agrees, and a step with an unknown model keeps the turn unpriced (never $0).
		const record = { turns: [turnOf(steps)] } as Pick<ChatRecord, "turns">;
		assert.ok(Math.abs(sessionCost(record).cost - expected) < 1e-12);
		assert.equal(turnCost(turnOf([{ ...steps[1]!, model: "anthropic:not-a-model" }])), null);
	});

	it("a step without a model prices at the turn's model, as before", () => {
		const [only] = callUsageSteps(usageOf(), TURN);
		assert.ok(Math.abs(callCost(only!, TURN)! - priceOf(fable, served)) < 1e-12);
	});

	it("the cache ratios count the declined attempt too", () => {
		const record = { turns: [turnOf(callUsageSteps(fallbackUsage, TURN))] } as Pick<ChatRecord, "turns">;
		const prompt = (served.input + served.cacheRead + served.cacheWrite) + (declined.input + declined.cacheRead + declined.cacheWrite);
		assert.equal(sessionCacheReadShare(record), (served.cacheRead + declined.cacheRead) / prompt);
		assert.equal(sessionWriteAmortization(record), (served.cacheRead + declined.cacheRead) / (served.cacheWrite + declined.cacheWrite));
	});

	it("jobs fold the declined attempt and the served call as separate priced calls", () => {
		const steps = jobUsageSteps(fallbackUsage, TURN);
		assert.equal(steps.length, 2);
		assert.equal(steps[0]!.fallbackDeclined, true);
		assert.equal(steps[0]!.model, "anthropic:claude-fable-5-2");
		assert.equal(steps[1]!.model, "anthropic:claude-opus-5");
		const total = steps.reduce((acc, step) => accumulateJobUsage(acc, TURN, step), undefined as ReturnType<typeof accumulateJobUsage> | undefined)!;
		assert.equal(total.steps, 2);
		assert.equal(total.calls?.length, 2);
		assert.equal(total.calls?.[0]?.fallbackDeclined, true);
		assert.equal(total.lastStep?.model, "anthropic:claude-opus-5", "the served call stays the last step");
		assert.equal(total.inputTokens, served.input + declined.input);
		assert.ok(Math.abs(jobCost({ usage: total })! - (priceOf(opus, served) + priceOf(fable, declined))) < 1e-12);
	});
});
