"use client";

import { useState } from "react";
import { ChevronRight, ExternalLink, FolderOpen, RefreshCw, Shield } from "lucide-react";
import { usePlugins } from "@/components/plugins";
import { PluginIdentityIcon } from "@/components/plugin-icon";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { SettingsCard, SettingsRow, SettingsSection } from "./controls";
import { PluginEnableControls } from "./plugin-enable-controls";
import { CatalogOperationStatus, CommunityPluginBrowser } from "./community-plugin-browser";
import { communitySource, pluginVersionLabel } from "@/src/core";

export const PLUGIN_TRUST_WARNING = "Community plugins run unreviewed third-party code. They are not sandboxed and can read or change local files, including your chats and credentials, and make network requests.";

export function PluginsSection({ onOpenSettings, origin = "community" }: { onOpenSettings?: (pluginId: string) => void; origin?: "core" | "community" }) {
	const { manager, snapshot } = usePlugins();
	const core = origin === "core";
	const allowed = snapshot.communityEnabled === true;
	const modeBusy = snapshot.loading || snapshot.communityChanging || (!allowed && (snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)));
	const plugins = snapshot.plugins.filter(plugin => plugin.info.origin === origin);
	const installed = snapshot.loading ? <p role="status" className="py-2.5 font-ui text-xs text-muted-foreground">Loading plugins…</p>
		: plugins.length === 0 ? <p className="py-2.5 font-ui text-xs text-muted-foreground">{core ? "No Core plugins available." : "No community plugins installed."}</p>
			: plugins.map(plugin => <PluginRow key={plugin.info.id} plugin={plugin} onSettings={() => onOpenSettings?.(plugin.info.id)} />);
	return <SettingsSection title={core ? "Core plugins" : "Community plugins"} testid={core ? "section-core-plugins" : "section-plugins"}>
		{snapshot.error && snapshot.error !== snapshot.communityModeError && <p role="alert" className="font-ui text-xs text-destructive">{snapshot.error}</p>}
		{core ? <SettingsCard>{installed}</SettingsCard> : <div className="flex flex-col gap-4">
			<div>
				<SettingsCard>
					<PluginSettingsAction
						label={<span className="flex items-center gap-2">{!allowed && <Shield aria-hidden="true" className="size-4 text-muted-foreground" />}Restricted mode</span>}
						hint={allowed ? "Turn off community plugins without changing your saved choices." : "Community plugins are off."}>
						<Button variant={allowed ? "outline" : "default"} type="button" disabled={!manager || modeBusy} onClick={() => void manager?.setCommunityEnabled(!allowed)}>
							{allowed ? "Turn on restricted mode" : "Exit restricted mode"}
						</Button>
					</PluginSettingsAction>
					{!allowed && <div className="space-y-1 py-3 font-ui text-sm leading-relaxed text-muted-foreground">
						<p>{PLUGIN_TRUST_WARNING}</p>
						<p>Exiting restricted mode resumes any plugins you previously enabled.</p>
					</div>}
				</SettingsCard>
				{snapshot.communityModeError && <div role="alert" className="mt-2 space-y-2 font-ui text-xs text-destructive"><p>{snapshot.communityModeError}</p><Button variant="outline" size="sm" disabled={!manager || snapshot.communityChanging} onClick={() => void manager?.setCommunityEnabled(false)}>Retry saving Restricted mode</Button></div>}
				{(!allowed || snapshot.communityChanging) && snapshot.catalogOperation?.phase !== "success" && <CatalogOperationStatus operation={snapshot.catalogOperation} />}
			</div>
			{allowed && !snapshot.communityChanging && <BrowseControl onOpenSettings={onOpenSettings} />}
			<div className="space-y-3" data-testid="plugin-authoring-help">
				<h3 className="font-ui text-xs font-medium text-muted-foreground">Build a plugin</h3>
				<SettingsCard>
					<PluginSettingsAction label="Authoring skill" hint="Download the authoring skill for your coding agent.">
						<Button variant="outline" size="sm" asChild><a href="/plugin-authoring/learnharness-plugins.zip" download={`learnharness-plugins-${process.env.LH_VERSION ?? "authoring"}.zip`} data-testid="download-plugin-authoring">Download authoring skill</a></Button>
					</PluginSettingsAction>
				</SettingsCard>
				{allowed && <details data-testid="plugin-install-help" className="group font-ui text-sm leading-relaxed text-muted-foreground">
					<summary className="flex w-fit cursor-pointer list-none items-center gap-1 hover:text-foreground [&::-webkit-details-marker]:hidden"><ChevronRight aria-hidden="true" className="size-3 transition-transform group-open:rotate-90" /> Manual installation</summary>
					<ol className="mt-2 list-decimal space-y-2 pl-5">
						<li>Use the folder button next to Installed plugins on desktop, or find <code>plugins/</code> inside your LearnHarness data folder.</li>
						<li>Copy or clone the plugin into a folder named for its plugin ID. A prebuilt plugin contains <code>dist/manifest.json</code>; follow the project’s build instructions if it doesn’t.</li>
						<li>Refresh Installed plugins, then enable the plugin if you trust it.</li>
						<li>Restart LearnHarness after changing loaded code. Preserve the plugin’s <code>data/</code> when updating.</li>
					</ol>
				</details>}
			</div>
			{allowed && !snapshot.communityChanging && <InstalledCommunityPlugins>{installed}</InstalledCommunityPlugins>}
		</div>}
	</SettingsSection>;
}

function PluginSettingsAction({ label, hint, children }: { label: React.ReactNode; hint: string; children: React.ReactNode }) {
	return <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
		<div className="min-w-0 font-ui">
			<div className="text-sm font-medium text-foreground">{label}</div>
			<p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
		</div>
		{children}
	</div>;
}

function InstalledCommunityPlugins({ children }: { children: React.ReactNode }) {
	const { manager, snapshot } = usePlugins();
	const openFolder = window.lh?.openPluginsFolder;
	const [folderError, setFolderError] = useState(false);
	return <div className="space-y-3" data-testid="group-installed-plugins">
		<div className="flex items-center justify-between gap-2">
			<h3 className="font-ui text-xs font-medium text-muted-foreground">Installed plugins</h3>
			<div className="flex items-center gap-1">
				<Button variant="ghost" size="icon-sm" aria-label="Refresh plugins" title="Refresh plugins" aria-busy={snapshot.refreshing}
					disabled={!manager || snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)} onClick={() => void manager?.refresh()}>
					<RefreshCw aria-hidden="true" className={snapshot.refreshing ? "animate-spin" : undefined} />
				</Button>
				{openFolder && <Button variant="ghost" size="icon-sm" aria-label="Open plugins folder" title="Open plugins folder" onClick={() => {
					setFolderError(false);
					void openFolder().catch(() => setFolderError(true));
				}}><FolderOpen aria-hidden="true" /></Button>}
			</div>
		</div>
		{folderError && <p role="alert" className="font-ui text-sm text-destructive">Could not open the plugins folder.</p>}
		{snapshot.conflicts.map(conflict => <p role="alert" key={conflict.id} className="break-words font-ui text-sm text-destructive">{conflict.error}</p>)}
		<SettingsCard>{children}</SettingsCard>
	</div>;
}

// Off removes this subtree, including the open intent, even when the change
// originated in another window. Operation status lives in the window manager.
function BrowseControl({ onOpenSettings }: { onOpenSettings?: (pluginId: string) => void }) {
	const { manager, snapshot } = usePlugins();
	const [open, setOpen] = useState(false);
	return <div className="space-y-3">
		<SettingsCard>
			<PluginSettingsAction label="Community catalog" hint="Find and install plugins made by the community.">
				<Button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>Browse</Button>
			</PluginSettingsAction>
		</SettingsCard>
		{open ? <CommunityPluginBrowser onClose={() => setOpen(false)} operation={snapshot.catalogOperation} onInstall={offer => void manager?.installFromCatalog(offer)} onUninstall={plugin => void manager?.uninstallFromCatalog(plugin.info)} onOpenSettings={id => { setOpen(false); onOpenSettings?.(id); }} />
			: <CatalogOperationStatus operation={snapshot.catalogOperation} />}
	</div>;
}

function PluginRow({ plugin, onSettings }: { plugin: FrontendPlugin; onSettings: () => void }) {
	const { info } = plugin;
	const { manager, snapshot } = usePlugins();
	const name = info.manifest?.name ?? info.id;
	const nameWithIcon = <span className="inline-flex min-w-0 items-center gap-2"><PluginIdentityIcon info={info} className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 break-words">{name}</span></span>;
	const community = info.origin === "community";
	const status = plugin.busy ? "Saving…" : plugin.phase === "loading" ? "Loading…" : undefined;
	const controls = <div className="flex shrink-0 items-center gap-2">
		{community && info.repository && <Button asChild variant="ghost" size="icon-sm">
			<a href={communitySource(info.repository)} target="_blank" rel="noreferrer" aria-label={`Catalog source for ${name}: ${info.repository}`} title={info.repository}><ExternalLink aria-hidden="true" /></a>
		</Button>}
		{community && info.repository && <Button variant="outline" size="sm" aria-label={`Uninstall ${name}`} title={info.enabled ? "Disable the plugin before uninstalling" : "Uninstall the build and keep its saved data"} disabled={!manager || !snapshot.catalogUninstallableIds?.includes(info.id) || snapshot.catalogOperation?.phase === "pending" || plugin.busy} onClick={() => void manager?.uninstallFromCatalog(info)}>Uninstall</Button>}
		<PluginEnableControls plugin={plugin} onSettings={onSettings} settingsWhenDisabled />
	</div>;
	const description = info.manifest?.description;
	return <div className="py-2.5" data-testid={`plugin-${info.id}`}>
		{community ? <div className="flex items-start justify-between gap-4">
			<div className="min-w-0 font-ui">
				<div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 break-words" data-testid="community-plugin-metadata">
					<span className="min-w-0 text-sm font-medium text-foreground">{nameWithIcon}</span>
					<span className="font-mono text-xs text-muted-foreground">{pluginVersionLabel(info.manifest?.version)}</span>
					{info.manifest?.author && <span className="text-xs text-muted-foreground">{info.manifest.author}</span>}
				</div>
				{description && <p className="mt-1 break-words text-sm leading-relaxed text-muted-foreground">{description}</p>}
				{status && <p role="status" className="mt-1 text-sm text-muted-foreground">{status}</p>}
				{!status && <div className="mt-1.5"><StatusBadge text={info.enabled ? "Enabled" : "Disabled"} color={info.enabled ? "var(--lh-success)" : undefined} /></div>}
			</div>
			{controls}
		</div> : <>
			<SettingsRow label={nameWithIcon} hint={plugin.busy ? "Saving…" : plugin.error ? "Error" : status ?? (info.enabled ? "Enabled" : "Disabled")}>{controls}</SettingsRow>
			{description && <p className="mt-1 font-ui text-sm leading-relaxed text-muted-foreground">{description}</p>}
		</>}
		{plugin.error && <p role="alert" className="mt-2 break-words font-ui text-xs text-destructive">{plugin.error}</p>}
	</div>;
}
