import { extractionError, isChatExtractionRunning } from "../agent/subagents/extraction.ts";
import { coverageOf, coverageSlots, rawCoverageSlots } from "../core/coverage.ts";
import { captureRecordTranscript, recordExtractionCoverage } from "../core/record-extraction-plan.ts";
import { titleFromPrompt, type SavedChatRecord } from "../core/contracts.ts";
import { extractionEnabled } from "../core/settings-resolution.ts";
import { chatStore as defaultChatStore, getCachedCoverageSlots, getChatForRead as getChatStoreForRead, listChatsAsync as listChatsStoreAsync } from "../store/chats.ts";
import { chatDeletionReserved } from "./chat-deletion-reservation.ts";
import { extraction } from "./chat-handler.ts";
import { chatRecordTarget, pluginRecordExtractionEnabled, type ChatRecordTarget } from "./record-kinds.ts";
import { classifyChatSessionKind, sessionKindHost } from "./session-kinds.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { hasAnyNativeTurnFailure } from "./turn-runs.ts";

export const { createChat, getChat } = stores.chatStore;
export const getChatForRead = (id: string): Readonly<NonNullable<ReturnType<typeof getChatStoreForRead>>> | null =>
	stores.chatStore === defaultChatStore ? getChatStoreForRead(id) : stores.chatStore.getChat(id);
export const listChats = () =>
	hasAnyNativeTurnFailure()
		? stores.chatStore.listChats(record => projectNativePoseMessages(record))
		: stores.chatStore.listChats();
export const listChatsAsync = () =>
	stores.chatStore === defaultChatStore && !hasAnyNativeTurnFailure()
		? listChatsStoreAsync()
		: Promise.resolve(listChats());
export { titleFromPrompt };
export { deleteChatSession, type ChatDeleteOutcome } from "./chat-deletion.ts";
export type { ChatDeleteMode, ChatDeletionStats } from "../core/graph-deletion.ts";

/** The per-session ring and popover read. Uncovered stays derived from the
 * fingerprinted transcript and its coverage ledger, never dual-tracked. */
export interface SessionCoverage {
	totalMessages: number;
	coveredCount: number;
	uncoveredCount: number;
	coveredTokens: number;
	uncoveredTokens: number;
	/** True while a chat-kind extraction run is registered or starting for this session. */
	running: boolean;
	/** ISO of the newest fold in this session's coverage rows; null before any. */
	lastFoldedAt: string | null;
	/** Plugin session kinds only (stage B): the record the session extracts
	 *  into. Counts are over the RAW transcript; available false = the kind or
	 *  record plugin is disabled/missing (counts read as nothing covered). */
	record?: { id: string | null; label: string | null; chunkTokens: number | null; available: boolean;
		/** Plugin records only (stage C, q54): the record's host-owned extraction switch. */
		extraction?: boolean };
	/** Last sanitized extraction failure for this session; null when clear. */
	lastError: string | null;
	/** Current local setup blocker for a full, idle Graph ring; not a run outcome. */
	setupHint?: string;
}

/** The per-session coverage block (see SessionCoverage). Null when the
 *  chat doesn't exist — callers own the 404. */
export async function sessionCoverage(chatId: string): Promise<SessionCoverage | null> {
	const initial = stores.chatStore.getChat(chatId);
	if (!initial) return null;
	const host = initial.kind === undefined || initial.kind === "teach" || initial.kind === "practice" ? null : await sessionKindHost();
	const record = stores.chatStore.getChat(chatId);
	if (!record) return null;
	return sessionCoverageOf(record, chatRecordTarget(record, classifyChatSessionKind(record, host), host));
}

/** Compute one response from the same chat and binding as the history view. */
export function sessionCoverageOf(record: SavedChatRecord, target: ChatRecordTarget): SessionCoverage | null {
	if (target.status === "none" && record.kind !== "practice") return null;
	const chatId = record.id;
	const pluginKind = record.kind !== undefined && record.kind !== "teach" && record.kind !== "practice";
	let entries, cov, totalMessages;
	if (target.status === "plugin") {
		try {
			entries = target.coverage.read();
			const transcript = captureRecordTranscript(record.messages);
			cov = recordExtractionCoverage(transcript, entries, chatId);
			totalMessages = transcript.messages.length;
		} catch {
			// Unknown is not an empty ledger. Keep the saved chat readable and
			// use the existing unavailable coverage state rather than make up counts.
			return null;
		}
	} else {
		// Native graph coverage retains its own projection and metrics.
		entries = target.status === "graph" ? target.coverage.read() : [];
		const slotsOf = pluginKind && target.status !== "graph"
			? rawCoverageSlots
			: () => getCachedCoverageSlots(record, coverageSlots);
		cov = coverageOf(record.messages, entries, chatId, slotsOf);
		totalMessages = cov.slots.length;
	}
	let lastFoldedAt: string | null = null;
	for (const entry of entries) {
		if (entry.chatId !== chatId) continue;
		if (lastFoldedAt === null || entry.foldedAt > lastFoldedAt) lastFoldedAt = entry.foldedAt;
	}
	const running = isChatExtractionRunning(chatId);
	const graph = target.status === "graph" && !running && !chatDeletionReserved(chatId)
		&& !target.sessionSignal?.aborted && target.isCurrent?.(record) !== false
		? effectiveSettings().graph : null;
	const setupHint = graph && extractionEnabled(graph) && cov.uncoveredTokens >= graph.extractionChunkTokens
		? extraction.readSetupHint() : null;
	return {
		totalMessages,
		coveredCount: cov.coveredCount,
		uncoveredCount: cov.uncoveredCount,
		coveredTokens: cov.coveredTokens,
		uncoveredTokens: cov.uncoveredTokens,
		running,
		lastFoldedAt,
		...(pluginKind ? {
			record: target.status === "plugin"
				? { id: target.recordKindId, label: target.label, chunkTokens: target.chunkTokens, available: true, extraction: pluginRecordExtractionEnabled(target.recordKindId) }
				: target.status === "graph"
					? { id: target.recordKindId, label: target.label, chunkTokens: null, available: true, extraction: stores.settingsStore.readSettings()?.graph?.enabled !== false }
					: { id: target.status === "unavailable" ? target.recordKindId : null, label: null, chunkTokens: null, available: false },
		} : {}),
		lastError: extractionError(chatId),
		...(setupHint ? { setupHint } : {}),
	};
}
