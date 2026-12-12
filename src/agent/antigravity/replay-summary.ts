import { createHash } from "node:crypto";
import type { Message } from "@earendil-works/pi-ai";

/** Summarizes the history a cold-start replay offloads, with the compaction
 *  model (server-wired). Null when no usable model is set or the call fails. */
export type AntigravityReplaySummarizer = (chatId: string, messages: readonly Message[]) => Promise<string | null>;

const MAX_CACHED_SUMMARIES = 16;

interface ReplaySummaryState {
	summarizer?: AntigravityReplaySummarizer;
	cache: Map<string, Promise<string | null>>;
}

interface ReplaySummaryGlobal {
	__lhAntigravityReplaySummary?: ReplaySummaryState;
}

function replaySummaryState(): ReplaySummaryState {
	const g = globalThis as typeof globalThis & ReplaySummaryGlobal;
	return (g.__lhAntigravityReplaySummary ??= { cache: new Map() });
}

/** The composition root installs the server summarizer (chat-handler). */
export function setAntigravityReplaySummarizer(summarizer: AntigravityReplaySummarizer | undefined): void {
	const state = replaySummaryState();
	state.summarizer = summarizer;
	state.cache.clear();
}

export function antigravityReplaySummaryAvailable(): boolean {
	return replaySummaryState().summarizer !== undefined;
}

/** One summary per chat and offloaded history state; repeated cold starts of
 *  the same state reuse it. Failures are not cached. */
export function summarizeAntigravityReplay(chatId: string, messages: readonly Message[]): Promise<string | null> {
	const state = replaySummaryState();
	const summarizer = state.summarizer;
	if (!summarizer || messages.length === 0) return Promise.resolve(null);
	const key = createHash("sha256").update(chatId).update("\0").update(JSON.stringify(messages)).digest("hex");
	const cached = state.cache.get(key);
	if (cached) return cached;
	const pending = summarizer(chatId, messages)
		.then((summary) => summary?.trim() || null)
		.catch((error: unknown) => {
			console.warn("[antigravity] cold-start replay summary failed:", error);
			return null;
		})
		.then((summary) => {
			if (summary === null) state.cache.delete(key);
			return summary;
		});
	state.cache.set(key, pending);
	while (state.cache.size > MAX_CACHED_SUMMARIES) state.cache.delete(state.cache.keys().next().value!);
	return pending;
}
