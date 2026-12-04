"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AssistantCheckView } from "@/src/core";
import { useServerEvent, useServerResync } from "./server-events";

/**
 * The teaching assistant's cards for one session: what it found when it
 * checked the teacher's turns. Notify-then-fetch, like the question helper:
 * the server announces `assistant-checks-changed` and the list is read again
 * from GET /api/chats/:id/assistant-checks.
 */
export interface AssistantChecksView {
	checks: readonly AssistantCheckView[];
	/** Hide a card. Resolves false when the server refused (its note still waits). */
	dismiss(id: string): Promise<boolean>;
	/** Record that the learner sent a card's findings to the teacher. */
	markSent(id: string): Promise<boolean>;
}

async function readChecks(chatId: string): Promise<AssistantCheckView[] | null> {
	try {
		const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}/assistant-checks`);
		if (!res.ok) return null;
		return ((await res.json()) as { checks?: AssistantCheckView[] }).checks ?? [];
	} catch { return null; }
}

async function postOp(chatId: string, op: "dismiss" | "sent", id: string): Promise<boolean> {
	try {
		const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}/assistant-checks`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ op, id }),
		});
		return res.ok;
	} catch { return false; }
}

export function useAssistantChecks(chatId: string): AssistantChecksView {
	const [state, setState] = useState<{ chatId: string; checks: AssistantCheckView[] }>({ chatId, checks: [] });
	const current = useRef(chatId);
	current.current = chatId;

	const refresh = useCallback(async () => {
		const asked = current.current;
		const checks = await readChecks(asked);
		if (checks && current.current === asked) setState({ chatId: asked, checks });
	}, []);

	useEffect(() => { void refresh(); }, [chatId, refresh]);
	useServerEvent("assistant-checks-changed", (event) => { if (event.chatId === current.current) void refresh(); });
	useServerResync(() => { void refresh(); });

	const dismiss = useCallback(async (id: string) => {
		const ok = await postOp(current.current, "dismiss", id);
		void refresh();
		return ok;
	}, [refresh]);
	const markSent = useCallback(async (id: string) => {
		const ok = await postOp(current.current, "sent", id);
		void refresh();
		return ok;
	}, [refresh]);

	// Another session's cards never show while this one's are being read.
	return { checks: state.chatId === chatId ? state.checks : [], dismiss, markSent };
}
