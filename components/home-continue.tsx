"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { ChatListItem } from "@/src/core";
import { continueMeta } from "@/components/continue-meta";
import { shortAgo } from "@/components/session-time";
import { useServerEvent, useServerResync } from "@/components/server-events";

/** Home's "Continue": the most recent sessions, newest first. Renders
 *  nothing at all when there are none. */
export function ContinueList({ limit = 6, initial }: { limit?: number; initial?: ChatListItem[] }) {
	const [chats, setChats] = useState<ChatListItem[] | null>(initial ?? null);
	const inFlight = useRef(false);
	const refresh = useCallback(async () => {
		if (inFlight.current) return;
		inFlight.current = true;
		try {
			const res = await fetch("/api/chats", { cache: "no-store" });
			const d = (await res.json()) as { chats: ChatListItem[] };
			setChats(d.chats);
		} catch {
			setChats((prev) => prev ?? []);
		} finally {
			inFlight.current = false;
		}
	}, []);
	useEffect(() => { if (!initial) void refresh(); }, [initial, refresh]);
	useServerEvent("chats-changed", () => void refresh());
	useServerEvent("turn-settled", () => void refresh());
	useServerResync(() => void refresh());

	const rows = (chats ?? []).slice(0, limit);
	if (rows.length === 0) return null;
	return (
		<div data-testid="continue-list" className="mt-8">
			<div className="mb-1 font-mono text-[11px] tracking-wide text-jlt-faint">CONTINUE</div>
			{rows.map((c) => {
				const meta = continueMeta(c);
				return (
					<Link
						key={c.id}
						href={`/chat/${c.id}`}
						className="flex items-baseline gap-4 border-b border-border py-3 text-sm transition-colors duration-100 hover:text-foreground"
					>
						<span className="min-w-0 truncate text-foreground">{c.title}</span>
						{meta && <span className="shrink-0 text-[13px] text-jlt-mute">{meta}</span>}
						<span className="ml-auto shrink-0 font-mono text-[11px] text-jlt-faint">{shortAgo(c.updatedAt)}</span>
					</Link>
				);
			})}
		</div>
	);
}
