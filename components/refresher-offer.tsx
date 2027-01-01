"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { onSettingsSaved } from "./settings-signal";
import { DumbbellIcon } from "lucide-react";
import type { RefresherOffer, RefresherResponse } from "@/src/core";

/** Read on a Graph visit and after an explicit General settings change. */
export function useRefresherOffer(active: boolean) {
	const [offer, setOffer] = useState<RefresherOffer | null>(null);
	const [pending, setPending] = useState(false);
	const [failed, setFailed] = useState(false);
	const locked = useRef(false);
	const read = useRef<AbortController | null>(null);
	useEffect(() => {
		if (!active) return;
		const load = () => {
			read.current?.abort();
			const request = new AbortController();
			read.current = request;
			setOffer(null);
			setFailed(false);
			void fetch("/api/refresher", { signal: request.signal })
				.then(res => res.ok ? res.json() as Promise<{ offer: RefresherOffer | null }> : { offer: null })
				.then(body => { if (!request.signal.aborted) setOffer(body.offer); })
				.catch(() => {}); // no offer is the quiet default
		};
		load();
		const unsubscribe = onSettingsSaved(section => { if (section === "general") load(); });
		return () => { read.current?.abort(); unsubscribe(); };
	}, [active]);

	// The three buttons express a single decision, including the async creation
	// before a start is recorded. A ref closes the gap before React rerenders.
	const choose = async (action: (offered: RefresherOffer) => Promise<unknown>) => {
		if (!offer || !active || locked.current) return;
		locked.current = true;
		setPending(true);
		setFailed(false);
		try { await action(offer); }
		finally { locked.current = false; setPending(false); }
	};
	const respond = useCallback(async (offered: RefresherOffer, type: RefresherResponse["type"], chatId?: string) => {
		const res = await fetch("/api/refresher", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ type, chatId, policy: offered.policy,
				lessons: offered.lessons.map(lesson => lesson.chatId), ideas: offered.ideas.map(idea => idea.id) }),
		}).catch(() => null);
		if (res?.ok || res?.status === 409) {
			read.current?.abort();
			setOffer(null);
			return res.ok;
		}
		setFailed(true);
		return false;
	}, []);
	return { offer: active ? offer : null, pending, failed, choose, respond };
}

const quiet = "cursor-pointer rounded-full px-2 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";

/** One quiet line above the composer. It names lessons, never the ideas:
 *  naming an idea would already do the recall. No count of missed offers. */
export function RefresherOfferRow({ offer, disabled, onStart, onLater, onStop }: {
	offer: RefresherOffer;
	disabled?: boolean;
	onStart: () => void;
	onLater: () => void;
	onStop: () => void;
}) {
	const count = offer.problems;
	return (
		<section
			aria-label="Refresher"
			data-testid="refresher-offer"
			className="mb-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-2xl border bg-card/95 py-1.5 pl-3 pr-2 font-ui text-xs shadow-sm"
		>
			<DumbbellIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
			<p className="flex min-w-40 flex-1 items-baseline gap-1.5">
				<span className="shrink-0 text-muted-foreground">Refresher</span>
				<span className="min-w-0 truncate text-foreground" title={offer.lessons.map((lesson) => lesson.title).join(", ")}>
					{offer.lessons.map((lesson) => lesson.title).join(", ")}
				</span>
				<span className="shrink-0 text-muted-foreground">{count === 1 ? "1 problem" : `${count} problems`}</span>
			</p>
			<div className="flex items-center gap-0.5">
				<button type="button" data-testid="refresher-stop" disabled={disabled} onClick={onStop} className={quiet}>
					Don’t offer again
				</button>
				<button type="button" data-testid="refresher-later" disabled={disabled} onClick={onLater} className={quiet}>
					Later
				</button>
				<button
					type="button"
					data-testid="refresher-start"
					disabled={disabled}
					onClick={onStart}
					className="cursor-pointer rounded-full border border-border px-2.5 py-1 text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent"
				>
					Start
				</button>
			</div>
		</section>
	);
}
