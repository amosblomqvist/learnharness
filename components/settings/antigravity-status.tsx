"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ANTIGRAVITY_MINIMUM_VERSION, type AntigravityStatus, type UserSettings } from "@/src/core";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { checkAntigravityStatus } from "@/components/model-catalog";
import { Button } from "@/components/ui/button";
import { Toggle } from "./controls";
import { useI18n, tr } from "@/components/i18n";

export function antigravityStatusLabel(status: AntigravityStatus | null): string {
	switch (status?.state) {
		case "not-found": return tr("claudeCode.notFound");
		case "meets-minimum": return tr("antigravity.versionStatus", { version: status.version ?? "", detail: status.modelCount === undefined ? tr("antigravity.meetsMinimum") : tr(status.modelCount === 1 ? "antigravity.modelDiscoveredOne" : "antigravity.modelsDiscovered", { count: status.modelCount }) });
		case "update-required": return tr("claudeCode.versionUpdate", { version: status.version ?? "" });
		default: return tr("claudeCode.versionUnknown");
	}
}

export function AntigravityInstallationStatus() {
	const { t } = useI18n();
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
			if (!controller.signal.aborted) setError(t("antigravity.loadFailed"));
		}
	}, [t]);
	useEffect(() => {
		void read();
		return () => { settingsRead.current?.abort(); settingsWrite.current?.abort(); };
	}, [read]);
	useSettingsSaved((section) => { if (section === "antigravity") void read(); });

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
			if (!controller.signal.aborted) setError(t("antigravity.saveFailed"));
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
				<span role="status" className="text-xs text-muted-foreground">{busy ? t("claudeCode.checking") : antigravityStatusLabel(status)}</span>
				<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} onClick={() => void refresh(true)} data-testid="antigravity-check-again">{t("claudeCode.checkAgain")}</Button>
			</div>
			{!busy && status?.catalogError && <p role="alert" className="text-xs text-error">{status.catalogError}</p>}
			<p className="text-xs leading-relaxed text-muted-foreground"><strong className="font-medium">{t("antigravity.installHint")}</strong> {t("claudeCode.startsOnDemand")}</p>
			<p className="text-xs leading-relaxed text-muted-foreground">{t("antigravity.checksVersion")}{ANTIGRAVITY_MINIMUM_VERSION}+. <a href="https://antigravity.google/docs/getting-started" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">{t("claudeCode.setupLink")}</a></p>
			<p className="text-xs leading-relaxed text-muted-foreground">{t("antigravity.nativePermissions")}</p>
		</>}
	</div>;
}
