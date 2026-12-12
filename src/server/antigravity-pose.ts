import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { closeLiveAcpSession, commitLiveAcpSession, verifyAcpResumePrefix } from "../agent/antigravity/acp-agent.ts";
import { piEngineForSpec } from "../agent/models.ts";
import type { StoredChatRecord } from "../core/antigravity-resume.ts";
import { ANTIGRAVITY_PROVIDER, ANTIGRAVITY_POSE_METADATA_UNAVAILABLE, ANTIGRAVITY_POSE_UNSYNCHRONIZED, antigravityPoseErrorId } from "../core/contracts/antigravity.ts";
import { nativePoseSources, type LhMessage } from "../core/native-messages.ts";
import { resolveConversationSpec } from "../core/settings-resolution.ts";
import type { ChatStore } from "../core/ports.ts";
import { effectiveSettings } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

export type NativePoseSelection = { modelId: string; thinkingLevel: ThinkingLevel } | "metadata-unavailable" | null;
const CONTINUATION_UNSYNCHRONIZED = "Antigravity finished, but its native continuation is not synchronized. It cannot be safely resumed.";
const CONTINUATION_METADATA_UNAVAILABLE = "Antigravity model metadata is not available yet. Refresh the model catalog and reload this session to check whether the saved conversation can be resumed.";

/** Pure cached model lookup: the read projection must never probe or launch AGY. */
export function currentNativePoseSelection(record: StoredChatRecord): NativePoseSelection {
	const spec = resolveConversationSpec(record.settings, effectiveSettings().models.strong);
	if (spec?.provider !== ANTIGRAVITY_PROVIDER) return null;
	try {
		const engine = piEngineForSpec(spec);
		return { modelId: engine.model.id, thinkingLevel: engine.level ?? "off" };
	} catch { return "metadata-unavailable"; }
}

/** Prove exact synchronized canonical history, stable owner and effective
 * model/effort. A missing ref is invalid even if metadata has not hydrated. */
export function nativePoseError(record: StoredChatRecord, selection?: NativePoseSelection): string | undefined {
	const poses = nativePoseSources(record.messages);
	if (!poses.length) return;
	if (selection === undefined) selection = currentNativePoseSelection(record);
	const reference = record.antigravityResume;
	if (!reference || !selection || reference.messageCount !== record.messages.length) return ANTIGRAVITY_POSE_UNSYNCHRONIZED;
	if (selection === "metadata-unavailable") return ANTIGRAVITY_POSE_METADATA_UNAVAILABLE;
	if (poses.some(pose => pose.model !== selection.modelId) || !verifyAcpResumePrefix({ owner: record.id, reference, messages: record.messages, ...selection })) return ANTIGRAVITY_POSE_UNSYNCHRONIZED;
}

/** A deterministic ordinary terminal error per historical pose. Never
 * manufacture a tool result, remove the historical call, or reveal its key. */
function blockedPoseMessages(record: StoredChatRecord, errorMessage: string, includeLatest = false): LhMessage[] {
	const owners = includeLatest ? [] : nativePoseSources(record.messages);
	if (includeLatest) {
		const latest = record.messages.findLast(message => message.role === "assistant");
		if (latest?.role === "assistant" && latest.provider === ANTIGRAVITY_PROVIDER) owners.push(latest);
	}
	return [...record.messages, ...owners.map(pose => ({
		id: antigravityPoseErrorId(pose.id), role: "assistant" as const, content: [], api: pose.api, provider: pose.provider, model: pose.model,
		timestamp: record.messages.at(-1)?.timestamp ?? pose.timestamp, stopReason: "error" as const, errorMessage,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	}))];
}

/** Public read only. A crashed/refused settlement can leave the historical
 * pose saved without its ref. Hide its answer authority without writing on
 * GET; the valid pose returns on refresh if metadata was only temporarily cold. */
export function projectNativePoseMessages(record: StoredChatRecord, selection?: NativePoseSelection, busy = isTurnRunning(record.id)): LhMessage[] {
	if (busy || !record.messages.some(message => message.role === "assistant" && message.provider === ANTIGRAVITY_PROVIDER)) return record.messages;
	if (selection === undefined) selection = currentNativePoseSelection(record);
	const error = nativePoseError(record, selection);
	if (error) return blockedPoseMessages(record, error);
	// A completed response needs native authority too. A local write-ahead
	// delta (e.g. input saved before a restart) is not itself unsynchronized:
	// prove the retained prefix, which must contain the latest assistant.
	// Never mask completed history after selecting a different provider.
	const latestIndex = record.messages.findLastIndex(message => message.role === "assistant");
	const latest = record.messages[latestIndex];
	if (!selection || latest?.role !== "assistant" || latest.provider !== ANTIGRAVITY_PROVIDER || latest.stopReason === "error" || latest.stopReason === "aborted" || latest.stopReason === "pending") return record.messages;
	const reference = record.antigravityResume;
	if (!reference || reference.messageCount <= latestIndex || reference.messageCount > record.messages.length) return blockedPoseMessages(record, CONTINUATION_UNSYNCHRONIZED, true);
	if (selection === "metadata-unavailable") return blockedPoseMessages(record, CONTINUATION_METADATA_UNAVAILABLE, true);
	if (latest.model !== selection.modelId || !verifyAcpResumePrefix({ owner: record.id, reference, messages: record.messages.slice(0, reference.messageCount), ...selection })) return blockedPoseMessages(record, CONTINUATION_UNSYNCHRONIZED, true);
	return record.messages;
}

export class NativePoseSettlementError extends Error {
	constructor(message = ANTIGRAVITY_POSE_UNSYNCHRONIZED) { super(message); }
}

/** Called inside synchronous canonical settlement after the transcript has
 * landed. Failure must not leave a successful-looking answerable pose. A
 * subsequent read projects the same error even when the disk cannot write. */
export function markUnsynchronizedNativePose(store: ChatStore, id: string, selection: NativePoseSelection): boolean {
	const saved = store.getChat(id);
	if (!saved || !nativePoseError(saved, selection)) return false;
	try { store.saveMessages(id, blockedPoseMessages(saved, ANTIGRAVITY_POSE_UNSYNCHRONIZED)); }
	catch (error) { console.error(`[chat ${id}] could not record native pose continuation failure`, error); }
	return true;
}

export function settleNativeResume(store: ChatStore, id: string, selection: NativePoseSelection, aborted: boolean, turnMessages: readonly LhMessage[]): void {
	const saved = store.getChat(id);
	const latest = turnMessages.findLast(message => message.role === "assistant");
	const successful = !aborted && latest?.role === "assistant" && latest.stopReason !== "error" && latest.stopReason !== "aborted";
	let published = false;
	try {
		if (aborted || !saved) void closeLiveAcpSession(id);
		else {
			const reference = commitLiveAcpSession(id, saved.messages);
			if (reference) {
				store.saveAntigravityResume(id, reference);
				const persisted = store.getChat(id);
				published = !!persisted && !!selection && selection !== "metadata-unavailable" && verifyAcpResumePrefix({ owner: id, reference: persisted.antigravityResume, messages: persisted.messages, ...selection });
			}
		}
	} catch (error) {
		void closeLiveAcpSession(id);
		console.error(`[chat ${id}] could not publish Antigravity resume reference`, error);
	}
	if (markUnsynchronizedNativePose(store, id, selection)) {
		void closeLiveAcpSession(id);
		if (successful) throw new NativePoseSettlementError();
		return;
	}
	if (successful && !published && saved) {
		void closeLiveAcpSession(id);
		try { store.saveMessages(id, blockedPoseMessages(saved, CONTINUATION_UNSYNCHRONIZED, true)); }
		catch (error) { console.error(`[chat ${id}] could not record native continuation failure`, error); }
		throw new NativePoseSettlementError(CONTINUATION_UNSYNCHRONIZED);
	}
}
