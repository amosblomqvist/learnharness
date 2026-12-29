"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ANTIGRAVITY_MINIMUM_VERSION, type AntigravityStatus, type UserSettings } from "@/src/core";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { checkAntigravityStatus } from "@/components/model-catalog";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/components/i18n-provider";
import { Toggle } from "./controls";

export function antigravityStatusLabel(status: AntigravityStatus | null, t?: ReturnType<typeof useI18n>["t"], pluralFn?: ReturnType<typeof useI18n>["plural"]): string {
	switch (status?.state) {
		case "not-found": return t ? t("settings.cli.notFound") : "Not found";
		case "meets-minimum":
			if (!t) return `Version ${status.version} · ${status.modelCount === undefined ? "meets minimum" : `${status.modelCount} ${status.modelCount === 1 ? "model" : "models"} discovered`}`;
			if (status.modelCount === undefined) return t("settings.antigravity.meetsMin", { version: status.version ?? "" });
			const key = pluralFn
				? pluralFn(status.modelCount, {
					one: "settings.antigravity.meetsMinModelsOne",
					few: "settings.antigravity.meetsMinModelsFew",
					many: "settings.antigravity.meetsMinModelsMany",
					other: "settings.antigravity.meetsMinModelsMany",
				})
				: (status.modelCount === 1 ? "settings.antigravity.meetsMinModelsOne" : "settings.antigravity.meetsMinModelsMany");
			return t(key as "settings.antigravity.meetsMinModelsOne" | "settings.antigravity.meetsMinModelsFew" | "settings.antigravity.meetsMinModelsMany", {
				version: status.version ?? "",
				count: status.modelCount,
			});
		case "update-required": return t ? t("settings.cli.updateRequired", { version: status.version ?? "" }) : `Version ${status.version} · update required`;
		default: return t ? t("settings.cli.versionUnchecked") : "Version could not be checked";
	}
}

export function AntigravityInstallationStatus() {
	const { t, plural } = useI18n();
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
			if (!controller.signal.aborted) setError(t("settings.antigravity.loadError"));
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
			if (!controller.signal.aborted) setError(t("settings.antigravity.saveError"));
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
			<Toggle label="Antigravity (ACP)" testid="toggle-antigravity-acp-" checked={enabled} disabled={!loaded || saving} onChange={(next) => void save(next)} />
		</div>
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
		{enabled && <>
			<div className="flex flex-wrap items-center gap-3">
				<span role="status" className="text-xs text-muted-foreground">{busy ? t("settings.cli.checking") : antigravityStatusLabel(status, t, plural)}</span>
				<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} onClick={() => void refresh(true)} data-testid="antigravity-check-again">{t("settings.cli.checkAgain")}</Button>
			</div>
			{!busy && status?.catalogError && <p role="alert" className="text-xs text-error">{status.catalogError}</p>}
			<p className="text-xs leading-relaxed text-muted-foreground"><strong className="font-medium">{t("settings.antigravity.installBold")}</strong> {t("settings.antigravity.installRest")}</p>
			<p className="text-xs leading-relaxed text-muted-foreground">{t("settings.antigravity.disclaimer", { version: ANTIGRAVITY_MINIMUM_VERSION })} <a href="https://antigravity.google/docs/getting-started" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">{t("settings.cli.setupLink")}</a></p>
			<p className="text-xs leading-relaxed text-muted-foreground">{t("settings.antigravity.permissions")}</p>
		</>}
	</div>;
}
