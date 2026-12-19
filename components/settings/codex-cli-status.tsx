"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { type CodexCliStatus, type UserSettings } from "@/src/core";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { Button } from "@/components/ui/button";
import { Toggle } from "./controls";

export function codexCliStatusLabel(status: CodexCliStatus | null): string {
	switch (status?.state) {
		case "ready": {
			const parts: string[] = [];
			if (status.planType) parts.push(`OpenAI ${status.planType.toUpperCase()}`);
			if (status.email) parts.push(status.email);
			if (status.modelCount > 0) parts.push(`${status.modelCount} models`);
			return parts.length > 0 ? parts.join(" · ") : "Connected via ~/.codex/auth.json";
		}
		case "expired": return "Token expired — re-authenticate via `codex login`";
		case "not-logged-in": return "No OAuth token in ~/.codex/auth.json";
		case "not-found": return "~/.codex/auth.json not found";
		default: return "Status could not be checked";
	}
}

export function CodexCliInstallationStatus() {
	const [enabled, setEnabled] = useState(false);
	const [loaded, setLoaded] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<CodexCliStatus | null>(null);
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
				setEnabled(body.settings?.codexCli?.enabled === true);
				setLoaded(true);
				setError(null);
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not load Codex CLI settings.");
		}
	}, []);
	useEffect(() => {
		void read();
		return () => { settingsRead.current?.abort(); settingsWrite.current?.abort(); };
	}, [read]);
	useSettingsSaved((section) => { if (section === "codexCli") void read(); });

	const save = async (next: boolean) => {
		const controller = new AbortController();
		settingsWrite.current = controller;
		settingsRead.current?.abort();
		setSaving(true);
		setError(null);
		try {
			const response = await fetch("/api/settings/codexCli", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enabled: next }),
				signal: controller.signal,
			});
			if (!response.ok) throw new Error("settings write failed");
			const body = await response.json() as { settings: UserSettings };
			if (typeof body.settings?.codexCli?.enabled !== "boolean") throw new Error("invalid settings response");
			if (!controller.signal.aborted) {
				setEnabled(body.settings.codexCli.enabled);
				notifySettingsSaved("codexCli");
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not save Codex CLI settings.");
		} finally {
			if (!controller.signal.aborted) setSaving(false);
		}
	};

	const refresh = useCallback(async () => {
		if (!enabled) return;
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		setBusy(true);
		try {
			const response = await fetch("/api/codex-cli", {
				cache: "no-store",
				signal: controller.signal,
				headers: { "x-learnharness-codex-cli": "1" },
			});
			if (!response.ok) throw new Error("status unavailable");
			const value = await response.json() as CodexCliStatus;
			if (!["ready", "not-found", "not-logged-in", "expired"].includes(value.state)) throw new Error("invalid status");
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

	return <div className="space-y-2" data-testid="codex-cli-installation">
		<div className="flex items-center justify-between gap-4">
			<span className="font-prose text-(length:--lh-prose-size) text-foreground">Codex CLI OAuth (~/.codex)</span>
			<Toggle checked={enabled} label="Codex CLI OAuth (~/.codex)" disabled={!loaded || saving} onChange={(next) => { void save(next); }} />
		</div>
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
		{enabled && <>
			<div className="flex flex-wrap items-center justify-between gap-3 pl-0.5">
				<span role="status" className="text-xs text-muted-foreground">{busy ? "Checking…" : codexCliStatusLabel(status)}</span>
				<Button type="button" variant="ghost" size="xs" disabled={busy} data-testid="codex-cli-check-again" onClick={() => void refresh()}>Check again</Button>
			</div>
			<p className="pl-0.5 text-xs text-muted-foreground">
				Reads your active local Codex CLI OAuth credentials from ~/.codex/auth.json (respecting CODEX_HOME). Switching accounts externally takes effect automatically on the next turn.
			</p>
		</>}
	</div>;
}
