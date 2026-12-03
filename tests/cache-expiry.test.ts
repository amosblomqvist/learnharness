import assert from "node:assert/strict";
import { test } from "node:test";
import { expiredCacheRewrites } from "../src/core/cache-expiry.ts";
import type { TurnUsage } from "../src/core/contracts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const MIN = 60_000;
const T0 = Date.parse("2026-12-01T12:00:00Z");
let seq = 0;

function call(minute: number, read: number, write: number, over: Record<string, unknown> = {}): LhMessage {
	const { cacheWrite1h, ...rest } = over as { cacheWrite1h?: number };
	return {
		id: `a${++seq}`, role: "assistant", content: [], api: "anthropic-messages", provider: "anthropic", model: "claude-fable-5-2",
		usage: { input: 2, output: 100, cacheRead: read, cacheWrite: write, ...(cacheWrite1h !== undefined ? { cacheWrite1h } : {}), totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "toolUse", timestamp: T0 + minute * MIN, ...rest,
	} as unknown as LhMessage;
}
const user = (minute: number): LhMessage => ({ id: `u${++seq}`, role: "user", content: "answer", timestamp: T0 + minute * MIN } as LhMessage);
const marker = (customType: "compaction" | "probe-handoff", minute: number): LhMessage =>
	({ id: `m${++seq}`, role: "custom", customType, content: "", display: true, details: {}, timestamp: T0 + minute * MIN } as LhMessage);
/** The turns log names each conversation turn's FIRST assistant message. */
const turnsStartingAt = (...messages: LhMessage[]): TurnUsage[] =>
	messages.map((message, i) => ({ id: `t${i}`, messageId: message.id, at: "", model: "anthropic:claude-fable-5-2", steps: [] }));

test("hidden until the transcript holds two cached calls; then 0 is a real count", () => {
	assert.equal(expiredCacheRewrites([]), null);
	const first = call(0, 0, 40_000);
	assert.equal(expiredCacheRewrites([first, call(1, 0, 0)]), null, "uncached calls do not count");
	const second = call(2, 40_000, 500);
	assert.deepEqual(expiredCacheRewrites([first, user(1), second], turnsStartingAt(first, second)), { count: 0, tokens: 0, inFlightCount: 0, inFlightTokens: 0 });
});

test("a rewrite after the learner paused past the 5-minute TTL counts, with its written tokens", () => {
	const a = call(0, 0, 40_000), b = call(1, 40_000, 2_000);
	const c = call(12, 0, 42_500); // 11 min after b: read nothing, wrote the whole prefix
	const d = call(13, 42_500, 1_000);
	const e = call(30, 1_000, 43_000); // read < half, wrote > half, 17 min later
	const messages = [a, b, user(11), c, d, user(29), e];
	assert.deepEqual(expiredCacheRewrites(messages, turnsStartingAt(a, c, e)), { count: 2, tokens: 85_500, inFlightCount: 0, inFlightTokens: 0 });
	// An empty turns log is unknown, not "no turn starts": every expiry counts.
	assert.equal(expiredCacheRewrites(messages, [])?.count, 2);
});

test("misses inside the TTL and slow hits are not expiries", () => {
	const a = call(0, 0, 40_000);
	const inside = call(4, 0, 40_000); // a miss 4 min later: some other prefix change
	const slowHit = call(20, 40_000, 300); // 16 min later but it READ the prefix (kept warm)
	const messages = [a, user(3), inside, user(19), slowHit];
	assert.equal(expiredCacheRewrites(messages, turnsStartingAt(a, inside, slowHit))?.count, 0);
});

test("compaction and the probe→teach handoff reset the segment; so does a model change or a fallback model", () => {
	const a = call(0, 0, 40_000);
	const afterCompaction = call(20, 0, 30_000);
	const afterHandoff = call(40, 0, 50_000);
	const otherModel = call(60, 0, 50_000, { model: "claude-opus-5-5" });
	const fallback = call(80, 0, 50_000, { responseModel: "claude-opus-5" });
	const messages = [a, marker("compaction", 10), user(19), afterCompaction, marker("probe-handoff", 30), afterHandoff, user(59), otherModel, user(79), fallback];
	assert.equal(expiredCacheRewrites(messages, turnsStartingAt(a, afterCompaction, afterHandoff, otherModel, fallback))?.count, 0);
	// Same rewrite pattern within one segment does count.
	const same = call(100, 0, 50_000, { responseModel: "claude-opus-5" });
	assert.equal(expiredCacheRewrites([...messages, user(99), same], turnsStartingAt(a, afterCompaction, afterHandoff, otherModel, fallback, same))?.count, 1);
});

test("one-hour cache writes make the segment's TTL an hour", () => {
	const a = call(0, 0, 40_000, { cacheWrite1h: 40_000 });
	const b = call(30, 0, 40_000); // 30 min: inside the hour
	const c = call(100, 0, 41_000); // 70 min after b
	assert.deepEqual(expiredCacheRewrites([a, user(29), b, user(99), c], turnsStartingAt(a, b, c))?.count, 1);
});

test("aborted calls are skipped; errored calls with billed cache usage are anchors", () => {
	const a = call(0, 0, 40_000);
	const aborted = call(10, 0, 40_000, { stopReason: "aborted" });
	const errored = call(11, 0, 40_000, { stopReason: "error" });
	const retry = call(12, 40_000, 0);
	const result = expiredCacheRewrites([a, user(9), aborted, user(10.5), errored, retry], turnsStartingAt(a, aborted, errored, retry));
	assert.deepEqual(result, { count: 1, tokens: 40_000, inFlightCount: 0, inFlightTokens: 0 }, "the errored call is the rewrite; the retry read it");
});

test("plan 3.10: an expiry inside one turn (a single long response) is in-flight, not counted", () => {
	const a = call(0, 0, 40_000);
	const longGeneration = call(1, 40_000, 1_000); // streamed for 7 minutes
	const sameTurn = call(8, 0, 41_500);
	const messages = [a, user(0.5), longGeneration, sameTurn];
	assert.deepEqual(expiredCacheRewrites(messages, turnsStartingAt(a, longGeneration)), { count: 0, tokens: 0, inFlightCount: 1, inFlightTokens: 41_500 });
	assert.equal(expiredCacheRewrites(messages)?.count, 1, "without a turns log every expiry counts");
	// Keep-warm (and other non-conversation) entries never mark a turn start.
	const ping: TurnUsage = { id: "ping", kind: "keep-warm", messageId: sameTurn.id, at: "", model: "anthropic:claude-fable-5-2", steps: [] };
	assert.equal(expiredCacheRewrites(messages, [...turnsStartingAt(a, longGeneration), ping])?.inFlightCount, 1);
});
