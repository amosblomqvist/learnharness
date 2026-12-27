/**
 * The record-kind composition (session/record kinds — stage A 2026-11-16,
 * stage B 2026-11-17): what a chat extracts into, wired to its host-owned
 * coverage ledger.
 *
 * The native graph is a static registry entry (its ledger stays at
 * data/graph/coverage.jsonl). Plugin record kinds are live registrations
 * resolved through the plugin host; their ledger is host bookkeeping at
 * <registering plugin dataDirectory>/records/<localId>/coverage.jsonl (owner
 * rulings q66/q69, P4). Native teach uses the graph, native practice uses
 * no record, and a plugin chat uses only its immutable saved binding (Q255).
 */

import type { ChatKind, SavedChatRecord } from "../core/contracts/chat.ts";
import type { CoverageLedger } from "../core/ports.ts";
import type { PreparedPluginRecordKind } from "../core/plugin-session-kinds.ts";
import { createRecordKindRegistry, NATIVE_GRAPH_RECORD_KIND, type RecordKindRegistry } from "../core/record-kinds.ts";
import type { PluginRecordKindResolution } from "./plugin-host.ts";
import { classifyChatSessionKind, sessionKindHost, sessionKindStillCurrent, type ChatSessionKind } from "./session-kinds.ts";
import { recordExtractionEnabled } from "../core/settings-resolution.ts";
import { settingsStore } from "../store/settings.ts";
import { stores } from "./stores.ts";
import { chatDeletionReserved } from "./chat-deletion-reservation.ts";
import type { PracticeTargetSource } from "../agent/practice-targets.ts";

export const recordKinds: RecordKindRegistry = createRecordKindRegistry([
	{ id: NATIVE_GRAPH_RECORD_KIND, label: "Knowledge graph", coverage: stores.coverage },
]);

/** A plugin record's host-owned extraction switch, read fresh (stage C, q54). */
export function pluginRecordExtractionEnabled(recordKindId: string): boolean {
	return recordExtractionEnabled(settingsStore.readSettings(), recordKindId);
}

type PluginCoverage = Extract<PluginRecordKindResolution, { status: "available" }>["coverage"];

export type ChatRecordTarget =
	/** The session extracts nothing (native practice or an explicit no-record binding). */
	| { status: "none"; sessionKindId: ChatKind }
	/** The native graph: unchanged pipeline, gated by graph.enabled (q51). */
	| { status: "graph"; sessionKindId: ChatKind; recordKindId: typeof NATIVE_GRAPH_RECORD_KIND; label: string; coverage: CoverageLedger;
		/** Native graph chats need no extra binding check. Plugin-to-graph chats do. */
		isCurrent?: (current: SavedChatRecord | null) => boolean; sessionSignal?: AbortSignal }
	| { status: "plugin"; sessionKindId: ChatKind; recordKindId: string; label: string; chunkTokens: number; readonly coverage: PluginCoverage;
		definition: PreparedPluginRecordKind; signal: AbortSignal; registrationSignal: AbortSignal; sessionSignal: AbortSignal; storageOwner: object;
		isCurrent(current: SavedChatRecord | null): boolean }
	| { status: "unavailable"; sessionKindId: ChatKind; recordKindId: string | null };

/** Build the target from the same saved-chat decision used for turn admission. */
export function chatRecordTarget(chat: SavedChatRecord, session: ChatSessionKind, host: Awaited<ReturnType<typeof sessionKindHost>>): ChatRecordTarget {
	const sessionKindId = session.id;
	if (session.status === "unavailable") return session.binding && session.binding.recordKindId === undefined
		? { status: "none", sessionKindId }
		: { status: "unavailable", sessionKindId, recordKindId: session.binding?.recordKindId ?? null };
	if (session.status === "native" && session.id === "practice") return { status: "none", sessionKindId };
	const isCurrent = (current: SavedChatRecord | null) => sessionKindStillCurrent(session, chat, current);
	if (session.status === "native" || session.binding.recordKindId === NATIVE_GRAPH_RECORD_KIND) {
		const graph = recordKinds.get(NATIVE_GRAPH_RECORD_KIND)!;
		return { status: "graph", sessionKindId, recordKindId: NATIVE_GRAPH_RECORD_KIND, label: graph.label, coverage: graph.coverage,
			...(session.status === "plugin" ? { isCurrent, sessionSignal: session.signal } : {}) };
	}
	const recordKindId = session.binding.recordKindId;
	if (recordKindId === undefined) return { status: "none", sessionKindId };
	let record: PluginRecordKindResolution | undefined;
	try { record = host?.resolveRecordKind(recordKindId); } catch { /* unavailable */ }
	if (record?.status !== "available") return { status: "unavailable", sessionKindId, recordKindId };
	const requireRecord = record.requireActive;
	return {
		status: "plugin", sessionKindId, recordKindId,
		label: record.definition.label, chunkTokens: record.definition.chunkTokens,
		get coverage() { return record.coverage; },
		definition: record.definition, signal: record.signal, registrationSignal: record.registrationSignal, sessionSignal: session.signal, storageOwner: record.storageOwner,
		isCurrent(current) {
			if (!isCurrent(current)) return false;
			try { requireRecord(); return true; } catch { return false; }
		},
	};
}

/** Capture record authority alongside the exact admitted session. No record
 * failure gates the conversation and no target resolution selects a fallback. */
export function boundPracticeTargetSource(chat: SavedChatRecord, session: Extract<ChatSessionKind, { status: "plugin" }>,
	host: Awaited<ReturnType<typeof sessionKindHost>>, bindingCurrent: (current: SavedChatRecord | null) => boolean): PracticeTargetSource {
	const record = chatRecordTarget(chat, session, host);
	const recordKindId = session.binding.recordKindId;
	const practice = record.status === "plugin" ? record.definition.practiceTargets : undefined;
	const context = recordKindId === undefined ? undefined : Object.freeze({ chatId: chat.id, sessionKindId: session.id, recordKindId });
	const capability = practice && context && { description: practice.description, resolve: (targets: readonly string[]) => practice.resolve(targets, context) };
	return {
		recordKindId, capability,
		authority() {
			if (chatDeletionReserved(chat.id)) return "none";
			const current = stores.chatStore.getChat(chat.id);
			if (!bindingCurrent(current)) return "none";
			return record.status === "graph" || (record.status === "plugin" && record.isCurrent(current)) ? "record" : "session";
		},
	};
}

export async function resolveChatRecord(chat: SavedChatRecord): Promise<ChatRecordTarget> {
	const host = chat.kind === undefined || chat.kind === "teach" || chat.kind === "practice" ? null : await sessionKindHost();
	return chatRecordTarget(chat, classifyChatSessionKind(chat, host), host);
}
