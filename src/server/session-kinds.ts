/** Live declarations are used for session drafts and new chats. Saved chats
 * have a separate gate: only their immutable v3 binding authorizes work. */
import type { ChatKind, ChatSessionKindBinding, PluginSessionKindId, SavedChatRecord } from "../core/contracts/chat.ts";
import type { PreparedPluginSessionKind } from "../core/plugin-session-kinds.ts";
import type { PluginSessionShape } from "../core/plugins.ts";
import { hasProbeDone, type LhMessage } from "../core/native-messages.ts";
import { parsePluginKindId, savedSessionKindBinding, type ConversationPhase } from "../core/session-kinds.ts";
import { getPluginHost } from "./plugins.ts";
import { CONVERSATION_TOOL_NAMES } from "../agent/teacher-agent.ts";

type KindHost = Awaited<ReturnType<typeof getPluginHost>>;
type LivePluginKind = {
	status: "plugin"; id: PluginSessionKindId; pluginId: string; pluginName: string;
	definition: PreparedPluginSessionKind; signal: AbortSignal; requireActive(): void;
};
type UnavailableKind = {
	status: "unavailable"; id: ChatKind; pluginId: string; pluginName: string;
	reason: "session-unavailable" | "incompatible" | "lifecycle-incompatible" | "unbound";
	binding?: ChatSessionKindBinding;
};
type NativeKind = { status: "native"; id: "teach" | "practice" };
export type DraftSessionKind = LivePluginKind | UnavailableKind | NativeKind;
export type ChatSessionKind = (LivePluginKind & {
	binding: ChatSessionKindBinding;
}) | UnavailableKind | NativeKind;

export function classifyDraftKind(kind: ChatKind | undefined, host: KindHost | null): DraftSessionKind {
	if (kind === undefined || kind === "teach") return { status: "native", id: "teach" };
	if (kind === "practice") return { status: "native", id: "practice" };
	const pluginId = parsePluginKindId(kind)?.pluginId ?? "";
	try {
		const resolved = pluginId ? host?.resolveSessionKind(kind) : undefined;
		if (resolved?.status === "available") return { status: "plugin", id: kind, pluginId, pluginName: resolved.pluginName, definition: resolved.definition, signal: resolved.signal, requireActive: resolved.requireActive };
		return { status: "unavailable", id: kind, pluginId, pluginName: resolved?.pluginName || pluginId || kind, reason: "session-unavailable" };
	} catch {
		return { status: "unavailable", id: kind, pluginId, pluginName: pluginId || kind, reason: "session-unavailable" };
	}
}

export async function sessionKindHost(): Promise<KindHost | null> {
	try { return await getPluginHost(); } catch { return null; }
}

export async function resolveDraftSessionKind(kind: PluginSessionKindId): Promise<DraftSessionKind> {
	return classifyDraftKind(kind, await sessionKindHost());
}

function selectsLifecycle(definition: PreparedPluginSessionKind): boolean {
	return definition.shape === "teaching" ? definition.quizTypes !== undefined : definition.shape === "practice" && definition.practiceLifecycle !== undefined;
}

/** A new chat snapshots its lifecycle only after the owner's listed types exist. */
export async function createBoundPluginSession<T>(id: PluginSessionKindId, create: (id: PluginSessionKindId, binding: ChatSessionKindBinding) => T): Promise<T | null> {
	const host = await sessionKindHost();
	const draft = classifyDraftKind(id, host);
	if (draft.status !== "plugin" || !host) return null;
	const { definition } = draft;
	const selected = selectsLifecycle(definition);
	try {
		draft.requireActive();
		if (selected && !host.sessionKindHasRunnableTools(definition, CONVERSATION_TOOL_NAMES)) return null;
	} catch { return null; }
	// No await between checking the live capability and saving its binding.
	return create(id, { shape: definition.shape, ...(definition.record !== undefined ? { recordKindId: definition.record } : {}), ...(selected ? { lifecycle: "selected" } : {}) });
}

/** Resolve after any host startup await, using the current chat record. Exact
 * lookups and all subsequent authority checks are synchronous. */
export function classifyChatSessionKind(chat: SavedChatRecord, host: KindHost | null): ChatSessionKind {
	const live = classifyDraftKind(chat.kind, host);
	if (live.status === "native") return live;
	const binding = savedSessionKindBinding(chat);
	const unavailable = (reason: UnavailableKind["reason"]): UnavailableKind => ({
		status: "unavailable", id: live.id, pluginId: live.pluginId, pluginName: live.pluginName, reason,
		...(binding ? { binding } : {}),
	});
	if (!binding) return unavailable("unbound");
	if (live.status === "unavailable") return unavailable("session-unavailable");
	if (live.definition.shape !== binding.shape || live.definition.record !== binding.recordKindId) return unavailable("incompatible");
	if (binding.lifecycle === "selected" && !selectsLifecycle(live.definition)) return unavailable("lifecycle-incompatible");
	// Availability of the named record governs extraction, not conversation.
	return { ...live, binding };
}

export async function resolveChatSessionKind(chat: SavedChatRecord): Promise<ChatSessionKind> {
	const native = chat.kind === undefined || chat.kind === "teach" || chat.kind === "practice";
	return classifyChatSessionKind(chat, native ? null : await sessionKindHost());
}

/** After an await, the admitted work still belongs to this chat and these
 * exact live session kind. A reinstalled registration cannot revive it. */
export function sessionKindStillCurrent(kind: ChatSessionKind, saved: SavedChatRecord, current: SavedChatRecord | null): boolean {
	if (!current || saved.id !== current.id || saved.createdAt !== current.createdAt || saved.kind !== current.kind) return false;
	if (kind.status === "native") return true;
	if (kind.status === "unavailable") return false;
	const binding = savedSessionKindBinding(current);
	if (!binding || binding.shape !== kind.binding.shape || binding.recordKindId !== kind.binding.recordKindId || binding.lifecycle !== kind.binding.lifecycle) return false;
	try { kind.requireActive(); return true; } catch { return false; }
}

/** An unavailable but bound chat retains its saved shape for replay. */
export function sessionShape(kind: ChatSessionKind): PluginSessionShape {
	if (kind.status === "native") return kind.id === "practice" ? "practice" : "teaching";
	return kind.binding?.shape ?? "teaching";
}

export function turnPhaseOf(shape: PluginSessionShape, messages: readonly LhMessage[]): ConversationPhase {
	if (shape !== "teaching") return shape;
	return hasProbeDone(messages) ? "teach" : "probe";
}

export function sessionKindUnavailableReason(kind: UnavailableKind): string {
	switch (kind.reason) {
		case "unbound": return "This older plugin session has no saved binding.";
		case "incompatible": return "The installed session kind no longer matches this session's saved shape or record.";
		case "lifecycle-incompatible": return "The installed session kind no longer declares this session’s selected tools.";
		case "session-unavailable": return `The session kind from the “${kind.pluginName}” plugin is unavailable.`;
	}
}

/** The same refusal for turns, dismissals and side asks. */
export function sessionKindUnavailableResponse(kind: Exclude<ChatSessionKind, NativeKind>): Response {
	return Response.json({
		error: kind.status === "unavailable" ? sessionKindUnavailableReason(kind) : "The saved session binding changed or is no longer available.",
		code: "session-kind-unavailable",
		sessionKindId: kind.id,
		pluginId: kind.pluginId,
		pluginName: kind.pluginName,
	}, { status: 409 });
}

export interface SessionKindStatus {
	id: ChatKind;
	available: boolean;
	/** Saved shape, even if a bound chat is now unavailable. */
	shape?: PluginSessionShape;
	label?: string;
	pluginId?: string;
	pluginName?: string;
	reason?: string;
}

export function sessionKindStatus(kind: ChatSessionKind): SessionKindStatus {
	if (kind.status === "native") return { id: kind.id, available: true, shape: sessionShape(kind) };
	if (kind.status === "plugin") return { id: kind.id, available: true, shape: kind.binding.shape, label: kind.definition.label, pluginId: kind.pluginId, pluginName: kind.pluginName };
	return { id: kind.id, available: false, ...(kind.binding ? { shape: kind.binding.shape } : {}), pluginId: kind.pluginId, pluginName: kind.pluginName, reason: sessionKindUnavailableReason(kind) };
}
