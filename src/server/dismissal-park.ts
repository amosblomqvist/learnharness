/**
 * PARKED DISMISSALS (owner, 2026-10-04): ESC-discard while the turn is
 * still working. Mid-turn the STORED record holds no pending question or
 * problem (the turn hasn't persisted — its messages land at settle), so a
 * dismissal arriving now CANNOT validate; the old behavior was a hard 409,
 * which left the learner trapped with a phantom question until the turn
 * died (the GLM practice-loop incident: the only escape was killing the
 * dev server).
 *
 * The park (owner ruling: "server-side park"): the dismiss route, finding
 * a live turn, parks the intent and answers 202; the turn's settle path
 * (chat-handler onFinish, AFTER persistTurn, BEFORE endTurn — the same
 * ordering law that makes turn-settled imply durable truth) applies it
 * against the freshly persisted record. Validation runs at APPLY time
 * against real state: if the dismissed question/problem really is pending
 * there, the dismissal lands exactly as the route would have written it;
 * if it never materialized (the call errored, the model re-posed and
 * answered), the park is dropped silently — the thing the user dismissed
 * no longer exists.
 *
 * Lives on globalThis, NOT a module-level Map — the same Next.js module
 * instance discipline as turn-liveness: the dismiss route and the
 * chat-handler entry must see the SAME registry or the park is written in
 * one world and read in another. Ephemeral by design; one parked
 * dismissal per chat (last write wins — there is one dock, one discard).
 */

import { ChatInputError, dismissAppends, emit } from "../core";
import { assertPluginQuestionInputAllowed } from "../core/input-events.ts";
import { preparePluginQuestionDismissal, type PluginQuestionDismissInput } from "./plugin-questions.ts";
import type { ChatStore, ChatWriteOptions } from "../core/ports.ts";
import type { SavedChatRecord } from "../core/contracts/chat.ts";

/** The parked dismissal body — exactly the parsed input the dismiss route
 *  accepted ({type:"dismiss", toolCallId, answer} or
 *  {type:"dismiss-problem", problemCallId}). */
export type ParkedDismissal = unknown;

type SessionCheck = (record: SavedChatRecord) => boolean;
interface ParkedIntent { input: ParkedDismissal; canUseSession?: SessionCheck }
interface LhGlobal {
	__lhParkedDismissals?: Map<string, ParkedIntent>;
}

function registry(): Map<string, ParkedIntent> {
	const g = globalThis as typeof globalThis & LhGlobal;
	return (g.__lhParkedDismissals ??= new Map<string, ParkedIntent>());
}

/** Park (or overwrite) the chat's dismissal intent. Called by the dismiss
 *  route when a turn owns the chat. */
export function parkDismissal(chatId: string, input: ParkedDismissal, canUseSession?: SessionCheck): void {
	registry().set(chatId, { input, canUseSession });
}

function takeIntent(chatId: string): ParkedIntent | undefined {
	const parked = registry().get(chatId);
	registry().delete(chatId);
	return parked;
}

/** Forget every parked dismissal (workspace switch: the intents name
 *  chats in the old workspace and must not apply to a same-id chat in
 *  the new one). */
export function clearAllParkedDismissals(): void {
	registry().clear();
}

/** Take the chat's parked dismissal (removes it). Returns null when nothing is parked. */
export function takeParkedDismissal(chatId: string): ParkedDismissal | null {
	return takeIntent(chatId)?.input ?? null;
}

/** Apply the chat's parked dismissal, if any, against the current record.
 *  Runs in the turn's onFinish — between persistTurn and endTurn, so a
 *  client reacting to "turn-settled" reads the dismissal already in the
 *  record. The append path is the route's own (dismissAppends); a
 *  ChatInputError means the dismissed thing never materialized — the park
 *  is dropped, silence is the correct outcome. Emits "record-changed"
 *  exactly when something was written. */
export function applyParkedDismissal(chatStore: ChatStore, chatId: string, options?: ChatWriteOptions, canSettle?: SessionCheck): void {
	// Consume even on refusal; a replacement registration cannot revive it.
	const intent = takeIntent(chatId);
	if (!intent || intent.input === null) return;
	const record = chatStore.getChat(chatId);
	if (!record || intent.canUseSession?.(record) === false || canSettle?.(record) === false) return;
	const { input } = intent;
	try {
		assertPluginQuestionInputAllowed(record.messages, input as { type: string });
		const appends = (input as { type?: string }).type === "dismiss-plugin-question"
			? preparePluginQuestionDismissal(record, input as PluginQuestionDismissInput)
			: dismissAppends(record, input as Parameters<typeof dismissAppends>[1]);
		// Settlement/dismissal does not run another model call. Keep new
		// side exchanges pending until that call's context-budget gate.
		chatStore.saveMessages(chatId, [...record.messages, ...appends], options);
		emit("record-changed", { chatId });
	} catch (err) {
		if (err instanceof ChatInputError) return; // never materialized — drop
		throw err;
	}
}
