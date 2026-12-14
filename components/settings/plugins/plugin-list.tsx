"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronRight, MoreHorizontal, Search } from "lucide-react";
import { usePlugins } from "@/components/plugins";
import { MenuShell } from "@/components/menu-shell";
import { PluginIcon } from "@/components/plugin-icon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { COMMUNITY_CREDIT_URL } from "@/src/core";
import { PluginEnableControls } from "../plugin-enable-controls";
import { PluginsError, RestrictedModeRetry, useRestrictedMode, useTurnOnCommunityPlugins } from "./plugin-trust";
import { CatalogOperationStatus, BuiltInBadge, pluginLinkClass, repositoryLabel, useRequiredCatalog, type BrowseEntry } from "./catalog";
import { pluginMeta, pluginName } from "./plugin-info";

export type PluginFilter = "installed" | "available";

const FILTER_OPTIONS: readonly { value: PluginFilter; label: string }[] = [
	{ value: "installed", label: "Installed" },
	{ value: "available", label: "Available" },
];

const matches = (query: string, values: readonly (string | undefined)[]) => values.some(value => value?.toLocaleLowerCase().includes(query));

/** The Plugins page list: installed plugins (core and community) or the community catalog. */
export function PluginList({ filter, onFilterChange, query, onQueryChange, openDetail, openAdvanced, openCatalog }: {
	filter: PluginFilter;
	onFilterChange: (filter: PluginFilter) => void;
	query: string;
	onQueryChange: (query: string) => void;
	openDetail: (id: string) => void;
	openAdvanced: () => void;
	openCatalog: (key: string) => void;
}) {
	const { manager, snapshot } = usePlugins();
	const { allowed, restricted, canAct } = useRestrictedMode();
	const turnOn = useTurnOnCommunityPlugins();
	const openFolder = window.lh?.openPluginsFolder;
	const [folderError, setFolderError] = useState(false);
	const [menuOpen, setMenuOpen] = useState(false);
	const menuButton = useRef<HTMLButtonElement>(null);
	const radios = useRef<Partial<Record<PluginFilter, HTMLButtonElement | null>>>({});
	const match = query.trim().toLocaleLowerCase();
	const refreshDisabled = !manager || snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy);
	const menuItem = "flex w-full cursor-pointer items-center rounded-md px-2.5 py-1.5 text-left text-xs text-card-foreground transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50";
	const act = (fn: () => void, returnFocus = false) => () => {
		setMenuOpen(false);
		fn();
		if (returnFocus) menuButton.current?.focus();
	};
	const moveFilter = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
		const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
		if (!step) return;
		event.preventDefault();
		const next = FILTER_OPTIONS[(index + step + FILTER_OPTIONS.length) % FILTER_OPTIONS.length];
		if (!next) return;
		onFilterChange(next.value);
		radios.current[next.value]?.focus();
	};
	return <section aria-label="Plugins" data-testid="section-plugins" className="px-6 py-5">
		<div className="flex flex-col gap-3">
			<div className="flex items-center gap-2">
				<label data-icon="start" className="lh-pill flex min-w-0 flex-1 items-center gap-2 border border-border bg-background text-xs text-muted-foreground focus-within:border-ring [--pill:2rem]">
					<Search aria-hidden="true" />
					<input type="search" aria-label="Search plugins" placeholder="Search plugins…" spellCheck={false} value={query} onChange={event => onQueryChange(event.target.value)}
						className="h-full min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground" />
				</label>
				<div role="radiogroup" aria-label="Show plugins" data-testid="plugins-filter" className="grid h-7 w-40 shrink-0 grid-cols-2 items-center rounded-full bg-muted/50 p-0.5">
					{FILTER_OPTIONS.map((option, index) => <button key={option.value} ref={element => { radios.current[option.value] = element; }} type="button" role="radio" aria-checked={option.value === filter}
						tabIndex={option.value === filter ? 0 : -1} data-option-value={option.value} onClick={() => onFilterChange(option.value)} onKeyDown={event => moveFilter(event, index)}
						className={`lh-pill text-center text-xs font-medium transition-colors [--bw:0px] [--pill:1.5rem] ${option.value === filter ? "bg-background text-foreground shadow-sm" : "bg-transparent text-muted-foreground hover:text-foreground"}`}>
						{option.label}
					</button>)}
				</div>
				<Button ref={menuButton} type="button" variant="ghost" size="icon-sm" className="rounded-full border border-border" aria-label="More plugin actions" title="More plugin actions" aria-haspopup="menu" aria-expanded={menuOpen}
					data-testid="plugins-menu-button" onClick={() => setMenuOpen(open => !open)}>
					<MoreHorizontal aria-hidden="true" />
				</Button>
				{menuOpen && <MenuShell anchorRef={menuButton} testid="plugins-menu" preferredSide="down" align="right"
					menuClass="flex w-48 flex-col rounded-xl border border-border lh-surface-raised p-1"
					onClose={reason => { setMenuOpen(false); if (reason === "escape") menuButton.current?.focus(); return "closed"; }}>
					<div role="menu" aria-label="More plugin actions">
						<button type="button" role="menuitem" data-testid="plugins-menu-refresh" disabled={refreshDisabled} className={menuItem} onClick={act(() => void manager?.refresh(), true)}>Refresh plugins</button>
						{openFolder && <button type="button" role="menuitem" data-testid="plugins-menu-folder" className={menuItem} onClick={act(() => {
							setFolderError(false);
							void openFolder().catch(() => setFolderError(true));
						}, true)}>Open plugins folder</button>}
						<hr role="separator" className="my-1 border-border" />
						<button type="button" role="menuitem" data-testid="plugins-menu-advanced" className={menuItem} onClick={act(openAdvanced)}>Advanced settings</button>
					</div>
				</MenuShell>}
			</div>
			{snapshot.refreshing && <p role="status" className="text-xs text-muted-foreground">Refreshing plugins…</p>}
			{folderError && <p role="alert" className="font-prose text-sm text-destructive">Could not open the plugins folder.</p>}
			{snapshot.conflicts.map(conflict => <p role="alert" key={conflict.id} className="break-words font-prose text-sm text-destructive">{conflict.error}</p>)}
			<PluginsError />
			<CatalogOperationStatus operation={snapshot.catalogOperation} />
			{restricted && <p data-testid="plugins-community-off" className="text-xs text-muted-foreground">
				Community plugins are off.{" "}
				{snapshot.communityChanging ? "Turning on…" : <button type="button" disabled={!canAct} className="underline underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50" onClick={turnOn.request}>Turn on</button>}
			</p>}
			{turnOn.dialog}
			<RestrictedModeRetry className="space-y-2 text-xs text-destructive" />
			{filter === "installed" ? <InstalledList match={match} restricted={restricted} openDetail={openDetail} />
				: snapshot.loading ? <p role="status" className="text-xs text-muted-foreground">Loading plugins…</p>
					: allowed ? snapshot.communityChanging ? <p role="status" className="text-sm text-muted-foreground">Loading community plugins…</p> : <AvailableList match={match} openCatalog={openCatalog} /> : null}
		</div>
	</section>;
}

function RowShell({ testid, dimmed, icon, name, meta, badge, description, extra, status, rowKey, onOpen, controls }: {
	testid: string; dimmed?: boolean; icon?: string; name: string; meta: string; badge?: ReactNode; description?: string; extra?: ReactNode; status?: string; rowKey: string; onOpen: () => void; controls?: ReactNode;
}) {
	const id = useId();
	const describedBy = [meta && `${id}-meta`, description && `${id}-description`, extra && `${id}-extra`].filter(Boolean).join(" ");
	return <div data-testid={testid} data-dimmed={dimmed ? "" : undefined} className={cn("border-t border-border", dimmed && "opacity-60")}>
		<div className="flex items-center gap-3">
			<button type="button" data-row-key={rowKey} aria-label={name} aria-describedby={describedBy || undefined} onClick={onOpen}
				className="flex min-w-0 flex-1 items-center py-2.5 text-left transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
				<span className="min-w-0 flex-1 font-prose">
					<span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
						<PluginIcon name={icon} className="size-4 shrink-0 text-muted-foreground" />
						<span className="break-words text-base font-semibold">{name}</span>
						{meta && <span id={`${id}-meta`} className="text-sm text-muted-foreground">{meta}</span>}
						{badge}
					</span>
					{description && <span id={`${id}-description`} className="mt-0.5 block truncate text-sm text-muted-foreground">{description}</span>}
					{extra && <span id={`${id}-extra`} className="block">{extra}</span>}
				</span>
			</button>
			{status && <span role="status" className="shrink-0 text-sm text-muted-foreground">{status}</span>}
			{controls}
			<span aria-hidden="true" onClick={onOpen} className="shrink-0 cursor-pointer py-2.5 text-muted-foreground transition-colors hover:text-foreground"><ChevronRight className="size-4" /></span>
		</div>
	</div>;
}

function InstalledList({ match, restricted: modeRestricted, openDetail }: { match: string; restricted: boolean; openDetail: (id: string) => void }) {
	const { snapshot } = usePlugins();
	if (snapshot.loading) return <p role="status" className="text-xs text-muted-foreground">Loading plugins…</p>;
	const visible = snapshot.plugins
		.filter(plugin => matches(match, [pluginName(plugin.info), plugin.info.manifest?.author, plugin.info.manifest?.description, plugin.info.id]))
		.sort((a, b) => pluginName(a.info).localeCompare(pluginName(b.info)) || a.info.id.localeCompare(b.info.id));
	if (visible.length === 0) return <p role="status" className="text-xs text-muted-foreground">{match ? "No plugins match." : "No plugins installed."}</p>;
	return <div className="flex flex-col" data-testid="plugins-installed-list">
		{visible.map(plugin => {
			const { info } = plugin;
			const community = info.origin === "community";
			const name = pluginName(info);
			const meta = pluginMeta(info);
			const status = plugin.busy ? "Saving…" : plugin.phase === "loading" ? "Loading…" : undefined;
			const restricted = community && modeRestricted;
			return <div key={info.id}>
				<RowShell testid={`plugin-${info.id}`} dimmed={restricted} icon={info.manifest?.icon} name={name} meta={meta} badge={!community && <BuiltInBadge />}
					description={info.manifest?.description} rowKey={info.id} onOpen={() => openDetail(info.id)} status={status}
					controls={<PluginEnableControls plugin={plugin} disabled={restricted} />} />
				{plugin.error && <p role="alert" className="mb-2 break-words text-xs text-destructive">{plugin.error}</p>}
			</div>;
		})}
	</div>;
}

function AvailableCard({ entry, onOpen }: { entry: BrowseEntry; onOpen: () => void }) {
	const id = useId();
	const source = entry.kind === "repository";
	const describedBy = [entry.author && `${id}-meta`, entry.description && `${id}-description`, source && `${id}-source`].filter(Boolean).join(" ");
	return <button type="button" data-testid={`plugin-available-${entry.id}`} data-row-key={entry.key} aria-label={entry.name} aria-describedby={describedBy || undefined} onClick={onOpen}
		className="flex h-full min-w-0 cursor-pointer flex-col gap-2 rounded-md border border-border p-3 text-left text-sm transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring">
		<span className="flex gap-2">
			<PluginIcon name={entry.kind === "catalog" ? entry.offer.release?.icon : undefined} className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
			<span className="min-w-0">
				<span className="block break-words font-semibold">{entry.name}</span>
				{entry.author && <span id={`${id}-meta`} className="block break-words text-xs text-muted-foreground">{entry.author}</span>}
			</span>
		</span>
		{entry.description && <span id={`${id}-description`} className="line-clamp-3 break-words font-prose text-muted-foreground">{entry.description}</span>}
		{source && <span id={`${id}-source`} className="break-words text-xs text-muted-foreground" data-testid="plugin-repository-source">From {repositoryLabel(entry.plugin)}</span>}
	</button>;
}

/** Mounted only while the catalog may be shown, so nothing is fetched while community plugins are off. */
function AvailableList({ match, openCatalog }: { match: string; openCatalog: (key: string) => void }) {
	const { snapshot } = usePlugins();
	const { entries, problem, repositoryErrors, retry, sources } = useRequiredCatalog();
	const installedIds = new Set(snapshot.plugins.filter(plugin => plugin.info.origin === "community").map(plugin => plugin.info.id));
	const visible = entries?.filter((entry: BrowseEntry) => !installedIds.has(entry.id) && matches(match, [entry.name, entry.author, entry.description, entry.id]))
		.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id) || a.key.localeCompare(b.key));
	const loading = sources.website === "loading" || sources.repositories === "loading";
	return <div className="flex flex-col gap-3" data-testid="plugins-available-list">
		{problem && <div role="alert" className="space-y-2 text-sm text-destructive"><p>{problem}</p><Button type="button" variant="outline" size="sm" onClick={retry}>Refresh</Button></div>}
		{repositoryErrors.map(error => <p key={error} role="alert" className="break-words font-prose text-sm text-muted-foreground" data-testid="plugin-repository-error">{error}</p>)}
		{visible?.length === 0 && !loading && <p role="status" className="text-sm text-muted-foreground">{match ? "No plugins match." : "No plugins available."}</p>}
		<div className="@container">
			<div className="grid gap-3 @lg:grid-cols-2 @2xl:grid-cols-3">
				{visible?.map(entry => <AvailableCard key={entry.key} entry={entry} onOpen={() => openCatalog(entry.key)} />)}
			</div>
		</div>
		{loading && <p role="status" className="text-sm text-muted-foreground">Loading community plugins…</p>}
		<p className="text-xs text-muted-foreground" data-testid="community-plugin-credit">Seeded from <a className={pluginLinkClass} href={COMMUNITY_CREDIT_URL} target="_blank" rel="noreferrer">RA!DEN's awesome list</a>. Thanks to the plugin authors.</p>
	</div>;
}
