"use client";

/**
 * CHAT KEEP-ALIVE: switching between sessions keeps the last few mounted
 * but hidden (React <Activity>), so returning to one shows it at once —
 * no transcript re-render (markdown, KaTeX, code highlighting, layout),
 * and its unsent fields, scroll and folds are as they were left.
 *
 * Shape: app/chat/layout.tsx wraps the /chat routes in <ChatKeepAlive>.
 * The [id] page renders <KeptChat {...props}/>, which renders nothing and
 * hands its fresh server props to the host; the host renders every kept
 * session, the current one visible, the rest hidden. Hidden sessions run no
 * effects (Activity cleans them up), so a hidden chat holds no stream, no
 * listener and no poll; showing it again re-runs its effects like a mount.
 *
 * Freshness: a hidden session is reused only when it was AT REST when
 * hidden (SessionModel.restFingerprint) and the server's fresh record
 * still matches it, with no turn, compaction, error or opening prompt
 * pending. Anything else remounts it from the fresh props — exactly what
 * every switch did before.
 */

import { Activity, createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useParams } from "next/navigation";
import { ChatFromSeed } from "@/components/chat";
import { ChatKeepAliveContext, registerKeptChat, type ChatKeepAliveReport, type KeptChatProps, type KeptEntry } from "@/components/chat-keep-alive-core";

interface Registry {
	register(props: KeptChatProps): void;
}
const RegistryContext = createContext<Registry | null>(null);

export function ChatKeepAlive({ children }: { children: ReactNode }) {
	const params = useParams<{ id?: string | string[] }>();
	const currentId = typeof params?.id === "string" ? params.id : undefined;
	// `shown` is the session the host last registered for display. It, not
	// the URL, reveals a kept session: the reuse decision must come first,
	// or a stale session would re-run its mount effects before being
	// replaced. The URL only hides (a navigation away hides at once).
	const [state, setState] = useState<{ entries: readonly KeptEntry[]; shown?: string }>({ entries: [] });
	const rests = useRef(new Map<string, string | null>());
	const clock = useRef(0);
	const generation = useRef(0);

	const report = useMemo<ChatKeepAliveReport>(() => ({
		shown(chatId) { rests.current.delete(chatId); },
		hidden(chatId, restFingerprint) { rests.current.set(chatId, restFingerprint); },
	}), []);
	const registry = useMemo<Registry>(() => ({
		register(props) {
			const rest = rests.current.get(props.chatId);
			rests.current.delete(props.chatId);
			const now = ++clock.current;
			const key = `${props.chatId}#${++generation.current}`;
			setState((prev) => {
				const entries = registerKeptChat(prev.entries, props, rest, () => key, now);
				for (const id of rests.current.keys()) if (!entries.some((e) => e.id === id)) rests.current.delete(id);
				return { entries, shown: props.chatId };
			});
		},
	}), []);

	return (
		<RegistryContext.Provider value={registry}>
			<ChatKeepAliveContext.Provider value={report}>
				{state.entries.map((e) => (
					<Activity key={e.key} mode={e.id === currentId && e.id === state.shown ? "visible" : "hidden"}>
						<ChatFromSeed {...e.props} />
					</Activity>
				))}
			</ChatKeepAliveContext.Provider>
			{children}
		</RegistryContext.Provider>
	);
}

/** The [id] page's stand-in: hands the fresh server props to the host,
 *  which renders the session. Outside a host it renders the session itself. */
export function KeptChat(props: KeptChatProps) {
	const registry = useContext(RegistryContext);
	useLayoutEffect(() => {
		registry?.register(props);
	}, [registry, props]);
	if (!registry) return <ChatFromSeed key={props.chatId} {...props} />;
	return null;
}
