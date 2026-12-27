"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { CLAUDE_CODE_MINIMUM_VERSION, CLAUDE_CODE_MODEL_ALIASES, type ClaudeCodeStatus, type UserSettings } from "@/src/core";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { Button } from "@/components/ui/button";
import { Toggle } from "./controls";

export function claudeCodeStatusLabel(status: ClaudeCodeStatus | null): string {
	switch (status?.state) {
		case "not-found": return "Not found";
		case "meets-minimum": return `Version ${status.version} · ${CLAUDE_CODE_MODEL_ALIASES.length} model aliases`;
		case "update-required": return `Version ${status.version} · update required`;
		default: return "Version could not be checked";
	}
}

const CLAUDE_CODE_SETUP_URL = "https://code.claude.com/docs/en/setup";

/** The opt-in and version check, shared by Settings and first-run setup.
 * `checked` separates "no verdict yet" from a check that failed, where
 * `status` is also null. */
export function useClaudeCodeInstallation() {
	const [enabled, setEnabled] = useState(false);
	const [loaded, setLoaded] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<ClaudeCodeStatus | null>(null);
	const [checked, setChecked] = useState(false);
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
				setEnabled(body.settings?.claudeCode?.enabled === true);
				setLoaded(true);
				setError(null);
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not load Claude Code settings.");
		}
	}, []);
	useEffect(() => {
		void read();
		return () => { settingsRead.current?.abort(); settingsWrite.current?.abort(); };
	}, [read]);
	useSettingsSaved((section) => { if (section === "claudeCode") void read(); });

	const save = async (next: boolean) => {
		const controller = new AbortController();
		settingsWrite.current = controller;
		settingsRead.current?.abort();
		setSaving(true);
		setError(null);
		try {
			const response = await fetch("/api/settings/claudeCode", { method: "PUT", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enabled: next }), signal: controller.signal });
			if (!response.ok) throw new Error("settings write failed");
			const body = await response.json() as { settings: UserSettings };
			if (typeof body.settings?.claudeCode?.enabled !== "boolean") throw new Error("invalid settings response");
			if (!controller.signal.aborted) {
				setEnabled(body.settings.claudeCode.enabled);
				notifySettingsSaved("claudeCode");
			}
		} catch {
			if (!controller.signal.aborted) setError("Could not save Claude Code settings.");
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
			const response = await fetch("/api/claude-code", { cache: "no-store", signal: controller.signal, headers: { "x-learnharness-claude-code": "1" } });
			if (!response.ok) throw new Error("status unavailable");
			const value = await response.json() as ClaudeCodeStatus;
			if (!["not-found", "meets-minimum", "update-required", "version-unchecked"].includes(value.state)
				|| value.minimumVersion !== CLAUDE_CODE_MINIMUM_VERSION
				|| (value.version !== null && (typeof value.version !== "string" || !/^\d+\.\d+\.\d+$/.test(value.version)))) throw new Error("invalid status");
			if (!controller.signal.aborted) setStatus(value);
		} catch {
			if (!controller.signal.aborted) setStatus(null);
		} finally {
			if (!controller.signal.aborted) { setBusy(false); setChecked(true); }
		}
	}, [enabled]);
	useEffect(() => {
		if (enabled) void refresh();
		else { request.current?.abort(); setStatus(null); setBusy(false); setChecked(false); }
		return () => request.current?.abort();
	}, [enabled, refresh]);

	return { enabled, loaded, saving, error, status, checked, busy, save, refresh };
}
export type ClaudeCodeInstallation = ReturnType<typeof useClaudeCodeInstallation>;

export function ClaudeCodeInstallationStatus() {
	const { enabled, loaded, saving, error, status, busy, save, refresh } = useClaudeCodeInstallation();
	return <div className="space-y-2" data-testid="claude-code-installation">
		<div className="flex items-center gap-3">
			<span className="font-prose text-(length:--lh-prose-size) text-foreground">Claude Code</span>
			<Toggle label="Claude Code" checked={enabled} disabled={!loaded || saving} onChange={(next) => void save(next)} />
		</div>
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
		{enabled && <>
			<div className="flex flex-wrap items-center gap-3">
				<span role="status" className="text-xs text-muted-foreground">{busy ? "Checking…" : claudeCodeStatusLabel(status)}</span>
				<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} onClick={() => void refresh()} data-testid="claude-code-check-again">Check again</Button>
			</div>
			<p className="text-xs leading-relaxed text-muted-foreground"><strong className="font-medium">Install and authenticate Claude Code in your terminal, then select a model in Models.</strong> LearnHarness starts it on demand; no background process required.</p>
			<p className="text-xs leading-relaxed text-muted-foreground">Checks version only—not authentication, model access, or quota. Claude Code controls billing. Requires v{CLAUDE_CODE_MINIMUM_VERSION}+. <a href={CLAUDE_CODE_SETUP_URL} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">Setup ↗</a></p>
			<p className="text-xs leading-relaxed text-muted-foreground">Independently verify factual AI claims; they may be inaccurate, incomplete, misleading or outdated.</p>
		</>}
	</div>;
}

/** What to do about a finished check that did not pass; null when it did. */
export function claudeCodeSetupProblem(status: ClaudeCodeStatus | null): string | null {
	switch (status?.state) {
		case "meets-minimum": return null;
		case "not-found": return "LearnHarness can't find Claude Code. Install it and sign in from your terminal, then check again.";
		case "update-required": return `Version ${status.version} is too old. LearnHarness needs ${CLAUDE_CODE_MINIMUM_VERSION} or newer. Update it in your terminal, usually with \`claude update\`, then check again.`;
		default: return "LearnHarness couldn't check the Claude Code version. Make sure `claude --version` works in your terminal, then check again.";
	}
}

/** First-run setup's Claude Code row. The dialog owns the state because the
 * check also decides whether setup can move on to the model pickers. */
export function ClaudeCodeSetup({ claude }: { claude: ClaudeCodeInstallation }) {
	const { enabled, loaded, saving, error, status, checked, busy, save, refresh } = claude;
	const problem = checked ? claudeCodeSetupProblem(status) : null;
	return <div className="space-y-2" data-testid="setup-claude-code">
		<div className="flex items-center gap-3">
			<span className="font-ui text-xs text-foreground">Claude Code</span>
			<Toggle label="Claude Code" checked={enabled} disabled={!loaded || saving} onChange={(next) => void save(next)} />
		</div>
		<p className="text-xs leading-relaxed text-muted-foreground">Uses the Claude Code installed on the machine running LearnHarness, with its own sign-in. Claude Code controls billing.</p>
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
		{enabled && (busy || problem) && <div className="space-y-2">
			<p role="status" data-testid="setup-claude-code-status" className="text-xs leading-relaxed text-foreground">
				{busy ? "Checking…" : problem}
				{!busy && status?.state === "not-found" && <> <a href={CLAUDE_CODE_SETUP_URL} target="_blank" rel="noreferrer" className="underline underline-offset-2">Setup ↗</a></>}
			</p>
			<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} onClick={() => void refresh()} data-testid="setup-claude-code-check-again">Check again</Button>
		</div>}
	</div>;
}
