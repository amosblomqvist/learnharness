/** Client-safe detection of prompt-cache EXPIRY rewrites, for the session
 * stats popover (feedback plan §3, "Expired rewrites"). Pure. */
import type { TurnUsage } from "./contracts.ts";
import type { LhMessage } from "./native-messages.ts";

/** The default (short) provider cache lifetime, and the 1-hour one. */
const SHORT_TTL_MS = 5 * 60_000;
const LONG_TTL_MS = 60 * 60_000;

export interface CacheExpiryStats {
	/** Rewrites of the cached prompt after it expired BETWEEN turns, while the
	 *  session waited (what keep-warm prevents). */
	count: number;
	/** Cache-write tokens of those requests. */
	tokens: number;
	/** Expiries inside one turn — the gap was a single long response or tool
	 *  run, not the learner's pause. Reported separately, never counted. */
	inFlightCount: number;
	inFlightTokens: number;
}

interface CachedCall {
	key: string;
	read: number;
	write: number;
	at: number;
	/** Wrote one-hour cache. */
	long: boolean;
}

function cachedCall(message: LhMessage): CachedCall | null {
	if (message.role !== "assistant" || message.stopReason === "aborted") return null;
	const usage = message.usage as Partial<typeof message.usage> | undefined;
	const read = usage?.cacheRead, write = usage?.cacheWrite;
	if (typeof read !== "number" || typeof write !== "number" || !Number.isFinite(read) || !Number.isFinite(write) || read < 0 || write < 0) return null;
	if (read + write <= 0 || !Number.isFinite(message.timestamp)) return null;
	// Cache entries are per model: a server-side fallback answers from its own.
	return { key: `${message.provider}:${message.responseModel ?? message.model}`, read, write, at: message.timestamp,
		long: ((usage as { cacheWrite1h?: number }).cacheWrite1h ?? 0) > 0 };
}

/**
 * Counts requests that wrote the cached prompt again because the entry had
 * expired, over the session's transcript (assistant messages carry usage,
 * the request-start timestamp and the answering model).
 *
 * Walk the cached calls in order. A segment resets at a compaction marker
 * and at the probe→teach handoff (both change the prompt prefix by design),
 * and at any change of provider/model. Within a segment, for the previous
 * cached call P and the current one C:
 * - miss:    C read < ½ of P's cached prefix (read + write) AND C wrote ≥ ½ of it;
 * - expired: a miss with C.start − P.start ≥ the TTL (1 hour once any call
 *            of the segment wrote 1-hour cache, else 5 minutes).
 * Plan 3.10: an expiry counts only across a turn boundary — C is the first
 * call of its turn (`turns`' conversation entries name each turn's first
 * assistant message). An expiry inside a turn is in-flight. Without `turns`
 * every expiry counts. Misses inside the TTL are other rewrites, not shown.
 *
 * Returns null until the transcript holds at least two cached calls.
 */
export function expiredCacheRewrites(messages: readonly LhMessage[], turns?: readonly TurnUsage[]): CacheExpiryStats | null {
	// An empty log is unknown (legacy record, stats not loaded), not "no turn starts".
	const starts = turns?.filter((turn) => turn.kind === undefined) ?? [];
	const turnStarts = starts.length > 0 ? new Set(starts.map((turn) => turn.messageId)) : undefined;
	const stats: CacheExpiryStats = { count: 0, tokens: 0, inFlightCount: 0, inFlightTokens: 0 };
	let cachedCalls = 0;
	let previous: CachedCall | undefined;
	let longSegment = false;
	for (const message of messages) {
		if (message.role === "custom" && (message.customType === "compaction" || message.customType === "probe-handoff")) {
			previous = undefined;
			continue;
		}
		const call = cachedCall(message);
		if (!call) continue;
		cachedCalls++;
		if (previous?.key !== call.key) longSegment = false;
		else {
			const prefix = previous.read + previous.write;
			const miss = call.read < 0.5 * prefix && call.write >= 0.5 * prefix;
			if (miss && call.at - previous.at >= (longSegment ? LONG_TTL_MS : SHORT_TTL_MS)) {
				if (!turnStarts || turnStarts.has(message.id)) { stats.count++; stats.tokens += call.write; }
				else { stats.inFlightCount++; stats.inFlightTokens += call.write; }
			}
		}
		if (call.long) longSegment = true;
		previous = call;
	}
	return cachedCalls >= 2 ? stats : null;
}
