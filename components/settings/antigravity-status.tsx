"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ANTIGRAVITY_MINIMUM_VERSION, antigravityToolBudgetWarning, type AntigravityStatus, type UserSettings } from "@/src/core";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { checkAntigravityStatus } from "@/components/model-catalog";
import { Button } from "@/components/ui/button";
import { Toggle } from "./controls";

export function antigravityStatusLabel(status: AntigravityStatus | null): string {
	switch (status?.state) {
		case "not-found": return "Not found";
		case "meets-minimum": return `Version ${status.version} · ${status.modelCount === undefined ? "meets minimum" : `${status.modelCount} ${status.modelCount === 1 ? "model" : "models"} discovered`}`;
		case "update-required": return `Version ${status.version} · update required`;
		default: return "Version could not be checked";
	}
}

export function AntigravityInstallationStatus() {
	const [enabled, setEnabled] = useState(false);
	const [loaded, setLoaded] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<AntigravityStatus | null>(null);
	const [busy, setBusy] = useState(false);
	const request = useRef<AbortController | null>(null);
	const settingsRead = useRef<AbortController | null>(null);
	const settingsWrite = useRef<AbortController | null>(null);

	const read = useCallback(async () => {
		settingsRead.current?.abort();
		const controller = new AbortController();
		settingsRead.current = controller;
		setLoaded(false);
		try {
			const response = await fetch("/api/settings", { cache: "no-store", signal: controller.signal });
			if (!response.ok) throw new Error("settings unavailable");
			const body = await response.json() as { settings: UserSettings | null };
			if (!controller.signal.aborted) {
				setEnabled(body.settings?.antigravity?.enabled === true);
				setLoaded(true);
				setError(null);
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not load Antigravity settings.");
		}
	}, []);
	useEffect(() => {
		void read();
		return () => { settingsRead.current?.abort(); settingsWrite.current?.abort(); };
	}, [read]);
	useSettingsSaved((section) => {
		if (section === "antigravity") void read();
		else if (section === "agent" && enabled) void refresh(false);
	});

	const save = async (next: boolean) => {
		const controller = new AbortController();
		settingsWrite.current = controller;
		settingsRead.current?.abort();
		setSaving(true);
		setError(null);
		try {
			const response = await fetch("/api/settings/antigravity", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enabled: next }),
				signal: controller.signal,
			});
			if (!response.ok) throw new Error("settings write failed");
			const body = await response.json() as { settings: UserSettings };
			if (typeof body.settings?.antigravity?.enabled !== "boolean") throw new Error("invalid settings response");
			if (!controller.signal.aborted) {
				setEnabled(body.settings.antigravity.enabled);
				notifySettingsSaved("antigravity");
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not save Antigravity settings.");
		} finally {
			if (!controller.signal.aborted) setSaving(false);
		}
	};

	const refresh = useCallback(async (explicit = false) => {
		if (!enabled) return;
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		setBusy(true);
		try {
			const value = await checkAntigravityStatus(explicit);
			if (!controller.signal.aborted) setStatus(value);
		} catch {
			if (!controller.signal.aborted) setStatus(null);
		} finally {
			if (!controller.signal.aborted) setBusy(false);
		}
	}, [enabled]);
	useEffect(() => {
		if (enabled) void refresh();
		else { request.current?.abort(); setStatus(null); setBusy(false); }
		return () => request.current?.abort();
	}, [enabled, refresh]);

	return <div className="space-y-2" data-testid="antigravity-installation">
		<div className="flex items-center gap-3">
			<span className="font-prose text-(length:--lh-prose-size) text-foreground">Antigravity (ACP)</span>
			<Toggle label="Antigravity (ACP)" checked={enabled} disabled={!loaded || saving} onChange={(next) => void save(next)} />
		</div>
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
		{enabled && <>
			<div className="flex flex-wrap items-center gap-3">
				<span role="status" className="text-xs text-muted-foreground">{busy ? "Checking…" : antigravityStatusLabel(status)}</span>
				<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} onClick={() => void refresh(true)} data-testid="antigravity-check-again">Check again</Button>
			</div>
			{!busy && status?.catalogError && <p role="alert" className="text-xs text-error">{status.catalogError}</p>}
			{!busy && antigravityToolBudgetWarning(status?.toolBudget) && (
				<p role="alert" data-testid="antigravity-tool-budget-warning" className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs leading-relaxed text-warning">
					{antigravityToolBudgetWarning(status?.toolBudget)}
				</p>
			)}
			<p className="text-xs leading-relaxed text-muted-foreground"><strong className="font-medium">Install and sign in to Antigravity CLI (agy) in your terminal, then select a model in Models.</strong> LearnHarness starts it on demand; no background process required.</p>
			<p className="text-xs leading-relaxed text-muted-foreground">Checks version and discovers models without inference—not a guarantee of quota or successful inference. Antigravity controls billing. Requires v{ANTIGRAVITY_MINIMUM_VERSION}+. <a href="https://antigravity.google/docs/getting-started" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">Setup ↗</a></p>
			<p className="text-xs leading-relaxed text-muted-foreground">Antigravity uses its native tool permissions. Actions already allowed by the CLI may not request LearnHarness approval.</p>
		</>}
	</div>;
}
