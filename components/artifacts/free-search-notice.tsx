"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { FREE_SEARCH_ENGINES, SEARCH_ENGINES, type FreeSearchSetting, type ResearchResult, type SearchStatus } from "@/src/core";

/**
 * What a learner should know after research used free search: who received the
 * searches (until they pick or acknowledge a service), and that the free limit
 * cut the research short. Both disappear once that service is no longer in use.
 */
export function FreeSearchNotice({ used }: { used: NonNullable<ResearchResult["freeSearch"]> }) {
	const { open } = useSettingsDialog();
	const [status, setStatus] = useState<SearchStatus | null>(null);
	const [error, setError] = useState(false);
	const refresh = useCallback(() => {
		fetch("/api/search")
			.then((res) => res.json())
			.then((body: SearchStatus) => setStatus(body))
			.catch(() => setStatus(null));
	}, []);
	useEffect(refresh, [refresh]);
	useSettingsSaved((section) => { if (section === "agent" || section === "keys") refresh(); });

	async function choose(free: FreeSearchSetting) {
		setError(false);
		try {
			const res = await fetch("/api/search", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ free }),
			});
			if (!res.ok) throw new Error(String(res.status));
			notifySettingsSaved("agent");
		} catch {
			setError(true);
		}
	}

	const current = FREE_SEARCH_ENGINES.find(({ id }) => id === used.engine);
	const other = FREE_SEARCH_ENGINES.find(({ id }) => id !== used.engine);
	if (!current || !other || !status?.free || status.engine !== used.engine) return null;
	// Only the default service, Exa, can run without having been chosen.
	const unacknowledged = !status.free.chosen;
	if (!unacknowledged && !used.limited) return null;

	return (
		<div className="mt-2 flex flex-col gap-3 rounded-xl border bg-card p-3 text-xs text-muted-foreground" data-testid="free-search-notice">
			{unacknowledged && (
				<div data-testid="free-search-first-use">
					<p>Free search by {current.label}. {current.label} sees your searches and may use them to train its models.</p>
					<div className="mt-2 flex gap-2">
						<NoticeButton onClick={() => void choose("off")}>Turn off</NoticeButton>
						<NoticeButton onClick={() => void choose(used.engine)}>Got it</NoticeButton>
					</div>
				</div>
			)}
			{used.limited && (
				<div data-testid="free-search-limit">
					<p>Free {current.label} search hit its limit, so this research was cut short.</p>
					<div className="mt-2 flex flex-wrap gap-2">
						<NoticeButton onClick={() => open("keys", SEARCH_ENGINES.find(({ id }) => id === used.engine)?.envVar)}>
							Add {current.id === "exa" ? "an" : "a"} {current.label} key
						</NoticeButton>
						<NoticeButton onClick={() => void choose(other.id)}>Switch to free {other.label}</NoticeButton>
					</div>
					<p className="mt-2">{other.label} {other.disclosure}</p>
				</div>
			)}
			{error && <p role="alert" className="text-error">Could not save. Try again.</p>}
		</div>
	);
}

function NoticeButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
	return (
		<button
			type="button"
			onClick={onClick}
			className="rounded-sm border border-border bg-card px-2 py-0.5 font-ui text-foreground transition-colors hover:border-muted-foreground/50"
		>
			{children}
		</button>
	);
}
