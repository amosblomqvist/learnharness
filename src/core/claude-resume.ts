/** Local-only reference to a session saved by the Claude Code CLI. The count
 * covers model-visible messages, not record entries. Never part of the public
 * chat, plugin or export record. */
export interface ClaudeResumeReference {
	sessionId: string;
	messageCount: number;
	fingerprint: string;
}

/** A malformed reference is ignored; it never invalidates the learning record.
 * The runtime still has to match the fingerprint before it resumes. */
export function validClaudeResume(value: unknown): value is ClaudeResumeReference {
	if (!value || typeof value !== "object") return false;
	const ref = value as Partial<ClaudeResumeReference>;
	return typeof ref.sessionId === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ref.sessionId) &&
		typeof ref.messageCount === "number" && Number.isSafeInteger(ref.messageCount) && ref.messageCount > 0 &&
		typeof ref.fingerprint === "string" && /^[0-9a-f]{64}$/.test(ref.fingerprint);
}
