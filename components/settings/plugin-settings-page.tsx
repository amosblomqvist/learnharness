"use client";

import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { PluginMountPoint } from "@/components/plugins";
import { PluginSettingsRows } from "@/components/plugin-ui-host";
import { useNotifyHub } from "@/components/server-events";
import { Button } from "@/components/ui/button";
import { communitySource, pluginDisplayName, pluginVersionLabel, recordExtractionEnabled, type PluginUpdateSettings, type RecordsSettings } from "@/src/core";
import { useT, clientTranslate } from "@/components/i18n";
import { SettingsRow, SettingsSection, Toggle } from "./controls";

/**
 * Host-owned record lifecycle (session/record kinds stage C, owner C4/q54):
 * one extraction switch per record kind the plugin registers — the plugin
 * record's counterpart of the graph's Extraction row. Persisted by the host
 * in settings.records; absent = on. Off = no trigger, no ring, manual
 * extract refused. Undefined `records` = settings not loaded yet.
 */
export function RecordExtractionRows({ plugin, records, onChange }: {
	plugin: FrontendPlugin;
	records: RecordsSettings | undefined;
	onChange: (next: RecordsSettings) => void;
}) {
	const t = useT();
	const kinds = plugin.info.recordKinds ?? [];
	if (kinds.length === 0) return null;
	return <div data-testid="record-extraction-rows" className="flex flex-col gap-2">
		{kinds.map((kind) => {
			const on = recordExtractionEnabled(records ? { records } : null, kind.id);
			return <SettingsRow key={kind.id} label={t("settings.plugins.extractionInto", { label: kind.label })} hint={t("settings.plugins.extractionOffHint", { label: kind.label })} testid={`record-extraction-${kind.id}`} dimmed={records === undefined}>
				<Toggle
					checked={on}
					disabled={records === undefined}
					label={t("settings.plugins.extractionEnabled", { label: kind.label })}
					onChange={(next) => {
						if (!records) return;
						const { [kind.id]: current, ...rest } = records;
						onChange({ ...rest, [kind.id]: { ...current, extraction: next } });
					}}
				/>
			</SettingsRow>;
		})}
	</div>;
}

/** Plugin persistence belongs to the registration; the host only presents it. */
export function PluginSettingsPage({ plugin, records, onRecordsChange }: {
	plugin: FrontendPlugin;
	/** The settings record's records section (stage C); undefined while loading. */
	records?: RecordsSettings;
	onRecordsChange?: (next: RecordsSettings) => void;
}) {
	const { info, settings } = plugin;
	const t = useT();
	const name = pluginDisplayName(info, t);
	const hostRows = (info.recordKinds?.length ?? 0) > 0;
	return <SettingsSection title={name} testid={`section-plugin-${info.id}`}>
		<div className="space-y-2" data-testid="plugin-update-settings">
			<p className="font-prose text-sm text-muted-foreground">{pluginVersionLabel(info.manifest?.version, t)}</p>
			{info.origin === "community" && <CommunityUpdateSettings id={info.id} reportedError={plugin.error} />}
		</div>
		{plugin.error && <p role="alert" className="break-words text-xs text-destructive">{plugin.error}</p>}
		{hostRows && <RecordExtractionRows plugin={plugin} records={records} onChange={(next) => onRecordsChange?.(next)} />}
		{info.enabled && (plugin.phase === "loading" ? <p role="status" className="text-xs text-muted-foreground">{t("settings.plugins.loadingSettings")}</p>
			: plugin.phase === "error" ? !plugin.error && <p role="alert" className="text-xs text-destructive">{t("settings.plugins.settingsCouldNotLoad")}</p>
				: !settings ? !hostRows && <p className="text-xs text-muted-foreground">{t("settings.plugins.noSettingsAvailable")}</p>
					: typeof settings === "function" ? <PluginMountPoint pluginId={info.id} mount={settings} label={t("settings.plugins.nameSettingsAria", { name })} />
						: <PluginSettingsRows schema={settings} />)}
	</SettingsSection>;
}

function CommunityUpdateSettings({ id, reportedError }: { id: string; reportedError?: string }) {
	const t = useT();
	const hub = useNotifyHub();
	const [settings, setSettings] = useState<PluginUpdateSettings>();
	const [readError, setReadError] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [submitError, setSubmitError] = useState<string>();
	const [savingAutomatic, setSavingAutomatic] = useState(false);
	const [automaticError, setAutomaticError] = useState<string>();
	const [refresh, setRefresh] = useState(0);
	const url = `/api/plugin-catalog/${encodeURIComponent(id)}/update`;
	useEffect(() => {
		let active: AbortController | undefined;
		const reload = () => {
			active?.abort();
			const { signal } = active = new AbortController();
			void (async () => {
				try {
					const response = await fetch(url, { signal });
					if (!response.ok) throw new Error(clientTranslate("settings.plugins.updateStatusReadFailed"));
					const result: PluginUpdateSettings = await response.json();
					if (!signal.aborted) { setReadError(false); setSettings(result); }
				} catch { if (!signal.aborted) { setReadError(true); setSettings(undefined); } }
			})();
		};
		const unsubscribe = hub?.subscribe("plugins-changed", event => {
			if (event.communityEnabled === false) active?.abort();
			else reload();
		});
		const resync = hub?.onResync(reload);
		reload();
		return () => { unsubscribe?.(); resync?.(); active?.abort(); };
	}, [url, hub, refresh]);

	if (!settings) return readError ? <p role="alert" className="text-xs text-destructive">{t("settings.plugins.updateCheckFailed")}</p>
		: <p role="status" className="text-xs text-muted-foreground">{t("settings.plugins.checkingUpdateStatus")}</p>;
	if (settings.source === "core") return null;
	if (settings.source !== "catalog") return <>
		<p className="text-xs text-muted-foreground">{settings.source === "unverified" ? t("settings.plugins.recoveryNeedsAttention") : settings.source === "manual" ? t("settings.plugins.installedManually") : t("settings.plugins.modifiedLocally")}</p>
		{settings.failure && !reportedError?.includes(settings.failure) && <p role="alert" className="break-words text-xs text-destructive">{settings.failure}</p>}
	</>;

	const { repository, pending, offer, automaticUpdates, suppressedVersion } = settings;
	const busy = submitting || settings.staging;
	const next = offer?.sha256 !== pending?.sha256 ? offer : undefined;
	const available = next && t("settings.plugins.versionAvailable", { version: next.version });
	const status = busy ? t("settings.plugins.downloadingUpdate") : settings.checking ? t("settings.plugins.checkingStagedUpdate")
		: pending ? pending.waiting ? t("settings.plugins.waitingToFinish", { version: pending.version }) : t("settings.plugins.readyRestart")
			: available ?? (settings.catalog === "up-to-date" ? t("settings.plugins.upToDate") : settings.catalog === "no-compatible-release" ? t("settings.plugins.noCompatibleReleaseListed")
				: settings.catalog === "unavailable" ? t("settings.plugins.catalogUnavailable") : undefined);
	const failure = submitError ?? settings.failure;
	const hint = pending?.waiting ?? (pending && available);
	const update = async () => {
		if (!next || busy || settings.checking) return;
		setSubmitting(true); setSubmitError(undefined);
		try {
			// The host owns the download; navigating away does not withdraw it.
			const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sha256: next.sha256 }) });
			if (!response.ok) setSubmitError((await response.json()).error ?? t("settings.plugins.stageFailed"));
		} catch { setSubmitError(t("settings.plugins.stageFailed")); }
		finally { setSubmitting(false); setRefresh(value => value + 1); }
	};
	const setAutomatic = async (enabled: boolean) => {
		setSavingAutomatic(true); setAutomaticError(undefined);
		try {
			const response = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ automaticUpdates: enabled }) });
			if (!response.ok) throw new Error((await response.json()).error ?? t("settings.plugins.saveAutomaticFailed"));
			setSettings(previous => previous?.source === "catalog" ? { ...previous, automaticUpdates: enabled } : previous);
		} catch (error) { setAutomaticError(error instanceof Error ? error.message : t("settings.plugins.saveAutomaticFailed")); }
		finally { setSavingAutomatic(false); setRefresh(value => value + 1); }
	};
	return <>
		<a className="inline-flex max-w-full items-center gap-1.5 break-all font-prose text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
			href={communitySource(repository)} target="_blank" rel="noreferrer" aria-label={t("settings.plugins.updateCatalogSourceAria", { repository })}>
			{repository}<ExternalLink className="size-3 shrink-0" aria-hidden="true" />
		</a>
		<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-1">
			<div className="min-w-0 flex-[1_1_5.5rem]">
				{status && <span role="status" className="block break-words font-prose text-(length:--lh-prose-size)">{status}</span>}
				{hint && <span className="block break-words text-xs text-muted-foreground/70">{hint}</span>}
			</div>
			<Button type="button" variant="outline" size="sm" className="shrink-0" disabled={!next || busy || settings.checking} onClick={() => void update()}>{t("settings.plugins.updateNow")}</Button>
		</div>
		{failure && <p role="alert" className="break-words text-xs text-destructive">{failure}</p>}
		{suppressedVersion && <p className="break-words text-xs text-muted-foreground">{t("settings.plugins.suppressedVersionSentence", { version: suppressedVersion })}</p>}
		{automaticUpdates !== undefined && <SettingsRow label={t("settings.plugins.automaticUpdatesLabel")} hint={t("settings.plugins.automaticUpdatesHint")}>
			<Toggle label={t("settings.plugins.automaticUpdatesLabel")} checked={automaticUpdates} disabled={savingAutomatic} onChange={enabled => void setAutomatic(enabled)} />
		</SettingsRow>}
		{automaticError && <p role="alert" className="break-words text-xs text-destructive">{automaticError}</p>}
	</>;
}
