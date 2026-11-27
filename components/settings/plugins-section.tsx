"use client";

import { useState } from "react";
import { ChevronRight, FolderOpen, RefreshCw, Settings, Shield } from "lucide-react";
import { usePlugins } from "@/components/plugins";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSection, Toggle } from "./controls";

import { CatalogOperationStatus, CommunityPluginBrowser, pluginLinkClass } from "./community-plugin-browser";
import { communitySource } from "@/src/core";

export const PLUGIN_TRUST_WARNING = "Community plugins run unreviewed third-party code. They are not sandboxed and can read or change local files, including your chats and credentials, and make network requests.";

export function PluginsSection({ onOpenSettings, origin = "community" }: { onOpenSettings?: (pluginId: string) => void; origin?: "core" | "community" }) {
	const { manager, snapshot } = usePlugins();
	const core = origin === "core";
	const allowed = snapshot.communityEnabled === true;
	const modeBusy = snapshot.loading || snapshot.communityChanging || (!allowed && (snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)));
	const plugins = snapshot.plugins.filter(plugin => plugin.info.origin === origin);
	const installed = snapshot.loading ? <p role="status" className="text-xs text-muted-foreground">Loading plugins…</p>
		: plugins.length === 0 ? <p className="text-xs text-muted-foreground">{core ? "No Core plugins available." : "No community plugins installed."}</p>
			: plugins.map(plugin => <PluginRow key={plugin.info.id} plugin={plugin} onSettings={() => onOpenSettings?.(plugin.info.id)} />);
	return <SettingsSection title={core ? "Core plugins" : "Community plugins"} testid={core ? "section-core-plugins" : "section-plugins"}>
		{snapshot.error && <p role="alert" className="text-xs text-destructive">{snapshot.error}</p>}
		{core ? installed : <div className="flex flex-col gap-3 [&>*:not(:last-child)]:border-b [&>*:not(:last-child)]:border-border/60 [&>*:not(:last-child)]:pb-4">
			<div>
				<div className={allowed ? undefined : "rounded-lg border border-border bg-muted/25 p-4"}>
					<PluginSettingsAction
						label={<span className="flex items-center gap-2">{!allowed && <Shield aria-hidden="true" className="size-4 text-muted-foreground" />}Restricted mode</span>}
						hint={allowed ? "Turn off community plugins without changing your saved choices." : "Community plugins are off."}>
						<Button variant={allowed ? "outline" : "default"} type="button" disabled={!manager || modeBusy} onClick={() => void manager?.setCommunityEnabled(!allowed)}>
							{allowed ? "Turn on restricted mode" : "Exit restricted mode"}
						</Button>
					</PluginSettingsAction>
					{!allowed && <div className="mt-3 space-y-1 border-t border-border/60 pt-3 font-prose text-sm leading-relaxed text-muted-foreground">
						<p>{PLUGIN_TRUST_WARNING}</p>
						<p>Exiting restricted mode resumes any plugins you previously enabled.</p>
					</div>}
				</div>
				{(!allowed || snapshot.communityChanging) && snapshot.catalogOperation?.phase !== "success" && <CatalogOperationStatus operation={snapshot.catalogOperation} />}
			</div>
			{allowed && !snapshot.communityChanging && <BrowseControl />}
			<div className="space-y-3" data-testid="plugin-authoring-help">
				<h3 className="text-xs uppercase tracking-widest text-muted-foreground">Build a plugin</h3>
				<PluginSettingsAction label="Authoring skill" hint="Download the authoring skill for your coding agent.">
					<Button variant="outline" size="sm" asChild><a href="/plugin-authoring/learnharness-plugins.zip" download={`learnharness-plugins-${process.env.LH_VERSION ?? "authoring"}.zip`} data-testid="download-plugin-authoring">Download authoring skill</a></Button>
				</PluginSettingsAction>
				{allowed && <details data-testid="plugin-install-help" className="group font-prose text-sm text-muted-foreground">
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
	return <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
		<div className="min-w-0 font-prose">
			<div className="text-base font-semibold">{label}</div>
			<p className="text-sm text-muted-foreground">{hint}</p>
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
			<h3 className="text-xs uppercase tracking-widest text-muted-foreground">Installed plugins</h3>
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
		{folderError && <p role="alert" className="font-prose text-sm text-destructive">Could not open the plugins folder.</p>}
		{snapshot.conflicts.map(conflict => <p role="alert" key={conflict.id} className="break-words font-prose text-sm text-destructive">{conflict.error}</p>)}
		<p className="font-prose text-sm text-muted-foreground">Community plugins are unreviewed and not sandboxed. Only enable plugins you trust.</p>
		{children}
	</div>;
}

// Off removes this subtree, including the open intent, even when the change
// originated in another window. Operation status lives in the window manager.
function BrowseControl() {
	const { manager, snapshot } = usePlugins();
	const [open, setOpen] = useState(false);
	return <div className="space-y-3">
		<PluginSettingsAction label="Community catalog" hint="Find and install plugins made by the community.">
			<Button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>Browse</Button>
		</PluginSettingsAction>
		{open ? <CommunityPluginBrowser onClose={() => setOpen(false)} operation={snapshot.catalogOperation} onInstall={offer => void manager?.installFromCatalog(offer)} />
			: <CatalogOperationStatus operation={snapshot.catalogOperation} />}
	</div>;
}

function PluginRow({ plugin, onSettings }: { plugin: FrontendPlugin; onSettings: () => void }) {
	const { manager, snapshot } = usePlugins();
	const { info } = plugin;
	const name = info.manifest?.name ?? info.id;
	return <div className="border-t border-border/60 pt-3" data-testid={`plugin-${info.id}`}>
		<SettingsRow label={name} hint={[info.origin === "community" ? info.manifest?.version : undefined, plugin.busy ? "Saving…" : plugin.error ? "Error" : plugin.phase === "loading" ? "Loading…" : info.enabled ? "Enabled" : "Disabled"].filter(Boolean).join(" · ")}>
			<div className="flex shrink-0 items-center gap-2">
				{info.enabled && <button type="button" aria-label={`Settings for ${name}`} title={`Settings for ${name}`}
					className="flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					onClick={onSettings}><Settings className="size-3.5" aria-hidden="true" /></button>}
				<Toggle label={`Enable ${name}`} checked={info.enabled} disabled={!manager || plugin.busy || snapshot.refreshing || (info.origin === "community" && snapshot.communityChanging) || (info.restartRequired && !info.enabled) || (!info.manifest && !info.enabled)} onChange={enabled => void manager?.setEnabled(info.id, enabled)} />
			</div>
		</SettingsRow>
		{info.origin === "community" && info.manifest && <p className="mt-1 text-xs text-muted-foreground">
			Declared author: {info.manifest.author || "Not provided"} · {info.repository ? <>Catalog source: <a className={pluginLinkClass} href={communitySource(info.repository)} target="_blank" rel="noreferrer">{info.repository}</a></> : "Local package · source not verified"}
		</p>}
		{info.manifest?.description && <p className="mt-1 font-prose text-sm text-muted-foreground">{info.manifest.description}</p>}
		{plugin.error && <p role="alert" className="mt-2 break-words text-xs text-destructive">{plugin.error}</p>}
	</div>;
}
