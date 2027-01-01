import { createHash } from "node:crypto";

import type { Message, SimpleStreamOptions, StreamFunction } from "@earendil-works/pi-ai";

import type { ClaudeResumeReference } from "../../core/claude-resume.ts";
import { conversationForReuse } from "./reuse-context.ts";

/** One lesson turn's access to its saved CLI session. The host owns the durable
 * copy: it seeds `reference`, and saves the final one once the turn settles. */
export interface ClaudeResumeLink {
	readonly owner: string;
	/** The last point where the CLI session and the transcript agree. */
	reference?: ClaudeResumeReference;
	/** Clear the durable copy. Throws if it could not be cleared. */
	invalidate(): void;
}

export type ClaudeResumeOptions = SimpleStreamOptions & { claudeResume?: ClaudeResumeLink };
export type ResumeSetup = { model: string; effort: string; systemPrompt: string; tools: unknown };
export type ResumePoint = { sessionId: string; messageCount: number };

/** The CLI streams thinking as empty text and the app may drop it, so it cannot decide a match.
 * The environment is left out because it can differ after every restart. */
function fingerprint(owner: string, setup: ResumeSetup, conversation: readonly unknown[]): string {
	const history = conversation.map((entry) => {
		const { content, ...message } = entry as { content: unknown };
		return { ...message, content: Array.isArray(content) ? content.filter((block: { type?: string }) => block.type !== "thinking") : content };
	});
	return createHash("sha256").update(JSON.stringify([owner, setup, history])).digest("hex");
}

/** Take the saved point before anything can change the CLI session. A turn that
 * does not publish a new one leaves none, so the next turn sends the full lesson. */
export function claimResume(link: ClaudeResumeLink | undefined, setup: ResumeSetup, messages: Message[]): ResumePoint | undefined {
	const reference = link?.reference;
	if (!link || !reference) return undefined;
	link.reference = undefined;
	link.invalidate();
	const conversation = conversationForReuse(messages);
	const { sessionId, messageCount } = reference;
	if (conversation.length <= messageCount || fingerprint(link.owner, setup, conversation.slice(0, messageCount)) !== reference.fingerprint) return undefined;
	return { sessionId, messageCount };
}

export function publishResume(link: ClaudeResumeLink, sessionId: string, setup: ResumeSetup, conversation: readonly unknown[]): void {
	link.reference = { sessionId, messageCount: conversation.length, fingerprint: fingerprint(link.owner, setup, conversation) };
}

export function withClaudeResume(streamFn: StreamFunction, link: ClaudeResumeLink | undefined): StreamFunction {
	if (!link) return streamFn;
	return (model, context, options) => {
		const linked: ClaudeResumeOptions = { ...options, claudeResume: link };
		return streamFn(model, context, linked);
	};
}
