"use client";

import { useEffect, useState } from "react";
import { ANTIGRAVITY_LABEL, ANTIGRAVITY_PROVIDER, type UserSettings } from "@/src/core";
import { useModelCatalog } from "@/components/model-catalog";
import { notifySettingsSaved } from "@/components/settings-signal";
import { Button } from "@/components/ui/button";
import { Toggle } from "./controls";

export function AntigravitySettings() {
	const { catalog, failed, refresh } = useModelCatalog();
	const [enabled, setEnabled] = useState<boolean | null>(null);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		const controller = new AbortController();
		void (async () => {
			try {
				const response = await fetch("/api/settings", { cache: "no-store", signal: controller.signal });
				if (!response.ok) throw new Error();
				const { settings } = await response.json() as { settings: UserSettings | null };
				if (!controller.signal.aborted) setEnabled(settings?.antigravity?.enabled === true);
			} catch {
				if (!controller.signal.aborted) setError("Could not load Google Antigravity settings.");
			}
		})();
		return () => controller.abort();
	}, []);

	async function save(next: boolean) {
		setSaving(true);
		setError(null);
		try {
			const response = await fetch("/api/settings/antigravity", {
				method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: next }),
			});
			if (!response.ok) throw new Error();
			const { settings } = await response.json() as { settings: UserSettings };
			if (settings.antigravity?.enabled !== next) throw new Error();
			setEnabled(next);
			notifySettingsSaved("antigravity");
		} catch {
			setError("Could not save Google Antigravity settings.");
		} finally {
			setSaving(false);
		}
	}

	const provider = catalog?.providers.find((entry) => entry.id === ANTIGRAVITY_PROVIDER);
	const status = failed ? "Could not check installation" : !provider ? "Checking installation…" : provider.keyPresent ? "CLI found" : "CLI not found";
	return <div className="space-y-2">
		<div className="flex items-center gap-3">
			<span className="font-prose text-(length:--lh-prose-size) text-foreground">{ANTIGRAVITY_LABEL}</span>
			<Toggle label={ANTIGRAVITY_LABEL} checked={enabled === true} disabled={enabled === null || saving} onChange={(next) => void save(next)} />
		</div>
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
		{enabled && <>
			<div className="flex flex-wrap items-center gap-3">
				<span role="status" className="text-xs text-muted-foreground">{status}</span>
				<Button type="button" size="xs" variant="outline" onClick={refresh}>Check again</Button>
			</div>
			<p className="text-xs leading-relaxed text-muted-foreground">
				Install Antigravity CLI on the machine running LearnHarness and run <code>agy</code> to sign in with your Google account.
				Then pick a Google Antigravity model. Your Google plan determines model access and quota.
				{" "}<a href="https://antigravity.google/docs/cli/install/" target="_blank" rel="noreferrer" className="underline underline-offset-2">Setup ↗</a>
			</p>
		</>}
	</div>;
}
