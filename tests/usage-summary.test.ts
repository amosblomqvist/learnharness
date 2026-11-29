import assert from "node:assert/strict";
import { it } from "node:test";
import { summarizeUsage } from "../components/usage-summary.ts";
import type { TurnUsage } from "../src/core/index.ts";

const now = new Date("2026-11-29T12:00:00Z");
const turn = (id: string, at: string, tokens = 1000): TurnUsage => ({
	id, messageId: `m-${id}`, at, model: "anthropic:claude-opus-5-5",
	steps: [{ inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }],
} as unknown as TurnUsage);

it("totals the week and the month by each turn's time", () => {
	const s = summarizeUsage([{
		chatId: "a", title: "Gradient descent",
		turns: [turn("t1", "2026-11-28T00:00:00Z"), turn("t2", "2026-11-10T00:00:00Z"), turn("t3", "2026-09-01T00:00:00Z")],
		pricing: { cost: 6, unpriced: 0, turnCosts: { t1: 1, t2: 2, t3: 3 } },
	}], now);
	assert.equal(s.week, 1);
	assert.equal(s.month, 3);
	assert.deepEqual(s.sessions, [{ chatId: "a", title: "Gradient descent", tokens: 3000, cost: 6 }]);
});

it("unpriced spend stays null (shown as —), never $0", () => {
	const s = summarizeUsage([{ chatId: "b", title: "CLI session", turns: [turn("x", "2026-11-28T00:00:00Z")], pricing: { cost: 0, unpriced: 1, turnCosts: { x: null } } }], now);
	assert.equal(s.week, null);
	assert.equal(s.month, null);
	assert.equal(s.sessions[0]!.cost, null);
});
