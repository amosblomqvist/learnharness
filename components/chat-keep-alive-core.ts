"use client";

import { createContext, type ComponentProps } from "react";
import type { ChatFromSeed } from "@/components/chat";
import { recordFingerprint } from "@/components/session-core";
import { parseSessionSeed } from "@/components/session-seed";

/** The keep-alive host's report channel (components/chat-keep-alive.tsx).
 *  Absent outside the host: sessions then behave exactly as before. */
export interface ChatKeepAliveReport {
	/** A session's effects (re)mounted: it is on screen. */
	shown(chatId: string): void;
	/** A session was hidden or unmounted: its record fingerprint while at
	 *  rest (SessionModel.restFingerprint), or null when it was busy. */
	hidden(chatId: string, restFingerprint: string | null): void;
}

export const ChatKeepAliveContext = createContext<ChatKeepAliveReport | null>(null);

export type KeptChatProps = ComponentProps<typeof ChatFromSeed>;

/** Sessions kept mounted: the visible one plus three hidden. Each holds
 *  its transcript's DOM, so this is a memory/speed trade. */
export const MAX_KEPT_CHATS = 4;

export interface KeptEntry {
	id: string;
	/** React key: a new one remounts the session. */
	key: string;
	props: KeptChatProps;
	/** Recency stamp for eviction. */
	used: number;
}

/** May a hidden session be shown again as is, given the page's fresh props? */
export function canReuseKeptChat(kept: KeptChatProps, fresh: KeptChatProps, restFingerprint: string | null): boolean {
	if (restFingerprint === null) return false;
	if (fresh.initiallyInFlight || fresh.initiallyCompacting || fresh.initialError !== undefined || fresh.initialPrompt) return false;
	if (fresh.title !== kept.title || fresh.kind !== kept.kind || fresh.initialConfigured !== kept.initialConfigured) return false;
	return recordFingerprint(parseSessionSeed(fresh.seedJson).messages) === restFingerprint;
}

/**
 * The host's registration step (pure). `rest` is the session's report
 * since it was last registered: undefined when it was never hidden (a
 * refresh of the visible page: update in place, as a keyed <ChatFromSeed> did),
 * else its rest fingerprint or null.
 */
export function registerKeptChat(
	entries: readonly KeptEntry[],
	fresh: KeptChatProps,
	rest: string | null | undefined,
	mintKey: (id: string) => string,
	now: number,
	max = MAX_KEPT_CHATS,
): KeptEntry[] {
	const id = fresh.chatId;
	const existing = entries.find((e) => e.id === id);
	const keep = existing !== undefined && (rest === undefined || canReuseKeptChat(existing.props, fresh, rest));
	const entry: KeptEntry = { id, key: keep ? existing.key : mintKey(id), props: fresh, used: now };
	// Replace in place (stable DOM order for the kept ones), else append.
	let next = existing ? entries.map((e) => (e.id === id ? entry : e)) : [...entries, entry];
	while (next.length > max) {
		const oldest = next.filter((e) => e.id !== id).reduce((a, b) => (b.used < a.used ? b : a));
		next = next.filter((e) => e !== oldest);
	}
	return next;
}
