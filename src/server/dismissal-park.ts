// Mid-turn the saved record has no pending question yet, so a dismissal can't be validated. It is
// parked and applied at settle, between persistTurn and endTurn, against the saved record; if the
// dismissed thing never materialized, it is dropped. globalThis so the dismiss route and the chat
// handler share one registry.

import { emit } from "../core";
import { ChatInputError, dismissAppends } from "../core/input-events.ts";
import type { ChatStore } from "../core/ports.ts";

export type ParkedDismissal = unknown;

interface LhGlobal {
	__lhParkedDismissals?: Map<string, ParkedDismissal>;
}

function registry(): Map<string, ParkedDismissal> {
	const g = globalThis as typeof globalThis & LhGlobal;
	return (g.__lhParkedDismissals ??= new Map<string, ParkedDismissal>());
}

export function parkDismissal(chatId: string, input: ParkedDismissal): void {
	registry().set(chatId, input);
}

export function takeParkedDismissal(chatId: string): ParkedDismissal | null {
	const parked = registry().get(chatId);
	if (parked === undefined) return null;
	registry().delete(chatId);
	return parked;
}

export function applyParkedDismissal(chatStore: ChatStore, chatId: string): void {
	const input = takeParkedDismissal(chatId);
	if (input === null) return;
	const record = chatStore.getChat(chatId);
	if (!record) return;
	try {
		const appends = dismissAppends(record, input as Parameters<typeof dismissAppends>[1]);
		// No model call follows, so side-chat exchanges stay pending for the next call's budget check.
		chatStore.saveMessages(chatId, [...record.messages, ...appends]);
		emit("record-changed", { chatId });
	} catch (err) {
		if (err instanceof ChatInputError) return;
		throw err;
	}
}
