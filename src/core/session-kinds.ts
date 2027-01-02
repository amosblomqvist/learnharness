/**
 * Session kinds (session/record kinds — stage A 2026-11-16, stage B
 * 2026-11-17).
 *
 * A chat's SESSION KIND (contracts/chat.ts ChatKind) decides what the chat
 * extracts into — its RECORD KIND (record-kinds.ts). The two native kinds
 * resolve here; plugin-declared kinds ("<pluginId>:<localId>", owner ruling
 * 2026-11-11 q53) are registered at plugin activation and name their record
 * in their definition, so their record resolves through the plugin host
 * (server/record-kinds.ts) — this module only recognizes their id form.
 *
 * Plugin kinds choose their lifecycle independently of any record kind. An
 * omitted record on a valid binding means this session does not extract.
 */

import { BOUND_PLUGIN_CHAT_VERSION, type ChatKind, type ChatSessionKindBinding, type PluginSessionKindId, type SavedChatRecord } from "./contracts/chat.ts";
import { NATIVE_GRAPH_RECORD_KIND } from "./record-kinds.ts";
import type { PluginSessionShape } from "./plugins.ts";

/** Local ids of plugin-declared kinds share the plugin-id grammar. */
export const PLUGIN_KIND_LOCAL_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FULL_ID = /^([a-z0-9]+(?:-[a-z0-9]+)*):([a-z0-9]+(?:-[a-z0-9]+)*)$/;

/** Split a namespaced plugin kind id; null for native or malformed ids. */
export function parsePluginKindId(id: unknown): { pluginId: string; localId: string } | null {
	if (typeof id !== "string") return null;
	const match = FULL_ID.exec(id);
	return match ? { pluginId: match[1]!, localId: match[2]! } : null;
}

/** True for a well-formed "<pluginId>:<localId>" session kind id. */
export function isPluginSessionKindId(kind: unknown): kind is PluginSessionKindId {
	return parsePluginKindId(kind) !== null;
}

/** A session-kind id a contribution may target: native teach/practice or a
 *  well-formed plugin kind id (which need not be registered yet). */
export function isSessionKindId(kind: unknown): kind is ChatKind {
	return kind === "teach" || kind === "practice" || isPluginSessionKindId(kind);
}

/** A record-kind reference: the native graph or "<pluginId>:<localId>". */
export function isRecordKindRef(id: unknown): id is string {
	return id === NATIVE_GRAPH_RECORD_KIND || parsePluginKindId(id) !== null;
}

/** The agent phase used to run a turn. Free has a single, unphased agent. */
export type ConversationPhase = "practice" | "teach" | "probe" | "free";

export function isPluginSessionShape(shape: unknown): shape is PluginSessionShape {
	return shape === "teaching" || shape === "practice" || shape === "free";
}

/** Only a v3 plugin chat with a valid saved binding can authorize work.
 * Do not turn old, malformed or partially stamped files into bound chats. */
export function savedSessionKindBinding(record: Pick<SavedChatRecord, "kind" | "version" | "sessionKindBinding">): ChatSessionKindBinding | null {
	if (record.version !== BOUND_PLUGIN_CHAT_VERSION || !isPluginSessionKindId(record.kind)) return null;
	const binding = record.sessionKindBinding;
	if (!binding || !isPluginSessionShape(binding.shape)) return null;
	if (binding.lifecycle !== undefined && (binding.lifecycle !== "selected" || binding.shape === "free")) return null;
	return binding.recordKindId === undefined || isRecordKindRef(binding.recordKindId) ? binding : null;
}

/** No record is distinct from a missing, legacy, or invalid binding. */
export function hasNoBoundRecord(record: Pick<SavedChatRecord, "kind" | "version" | "sessionKindBinding">): boolean {
	const binding = savedSessionKindBinding(record);
	return binding !== null && binding.recordKindId === undefined;
}

/** Transcript display policy only: a plugin-record practice pose needs a
 * saved acceptance stamp. No live kind/record registration is consulted. */
export function isPluginRecordBoundPractice(record: Pick<SavedChatRecord, "kind" | "version" | "sessionKindBinding">): boolean {
	const binding = savedSessionKindBinding(record);
	return binding?.shape === "practice" && binding.recordKindId !== undefined && binding.recordKindId !== NATIVE_GRAPH_RECORD_KIND;
}

export function isNativeSessionKind(kind: ChatKind | undefined): kind is "teach" | "practice" | undefined {
	return kind === undefined || kind === "teach" || kind === "practice";
}

/** The exact session-kind id of a saved chat (absent reads as teach). */
export function sessionKindIdOf(kind: ChatKind | undefined): ChatKind {
	return kind ?? "teach";
}

/** The lifecycle SHAPE of a session kind id, by the native mapping only. A
 *  plugin kind's own shape lives in its definition (server/session-kinds.ts
 *  sessionShape); without it a plugin kind id reads as teaching. */
export function sessionShapeOf(kind: ChatKind | undefined): "teaching" | "practice" {
	return kind === "practice" ? "practice" : "teaching";
}

/** A record as a gate sees it: `shape` is the server-resolved shape of its
 *  kind (plugin kinds carry their declared shape); absent, the native
 *  mapping above decides, so an unresolved plugin kind reads as teaching. */
export interface ShapedRecord {
	kind?: string;
	shape?: PluginSessionShape;
}
export function shapeOfRecord(record: ShapedRecord): PluginSessionShape {
	return record.shape ?? sessionShapeOf(record.kind as ChatKind | undefined);
}

/** The record kind a chat of a NATIVE session kind extracts into; null when
 *  the kind writes nothing (practice, owner 2026-10-04: no extraction, no
 *  graph, no coverage). An absent kind reads as teach — no migration.
 *  Plugin kinds return undefined: their definition names the record. */
export function recordKindIdOf(kind: ChatKind | undefined): string | null | undefined {
	if (kind === undefined || kind === "teach") return NATIVE_GRAPH_RECORD_KIND;
	if (kind === "practice") return null;
	return undefined;
}
