"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { PanelRightClose, Puzzle, Search, X } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { useInteractionLayers } from "@/components/interaction-layers";
import type { CatalogOperation, FrontendPlugin } from "@/components/plugin-manager";
import { usePlugins } from "@/components/plugins";
import { CatalogReadmeMarkdown } from "@/components/passive-markdown";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { COMMUNITY_CREDIT_URL, COMMUNITY_SECURITY_URL, communityListingReport, communityReadmeBase, communityReadmeImagePath, communitySource, type CommunityOffer, type CommunityReadme, type StoreCatalogPlugin, type StoreCatalogResult } from "@/src/core";
import { PluginEnableControls } from "./plugin-enable-controls";

export const pluginLinkClass = "underline underline-offset-2 hover:text-foreground";
const date = (timestamp: string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(timestamp));
const scrollPadding = { paddingRight: "max(0px, calc(1.25rem - var(--lh-scrollbar-width, 0px)))" };

// Classic scrollbars consume layout width; overlay scrollbars consume none.
// Keep both inside the existing right padding, without narrowing the cards
// or shifting the content when a filter adds/removes the scrollbar.
function useScrollbarPadding<T extends HTMLElement>() {
	const ref = useRef<T | null>(null);
	const attach = useCallback((element: T | null) => {
		ref.current = element;
		if (!element || typeof ResizeObserver === "undefined") return;
		const measure = () => {
			// Neither catalog scroller has a horizontal border.
			const width = Math.max(0, element.offsetWidth - element.clientWidth);
			const value = `${width}px`;
			if (element.style.getPropertyValue("--lh-scrollbar-width") !== value) element.style.setProperty("--lh-scrollbar-width", value);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => { observer.disconnect(); ref.current = null; };
	}, []);
	return [attach, ref] as const;
}
export function CatalogOperationStatus({ operation }: { operation?: CatalogOperation }) {
	return operation && operation.phase !== "success" && <p role={operation.phase === "error" ? "alert" : "status"} className={operation.phase === "error" ? "font-prose text-sm text-destructive" : "font-prose text-sm text-muted-foreground"}>{operation.message}</p>;
}

/** One Browse card: a website catalog offer, or a plugin from a configured plugin repository. */
type BrowseEntry =
	| { kind: "catalog"; key: string; id: string; name: string; author: string; description: string; offer: CommunityOffer }
	| { kind: "repository"; key: string; id: string; name: string; author: string; description: string; plugin: StoreCatalogPlugin };
const repositoryLabel = (plugin: StoreCatalogPlugin) => plugin.sourceLabel ?? plugin.sourceUrl;

function browseEntries(offers: CommunityOffer[], store: StoreCatalogResult | null): BrowseEntry[] {
	return [
		...offers.map((offer): BrowseEntry => ({ kind: "catalog", key: `catalog:${offer.listing.id}`, id: offer.listing.id, name: offer.listing.name, author: offer.listing.author, description: offer.listing.description, offer })),
		...(store?.plugins ?? []).map((plugin): BrowseEntry => ({ kind: "repository", key: `repository:${plugin.sourceId}:${plugin.id}`, id: plugin.id, name: plugin.name, author: plugin.author ?? repositoryLabel(plugin), description: plugin.description ?? "", plugin })),
	];
}

export function CommunityPluginBrowser({ onClose, onInstall, onInstallFromRepository, onUninstall, onOpenSettings, operation }: { onClose: () => void; onInstall: (offer: CommunityOffer) => void; onInstallFromRepository: (plugin: StoreCatalogPlugin) => void; onUninstall: (plugin: FrontendPlugin) => void; onOpenSettings: (id: string) => void; operation?: CatalogOperation }) {
	const { snapshot } = usePlugins();
	const [catalog, setCatalog] = useState<{ offers: CommunityOffer[]; completed?: CatalogOperation; revision: string } | null>(null);
	// Configured plugin repositories load beside the catalog; one failing never hides the other.
	const [store, setStore] = useState<{ result: StoreCatalogResult; completed?: CatalogOperation; revision: string } | null>(null);
	const [storeProblem, setStoreProblem] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [attempt, retry] = useState(0);
	const title = useId();
	const detailId = useId();
	const searchRef = useRef<HTMLInputElement>(null);
	const selectedCardRef = useRef<HTMLButtonElement>(null);
	const [listRef] = useScrollbarPadding<HTMLDivElement>();
	const [detailScrollRef, detailRef] = useScrollbarPadding<HTMLElement>();
	const interactions = useInteractionLayers();
	const completed = operation?.phase === "success" ? operation : undefined;
	// Enable/disable is now reachable in Browse itself. Refresh the server's
	// offer decisions when local package eligibility changes.
	const revision = JSON.stringify(snapshot.plugins.filter(plugin => plugin.info.origin === "community").map(({ info, busy }) => [info.id, info.revision, info.enabled, info.status, info.restartRequired, info.repository, busy]));
	useEffect(() => {
		const load = new AbortController();
		void fetch("/api/plugin-catalog", { signal: load.signal }).then(async response => {
			const body = await response.json();
			if (!response.ok) throw new Error(body.error || "Community catalog request failed.");
			if (!load.signal.aborted) { setProblem(null); setCatalog({ offers: body.offers, completed, revision }); }
		}).catch(error => { if (!load.signal.aborted) setProblem(error.message); });
		void fetch("/api/plugins/store", { signal: load.signal }).then(async response => {
			const body = await response.json();
			if (!response.ok) throw new Error(body.error || "Plugin repositories request failed.");
			if (!load.signal.aborted) { setStoreProblem(null); setStore({ result: body, completed, revision }); }
		}).catch(error => { if (!load.signal.aborted) setStoreProblem(error.message); });
		return () => load.abort();
	}, [attempt, completed, revision]);
	function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
		// The host suppresses native Tab. Cycle only inside this dialog, without
		// changing the app's shortcut policy or trapping other modal layers.
		if (event.key !== "Tab" || event.metaKey || event.ctrlKey || event.altKey || !interactions.isElementEligible(event.currentTarget)) return;
		const stops = [...event.currentTarget.querySelectorAll<HTMLElement>("button, input, a[href]")]
			.filter(element => (!element.hasAttribute("tabindex") || element.tabIndex >= 0) && !element.matches(":disabled") && interactions.isElementEligible(element));
		if (!stops.length) return;
		const index = stops.indexOf(document.activeElement as HTMLElement);
		const next = index < 0 ? (event.shiftKey ? stops.length - 1 : 0) : (index + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
		event.preventDefault(); event.stopPropagation();
		stops[next]?.focus();
	}
	const match = query.trim().toLocaleLowerCase();
	const entries = catalog || store ? browseEntries(catalog?.offers ?? [], store?.result ?? null) : undefined;
	const visible = entries?.filter(entry => [entry.name, entry.author, entry.description, entry.id].some(value => value.toLocaleLowerCase().includes(match)))
		.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id) || a.key.localeCompare(b.key));
	const selected = entries?.find(entry => entry.key === selectedId);
	const installed = selected && snapshot.plugins.find(plugin => plugin.info.origin === "community" && plugin.info.id === selected.id);
	const repositoryErrors = [...(storeProblem ? [storeProblem] : []), ...(store?.result.repositories ?? []).filter(repo => repo.error).map(repo => `${repo.label ?? repo.url}: ${repo.error}`)];
	function back() {
		(selectedCardRef.current ?? searchRef.current)?.focus();
		setSelectedId(null);
	}
	return <HostDialog open aria-labelledby={title} onClose={() => { onClose(); return "closed"; }}
		backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
		frame={<div data-testid="community-plugin-browser" onKeyDown={moveFocus} className="settings-dialog-pop relative mx-4 flex h-[768px] max-h-[85vh] supports-[height:1dvh]:max-h-[85dvh] w-[1280px] max-w-[95vw] flex-col overflow-hidden rounded-md border border-border bg-card shadow-xl md:flex-row" />}>
		<h2 id={title} className="sr-only">Browse community plugins</h2>
		<div className={cn("flex min-h-0 min-w-0 flex-col", selected ? "max-h-[40%] md:max-h-none md:w-1/4 md:shrink-0 md:border-r border-border" : "flex-1")}>
			<div className="flex h-14 shrink-0 items-center gap-5 border-b border-border px-5" data-testid="community-plugin-list-header">
				<div className="relative min-w-0 flex-1">
					<Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
					<input ref={searchRef} type="search" aria-label="Search plugins" placeholder="Search plugins…" spellCheck={false} value={query} onChange={event => setQuery(event.target.value)}
						className="h-8 w-full rounded-lg border border-border bg-background pr-2 pl-8 text-xs outline-none placeholder:text-muted-foreground focus:border-ring" />
				</div>
				{selected ? <Button type="button" variant="ghost" size="icon-xs" aria-label="Back to catalog" title="Back to catalog" className="size-7 shrink-0 rounded-sm text-muted-foreground hover:text-foreground" onClick={back}><PanelRightClose aria-hidden="true" className="size-4" /></Button> : <CloseBrowse onClose={onClose} />}
			</div>
			<div ref={listRef} style={scrollPadding} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4" data-testid="community-plugin-list">
				{problem && <div role="alert" className="space-y-2 text-sm text-destructive"><p>{problem}</p><Button type="button" variant="outline" size="sm" onClick={() => { setProblem(null); setCatalog(null); retry(n => n + 1); }}>Refresh Browse</Button></div>}
				{!selected && <CatalogOperationStatus operation={operation} />}
				{!entries && !problem && <p role="status" className="text-sm text-muted-foreground">Loading community plugins…</p>}
				{visible?.length === 0 && <p role="status" className="text-sm text-muted-foreground">No plugins match.</p>}
				{!selected && repositoryErrors.map(error => <p key={error} role="alert" className="break-words font-prose text-sm text-muted-foreground" data-testid="plugin-repository-error">{error}</p>)}
				<div className={cn("grid shrink-0 gap-3", !selected && "sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4")}>
					{visible?.map(entry => {
						const active = selected?.key === entry.key;
						return <button key={entry.key} type="button" ref={active ? selectedCardRef : undefined} aria-label={`Open ${entry.name}`} aria-current={active ? "true" : undefined} aria-controls={active ? detailId : undefined}
							className={cn("flex min-w-0 cursor-pointer flex-col gap-2 rounded-md border p-3 text-left text-sm transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring", active ? "border-ring bg-accent/50" : "border-border")}
							onClick={() => { setSelectedId(entry.key); if (detailRef.current) detailRef.current.scrollTop = 0; }}>
							<span className="flex gap-2"><Puzzle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" /><span className="min-w-0"><span className="block break-words font-semibold">{entry.name}</span><span className="block break-words text-xs text-muted-foreground">{entry.author}</span></span></span>
							<span className="line-clamp-3 break-words font-prose text-muted-foreground">{entry.description}</span>
							{entry.kind === "repository" && <span className="break-words text-xs text-muted-foreground" data-testid="plugin-repository-source">From {repositoryLabel(entry.plugin)}</span>}
						</button>;
					})}
				</div>
				<p className="mt-auto shrink-0 text-xs text-muted-foreground" data-testid="community-plugin-credit">Seeded from <a className={pluginLinkClass} href={COMMUNITY_CREDIT_URL} target="_blank" rel="noreferrer">RA!DEN's awesome list</a>. Thanks to the plugin authors.</p>
			</div>
		</div>
		{selected && <section id={detailId} aria-label={`Details for ${selected.name}`} data-testid="community-plugin-details" className="flex min-h-0 min-w-0 flex-1 flex-col border-t border-border md:border-t-0">
			<div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-5" data-testid="community-plugin-detail-header">
				<h3 className="min-w-0 truncate font-title text-2xl tracking-tight" title={selected.name}>{selected.name}</h3>
				<CloseBrowse onClose={onClose} />
			</div>
			<div ref={detailScrollRef} style={scrollPadding} className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto p-5" data-testid="community-plugin-detail-scroll">
				{selected.kind === "catalog"
					? <PluginDetails offer={selected.offer} plugin={installed} operation={operation} actionCurrent={catalog?.revision === revision && (catalog?.completed === completed || completed?.id !== selected.id)} onInstall={onInstall} onUninstall={onUninstall} onOpenSettings={onOpenSettings} />
					: <RepositoryPluginDetails key={selected.key} entry={selected.plugin} plugin={installed} operation={operation} actionCurrent={store?.revision === revision && (store?.completed === completed || completed?.id !== selected.id)} onInstall={onInstallFromRepository} onUninstall={onUninstall} onOpenSettings={onOpenSettings} />}
			</div>
		</section>}
	</HostDialog>;
}

function CloseBrowse({ onClose }: { onClose: () => void }) {
	return <Button type="button" size="icon-xs" variant="ghost" aria-label="Close Browse" title="Close" className="size-7 shrink-0 rounded-sm text-muted-foreground hover:text-foreground" onClick={onClose}><X aria-hidden="true" className="size-3.5" /></Button>;
}

function PluginDetails({ offer, plugin, operation, actionCurrent, onInstall, onUninstall, onOpenSettings }: { offer: CommunityOffer; plugin?: FrontendPlugin; operation?: CatalogOperation; actionCurrent: boolean; onInstall: (offer: CommunityOffer) => void; onUninstall: (plugin: FrontendPlugin) => void; onOpenSettings: (id: string) => void }) {
	const { listing, release, action, uninstallable } = offer;
	const { snapshot } = usePlugins();
	const source = communitySource(listing.repository);
	const busy = operation?.phase === "pending";
	return <>
		<header className="space-y-3 border-b border-border pb-4">
			<div className="space-y-1">
				<p className="break-words text-sm text-muted-foreground">{listing.author}</p>
				<p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">{release ? <><span>v{release.version}</span><time dateTime={release.publishedAt}>{date(release.publishedAt)}</time></> : "No compatible packaged release"}</p>
			</div>
			<p className="break-words font-prose text-base text-muted-foreground">{listing.description}</p>
			<div className="flex flex-wrap items-center gap-3">
				{action && actionCurrent && <Button type="button" aria-label={`${action} ${listing.name}`} disabled={busy || plugin?.busy} onClick={() => onInstall(offer)}>{busy && operation.id === listing.id ? `${action === "Update" ? "Updating" : "Installing"}…` : action}</Button>}
				{plugin?.info.repository === listing.repository && <Button type="button" variant="outline" aria-label={`Uninstall ${listing.name}`}
					title={plugin.info.enabled ? "Disable the plugin before uninstalling" : !uninstallable ? "This build cannot be uninstalled from the catalog" : "Uninstall the build and keep its saved data"}
					disabled={!actionCurrent || !uninstallable || !snapshot.catalogUninstallableIds?.includes(listing.id) || busy || plugin.busy || plugin.info.enabled || plugin.info.status !== "disabled"}
					onClick={() => onUninstall(plugin)}>Uninstall</Button>}
				{plugin && <div className="flex flex-wrap items-center gap-2">
					<span className="font-prose text-sm text-muted-foreground">Installed{plugin.info.manifest ? ` v${plugin.info.manifest.version}` : ""}{plugin.info.repository !== listing.repository ? " (not from this catalog source)" : ""}</span>
					<span className="font-prose text-sm text-muted-foreground">{plugin.busy ? "Saving…" : plugin.info.enabled ? "Enabled" : "Disabled"}</span>
					<PluginEnableControls plugin={plugin} onSettings={() => onOpenSettings(plugin.info.id)} />
				</div>}
			</div>
			<CatalogOperationStatus operation={operation} />
			{plugin?.error && <p role="alert" className="break-words font-prose text-sm text-destructive">{plugin.error}</p>}
			<div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
				<a className={pluginLinkClass} href={source} target="_blank" rel="noreferrer">Source</a>
				<a className={pluginLinkClass} href={`${source}/issues`} target="_blank" rel="noreferrer">Plugin bugs</a>
				<a className={pluginLinkClass} href={communityListingReport(listing)} target="_blank" rel="noreferrer">Listing problem</a>
				<a className={pluginLinkClass} href={COMMUNITY_SECURITY_URL} target="_blank" rel="noreferrer">Report security issue</a>
			</div>
		</header>
		{release && <PluginReadme key={`${listing.id}/${listing.repository}/${release.sha256}/${release.readme?.commit ?? "snapshot"}/${release.readme?.path ?? ""}`} id={listing.id} sha256={release.sha256} />}
	</>;
}

function repositoryReadmeBase(entry: StoreCatalogPlugin): string {
	const github = /^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(entry.sourceUrl);
	return github && entry.readmePath ? `${entry.sourceUrl}/blob/${encodeURIComponent(entry.resolvedBranch ?? "main")}/${entry.readmePath}` : entry.sourceUrl;
}

function RepositoryPluginDetails({ entry, plugin, operation, actionCurrent, onInstall, onUninstall, onOpenSettings }: { entry: StoreCatalogPlugin; plugin?: FrontendPlugin; operation?: CatalogOperation; actionCurrent: boolean; onInstall: (plugin: StoreCatalogPlugin) => void; onUninstall: (plugin: FrontendPlugin) => void; onOpenSettings: (id: string) => void }) {
	const busy = operation?.phase === "pending";
	const { snapshot } = usePlugins();
	const action = !entry.installable || !entry.compatible || entry.isCoreConflict ? null : !entry.installedVersion ? "Install" : entry.updateAvailable ? "Update" : null;
	const fromThisSource = entry.installedSourceUrl === entry.sourceUrl;
	const blocked = entry.isCoreConflict ? "This ID is reserved for a Core plugin." : !entry.compatible ? `Requires LearnHarness ${entry.minAppVersion} or newer.` : !entry.installable ? "This repository entry has no installable source." : null;
	return <>
		<header className="space-y-3 border-b border-border pb-4">
			<div className="space-y-1">
				{entry.author && <p className="break-words text-sm text-muted-foreground">{entry.author}</p>}
				<p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground"><span>v{entry.version}</span><span>From {repositoryLabel(entry)}</span></p>
			</div>
			{entry.description && <p className="break-words font-prose text-base text-muted-foreground">{entry.description}</p>}
			{entry.modes?.length ? <p className="break-words font-prose text-sm text-muted-foreground">Activities modes: {entry.modes.map(mode => mode.name).join(", ")}</p> : null}
			<div className="flex flex-wrap items-center gap-3">
				{action && actionCurrent && <Button type="button" aria-label={`${action} ${entry.name}`} disabled={busy || plugin?.busy} onClick={() => onInstall(entry)}>{busy && operation.id === entry.id ? `${action === "Update" ? "Updating" : "Installing"}…` : action}</Button>}
				{plugin?.info.storeSource === entry.sourceUrl && <Button type="button" variant="outline" aria-label={`Uninstall ${entry.name}`}
					title={plugin.info.enabled ? "Disable the plugin before uninstalling" : !snapshot.catalogUninstallableIds?.includes(entry.id) ? "This build cannot be uninstalled from the catalog" : "Uninstall the build and keep its saved data"}
					disabled={!actionCurrent || !snapshot.catalogUninstallableIds?.includes(entry.id) || busy || plugin.busy || plugin.info.enabled || plugin.info.status !== "disabled"}
					onClick={() => onUninstall(plugin)}>Uninstall</Button>}
				{plugin && <div className="flex flex-wrap items-center gap-2">
					<span className="font-prose text-sm text-muted-foreground">Installed{plugin.info.manifest ? ` v${plugin.info.manifest.version}` : ""}{fromThisSource ? "" : " (not from this source)"}</span>
					<span className="font-prose text-sm text-muted-foreground">{plugin.busy ? "Saving…" : plugin.info.enabled ? "Enabled" : "Disabled"}</span>
					<PluginEnableControls plugin={plugin} onSettings={() => onOpenSettings(plugin.info.id)} />
				</div>}
			</div>
			{blocked && <p className="font-prose text-sm text-muted-foreground">{blocked}</p>}
			<CatalogOperationStatus operation={operation} />
			{plugin?.error && <p role="alert" className="break-words font-prose text-sm text-destructive">{plugin.error}</p>}
			<div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
				<a className={pluginLinkClass} href={entry.sourceUrl} target="_blank" rel="noreferrer">Source</a>
			</div>
		</header>
		<RepositoryPluginReadme entry={entry} />
	</>;
}

function RepositoryPluginReadme({ entry }: { entry: StoreCatalogPlugin }) {
	const [readme, setReadme] = useState<string | null | undefined>(undefined);
	const [problem, setProblem] = useState<string | null>(null);
	const [attempt, retry] = useState(0);
	useEffect(() => {
		const load = new AbortController();
		void fetch(`/api/plugins/store?${new URLSearchParams({ readme: "1", sourceUrl: entry.sourceUrl, pluginId: entry.id })}`, { signal: load.signal }).then(async response => {
			const body = await response.json();
			if (!response.ok) throw new Error(body.error || "Could not load the plugin README.");
			if (!load.signal.aborted) setReadme(typeof body.readme === "string" && body.readme.trim() ? body.readme : null);
		}).catch(error => { if (!load.signal.aborted) setProblem(error.message); });
		return () => load.abort();
	}, [entry.sourceUrl, entry.id, attempt]);
	if (problem) return <div className="space-y-2"><p role="alert" className="text-sm text-muted-foreground">{problem}</p><Button variant="outline" size="sm" onClick={() => { setProblem(null); retry(n => n + 1); }}>Retry README</Button></div>;
	if (readme === undefined) return <p role="status" className="text-sm text-muted-foreground">Loading README…</p>;
	if (readme === null) return <p className="text-sm text-muted-foreground">No README available. See the plugin source.</p>;
	// Repository READMEs are not pinned, so their images are never fetched.
	return <div data-testid="community-plugin-readme" className="min-w-0 break-words space-y-4">
		<CatalogReadmeMarkdown markdown={readme} baseHref={repositoryReadmeBase(entry)} imageHref={() => undefined} />
	</div>;
}

function PluginReadme({ id, sha256 }: { id: string; sha256: string }) {
	const [snapshot, setSnapshot] = useState<CommunityReadme | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [attempt, retry] = useState(0);
	useEffect(() => {
		const load = new AbortController();
		void fetch(`/api/plugin-catalog/${encodeURIComponent(id)}?sha256=${sha256}`, { signal: load.signal }).then(async response => {
			const body = await response.json();
			if (!response.ok) throw new Error(body.error || "Could not load the plugin README.");
			if (!load.signal.aborted) setSnapshot(body);
		}).catch(error => { if (!load.signal.aborted) setProblem(error.message); });
		return () => load.abort();
	}, [id, sha256, attempt]);
	if (problem) return <div className="space-y-2"><p role="alert" className="text-sm text-muted-foreground">{problem}</p><Button variant="outline" size="sm" onClick={() => { setProblem(null); retry(n => n + 1); }}>Retry README</Button></div>;
	if (!snapshot) return <p role="status" className="text-sm text-muted-foreground">Loading README…</p>;
	if (snapshot.markdown === null) return <p className="text-sm text-muted-foreground">No README snapshot available. See the plugin source.</p>;
	const source = { commit: snapshot.commit, path: snapshot.path };
	const baseHref = communityReadmeBase(snapshot.repository, source);
	const pinnedGithub = snapshot.images !== undefined;
	return <div data-testid="community-plugin-readme" className="min-w-0 break-words space-y-4">
		<CatalogReadmeMarkdown markdown={snapshot.markdown} baseHref={baseHref} imageHref={value => {
			const path = communityReadmeImagePath(snapshot.repository, source, value);
			if (path && snapshot.images?.includes(path)) return `/api/plugin-catalog/${encodeURIComponent(id)}/image?${new URLSearchParams({ sha256, repository: snapshot.repository, commit: source.commit, readmePath: source.path, path })}`;
		}} />
		<p className="text-xs text-muted-foreground"><a className={pluginLinkClass} href={baseHref} target="_blank" rel="noreferrer">README source</a>{!pinnedGithub && <> · <a className={pluginLinkClass} href="https://learnharness.ai/community-plugins/README-LICENSES.txt" target="_blank" rel="noreferrer">README licenses</a></>}</p>
	</div>;
}
