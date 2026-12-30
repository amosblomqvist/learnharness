"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useServerEvent, useServerResync } from "./server-events";

/** The open session's title. The server can rename a session while a lesson
 * streams, so a notification refetches the title alone, not the transcript. */
export function useSessionTitle(chatId: string, initialTitle: string) {
	const [title, setTitle] = useState(initialTitle);
	const revision = useRef(0);
	const refresh = useCallback(async () => {
		const request = ++revision.current;
		try {
			const response = await fetch(`/api/chats/${encodeURIComponent(chatId)}?view=title`, { cache: "no-store" });
			if (!response.ok) return;
			const record = await response.json() as { title?: unknown };
			if (request === revision.current && typeof record.title === "string") setTitle(record.title);
		} catch {
			// Keep the last known title; the next notification or reconnect retries.
		}
	}, [chatId]);
	const applyRename = useCallback((next: string) => {
		// A completed rename supersedes any older read still in flight.
		revision.current++;
		setTitle(next);
	}, []);
	useEffect(() => {
		setTitle(initialTitle);
		void refresh();
		return () => { revision.current++; };
	}, [initialTitle, refresh]);
	useServerEvent("chats-changed", () => void refresh());
	useServerResync(() => void refresh());
	return [title, applyRename] as const;
}
