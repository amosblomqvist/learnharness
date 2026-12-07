"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type { StorageHealthSnapshot } from "@/src/core";

/**
 * Non-intrusive dismissible banner surfacing quarantined/recovered storage
 * files and skipped JSONL ledger lines without exposing raw file contents.
 */
export function StorageHealthBanner({
	initialSnapshot,
}: {
	initialSnapshot?: StorageHealthSnapshot | null;
}) {
	const [snapshot, setSnapshot] = useState<StorageHealthSnapshot | null>(initialSnapshot ?? null);
	const [dismissing, setDismissing] = useState(false);

	const refresh = useCallback(async () => {
		if (initialSnapshot !== undefined) return;
		try {
			const res = await fetch("/api/storage/health");
			if (!res.ok) return;
			const data = (await res.json()) as StorageHealthSnapshot;
			setSnapshot(data);
		} catch {
			// Ignore transient fetch errors during startup/reload.
		}
	}, [initialSnapshot]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	useServerEvent("storage-health-changed", () => {
		void refresh();
	});

	useServerResync(() => {
		void refresh();
	});

	const handleDismiss = useCallback(async () => {
		if (dismissing) return;
		setDismissing(true);
		try {
			const res = await fetch("/api/storage/health", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ op: "dismiss" }),
			});
			if (res.ok) {
				const data = (await res.json()) as StorageHealthSnapshot;
				setSnapshot(data);
			}
		} catch {
			// Preserve banner on network error.
		} finally {
			setDismissing(false);
		}
	}, [dismissing]);

	if (!snapshot || snapshot.incidents.length === 0) return null;

	return (
		<div
			role="status"
			data-testid="storage-health-banner"
			className="fixed bottom-4 right-4 z-40 w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-amber-500/40 bg-card/95 p-3 text-xs shadow-lg backdrop-blur"
		>
			<div className="flex items-start justify-between gap-2">
				<div className="flex min-w-0 items-start gap-2">
					<AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />
					<div className="min-w-0 space-y-1">
						<div className="font-semibold text-foreground">Storage recovery notice</div>
						<ul className="space-y-1 text-muted-foreground">
							{snapshot.incidents.map((incident) => (
								<li key={incident.id} data-testid={`storage-incident-${incident.store}`} className="break-words">
									{incident.message}
								</li>
							))}
						</ul>
					</div>
				</div>
				<button
					type="button"
					data-testid="storage-health-dismiss"
					disabled={dismissing}
					aria-label="Dismiss storage recovery notice"
					onClick={() => { void handleDismiss(); }}
					className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
				>
					<X className="size-3.5" />
				</button>
			</div>
		</div>
	);
}
