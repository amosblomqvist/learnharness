"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { CLAUDE_CODE_MINIMUM_VERSION, CLAUDE_CODE_MODEL_ALIASES, DEFAULT_APP_LOCALE, pluralForm, type AppLocale, type ClaudeCodeStatus, type UserSettings } from "@/src/core";
import { translateEn, useAppLocale, useT, type Translate } from "@/components/i18n";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { Button } from "@/components/ui/button";
import { Toggle } from "./controls";

/** Status label text. The optional translate/locale parameters widen the
 *  function for the i18n wave; the bare call (tests) keeps the EN default. */
export function claudeCodeStatusLabel(
	status: ClaudeCodeStatus | null,
	translate: Translate = translateEn,
	locale: AppLocale = DEFAULT_APP_LOCALE,
): string {
	const count = CLAUDE_CODE_MODEL_ALIASES.length;
	switch (status?.state) {
		case "not-found": return translate("settings.claudeCode.status.notFound");
		case "meets-minimum": return translate(`settings.claudeCode.status.aliasesVersion.${pluralForm(locale, count)}`, { version: status.version, count });
		case "update-required": return translate("settings.claudeCode.status.updateRequired", { version: status.version });
		default: return translate("settings.claudeCode.status.unchecked");
	}
}

export function ClaudeCodeInstallationStatus({ onReadyChange }: { onReadyChange?: (ready: boolean) => void } = {}) {
	const t = useT();
	const locale = useAppLocale();
	const [enabled, setEnabled] = useState(false);
	const [loaded, setLoaded] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<ClaudeCodeStatus | null>(null);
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
			if (!controller.signal.aborted) setError(t("settings.claudeCode.loadFailed"));
		}
	}, [t]);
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
			if (!controller.signal.aborted) setError(t("settings.claudeCode.saveFailed"));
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
			if (!controller.signal.aborted) setBusy(false);
		}
	}, [enabled]);
	useEffect(() => {
		if (enabled) void refresh();
		else { request.current?.abort(); setStatus(null); setBusy(false); }
		return () => request.current?.abort();
	}, [enabled, refresh]);
	// The catalog has a static alias list as soon as the executable is found.
	// Setup must wait for this check, which says nothing about sign-in.
	const ready = enabled && loaded && !saving && !busy && status?.state === "meets-minimum";
	useEffect(() => { onReadyChange?.(ready); }, [onReadyChange, ready]);
	useEffect(() => () => onReadyChange?.(false), [onReadyChange]);

	return <div className="space-y-2" data-testid="claude-code-installation">
		<div className="flex items-center gap-3">
			<span className="font-prose text-(length:--lh-prose-size) text-foreground">Claude Code</span>
			<Toggle label="Claude Code" checked={enabled} disabled={!loaded || saving} onChange={(next) => void save(next)} />
		</div>
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
		{enabled && <>
			<div className="flex flex-wrap items-center gap-3">
				<span role="status" className="text-xs text-muted-foreground">{busy ? t("settings.claudeCode.checking") : claudeCodeStatusLabel(status, t, locale)}</span>
				<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} onClick={() => void refresh()} data-testid="claude-code-check-again">{t("settings.claudeCode.checkAgain")}</Button>
			</div>
			<p className="text-xs leading-relaxed text-muted-foreground"><strong className="font-medium">{t("settings.claudeCode.installLead")}</strong>{t("settings.claudeCode.installTail")}</p>
			<p className="text-xs leading-relaxed text-muted-foreground">{t("settings.claudeCode.checkVersionOnly", { min: CLAUDE_CODE_MINIMUM_VERSION })}<a href="https://code.claude.com/docs/en/setup" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">{t("settings.claudeCode.setupLink")}</a></p>
			<p className="text-xs leading-relaxed text-muted-foreground">{t("settings.claudeCode.disclaimer")}</p>
		</>}
	</div>;
}
