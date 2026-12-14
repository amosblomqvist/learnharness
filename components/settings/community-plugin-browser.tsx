"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useScrollbarPadding } from "@/components/scrollbar-padding";
import { Download, PanelRightClose, Search, X } from "lucide-react";
import { PluginIcon } from "@/components/plugin-icon";
import { HostDialog } from "@/components/host-dialog";
import type { CatalogOperation, FrontendPlugin } from "@/components/plugin-manager";
import { usePlugins } from "@/components/plugins";
import { CatalogReadmeMarkdown } from "@/components/passive-markdown";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { COMMUNITY_CREDIT_URL, COMMUNITY_SECURITY_URL, communityListingReport, communityReadmeBase, communityReadmeImagePath, communitySource, pluralForm, type AppLocale, type CommunityOffer, type CommunityReadme } from "@/src/core";
import { useAppLocale, useT, type Translate } from "@/components/i18n";
import { ThinSelect } from "./controls";
import { PluginEnableControls } from "./plugin-enable-controls";

type CatalogSort = "name" | "downloads";
const DEFAULT_CATALOG_SORT: CatalogSort = "downloads";
function CatalogDownloads({ count, descriptionId }: { count: number | undefined; descriptionId?: string }) {
	const t = useT();
	const locale = useAppLocale();
	if (count === undefined) return null;
	const formattedCount = count.toLocaleString();
	const label = downloadLabel(count, t, locale);
	return <span className="inline-flex w-fit items-center text-xs text-muted-foreground">
		<span aria-hidden="true" className="inline-flex items-center gap-1" title={label}>
			<Download aria-hidden="true" focusable="false" className="size-[1em] shrink-0" />
			<span>{formattedCount}</span>
		</span>
		<span id={descriptionId} aria-hidden={descriptionId ? true : undefined} className="sr-only">{label}</span>
	</span>;
}
/** The download count plural picks its category through pluralForm; the
 *  pre-formatted count keeps the locale-neutral thousands separator. */
const downloadLabel = (count: number, t: Translate, locale: AppLocale) =>
	t(`settings.pluginBrowser.downloads.${pluralForm(locale, count)}`, { count: count.toLocaleString() });

function compareOffers({ listing: a }: CommunityOffer, { listing: b }: CommunityOffer, sort: CatalogSort) {
	if (sort === "downloads" && a.downloadCount !== b.downloadCount) {
		if (a.downloadCount === undefined) return 1;
		if (b.downloadCount === undefined) return -1;
		return b.downloadCount - a.downloadCount;
	}
	return a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export const pluginLinkClass = "underline underline-offset-2 hover:text-foreground";
const date = (timestamp: string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(timestamp));
const scrollPadding = { paddingRight: "max(0px, calc(1.25rem - var(--lh-scrollbar-width, 0px)))" };

export function CatalogOperationStatus({ operation }: { operation?: CatalogOperation }) {
	return operation && operation.phase !== "success" && <p role={operation.phase === "error" ? "alert" : "status"} className={operation.phase === "error" ? "font-prose text-sm text-destructive" : "font-prose text-sm text-muted-foreground"}>{operation.message}</p>;
}

export function CommunityPluginBrowser({ onClose, onInstall, onUninstall, onOpenSettings, operation }: { onClose: () => void; onInstall: (offer: CommunityOffer) => void; onUninstall: (plugin: FrontendPlugin) => void; onOpenSettings: (id: string) => void; operation?: CatalogOperation }) {
	const t = useT();
	const locale = useAppLocale();
	const { snapshot } = usePlugins();
	const [catalog, setCatalog] = useState<{ offers: CommunityOffer[]; completed?: CatalogOperation; revision: string } | null>(null);
	const [query, setQuery] = useState("");
	const [sort, setSort] = useState<CatalogSort>(DEFAULT_CATALOG_SORT);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [attempt, retry] = useState(0);
	const title = useId();
	const detailId = useId();
	const searchRef = useRef<HTMLInputElement>(null);
	const selectedCardRef = useRef<HTMLButtonElement>(null);
	const [listRef] = useScrollbarPadding<HTMLDivElement>();
	const [detailScrollRef, detailRef] = useScrollbarPadding<HTMLElement>();
	const completed = operation?.phase === "success" ? operation : undefined;
	// Enable/disable is now reachable in Browse itself. Refresh the server's
	// offer decisions when local package eligibility changes.
	const revision = JSON.stringify(snapshot.plugins.filter(plugin => plugin.info.origin === "community").map(({ info, busy }) => [info.id, info.revision, info.enabled, info.status, info.restartRequired, info.repository, busy]));
	useEffect(() => {
		const load = new AbortController();
		void fetch("/api/plugin-catalog", { signal: load.signal }).then(async response => {
			const body = await response.json();
			if (!response.ok) throw new Error(body.error || t("settings.pluginBrowser.catalogRequestFailed"));
			if (!load.signal.aborted) { setProblem(null); setCatalog({ offers: body.offers, completed, revision }); }
		}).catch(error => { if (!load.signal.aborted) setProblem(error.message); });
		return () => load.abort();
	}, [attempt, completed, revision]);
	const match = query.trim().toLocaleLowerCase();
	const visible = catalog?.offers.filter(({ listing }) => [listing.name, listing.author, listing.description, listing.id].some(value => value.toLocaleLowerCase().includes(match)))
		.sort((a, b) => compareOffers(a, b, sort));
	const selected = catalog?.offers.find(offer => offer.listing.id === selectedId);
	const installed = selected && snapshot.plugins.find(plugin => plugin.info.origin === "community" && plugin.info.id === selected.listing.id);
	function back() {
		(selectedCardRef.current ?? searchRef.current)?.focus();
		setSelectedId(null);
	}
	return <HostDialog open aria-labelledby={title} onClose={() => { onClose(); return "closed"; }}
		backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
		frame={<div data-testid="community-plugin-browser" className="settings-dialog-pop relative mx-4 flex h-[768px] max-h-[85vh] w-[1280px] max-w-[95vw] flex-col overflow-hidden rounded-md border border-border bg-card shadow-xl md:flex-row" />}>
		<h2 id={title} className="sr-only">{t("settings.pluginBrowser.browseCommunityPlugins")}</h2>
		<div className={cn("@container/catalog-list flex min-h-0 min-w-0 flex-col", selected ? "max-h-[40%] md:max-h-none md:w-1/4 md:min-w-52 md:shrink-0 md:border-r border-border" : "flex-1")}>
			<div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-b border-border px-5 py-3 @xs/catalog-list:h-14 @xs/catalog-list:grid-cols-[minmax(0,1fr)_auto_auto] @xs/catalog-list:py-0" data-testid="community-plugin-list-header">
				<div className="relative min-w-0">
					<Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
					<input ref={searchRef} type="search" aria-label={t("settings.pluginBrowser.searchPlugins")} placeholder={t("settings.pluginBrowser.searchPlaceholder")} spellCheck={false} value={query} onChange={event => setQuery(event.target.value)}
						className="h-8 w-full rounded-lg border border-border bg-background pr-2 pl-8 text-xs outline-none placeholder:text-muted-foreground focus:border-ring" />
				</div>
				<ThinSelect ariaLabel={t("settings.pluginBrowser.sortPlugins")} value={sort} options={[{ value: "name", label: t("settings.pluginBrowser.sortAZ") }, { value: "downloads", label: t("settings.pluginBrowser.sortMostDownloaded") }]} onChange={setSort}
					className="order-last col-span-2 @xs/catalog-list:order-none @xs/catalog-list:col-span-1" />
				{selected ? <Button type="button" variant="ghost" size="icon-xs" aria-label={t("settings.pluginBrowser.backToCatalog")} title={t("settings.pluginBrowser.backToCatalog")} className="size-7 shrink-0 rounded-sm text-muted-foreground hover:text-foreground" onClick={back}><PanelRightClose aria-hidden="true" className="size-4" /></Button> : <CloseBrowse onClose={onClose} />}
			</div>
			<div ref={listRef} style={scrollPadding} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4" data-testid="community-plugin-list">
				{problem && <div role="alert" className="space-y-2 text-sm text-destructive"><p>{problem}</p><Button type="button" variant="outline" size="sm" onClick={() => { setProblem(null); setCatalog(null); retry(n => n + 1); }}>{t("settings.pluginBrowser.refreshBrowse")}</Button></div>}
				{!selected && <CatalogOperationStatus operation={operation} />}
				{!catalog && !problem && <p role="status" className="text-sm text-muted-foreground">{t("settings.pluginBrowser.loadingCommunity")}</p>}
				{visible?.length === 0 && <p role="status" className="text-sm text-muted-foreground">{t("settings.pluginBrowser.noMatches")}</p>}
				<div className={cn("grid shrink-0 gap-3", !selected && "sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4")}>
					{visible?.map(({ listing, release }) => {
						const active = selected?.listing.id === listing.id;
						const countId = listing.downloadCount === undefined ? undefined : `${title}-downloads-${listing.id}`;
						return <button key={listing.id} type="button" ref={active ? selectedCardRef : undefined} aria-label={t("settings.pluginBrowser.openAria", { name: listing.name })} aria-describedby={countId} aria-current={active ? "true" : undefined} aria-controls={active ? detailId : undefined}
							className={cn("flex min-w-0 cursor-pointer flex-col gap-2 rounded-md border p-3 text-left text-sm transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring", active ? "border-ring bg-accent/50" : "border-border")}
							onClick={() => { setSelectedId(listing.id); if (detailRef.current) detailRef.current.scrollTop = 0; }}>
							<span className="min-w-0">
								<span className="flex items-start gap-2">
									{/* Center the icon on the first leading-5 line, even when the name wraps. */}
									<PluginIcon name={release?.icon} className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
									<span className="min-w-0 break-words leading-5 font-semibold">{listing.name}</span>
								</span>
								<span className="block break-words text-xs leading-4 text-muted-foreground">{listing.author}</span>
							</span>
							<CatalogDownloads count={listing.downloadCount} descriptionId={countId} />
							<span className="line-clamp-3 break-words font-prose text-muted-foreground">{listing.description}</span>
						</button>;
					})}
				</div>
				<p className="mt-auto shrink-0 text-xs text-muted-foreground" data-testid="community-plugin-credit">{t("settings.pluginBrowser.seededFrom")}<a className={pluginLinkClass} href={COMMUNITY_CREDIT_URL} target="_blank" rel="noreferrer">{t("settings.pluginBrowser.creditList")}</a>{t("settings.pluginBrowser.thanksAuthors")}</p>
			</div>
		</div>
		{selected && <section id={detailId} aria-label={t("settings.pluginBrowser.detailsForAria", { name: selected.listing.name })} data-testid="community-plugin-details" className="flex min-h-0 min-w-0 flex-1 flex-col border-t border-border md:border-t-0">
			<div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-5" data-testid="community-plugin-detail-header">
				<h3 className="min-w-0 truncate font-title text-2xl tracking-tight" title={selected.listing.name}>{selected.listing.name}</h3>
				<CloseBrowse onClose={onClose} />
			</div>
			<div ref={detailScrollRef} style={scrollPadding} className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto p-5" data-testid="community-plugin-detail-scroll">
				<PluginDetails offer={selected} plugin={installed} operation={operation} actionCurrent={catalog?.revision === revision && (catalog?.completed === completed || completed?.id !== selected.listing.id)} onInstall={onInstall} onUninstall={onUninstall} onOpenSettings={onOpenSettings} />
			</div>
		</section>}
	</HostDialog>;
}

function CloseBrowse({ onClose }: { onClose: () => void }) {
	const t = useT();
	return <Button type="button" size="icon-xs" variant="ghost" aria-label={t("settings.pluginBrowser.closeBrowse")} title={t("settings.pluginBrowser.close")} className="size-7 shrink-0 rounded-sm text-muted-foreground hover:text-foreground" onClick={onClose}><X aria-hidden="true" className="size-3.5" /></Button>;
}

function PluginDetails({ offer, plugin, operation, actionCurrent, onInstall, onUninstall, onOpenSettings }: { offer: CommunityOffer; plugin?: FrontendPlugin; operation?: CatalogOperation; actionCurrent: boolean; onInstall: (offer: CommunityOffer) => void; onUninstall: (plugin: FrontendPlugin) => void; onOpenSettings: (id: string) => void }) {
	const t = useT();
	const locale = useAppLocale();
	const { listing, release, action, uninstallable } = offer;
	const { snapshot } = usePlugins();
	const source = communitySource(listing.repository);
	const busy = operation?.phase === "pending";
	return <>
		<header className="space-y-3 border-b border-border pb-4">
			<div className="space-y-1">
				<p className="break-words text-sm text-muted-foreground">{listing.author}</p>
				<p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
					{release ? <><span>v{release.version}</span><time dateTime={release.publishedAt}>{date(release.publishedAt)}</time></> : <span>{t("settings.pluginBrowser.noCompatibleRelease")}</span>}
					<CatalogDownloads count={listing.downloadCount} />
				</p>
			</div>
			<p className="break-words font-prose text-base text-muted-foreground">{listing.description}</p>
			<div className="flex flex-wrap items-center gap-3">
				{action && actionCurrent && <Button type="button" aria-label={t("settings.pluginBrowser.actionAria", { action: action === "Update" ? t("settings.pluginBrowser.update") : t("settings.pluginBrowser.install"), name: listing.name })} disabled={busy || plugin?.busy} onClick={() => onInstall(offer)}>{busy && operation.id === listing.id ? action === "Update" ? t("settings.pluginBrowser.updatingBusy") : t("settings.pluginBrowser.installingBusy") : action === "Update" ? t("settings.pluginBrowser.update") : t("settings.pluginBrowser.install")}</Button>}
				{plugin?.info.repository === listing.repository && <Button type="button" variant="outline" aria-label={t("settings.plugins.uninstallAria", { name: listing.name })}
					title={plugin.info.enabled ? t("settings.plugins.disableBeforeUninstall") : !uninstallable ? t("settings.pluginBrowser.cannotUninstallFromCatalog") : t("settings.plugins.uninstallKeepsData")}
					disabled={!actionCurrent || !uninstallable || !snapshot.catalogUninstallableIds?.includes(listing.id) || busy || plugin.busy || plugin.info.enabled || plugin.info.status !== "disabled"}
					onClick={() => onUninstall(plugin)}>{t("settings.plugins.uninstall")}</Button>}
				{plugin && <div className="flex flex-wrap items-center gap-2">
					<span className="font-prose text-sm text-muted-foreground">{t("settings.pluginBrowser.installed")}{plugin.info.manifest ? t("settings.pluginBrowser.versionFragment", { version: plugin.info.manifest.version }) : ""}{plugin.info.repository !== listing.repository ? t("settings.pluginBrowser.notFromCatalogSource") : ""}</span>
					<span className="font-prose text-sm text-muted-foreground">{plugin.busy ? t("settings.plugins.saving") : plugin.info.enabled ? t("settings.plugins.enabled") : t("settings.plugins.disabled")}</span>
					<PluginEnableControls plugin={plugin} onSettings={() => onOpenSettings(plugin.info.id)} />
				</div>}
			</div>
			<CatalogOperationStatus operation={operation} />
			{plugin?.error && <p role="alert" className="break-words font-prose text-sm text-destructive">{plugin.error}</p>}
			<div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
				<a className={pluginLinkClass} href={source} target="_blank" rel="noreferrer">{t("settings.pluginBrowser.source")}</a>
				<a className={pluginLinkClass} href={`${source}/issues`} target="_blank" rel="noreferrer">{t("settings.pluginBrowser.pluginBugs")}</a>
				<a className={pluginLinkClass} href={communityListingReport(listing)} target="_blank" rel="noreferrer">{t("settings.pluginBrowser.listingProblem")}</a>
				<a className={pluginLinkClass} href={COMMUNITY_SECURITY_URL} target="_blank" rel="noreferrer">{t("settings.pluginBrowser.reportSecurity")}</a>
			</div>
		</header>
		{release && <PluginReadme key={`${listing.id}/${listing.repository}/${release.sha256}/${release.readme?.commit ?? "snapshot"}/${release.readme?.path ?? ""}`} id={listing.id} sha256={release.sha256} />}
	</>;
}

function PluginReadme({ id, sha256 }: { id: string; sha256: string }) {
	const t = useT();
	const [snapshot, setSnapshot] = useState<CommunityReadme | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [attempt, retry] = useState(0);
	useEffect(() => {
		const load = new AbortController();
		void fetch(`/api/plugin-catalog/${encodeURIComponent(id)}?sha256=${sha256}`, { signal: load.signal }).then(async response => {
			const body = await response.json();
			if (!response.ok) throw new Error(body.error || t("settings.pluginBrowser.readmeCouldNotLoad"));
			if (!load.signal.aborted) setSnapshot(body);
		}).catch(error => { if (!load.signal.aborted) setProblem(error.message); });
		return () => load.abort();
	}, [id, sha256, attempt]);
	if (problem) return <div className="space-y-2"><p role="alert" className="text-sm text-muted-foreground">{problem}</p><Button variant="outline" size="sm" onClick={() => { setProblem(null); retry(n => n + 1); }}>{t("settings.pluginBrowser.retryReadme")}</Button></div>;
	if (!snapshot) return <p role="status" className="text-sm text-muted-foreground">{t("settings.pluginBrowser.loadingReadme")}</p>;
	if (snapshot.markdown === null) return <p className="text-sm text-muted-foreground">{t("settings.pluginBrowser.noReadmeSnapshot")}</p>;
	const source = { commit: snapshot.commit, path: snapshot.path };
	const baseHref = communityReadmeBase(snapshot.repository, source);
	const pinnedGithub = snapshot.images !== undefined;
	return <div data-testid="community-plugin-readme" className="min-w-0 break-words space-y-4">
		<CatalogReadmeMarkdown markdown={snapshot.markdown} baseHref={baseHref} imageHref={value => {
			const path = communityReadmeImagePath(snapshot.repository, source, value);
			if (path && snapshot.images?.includes(path)) return `/api/plugin-catalog/${encodeURIComponent(id)}/image?${new URLSearchParams({ sha256, repository: snapshot.repository, commit: source.commit, readmePath: source.path, path })}`;
		}} />
		<p className="text-xs text-muted-foreground"><a className={pluginLinkClass} href={baseHref} target="_blank" rel="noreferrer">{t("settings.pluginBrowser.readmeSource")}</a>{!pinnedGithub && <>{t("settings.pluginBrowser.separator")}<a className={pluginLinkClass} href="https://learnharness.ai/community-plugins/README-LICENSES.txt" target="_blank" rel="noreferrer">{t("settings.pluginBrowser.readmeLicenses")}</a></>}</p>
	</div>;
}
