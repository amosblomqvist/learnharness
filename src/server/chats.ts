import { extractionError, isChatExtractionRunning } from "../agent/subagents/extraction.ts";
import { coveredSet, summarizeCoverage, type CoverageBasis, coverageOf, rawCoverageSlots } from "../core/coverage.ts";
import { captureRecordTranscript, recordExtractionCoverage } from "../core/record-extraction-plan.ts";
import { titleFromPrompt, type SavedChatRecord, type SessionCoverage } from "../core/contracts.ts";
import { extractionEnabled } from "../core/settings-resolution.ts";
import { chatDeletionReserved } from "./chat-deletion-reservation.ts";
import { extraction } from "./chat-handler.ts";
import { chatRecordTarget, pluginRecordExtractionEnabled, type ChatRecordTarget } from "./record-kinds.ts";
import { classifyChatSessionKind, sessionKindHost } from "./session-kinds.ts";
import { getChatCoverageBasis } from "../store/chats.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";

export const { createChat, getChat } = stores.chatStore;
export const listChats = () => stores.chatStore.listChats(record => projectNativePoseMessages(record));
export { titleFromPrompt };
export { deleteChatSession, type ChatDeleteOutcome } from "./chat-deletion.ts";
export type { ChatDeleteMode, ChatDeletionStats } from "../core/graph-deletion.ts";

/** The per-session ring and popover read. Uncovered stays derived from the
 * fingerprinted transcript and its coverage ledger, never dual-tracked. */
export type { SessionCoverage } from "../core/contracts.ts";

/** Check live settings for both indexed openings and canonical Graph reads. */
function graphSetupHint(uncoveredTokens: number): string | null {
	const graph = effectiveSettings().graph;
	return extractionEnabled(graph) && uncoveredTokens >= graph.extractionChunkTokens
		? extraction.readSetupHint() : null;
}

/** Only return a snapshot when a refresh can skip the canonical route. */
export function readIndexedSessionCoverage(chatId: string): SessionCoverage | undefined {
	const basis = getChatCoverageBasis(chatId);
	return basis && indexedSessionCoverage(chatId, basis);
}

/** The per-session coverage block (see SessionCoverage). Null when the
 *  chat doesn't exist — callers own the 404. */
export async function sessionCoverage(chatId: string): Promise<SessionCoverage | null> {
	const indexed = readIndexedSessionCoverage(chatId);
	if (indexed) return indexed;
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
		cov = coverageOf(record.messages, entries, chatId, pluginKind && target.status !== "graph" ? rawCoverageSlots : undefined);
		totalMessages = cov.slots.length;
	}
	let lastFoldedAt: string | null = null;
	for (const entry of entries) {
		if (entry.chatId !== chatId) continue;
		if (lastFoldedAt === null || entry.foldedAt > lastFoldedAt) lastFoldedAt = entry.foldedAt;
	}
	const running = isChatExtractionRunning(chatId);
	const setupHint = target.status === "graph" && !running && !chatDeletionReserved(chatId)
		&& !target.sessionSignal?.aborted && target.isCurrent?.(record) !== false
		? graphSetupHint(cov.uncoveredTokens) : null;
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

/** Only native teaching sessions use the index; plugin bindings stay canonical. */
export function indexedSessionCoverage(chatId: string, basis: CoverageBasis): SessionCoverage {
	const entries = stores.coverage.read();
	const cov = summarizeCoverage(basis.slots, coveredSet(entries, chatId));
	const running = isChatExtractionRunning(chatId);
	const setupHint = !running && !chatDeletionReserved(chatId) ? graphSetupHint(cov.uncoveredTokens) : null;
	return {
		totalMessages: basis.totalMessages,
		...cov,
		running,
		lastFoldedAt: entries.reduce<string | null>((latest, entry) =>
			entry.chatId === chatId && (latest === null || entry.foldedAt > latest) ? entry.foldedAt : latest, null),
		lastError: extractionError(chatId),
		...(setupHint ? { setupHint } : {}),
	};
}
