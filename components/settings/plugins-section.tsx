"use client";

import { useState } from "react";
import { ChevronRight, ExternalLink, FolderOpen, RefreshCw, Shield } from "lucide-react";
import { usePlugins } from "@/components/plugins";
import { PluginIdentityIcon } from "@/components/plugin-icon";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSection } from "./controls";
import { PluginEnableControls } from "./plugin-enable-controls";
import { CatalogOperationStatus, CommunityPluginBrowser } from "./community-plugin-browser";
import { communitySource, pluginVersionLabel } from "@/src/core";
import { useI18n } from "@/components/i18n-provider";

export const PLUGIN_TRUST_WARNING = "Community plugins run unreviewed third-party code. They are not sandboxed and can read or change local files, including your chats and credentials, and make network requests.";

export function PluginsSection({ onOpenSettings, origin = "community" }: { onOpenSettings?: (pluginId: string) => void; origin?: "core" | "community" }) {
	const { t } = useI18n();
	const { manager, snapshot } = usePlugins();
	const core = origin === "core";
	const allowed = snapshot.communityEnabled === true;
	const modeBusy = snapshot.loading || snapshot.communityChanging || (!allowed && (snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)));
	const plugins = snapshot.plugins.filter(plugin => plugin.info.origin === origin);
	const installed = snapshot.loading ? <p role="status" className="text-xs text-muted-foreground">{t("settings.loadingPlugins")}</p>
		: plugins.length === 0 ? <p className="text-xs text-muted-foreground">{core ? t("settings.plugins.noCore") : t("settings.plugins.noCommunity")}</p>
			: plugins.map(plugin => <PluginRow key={plugin.info.id} plugin={plugin} onSettings={() => onOpenSettings?.(plugin.info.id)} />);
	return <SettingsSection title={core ? t("settings.corePlugins") : t("settings.communityPlugins")} testid={core ? "section-core-plugins" : "section-plugins"}>
		{snapshot.error && snapshot.error !== snapshot.communityModeError && <p role="alert" className="text-xs text-destructive">{snapshot.error}</p>}
		{core ? installed : <div className="flex flex-col gap-3 [&>*:not(:last-child)]:border-b [&>*:not(:last-child)]:border-border/60 [&>*:not(:last-child)]:pb-4">
			<div>
				<div className={allowed ? undefined : "rounded-lg border border-border bg-muted/25 p-4"}>
					<PluginSettingsAction
						label={<span className="flex items-center gap-2">{!allowed && <Shield aria-hidden="true" className="size-4 text-muted-foreground" />}{t("settings.plugins.restrictedMode")}</span>}
						hint={allowed ? t("settings.plugins.restrictedHintOn") : t("settings.plugins.restrictedHintOff")}>
						<Button variant={allowed ? "outline" : "default"} type="button" disabled={!manager || modeBusy} onClick={() => void manager?.setCommunityEnabled(!allowed)}>
							{allowed ? t("settings.plugins.turnOnRestricted") : t("settings.plugins.exitRestricted")}
						</Button>
					</PluginSettingsAction>
					{!allowed && <div className="mt-3 space-y-1 border-t border-border/60 pt-3 font-prose text-sm leading-relaxed text-muted-foreground">
						<p>{t("settings.plugins.trustWarning")}</p>
						<p>{t("settings.plugins.exitResumeNote")}</p>
					</div>}
				</div>
				{snapshot.communityModeError && <div role="alert" className="mt-2 space-y-2 text-xs text-destructive"><p>{snapshot.communityModeError}</p><Button variant="outline" size="sm" disabled={!manager || snapshot.communityChanging} onClick={() => void manager?.setCommunityEnabled(false)}>{t("settings.plugins.retryRestricted")}</Button></div>}
				{(!allowed || snapshot.communityChanging) && snapshot.catalogOperation?.phase !== "success" && <CatalogOperationStatus operation={snapshot.catalogOperation} />}
			</div>
			{allowed && !snapshot.communityChanging && <BrowseControl onOpenSettings={onOpenSettings} />}
			<div className="space-y-3" data-testid="plugin-authoring-help">
				<h3 className="text-xs uppercase tracking-widest text-muted-foreground">{t("settings.plugins.buildHeading")}</h3>
				<PluginSettingsAction label={t("settings.plugins.authoringSkill")} hint={t("settings.plugins.authoringHint")}>
					<Button variant="outline" size="sm" asChild><a href="/plugin-authoring/learnharness-plugins.zip" download={`learnharness-plugins-${process.env.LH_VERSION ?? "authoring"}.zip`} data-testid="download-plugin-authoring">{t("settings.plugins.downloadSkill")}</a></Button>
				</PluginSettingsAction>
				{allowed && <details data-testid="plugin-install-help" className="group font-prose text-sm text-muted-foreground">
					<summary className="flex w-fit cursor-pointer list-none items-center gap-1 hover:text-foreground [&::-webkit-details-marker]:hidden"><ChevronRight aria-hidden="true" className="size-3 transition-transform group-open:rotate-90" /> {t("settings.plugins.manualInstall")}</summary>
					<ol className="mt-2 list-decimal space-y-2 pl-5">
						<li>{t("settings.plugins.manualStep1Pre")}<code>plugins/</code>{t("settings.plugins.manualStep1Post")}</li>
						<li>{t("settings.plugins.manualStep2Pre")}<code>dist/manifest.json</code>{t("settings.plugins.manualStep2Post")}</li>
						<li>{t("settings.plugins.manualStep3")}</li>
						<li>{t("settings.plugins.manualStep4Pre")}<code>data/</code>{t("settings.plugins.manualStep4Post")}</li>
					</ol>
				</details>}
			</div>
			{allowed && !snapshot.communityChanging && <InstalledCommunityPlugins>{installed}</InstalledCommunityPlugins>}
		</div>}
	</SettingsSection>;
}

function PluginSettingsAction({ label, hint, children }: { label: React.ReactNode; hint: string; children: React.ReactNode }) {
	return <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
		<div className="min-w-0 font-prose">
			<div className="text-base font-semibold">{label}</div>
			<p className="text-sm text-muted-foreground">{hint}</p>
		</div>
		{children}
	</div>;
}

function InstalledCommunityPlugins({ children }: { children: React.ReactNode }) {
	const { t } = useI18n();
	const { manager, snapshot } = usePlugins();
	const openFolder = window.lh?.openPluginsFolder;
	const [folderError, setFolderError] = useState(false);
	return <div className="space-y-3" data-testid="group-installed-plugins">
		<div className="flex items-center justify-between gap-2">
			<h3 className="text-xs uppercase tracking-widest text-muted-foreground">{t("settings.plugins.installedHeading")}</h3>
			<div className="flex items-center gap-1">
				<Button variant="ghost" size="icon-sm" aria-label={t("settings.plugins.refreshPlugins")} title={t("settings.plugins.refreshPlugins")} aria-busy={snapshot.refreshing}
					disabled={!manager || snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)} onClick={() => void manager?.refresh()}>
					<RefreshCw aria-hidden="true" className={snapshot.refreshing ? "animate-spin" : undefined} />
				</Button>
				{openFolder && <Button variant="ghost" size="icon-sm" aria-label={t("settings.plugins.openFolder")} title={t("settings.plugins.openFolder")} onClick={() => {
					setFolderError(false);
					void openFolder().catch(() => setFolderError(true));
				}}><FolderOpen aria-hidden="true" /></Button>}
			</div>
		</div>
		{folderError && <p role="alert" className="font-prose text-sm text-destructive">{t("settings.plugins.openFolderError")}</p>}
		{snapshot.conflicts.map(conflict => <p role="alert" key={conflict.id} className="break-words font-prose text-sm text-destructive">{conflict.error}</p>)}
		{children}
	</div>;
}

// Off removes this subtree, including the open intent, even when the change
// originated in another window. Operation status lives in the window manager.
function BrowseControl({ onOpenSettings }: { onOpenSettings?: (pluginId: string) => void }) {
	const { t } = useI18n();
	const { manager, snapshot } = usePlugins();
	const [open, setOpen] = useState(false);
	return <div className="space-y-3">
		<PluginSettingsAction label={t("settings.plugins.catalogHeading")} hint={t("settings.plugins.catalogHint")}>
			<Button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>{t("settings.plugins.browse")}</Button>
		</PluginSettingsAction>
		{open ? <CommunityPluginBrowser onClose={() => setOpen(false)} operation={snapshot.catalogOperation} onInstall={offer => void manager?.installFromCatalog(offer)} onUninstall={plugin => void manager?.uninstallFromCatalog(plugin.info)} onOpenSettings={id => { setOpen(false); onOpenSettings?.(id); }} />
			: <CatalogOperationStatus operation={snapshot.catalogOperation} />}
	</div>;
}

function PluginRow({ plugin, onSettings }: { plugin: FrontendPlugin; onSettings: () => void }) {
	const { t } = useI18n();
	const { info } = plugin;
	const { manager, snapshot } = usePlugins();
	const name = ({ flashcards: t("plugin.flashcards"), "session-notes": t("plugin.sessionNotes"), "coding-questions": t("plugin.codingQuestions"), "drawing-pad": t("plugin.drawingPad"), "rich-code-blocks": t("plugin.richCodeBlocks") } as Record<string, string>)[info.id] ?? info.manifest?.name ?? info.id;
	const nameWithIcon = <span className="inline-flex min-w-0 items-center gap-2"><PluginIdentityIcon info={info} className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 break-words">{name}</span></span>;
	const community = info.origin === "community";
	const status = plugin.busy ? t("common.saving") : plugin.phase === "loading" ? t("common.loading") : undefined;
	const controls = <div className="flex shrink-0 items-center gap-2">
		{community && info.repository && <Button asChild variant="ghost" size="icon-sm">
			<a href={communitySource(info.repository)} target="_blank" rel="noreferrer" aria-label={t("settings.plugins.sourceAria", { name, repo: info.repository })} title={info.repository}><ExternalLink aria-hidden="true" /></a>
		</Button>}
		{community && info.repository && <Button variant="outline" size="sm" aria-label={t("settings.plugins.uninstallAria", { name })} title={info.enabled ? t("settings.plugins.disableBeforeUninstall") : t("settings.plugins.uninstallKeepData")} disabled={!manager || !snapshot.catalogUninstallableIds?.includes(info.id) || snapshot.catalogOperation?.phase === "pending" || plugin.busy} onClick={() => void manager?.uninstallFromCatalog(info)}>{t("common.uninstall")}</Button>}
		<PluginEnableControls plugin={plugin} onSettings={onSettings} settingsWhenDisabled />
	</div>;
	const description = info.manifest?.description;
	return <div className="border-t border-border/60 pt-3" data-testid={`plugin-${info.id}`}>
		{community ? <div className="flex items-start justify-between gap-4">
			<div className="min-w-0 font-prose">
				<div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 break-words" data-testid="community-plugin-metadata">
					<span className="min-w-0 text-base font-semibold">{nameWithIcon}</span>
					<span className="text-sm text-muted-foreground">{pluginVersionLabel(info.manifest?.version)}</span>
					{info.manifest?.author && <span className="text-sm text-muted-foreground">{info.manifest.author}</span>}
				</div>
				{description && <p className="mt-0.5 break-words text-sm text-muted-foreground">{description}</p>}
				{status && <p role="status" className="text-sm text-muted-foreground">{status}</p>}
			</div>
			{controls}
		</div> : <>
			<SettingsRow label={nameWithIcon} hint={plugin.busy ? t("common.saving") : plugin.error ? t("common.error") : status ?? (info.enabled ? t("common.enabled") : t("common.disabled"))}>{controls}</SettingsRow>
			{description && <p className="mt-1 font-prose text-sm text-muted-foreground">{description}</p>}
		</>}
		{plugin.error && <p role="alert" className="mt-2 break-words text-xs text-destructive">{plugin.error}</p>}
	</div>;
}
