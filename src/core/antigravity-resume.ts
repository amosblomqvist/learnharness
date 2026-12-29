import type { SavedChatRecord, SideChatThread } from "./contracts/chat.ts";
import type { ClaudeResumeReference } from "./claude-resume.ts";
import type { PluginAgentRecord } from "./plugin-agents.ts";

/** Local-only reference to a native AGY session. The fingerprint covers the
 * exact synchronized model projection and config, not a transcript copy.
 * This cache is never part of the public chat/plugin/export record. */
export interface AntigravityResumeReference {
	sessionId: string;
	messageCount: number;
	fingerprint: string;
}

export interface StoredChatRecord extends SavedChatRecord {
	claudeResume?: ClaudeResumeReference;
	antigravityResume?: AntigravityResumeReference;
}

export interface StoredPluginAgentRecord extends PluginAgentRecord {
	antigravityResume?: AntigravityResumeReference;
}

export interface StoredSideChatThread extends SideChatThread {
	antigravityResume?: AntigravityResumeReference;
}

export function sameAntigravityResume(a: AntigravityResumeReference | undefined, b: AntigravityResumeReference | undefined): boolean {
	return a === undefined ? b === undefined : !!b && a.sessionId === b.sessionId && a.fingerprint === b.fingerprint && a.messageCount === b.messageCount;
}

/** Malformed or stale references are ignored; they do not invalidate learning
 * records or authorize a native load. Validation of the projection itself
 * belongs to the runtime, which also knows the selected model and tools. */
export function validAntigravityResume(value: unknown, messageCount: number): value is AntigravityResumeReference {
	if (!value || typeof value !== "object") return false;
	const ref = value as Partial<AntigravityResumeReference>;
	return typeof ref.sessionId === "string" && ref.sessionId.length > 0 && ref.sessionId.length <= 1024 &&
		!/[\u0000-\u001f\u007f]/.test(ref.sessionId) &&
		typeof ref.messageCount === "number" && Number.isSafeInteger(ref.messageCount) && ref.messageCount > 0 && ref.messageCount <= messageCount &&
		typeof ref.fingerprint === "string" && /^(?:v[34]:[a-f0-9]{64}:[a-f0-9]{64}:)?[a-f0-9]{64}$/.test(ref.fingerprint);
}
