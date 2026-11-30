"use client";

import { useEffect, useState } from "react";
import { bindingForAction, formatBinding } from "@/src/core";
import { DictationLanguageSetting } from "@/components/dictation-language";
import { RetryButton, dictationSetup, useRuntimeStatus } from "@/components/runtime-status";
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
	useEffect(() => {
		let live = true;
		fetch("/api/dictation/status", { cache: "no-store" })
			.then((r) => r.json() as Promise<Status>)
			.then((s) => { if (live) setStatus(s); })
			.catch(() => { if (live) setStatus({ model: "Whisper Large v3 Turbo", state: "failed", message: "Couldn't reach the dictation service" }); });
		return () => { live = false; };
	}, []);
	const setup = dictationSetup(useRuntimeStatus());
	const binding = bindingForAction("toggle-dictation");
	return (
		<SettingsGroup label="Speech to text" testid="group-dictation">
			<SettingsRow label="Model" hint={setup?.kind === "failed" ? <>Setup failed · <RetryButton /></> : dictationStatusLine(status)} testid="row-dictation-model">
				<span className="shrink-0 font-ui text-sm text-jlt-body">{status?.model ?? "Whisper Large v3 Turbo"}</span>
			</SettingsRow>
			<DictationLanguageSetting />
			<SettingsRow label="Shortcut" hint="Starts and stops dictation anywhere; Esc cancels" testid="row-dictation-shortcut">
				<kbd className="shrink-0 rounded-sm border border-border px-1.5 py-0.5 font-mono text-xs text-jlt-strong">{binding ? formatBinding(binding) : "Unbound"}</kbd>
			</SettingsRow>
		</SettingsGroup>
	);
}
