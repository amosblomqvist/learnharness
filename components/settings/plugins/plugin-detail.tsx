"use client";

import { useState } from "react";
import { HostDialog } from "@/components/host-dialog";
import { PluginIcon } from "@/components/plugin-icon";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { PluginMountPoint, usePlugins } from "@/components/plugins";
import { PluginSettingsRows } from "@/components/plugin-ui-host";
import { Button } from "@/components/ui/button";
import { communitySource, isActivitiesEligible, type PluginEntryPoint } from "@/src/core";
import { SettingsRow } from "../controls";
import { PluginEnableControls } from "../plugin-enable-controls";
import { PluginEntryPointSetting } from "./plugin-entry-point-setting";
import { CatalogOperationStatus, BuiltInBadge, pluginLinkClass, useRequiredCatalog, type BrowseEntry } from "./catalog";
import { pluginMeta, pluginName } from "./plugin-info";
import { PluginsError, useRestrictedMode } from "./plugin-trust";

export function PluginDetail({ plugin, onEntryPointChange }: {
	plugin: FrontendPlugin;
	onEntryPointChange?: (pluginId: string, entryPoint: PluginEntryPoint) => void;
}) {
	const { snapshot } = usePlugins();
	const { info } = plugin;
	const name = pluginName(info);
	const community = info.origin === "community";
	const meta = pluginMeta(info);
	const description = info.manifest?.description;
	const operation = snapshot.catalogOperation?.id === info.id ? snapshot.catalogOperation : undefined;
	const { restricted } = useRestrictedMode();
	const locked = community && restricted;
	return <section data-testid={`section-plugin-${info.id}`} className="px-6 py-5">
		<h2 tabIndex={-1} className="flex items-center gap-2 font-title text-2xl tracking-tight outline-none">
			<PluginIcon name={info.manifest?.icon} className="size-5 shrink-0 text-muted-foreground" />
			<span className="min-w-0 break-words">{name}</span>
		</h2>
		{(meta || !community) && <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" data-testid="plugin-detail-meta">
			{meta && <span>{meta}</span>}
			{!community && <BuiltInBadge />}
		</p>}
		{description && <p className="mt-2 break-words font-prose text-sm text-muted-foreground">{description}</p>}
		<div className="mt-4 flex flex-col gap-3">
			<PluginsError />
			{plugin.error && <p role="alert" className="break-words text-xs text-destructive">{plugin.error}</p>}
			<SettingsRow label="Enabled" hint={plugin.busy ? "Saving…" : plugin.phase === "loading" ? "Loading…" : undefined}>
				<PluginEnableControls plugin={plugin} disabled={locked} />
			</SettingsRow>
			{isActivitiesEligible(plugin) && <div data-testid={`plugin-entry-point-setting-${info.id}`}><PluginEntryPointSetting plugin={plugin} onEntryPointChange={onEntryPointChange} /></div>}
			<div className="mt-2 flex flex-col gap-3 border-t border-border pt-4">
				<h3 className="text-sm font-medium text-foreground">Settings</h3>
				{info.enabled
					? <PluginOwnSettings key={`${info.id}/${info.revision}`} plugin={plugin} />
					: <p className="text-xs text-muted-foreground">Turn on {name} to change its settings.</p>}
			</div>
			{community && <div className="flex flex-col gap-3 border-t border-border pt-4">
				{info.repository && <p className="text-xs text-muted-foreground"><a className={pluginLinkClass} href={communitySource(info.repository)} target="_blank" rel="noreferrer">Source</a></p>}
				{snapshot.communityEnabled === true && <UpdateAction plugin={plugin} />}
				{(info.repository || info.storeSource) && <UninstallAction plugin={plugin} disabled={locked} />}
				<CatalogOperationStatus operation={operation} />
				{locked && <p className="text-xs text-muted-foreground">Turn on community plugins to change or uninstall this plugin.</p>}
			</div>}
		</div>
	</section>;
}

/** Plugin persistence belongs to the registration; the host only presents it. */
function PluginOwnSettings({ plugin }: { plugin: FrontendPlugin }) {
	const { info, settings } = plugin;
	const name = pluginName(info);
	return plugin.phase === "loading" ? <p role="status" className="text-xs text-muted-foreground">Loading plugin settings…</p>
		: plugin.phase === "error" ? !plugin.error && <p role="alert" className="text-xs text-destructive">Plugin settings could not be loaded.</p>
			: !settings ? <p className="text-xs text-muted-foreground">No settings available.</p>
				: typeof settings === "function" ? <PluginMountPoint pluginId={info.id} mount={settings} label={`${name} settings`} />
					: <PluginSettingsRows schema={settings} />;
}

const offerVersion = (entry: BrowseEntry) => entry.kind === "catalog" ? entry.offer.release?.version : entry.plugin.version;

function UpdateAction({ plugin }: { plugin: FrontendPlugin }) {
	const { manager, snapshot } = usePlugins();
	const catalog = useRequiredCatalog();
	const entry = catalog.updateFor(plugin.info.id);
	if (!entry || !catalog.actionCurrent(entry)) return null;
	const version = offerVersion(entry);
	const pending = snapshot.catalogOperation?.phase === "pending";
	return <div>
		<Button type="button" disabled={!manager || pending || plugin.busy}
			onClick={() => entry.kind === "catalog" ? void manager?.installFromCatalog(entry.offer) : void manager?.installFromStore(entry.plugin)}>
			{version ? `Update to v${version}` : "Update"}
		</Button>
	</div>;
}

function UninstallAction({ plugin, disabled }: { plugin: FrontendPlugin; disabled: boolean }) {
	const { manager, snapshot } = usePlugins();
	const [confirming, setConfirming] = useState(false);
	const name = pluginName(plugin.info);
	if (!snapshot.catalogRemovableIds?.includes(plugin.info.id)) return null;
	return <div>
		<Button type="button" variant="outline" disabled={disabled || !manager || snapshot.catalogOperation?.phase === "pending" || plugin.busy} onClick={() => setConfirming(true)}>Uninstall</Button>
		{confirming && <HostDialog open aria-label={`Uninstall ${name}`} onClose={() => { setConfirming(false); return "closed"; }}
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center lh-scrim" }}
			frame={<div data-testid="uninstall-plugin-dialog" onClick={event => event.stopPropagation()} className="w-[28rem] max-w-[calc(100vw-2rem)] rounded-xl border lh-surface-raised p-5" />}>
			<h2 className="break-words text-sm font-semibold text-destructive">Uninstall {name}?</h2>
			<p className="mt-2 text-sm text-muted-foreground">It will be turned off and removed. Its saved data is kept.</p>
			<div className="mt-4 flex justify-end gap-2">
				<Button type="button" variant="ghost" data-testid="uninstall-plugin-cancel" onClick={() => setConfirming(false)}>Cancel</Button>
				<Button type="button" variant="destructive" data-testid="uninstall-plugin-confirm"
					onClick={() => { setConfirming(false); void manager?.disableAndUninstall(plugin.info); }}>Uninstall</Button>
			</div>
		</HostDialog>}
	</div>;
}
