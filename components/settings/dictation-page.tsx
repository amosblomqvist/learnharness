"use client";

import { useCallback, useEffect, useState } from "react";
import { bindingForAction, formatBinding } from "@/src/core";
import { DictationLanguageSetting } from "@/components/dictation-language";
import { SetupFailed, dictationSetup, useRuntimeStatus } from "@/components/runtime-status";
import { useNotifyHub } from "@/components/server-events";
import { SettingsGroup, SettingsRow } from "./controls";

type Status = { model: string; state: string; message?: string; percent?: number };

/** What each worker state means to the person reading Settings. */
export function dictationStatusLine(status: Status | null): string {
	if (!status) return "Checking";
	switch (status.state) {
		case "ready": return "Ready, running on this Mac";
		case "setting-up": return `Setting up… (${status.percent ?? 0}%)`;
		case "starting": return "Loading the model";
		case "idle": return "Runs on this Mac; loads when you first dictate";
		default: return status.message ?? "Unavailable";
	}
}

/** Settings → Dictation: on-device Whisper, its language, and the shortcut. */
export function DictationPage() {
	const [status, setStatus] = useState<Status | null>(null);
	const hub = useNotifyHub();
	const load = useCallback((live: () => boolean) => {
		fetch("/api/dictation/status", { cache: "no-store" })
			.then((r) => r.json() as Promise<Status>)
			.then((s) => { if (live()) setStatus(s); })
			.catch(() => { if (live()) setStatus({ model: "Whisper Large v3 Turbo", state: "failed", message: "Couldn't reach the dictation service" }); });
	}, []);
	// Refetched when setup changes, so a finished download reads as ready without reopening Settings.
	useEffect(() => {
		let live = true;
		const alive = () => live;
		load(alive);
		const off = hub?.subscribe("runtime-changed", () => load(alive));
		return () => { live = false; off?.(); };
	}, [hub, load]);
	const setup = dictationSetup(useRuntimeStatus());
	const hint = setup?.kind === "failed" ? <SetupFailed reason={setup.reason} />
		: setup?.kind === "needs-choice" ? dictationStatusLine({ model: "", state: "idle" })
			: setup?.kind === "progress" ? dictationStatusLine({ model: "", state: "setting-up", percent: setup.percent })
				: dictationStatusLine(status);
	const binding = bindingForAction("toggle-dictation");
	return (
		<SettingsGroup label="Speech to text" testid="group-dictation">
			<SettingsRow label="Model" hint={hint} testid="row-dictation-model">
				<span className="shrink-0 font-ui text-sm text-jlt-body">{status?.model ?? "Whisper Large v3 Turbo"}</span>
			</SettingsRow>
			<DictationLanguageSetting />
			<SettingsRow label="Shortcut" hint="Starts and stops dictation anywhere; Esc cancels" testid="row-dictation-shortcut">
				<kbd className="shrink-0 rounded-sm border border-border px-1.5 py-0.5 font-mono text-xs text-jlt-strong">{binding ? formatBinding(binding) : "Unbound"}</kbd>
			</SettingsRow>
		</SettingsGroup>
	);
}
