/** Plugin extraction uses one detached saved transcript, one source lease,
 * the shared extraction activity/Stop registry, and the per-record writer FIFO.
 * The host checkpoints only a completed batch's members, not its context. */
import type { SavedChatRecord } from "../core/contracts.ts";
import { captureRecordTranscript, planRecordExtraction, recordTranscriptStillCurrent, type RecordTranscript } from "../core/record-extraction-plan.ts";
import { recordExtractionEnabled } from "../core/settings-resolution.ts";
import type { ChatStore } from "../core/ports.ts";
import { claimExtraction, clearExtractionError, finishExtractionRun, releaseExtraction, setExtractionError, setExtractionPhase } from "../agent/subagents/extraction.ts";
import { observeChatWrites } from "../store/chats.ts";
import { observeSettingsCommits } from "../store/settings.ts";
import { parsePluginKindId } from "../core/session-kinds.ts";
import type { PluginExtractNowResult } from "../core/plugins.ts";
import { pluginRecordExtractionEnabled, resolveChatRecord, type ChatRecordTarget } from "./record-kinds.ts";
import { insideRecordHook, runRecordHook, withRecordLock } from "./record-lock.ts";
import { chatDeletionReserved } from "./chat-deletion-reservation.ts";

type PluginTarget = Extract<ChatRecordTarget, { status: "plugin" }>;
type CurrentRecord = PluginTarget["isCurrent"];
type ExtractionDeps = { chatStore: ChatStore; now?: () => Date };
const revoked = () => new DOMException("Record extraction cancelled", "AbortError");
const extractionFailure = "Record extraction failed. Check the server logs for details.";

function extractionLease(store: ChatStore, chatId: string, target: PluginTarget, transcript: RecordTranscript, stop: AbortSignal, isCurrent: CurrentRecord, recordOwner?: string) {
	const controller = new AbortController();
	const signal = AbortSignal.any([stop, controller.signal, target.signal, target.registrationSignal, target.sessionSignal]);
	let invalid = false;
	let live = true;
	const invalidate = () => {
		if (invalid || !live) return;
		invalid = true;
		// Publication is refused immediately. An author abort listener must
		// not reenter the settings/chat writer that just revoked the lease.
		queueMicrotask(() => controller.abort(revoked()));
	};
	const stopChatWatch = observeChatWrites(store, chatId, {
		invalidate,
		committed(record: SavedChatRecord, transcriptChanged) {
			if (invalid || signal.aborted) return;
			if (!isCurrent(record) || (transcriptChanged && !recordTranscriptStillCurrent(transcript, record.messages, recordOwner))) invalidate();
		},
	});
	const stopSettingsWatch = observeSettingsCommits((settings) => {
		if (!recordExtractionEnabled(settings, target.recordKindId)) invalidate();
	});
	const isActive = () => live && !invalid && !signal.aborted;
	return {
		signal, isActive,
		requireActive() { if (!isActive()) throw revoked(); },
		close() { live = false; stopSettingsWatch(); stopChatWatch(); },
	};
}

type ExtractionCompletion =
	| { status: "done"; batches: number }
	| { status: "failed" | "aborted"; batches: number; error: unknown };
type ExtractionNotStarted =
	| { status: "busy" | "below-threshold" | "nothing" | "missing" | "unavailable" | "extraction-off" | "deletion_pending" }
	| { status: "failed"; batches: 0; error: typeof extractionFailure };

type ExtractionAdmission = ExtractionNotStarted | { status: "started"; done: Promise<ExtractionCompletion> };

/** The one admission boundary for the turn trigger, HTTP and plugin callers.
 * Only a ready plan hands its claim and lease to execution. Every other
 * outcome releases both here without announcing work or returning a promise. */
export function admitRecordExtraction(
	deps: ExtractionDeps,
	chatId: string,
	target: PluginTarget,
	mode: "trigger" | "manual",
	originCurrent?: CurrentRecord,
): ExtractionAdmission {
	const isCurrent: CurrentRecord = current => originCurrent?.(current) !== false && target.isCurrent(current);
	let stop: AbortSignal | undefined;
	let lease: ReturnType<typeof extractionLease> | undefined;
	let started = false;
	try {
		const record = deps.chatStore.getChat(chatId);
		if (!record) return { status: "missing" };
		if (chatDeletionReserved(chatId)) return { status: "deletion_pending" };
		if (!isCurrent(record)) return { status: "unavailable" };
		if (!pluginRecordExtractionEnabled(target.recordKindId)) return { status: "extraction-off" };
		stop = claimExtraction(chatId, "plugin");
		if (!stop) return { status: "busy" };
		const transcript = captureRecordTranscript(record.messages);
		const recordOwner = parsePluginKindId(target.recordKindId)?.pluginId;
		lease = extractionLease(deps.chatStore, chatId, target, transcript, stop, isCurrent, recordOwner);
		const ledger = target.coverage;
		const { batches, uncoveredTokens } = planRecordExtraction(transcript, ledger.read(), chatId, target.chunkTokens, recordOwner);
		if (!lease.isActive()) return { status: "unavailable" };
		clearExtractionError(chatId);
		if (batches.length === 0) return { status: "nothing" };
		if (mode === "trigger" && uncoveredTokens < target.chunkTokens) return { status: "below-threshold" };
		started = true;
		return { status: "started", done: completeRecordExtraction(deps, chatId, target, { lease, ledger, transcript, batches }) };
	} catch (error) {
		if (lease?.isActive() === false) return { status: "unavailable" };
		setExtractionError(chatId, extractionFailure);
		console.error(`[chat ${chatId}] record extraction (${target.recordKindId}) failed to start:`, error);
		return { status: "failed", batches: 0, error: extractionFailure };
	} finally {
		if (!started) {
			lease?.close();
			if (stop) releaseExtraction(chatId);
		}
	}
}

async function completeRecordExtraction(deps: ExtractionDeps, chatId: string, target: PluginTarget, admitted: {
	lease: ReturnType<typeof extractionLease>;
	ledger: PluginTarget["coverage"];
	transcript: RecordTranscript;
	batches: ReturnType<typeof planRecordExtraction>["batches"];
}): Promise<ExtractionCompletion> {
	const { lease, ledger, transcript, batches } = admitted;
	const { signal, requireActive } = lease;
	const pending = new Set<string>();
	let completed = 0;
	try {
		const jobKeys = batches.map((_, i) => batches.length > 1 ? `${chatId}#${i + 1}` : chatId);
		for (const [i, jobKey] of jobKeys.entries()) {
			requireActive();
			pending.add(jobKey);
			setExtractionPhase(jobKey, "queued", "chat", undefined, batches.length > 1 ? { i: i + 1, n: batches.length } : undefined);
		}
		for (const [i, batch] of batches.entries()) {
			const jobKey = jobKeys[i]!;
			requireActive();
			setExtractionPhase(jobKey, "waiting", "chat");
			await withRecordLock(target.recordKindId, signal, async () => {
				requireActive();
				setExtractionPhase(jobKey, "extracting", "chat");
				requireActive();
				await runRecordHook({ storageOwner: target.storageOwner, signal, extractOwnerSignal: target.signal, requireActive },
					hookSignal => target.definition.extract(Object.freeze({ recordKindId: target.recordKindId, chatId, sessionKindId: target.sessionKindId, ...batch, signal: hookSignal })));
				requireActive();
				const foldedAt = (deps.now?.() ?? new Date()).toISOString();
				ledger.checkpoint(chatId, batch.context.batchMessageIndexes.map((index) => {
					const slot = transcript.slots[index]!;
					return { chatId, fp: slot.fingerprint, tokens: slot.tokens, foldedAt };
				}), requireActive);
			});
			completed++;
			pending.delete(jobKey);
			finishExtractionRun(jobKey);
		}
		return { status: "done", batches: completed };
	} catch (error) {
		if (!lease.isActive()) return { status: "aborted", batches: completed, error: revoked() };
		setExtractionError(chatId, extractionFailure);
		console.error(`[chat ${chatId}] record extraction (${target.recordKindId}) failed:`, error);
		return { status: "failed", batches: completed, error };
	} finally {
		lease.close();
		for (const jobKey of pending) finishExtractionRun(jobKey);
		releaseExtraction(chatId);
	}
}

/** Wait for completion when a caller needs the actual result. */
export async function runRecordExtraction(deps: ExtractionDeps, chatId: string, target: PluginTarget, mode: "trigger" | "manual"): Promise<ExtractionCompletion | ExtractionNotStarted> {
	const admission = admitRecordExtraction(deps, chatId, target, mode);
	return admission.status === "started" ? admission.done : admission;
}

/** The post-turn trigger for a plugin record (fire-and-forget; skipped under
 *  NODE_ENV=test like the graph trigger — tests drive runRecordExtraction). */
export function triggerRecordExtraction(deps: ExtractionDeps, chatId: string, target: PluginTarget, originCurrent: CurrentRecord): void {
	if (process.env.NODE_ENV === "test") return;
	const admission = admitRecordExtraction(deps, chatId, target, "trigger", originCurrent);
	if (admission.status === "started") void admission.done.catch((err) => {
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
export async function extractRecordNow(deps: { chatStore: ChatStore; now?: () => Date }, pluginId: string, chatId: string, caller: AbortSignal): Promise<PluginExtractNowResult> {
	if (typeof chatId !== "string" || !/^[A-Za-z0-9_-]+$/.test(chatId)) throw new Error("Invalid chat id");
	if (insideRecordHook()) return { status: "refused", reason: "re-entry" };
	if (caller.aborted) return { status: "refused", reason: "unavailable" };
	const chat = deps.chatStore.getChat(chatId);
	if (!chat) return { status: "missing" };
	const target = await resolveChatRecord(chat);
	if (caller.aborted) return { status: "refused", reason: "unavailable" };
	const owner = target.status === "plugin" || target.status === "unavailable" ? parsePluginKindId(target.recordKindId)?.pluginId : undefined;
	if (target.status === "unavailable" && (owner === pluginId || target.recordKindId === null)) return { status: "refused", reason: "unavailable" };
	if (target.status !== "plugin" || owner !== pluginId) return { status: "refused", reason: "not-own-record" };
	if (target.signal !== caller) return { status: "refused", reason: "unavailable" };
	const outcome = await runRecordExtraction(deps, chatId, target, "manual");
	switch (outcome.status) {
		case "done": return { status: "done", batches: outcome.batches };
		case "failed": case "aborted": return { status: outcome.status, batches: outcome.batches, error: outcome.error instanceof Error ? outcome.error.message : String(outcome.error) };
		case "below-threshold": return { status: "nothing" }; // Unreachable in manual mode.
		case "deletion_pending": return { status: "busy" };
		case "unavailable": case "extraction-off": return { status: "refused", reason: outcome.status };
		default: return { status: outcome.status };
	}
}
