"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { CatalogOperation } from "@/components/plugin-manager";
import { usePlugins } from "@/components/plugins";
import { CatalogReadmeMarkdown } from "@/components/passive-markdown";
import { Button } from "@/components/ui/button";
import { COMMUNITY_SECURITY_URL, communityListingReport, communityReadmeBase, communityReadmeImagePath, communitySource, type CommunityOffer, type CommunityReadme, type StoreCatalogPlugin, type StoreCatalogResult } from "@/src/core";

export const pluginLinkClass = "underline underline-offset-2 hover:text-foreground";
const date = (timestamp: string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(timestamp));
export function CatalogOperationStatus({ operation }: { operation?: CatalogOperation }) {
	return operation && operation.phase !== "success" && <p role={operation.phase === "error" ? "alert" : "status"} className={operation.phase === "error" ? "font-prose text-sm text-destructive" : "font-prose text-sm text-muted-foreground"}>{operation.message}</p>;
}

export function BuiltInBadge() {
	return <span className="lh-pill inline-flex items-center border border-border text-xs [--pill:1.25rem]">Built-in</span>;
}

/** One Available entry: a website catalog offer, or a plugin from a configured plugin repository. */
export type BrowseEntry =
	| { kind: "catalog"; key: string; id: string; name: string; author: string; description: string; offer: CommunityOffer }
	| { kind: "repository"; key: string; id: string; name: string; author: string; description: string; plugin: StoreCatalogPlugin };
export const repositoryLabel = (plugin: StoreCatalogPlugin) => plugin.sourceLabel ?? plugin.sourceUrl;

function browseEntries(offers: CommunityOffer[], store: StoreCatalogResult | null): BrowseEntry[] {
	return [
		...offers.map((offer): BrowseEntry => ({ kind: "catalog", key: `catalog:${offer.listing.id}`, id: offer.listing.id, name: offer.listing.name, author: offer.listing.author, description: offer.listing.description, offer })),
		...(store?.plugins ?? []).map((plugin): BrowseEntry => ({ kind: "repository", key: `repository:${plugin.sourceId}:${plugin.id}`, id: plugin.id, name: plugin.name, author: plugin.author ?? repositoryLabel(plugin), description: plugin.description ?? "", plugin })),
	];
}

const repositoryAction = (plugin: StoreCatalogPlugin): "Install" | "Update" | null =>
	!plugin.installable || !plugin.compatible || plugin.isCoreConflict ? null : !plugin.installedVersion ? "Install" : plugin.updateAvailable ? "Update" : null;

/** The install/update action a catalog entry currently offers, or null. */
const catalogEntryAction = (entry: BrowseEntry) => entry.kind === "catalog" ? entry.offer.action ?? null : repositoryAction(entry.plugin);

type SourceStatus = "loading" | "loaded" | "failed";

type CommunityCatalog = {
	/** Undefined until the website catalog or a repository store has loaded. */
	entries: BrowseEntry[] | undefined;
	/** Per-source load state: the website catalog and the configured plugin repositories. */
	sources: { website: SourceStatus; repositories: SourceStatus };
	/** Website catalog request failure (repositories report separately). */
	problem: string | null;
	/** Repositories request failure (not individual repository errors). */
	repositoriesProblem: string | null;
	repositoryErrors: string[];
	/** Clears the errors and reloads. */
	retry: () => void;
	/** True when the loaded data for this entry reflects the latest local plugin state and operation. */
	actionCurrent: (entry: BrowseEntry) => boolean;
	/** Entry offering an Update for this installed plugin id. */
	updateFor: (id: string) => BrowseEntry | undefined;
};

/** Fetches the website catalog and the repository store while `active`; never when inactive. */
function useCommunityCatalog(active: boolean): CommunityCatalog {
	const { snapshot } = usePlugins();
	const operation = snapshot.catalogOperation;
	const [catalog, setCatalog] = useState<{ offers: CommunityOffer[]; completed?: CatalogOperation; revision: string } | null>(null);
	// Configured plugin repositories load beside the catalog; one failing never hides the other.
	const [store, setStore] = useState<{ result: StoreCatalogResult; completed?: CatalogOperation; revision: string } | null>(null);
	const [storeProblem, setStoreProblem] = useState<string | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);
	const completed = operation?.phase === "success" ? operation : undefined;
	// Refresh the server's offer decisions when local package eligibility changes.
	const revision = JSON.stringify(snapshot.plugins.filter(plugin => plugin.info.origin === "community").map(({ info }) => [info.id, info.revision, info.enabled, info.status, info.restartRequired, info.repository]));
	useEffect(() => {
		if (!active) {
			setCatalog(null); setStore(null); setProblem(null); setStoreProblem(null);
			return;
		}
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
	}, [active, attempt, completed, revision]);
	const entries = catalog || store ? browseEntries(catalog?.offers ?? [], store?.result ?? null) : undefined;
	const repositoryErrors = [...(storeProblem ? [storeProblem] : []), ...(store?.result.repositories ?? []).filter(repo => repo.error).map(repo => `${repo.label ?? repo.url}: ${repo.error}`)];
	return {
		entries, problem, repositoryErrors, repositoriesProblem: storeProblem,
		sources: { website: catalog ? "loaded" : problem ? "failed" : "loading", repositories: store ? "loaded" : storeProblem ? "failed" : "loading" },
		retry: () => { setProblem(null); setStoreProblem(null); setCatalog(null); setAttempt(n => n + 1); },
		actionCurrent: entry => entry.kind === "catalog"
			? catalog?.revision === revision && (catalog?.completed === completed || completed?.id !== entry.id)
			: store?.revision === revision && (store?.completed === completed || completed?.id !== entry.id),
		updateFor: id => entries?.find(entry => entry.id === id && catalogEntryAction(entry) === "Update"),
	};
}

const CatalogContext = createContext<(CommunityCatalog & { request: () => void }) | null>(null);

/**
 * One catalog instance for the whole Plugins page. It fetches only while `allowed`
 * (community plugins on) and only after a consumer has asked for it.
 */
export function CommunityCatalogProvider({ allowed, children }: { allowed: boolean; children: ReactNode }) {
	const [requested, setRequested] = useState(false);
	const catalog = useCommunityCatalog(allowed && requested);
	const request = useCallback(() => setRequested(true), []);
	return <CatalogContext.Provider value={{ ...catalog, request }}>{children}</CatalogContext.Provider>;
}

/** The shared catalog; mounting the caller starts the fetch. Render only while community plugins are allowed. */
export function useRequiredCatalog(): CommunityCatalog {
	const catalog = useContext(CatalogContext);
	if (!catalog) throw new Error("useRequiredCatalog needs a CommunityCatalogProvider.");
	const { request } = catalog;
	useEffect(() => request(), [request]);
	return catalog;
}

export function CatalogEntryDetail({ entry, operation, actionCurrent, onInstall, onInstallFromRepository }: { entry: BrowseEntry; operation?: CatalogOperation; actionCurrent: boolean; onInstall: (offer: CommunityOffer) => void; onInstallFromRepository: (plugin: StoreCatalogPlugin) => void }) {
	return entry.kind === "catalog"
		? <PluginDetails offer={entry.offer} operation={operation} actionCurrent={actionCurrent} onInstall={onInstall} />
		: <RepositoryPluginDetails key={entry.key} entry={entry.plugin} operation={operation} actionCurrent={actionCurrent} onInstall={onInstallFromRepository} />;
}

function PluginDetails({ offer, operation, actionCurrent, onInstall }: { offer: CommunityOffer; operation?: CatalogOperation; actionCurrent: boolean; onInstall: (offer: CommunityOffer) => void }) {
	const { listing, release, action } = offer;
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
				{action && actionCurrent && <Button type="button" aria-label={`${action} ${listing.name}`} disabled={busy} onClick={() => onInstall(offer)}>{busy && operation.id === listing.id ? `${action === "Update" ? "Updating" : "Installing"}…` : action}</Button>}
			</div>
			<CatalogOperationStatus operation={operation} />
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

function RepositoryPluginDetails({ entry, operation, actionCurrent, onInstall }: { entry: StoreCatalogPlugin; operation?: CatalogOperation; actionCurrent: boolean; onInstall: (plugin: StoreCatalogPlugin) => void }) {
	const busy = operation?.phase === "pending";
	const action = repositoryAction(entry);
	const blocked = entry.isCoreConflict ? "This ID is reserved for a built-in plugin." : !entry.compatible ? `Requires LearnHarness ${entry.minAppVersion} or newer.` : !entry.installable ? "This repository entry has no installable source." : null;
	return <>
		<header className="space-y-3 border-b border-border pb-4">
			<div className="space-y-1">
				{entry.author && <p className="break-words text-sm text-muted-foreground">{entry.author}</p>}
				<p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground"><span>v{entry.version}</span><span>From {repositoryLabel(entry)}</span></p>
			</div>
			{entry.description && <p className="break-words font-prose text-base text-muted-foreground">{entry.description}</p>}
			{entry.modes?.length ? <p className="break-words font-prose text-sm text-muted-foreground">Activities modes: {entry.modes.map(mode => mode.name).join(", ")}</p> : null}
			<div className="flex flex-wrap items-center gap-3">
				{action && actionCurrent && <Button type="button" aria-label={`${action} ${entry.name}`} disabled={busy} onClick={() => onInstall(entry)}>{busy && operation.id === entry.id ? `${action === "Update" ? "Updating" : "Installing"}…` : action}</Button>}
			</div>
			{blocked && <p className="font-prose text-sm text-muted-foreground">{blocked}</p>}
			<CatalogOperationStatus operation={operation} />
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
