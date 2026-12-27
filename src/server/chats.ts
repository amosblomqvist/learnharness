import { extractionError, isChatExtractionRunning } from "../agent/subagents/extraction.ts";
import { coveredSet, summarizeCoverage, type CoverageBasis, coverageOf, rawCoverageSlots } from "../core/coverage.ts";
import { captureRecordTranscript, recordExtractionCoverage } from "../core/record-extraction-plan.ts";
import { titleFromPrompt, type ChatRecord } from "../core/contracts.ts";
import { chatRecordTarget, pluginRecordExtractionEnabled, type ChatRecordTarget } from "./record-kinds.ts";
import { classifyChatSessionKind, sessionKindHost } from "./session-kinds.ts";
import { getChatCoverageBasis } from "../store/chats.ts";
import { stores } from "./stores.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";

export const { createChat, getChat } = stores.chatStore;
export const listChats = () => stores.chatStore.listChats(record => projectNativePoseMessages(record));
export { titleFromPrompt };
export { deleteChatSession, type ChatDeleteOutcome } from "./chat-deletion.ts";
export type { ChatDeleteMode, ChatDeletionStats } from "../core/graph-deletion.ts";

/** The per-session ring and popover read. Uncovered stays derived from the
 * fingerprinted transcript and its coverage ledger, never dual-tracked. */
export type { SessionCoverage } from "../core/contracts.ts";
import type { SessionCoverage } from "../core/contracts.ts";

/** The per-session coverage block (see SessionCoverage). Null when the
 *  chat doesn't exist — callers own the 404. */
export async function sessionCoverage(chatId: string): Promise<SessionCoverage | null> {
	const basis = getChatCoverageBasis(chatId);
	if (basis) return indexedSessionCoverage(chatId, basis);
	const initial = stores.chatStore.getChat(chatId);
	if (!initial) return null;
	const host = initial.kind === undefined || initial.kind === "teach" || initial.kind === "practice" ? null : await sessionKindHost();
	const record = stores.chatStore.getChat(chatId);
	if (!record) return null;
	return sessionCoverageOf(record, chatRecordTarget(record, classifyChatSessionKind(record, host), host));
}

/** Compute one response from the same chat and binding as the history view. */
export function sessionCoverageOf(record: ChatRecord, target: ChatRecordTarget): SessionCoverage | null {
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
	return {
		totalMessages,
		coveredCount: cov.coveredCount,
		uncoveredCount: cov.uncoveredCount,
		coveredTokens: cov.coveredTokens,
		uncoveredTokens: cov.uncoveredTokens,
		running: isChatExtractionRunning(chatId),
		lastFoldedAt,
		...(pluginKind ? {
			record: target.status === "plugin"
				? { id: target.recordKindId, label: target.label, chunkTokens: target.chunkTokens, available: true, extraction: pluginRecordExtractionEnabled(target.recordKindId) }
				: target.status === "graph"
					? { id: target.recordKindId, label: target.label, chunkTokens: null, available: true, extraction: stores.settingsStore.readSettings()?.graph?.enabled !== false }
					: { id: target.status === "unavailable" ? target.recordKindId : null, label: null, chunkTokens: null, available: false },
		} : {}),
		lastError: extractionError(chatId),
	};
}

export function indexedSessionCoverage(chatId: string, basis: CoverageBasis): SessionCoverage {
	const entries = stores.coverage.read();
	return {totalMessages: basis.totalMessages, ...summarizeCoverage(basis.slots, coveredSet(entries, chatId)), running: isChatExtractionRunning(chatId), lastFoldedAt: entries.reduce<string | null>((latest, entry) => entry.chatId === chatId && (latest === null || entry.foldedAt > latest) ? entry.foldedAt : latest, null), lastError: extractionError(chatId)};
}
