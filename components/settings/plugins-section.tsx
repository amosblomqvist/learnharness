"use client";

import { useEffect, useState } from "react";
import { ChevronRight, ExternalLink, FolderOpen, RefreshCw, Shield } from "lucide-react";
import { usePlugins } from "@/components/plugins";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSection } from "./controls";
import { PluginEnableControls } from "./plugin-enable-controls";
import { CatalogOperationStatus, CommunityPluginBrowser } from "./community-plugin-browser";
import { communitySource, isCommunityUpdate, type CommunityOffer } from "@/src/core";

const CATALOG_CHECK_INTERVAL = 15 * 60 * 1000;

export const PLUGIN_TRUST_WARNING = "Community plugins run unreviewed third-party code. They are not sandboxed and can read or change local files, including your chats and credentials, and make network requests.";

export function PluginsSection({ onOpenSettings, origin = "community" }: { onOpenSettings?: (pluginId: string) => void; origin?: "core" | "community" }) {
	const { manager, snapshot } = usePlugins();
	const core = origin === "core";
	const allowed = snapshot.communityEnabled === true;
	const modeBusy = snapshot.loading || snapshot.communityChanging || (!allowed && (snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)));
	const plugins = snapshot.plugins.filter(plugin => plugin.info.origin === origin);
	return <SettingsSection title={core ? "Core plugins" : "Community plugins"} testid={core ? "section-core-plugins" : "section-plugins"}>
		{snapshot.error && snapshot.error !== snapshot.communityModeError && <p role="alert" className="text-xs text-destructive">{snapshot.error}</p>}
		{core ? <InstalledRows plugins={plugins} loading={snapshot.loading} core onOpenSettings={onOpenSettings} /> : <div className="flex flex-col gap-3 [&>*:not(:last-child)]:border-b [&>*:not(:last-child)]:border-border/60 [&>*:not(:last-child)]:pb-4">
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
				{snapshot.communityModeError && <div role="alert" className="mt-2 space-y-2 text-xs text-destructive"><p>{snapshot.communityModeError}</p><Button variant="outline" size="sm" disabled={!manager || snapshot.communityChanging} onClick={() => void manager?.setCommunityEnabled(false)}>Retry saving Restricted mode</Button></div>}
				{(!allowed || snapshot.communityChanging) && snapshot.catalogOperation?.phase !== "success" && <CatalogOperationStatus operation={snapshot.catalogOperation} />}
			</div>
			{allowed && !snapshot.communityChanging && <BrowseControl onOpenSettings={onOpenSettings} />}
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
			{allowed && !snapshot.communityChanging && <InstalledCommunityPlugins plugins={plugins} onOpenSettings={onOpenSettings} />}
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

function InstalledRows({ plugins, loading, core, offers, onOpenSettings }: { plugins: FrontendPlugin[]; loading: boolean; core?: boolean; offers?: CommunityOffer[]; onOpenSettings?: (id: string) => void }) {
	if (loading) return <p role="status" className="text-xs text-muted-foreground">Loading plugins…</p>;
	if (!plugins.length) return <p className="text-xs text-muted-foreground">{core ? "No Core plugins available." : "No community plugins installed."}</p>;
	return plugins.map(plugin => <PluginRow key={plugin.info.id} plugin={plugin} offer={offers?.find(({ listing }) => listing.id === plugin.info.id)} onSettings={() => onOpenSettings?.(plugin.info.id)} />);
}

function InstalledCommunityPlugins({ plugins, onOpenSettings }: { plugins: FrontendPlugin[]; onOpenSettings?: (id: string) => void }) {
	const { manager, snapshot } = usePlugins();
	const openFolder = window.lh?.openPluginsFolder;
	const [folderError, setFolderError] = useState(false);
	const [catalog, setCatalog] = useState<{ revision: string; offers: CommunityOffer[] }>();
	const revision = JSON.stringify(plugins.filter(({ info }) => info.repository).map(({ info }) =>
		[info.id, info.repository, info.revision, info.enabled, info.status, info.restartRequired]));
	useEffect(() => {
		if (revision === "[]" || snapshot.refreshing) return;
		const load = new AbortController();
		let nextCheck: ReturnType<typeof setTimeout>;
		async function check() {
			try {
				const response = await fetch("/api/plugin-catalog", { signal: load.signal });
				if (!response.ok) throw new Error("Community catalog request failed.");
				const { offers } = await response.json() as { offers: CommunityOffer[] };
				if (!load.signal.aborted) setCatalog({ revision, offers });
			} catch {
				if (!load.signal.aborted) setCatalog(undefined);
			} finally {
				if (!load.signal.aborted) nextCheck = setTimeout(() => void check(), CATALOG_CHECK_INTERVAL);
			}
		}
		void check();
		return () => { load.abort(); clearTimeout(nextCheck); };
	}, [revision, snapshot.refreshing]);
	const offers = !snapshot.refreshing && catalog?.revision === revision ? catalog.offers : undefined;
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
		<InstalledRows plugins={plugins} loading={snapshot.loading} offers={offers} onOpenSettings={onOpenSettings} />
	</div>;
}

// Off removes this subtree, including the open intent, even when the change
// originated in another window. Operation status lives in the window manager.
function BrowseControl({ onOpenSettings }: { onOpenSettings?: (pluginId: string) => void }) {
	const { manager, snapshot } = usePlugins();
	const [open, setOpen] = useState(false);
	return <div className="space-y-3">
		<PluginSettingsAction label="Community catalog" hint="Find and install plugins made by the community.">
			<Button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>Browse</Button>
		</PluginSettingsAction>
		{open ? <CommunityPluginBrowser onClose={() => setOpen(false)} operation={snapshot.catalogOperation} onInstall={offer => void manager?.installFromCatalog(offer)} onUninstall={plugin => void manager?.uninstallFromCatalog(plugin.info)} onOpenSettings={id => { setOpen(false); onOpenSettings?.(id); }} />
			: <CatalogOperationStatus operation={snapshot.catalogOperation} />}
	</div>;
}

function PluginRow({ plugin, offer, onSettings }: { plugin: FrontendPlugin; offer?: CommunityOffer; onSettings: () => void }) {
	const { info } = plugin;
	const { manager, snapshot } = usePlugins();
	const name = info.manifest?.name ?? info.id;
	const community = info.origin === "community";
	const status = plugin.busy ? "Saving…" : plugin.phase === "loading" ? "Loading…" : undefined;
	const update = isCommunityUpdate(info, offer) ? offer.release : undefined;
	const controls = <div className="flex shrink-0 items-center gap-2">
		{community && info.repository && <Button asChild variant="ghost" size="icon-sm">
			<a href={communitySource(info.repository)} target="_blank" rel="noreferrer" aria-label={`Catalog source for ${name}: ${info.repository}`} title={info.repository}><ExternalLink aria-hidden="true" /></a>
		</Button>}
		{community && info.repository && <Button variant="outline" size="sm" aria-label={`Uninstall ${name}`} title={info.enabled ? "Disable the plugin before uninstalling" : "Uninstall the build and keep its saved data"} disabled={!manager || !snapshot.catalogUninstallableIds?.includes(info.id) || snapshot.catalogOperation?.phase === "pending" || plugin.busy} onClick={() => void manager?.uninstallFromCatalog(info)}>Uninstall</Button>}
		<PluginEnableControls plugin={plugin} onSettings={onSettings} />
	</div>;
	const description = info.manifest?.description;
	return <div className="border-t border-border/60 pt-3" data-testid={`plugin-${info.id}`}>
		{community ? <div className="flex items-start justify-between gap-4">
			<div className="min-w-0 font-prose">
				<div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 break-words" data-testid="community-plugin-metadata">
					<span className="text-base font-semibold">{name}</span>
					{info.manifest && <span className="text-sm text-muted-foreground">v{info.manifest.version}</span>}
					{info.manifest?.author && <span className="text-sm text-muted-foreground">{info.manifest.author}</span>}
				</div>
				{description && <p className="mt-0.5 break-words text-sm text-muted-foreground">{description}</p>}
				{update && <div className="mt-2 flex flex-wrap items-center gap-2">
					<p className="text-sm text-muted-foreground">Update available: v{update.version}{info.enabled && ". Disable the plugin to update."}</p>
					{offer?.action === "Update" && <Button type="button" variant="outline" size="sm" aria-label={`Update ${name}`} disabled={!manager || plugin.busy || snapshot.catalogOperation?.phase === "pending"} onClick={() => void manager?.installFromCatalog(offer)}>Update</Button>}
				</div>}
				{status && <p role="status" className="text-sm text-muted-foreground">{status}</p>}
			</div>
			{controls}
		</div> : <>
			<SettingsRow label={name} hint={plugin.busy ? "Saving…" : plugin.error ? "Error" : status ?? (info.enabled ? "Enabled" : "Disabled")}>{controls}</SettingsRow>
			{description && <p className="mt-1 font-prose text-sm text-muted-foreground">{description}</p>}
		</>}
		{plugin.error && <p role="alert" className="mt-2 break-words text-xs text-destructive">{plugin.error}</p>}
	</div>;
}
