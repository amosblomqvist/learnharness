/**
 * Plugin record extraction — the host side (session/record kinds, stage B;
 * owner principle P3 with the 2026-11-17 raw-transcript refinement).
 *
 * The host owns everything except the extraction itself: it derives what is
 * uncovered (raw saved messages, rawCoverageSlots), batches it under the
 * record's chunk budget, triggers after turns, shows each batch as a job in
 * the shared extraction registry (dock row, abort, ring "running", deletion
 * wind-down — one truth with the native pipeline), and writes coverage.
 * The plugin's extract(batch) folds a batch into its own record.
 *
 * Coverage = exactly what the extractor saw, per batch: rows are appended
 * only after extract() resolves (and the run is still live). A rejection,
 * abort, deactivation or crash leaves the batch uncovered, so it is
 * redelivered later with the SAME batchId (batchTag over the member
 * fingerprints) — at-least-once; plugins make writes idempotent by batchId.
 * Batches and purge hooks for one record kind share a process-wide FIFO.
 */

import { batchRuns, batchTag, coverageOf, rawCoverageSlots } from "../core/coverage.ts";
import type { ChatStore } from "../core/ports.ts";
import { claimExtraction, extractionRunSignal, finishExtractionRun, releaseExtraction, setExtractionPhase } from "../agent/subagents/extraction.ts";
import { parsePluginKindId } from "../core/session-kinds.ts";
import type { PluginExtractNowResult } from "../core/plugins.ts";
import { pluginRecordExtractionEnabled, resolveChatRecord, type ChatRecordTarget } from "./record-kinds.ts";
import { insideRecordHook, runRecordHook, withRecordLock } from "./record-lock.ts";

type PluginTarget = Extract<ChatRecordTarget, { status: "plugin" }>;

export type RecordExtractionOutcome =
	| { status: "done"; batches: number }
	| { status: "busy" | "below-threshold" | "nothing" | "missing" }
	| { status: "failed" | "aborted"; batches: number; error: unknown };

/**
 * Run one chat's uncovered raw transcript through a plugin record.
 * mode "trigger": only once uncovered tokens reach the record's chunk budget
 * (the post-turn trigger); "manual": everything uncovered (Extract button).
 */
export async function runRecordExtraction(
	deps: { chatStore: ChatStore; now?: () => Date },
	chatId: string,
	target: PluginTarget,
	mode: "trigger" | "manual",
): Promise<RecordExtractionOutcome> {
	if (!claimExtraction(chatId)) return { status: "busy" };
	const jobKeys: string[] = [];
	let completed = 0;
	try {
		const record = deps.chatStore.getChat(chatId);
		if (!record) return { status: "missing" };
		const coverage = coverageOf(record.messages, target.coverage.read(), chatId, rawCoverageSlots);
		if (coverage.uncovered.length === 0) return { status: "nothing" };
		if (mode === "trigger" && coverage.uncoveredTokens < target.chunkTokens) return { status: "below-threshold" };
		const runs = batchRuns(coverage.slots, coverage.uncovered, target.chunkTokens);
		runs.forEach((_, i) => {
			const jobKey = runs.length > 1 ? `${chatId}#${i + 1}` : chatId;
			jobKeys.push(jobKey);
			setExtractionPhase(jobKey, "queued", "chat", undefined, runs.length > 1 ? { i: i + 1, n: runs.length } : undefined);
		});
		for (let i = 0; i < runs.length; i++) {
			const batch = runs[i]!, jobKey = jobKeys[i]!;
			const signal = AbortSignal.any([extractionRunSignal(jobKey) ?? new AbortController().signal, target.signal]);
			try {
				setExtractionPhase(jobKey, "waiting", "chat");
				const extracted = await withRecordLock(target.recordKindId, signal, async () => {
					if (!deps.chatStore.getChat(chatId)) return false;
					target.requireActive();
					setExtractionPhase(jobKey, "extracting", "chat");
					await runRecordHook(() => target.definition.extract(Object.freeze({
						recordKindId: target.recordKindId,
						chatId,
						sessionKindId: target.sessionKindId,
						batchId: batchTag(batch),
						messages: Object.freeze(batch.map((slot) => slot.message)),
						signal,
					})));
					// Coverage is written only for a live, unaborted success —
					// a deactivation or cancellation during extract leaves the
					// batch uncovered for redelivery.
					signal.throwIfAborted();
					target.requireActive();
					if (!deps.chatStore.getChat(chatId)) throw new Error("The session was deleted during extraction");
					const foldedAt = (deps.now?.() ?? new Date()).toISOString();
					for (const slot of batch) target.coverage.append({ chatId, fp: slot.fp, tokens: slot.tokens, foldedAt });
					return true;
				});
				if (!extracted) return { status: "missing" };
				completed++;
			} catch (error) {
				const aborted = signal.aborted;
				if (!aborted) console.error(`[chat ${chatId}] record extraction (${target.recordKindId}) failed:`, error);
				return { status: aborted ? "aborted" : "failed", batches: completed, error };
			} finally {
				finishExtractionRun(jobKey);
			}
		}
		return { status: "done", batches: completed };
	} finally {
		for (const jobKey of jobKeys) if (extractionRunSignal(jobKey)) finishExtractionRun(jobKey);
		releaseExtraction(chatId);
	}
}

/** The post-turn trigger for a plugin record (fire-and-forget; skipped under
 *  NODE_ENV=test like the graph trigger — tests drive runRecordExtraction). */
export function triggerRecordExtraction(deps: { chatStore: ChatStore }, chatId: string, target: PluginTarget): void {
	if (process.env.NODE_ENV === "test") return;
	void runRecordExtraction(deps, chatId, target, "trigger").catch((err) => {
		console.error(`[chat ${chatId}] record extraction trigger failed:`, err);
	});
}

/**
 * A plugin's "extract this chat now" (ctx.records.extractNow): everything
 * uncovered, below the chunk budget too, but only into the CALLING plugin's
 * own record and only while the record's host-owned extraction switch is on.
 * Refused from inside the plugin's own extract or purge hooks: the record
 * queue those hooks hold would never admit the run (deadlock). A chat that is
 * already extracting reports busy rather than waiting.
 */
export async function extractRecordNow(deps: { chatStore: ChatStore; now?: () => Date }, pluginId: string, chatId: string): Promise<PluginExtractNowResult> {
	if (typeof chatId !== "string" || !/^[A-Za-z0-9_-]+$/.test(chatId)) throw new Error("Invalid chat id");
	if (insideRecordHook()) return { status: "refused", reason: "re-entry" };
	const chat = deps.chatStore.getChat(chatId);
	if (!chat) return { status: "missing" };
	const target = await resolveChatRecord(chat.kind);
	const owner = target.status === "plugin" || target.status === "unavailable" ? parsePluginKindId(target.recordKindId)?.pluginId : undefined;
	if (target.status === "unavailable" && (owner === pluginId || target.recordKindId === null)) return { status: "refused", reason: "unavailable" };
	if (target.status !== "plugin" || owner !== pluginId) return { status: "refused", reason: "not-own-record" };
	if (!pluginRecordExtractionEnabled(target.recordKindId)) return { status: "refused", reason: "extraction-off" };
	const outcome = await runRecordExtraction(deps, chatId, target, "manual");
	switch (outcome.status) {
		case "done": return { status: "done", batches: outcome.batches };
		case "failed": case "aborted": return { status: outcome.status, batches: outcome.batches, error: outcome.error instanceof Error ? outcome.error.message : String(outcome.error) };
		case "below-threshold": return { status: "nothing" }; // Unreachable in manual mode.
		default: return { status: outcome.status };
	}
}
