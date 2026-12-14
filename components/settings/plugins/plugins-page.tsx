"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePlugins } from "@/components/plugins";
import { Button } from "@/components/ui/button";
import type { PluginEntryPoint } from "@/src/core";
import { PluginDetail } from "./plugin-detail";
import { CatalogEntryDetail, CommunityCatalogProvider, useRequiredCatalog } from "./catalog";
import { pluginName } from "./plugin-info";
import { PluginList, type PluginFilter } from "./plugin-list";
import { PluginAdvanced } from "./plugin-advanced";

export type PluginsView = { view: "list"; filter?: "available" } | { view: "detail"; id: string } | { view: "catalog"; key: string } | { view: "advanced" };

function Breadcrumb({ current, onRoot }: { current: string; onRoot: () => void }) {
	return <nav aria-label="Breadcrumb" data-testid="plugins-breadcrumb" className="flex items-center gap-1.5 px-6 pt-4 text-xs text-muted-foreground">
		<button type="button" data-testid="plugins-breadcrumb-root" className="underline-offset-2 hover:text-foreground hover:underline" onClick={onRoot}>Plugins</button>
		<span aria-hidden="true">/</span>
		<span aria-current="page" className="min-w-0 break-words text-foreground">{current}</span>
	</nav>;
}

/** A catalog entry's detail; mounted only while community plugins are allowed. */
function CatalogView({ entryKey, onRoot, onInstalled }: { entryKey: string; onRoot: () => void; onInstalled: (id: string) => void }) {
	const { manager, snapshot } = usePlugins();
	const catalog = useRequiredCatalog();
	const entry = catalog.entries?.find(candidate => candidate.key === entryKey);
	const source = entryKey.startsWith("repository:") ? "repositories" : "website";
	const status = catalog.sources[source];
	// A vanished entry returns to the list, but only once its own source has answered.
	const gone = !entry && status === "loaded";
	const installed = entry && snapshot.plugins.find(plugin => plugin.info.origin === "community" && plugin.info.id === entry.id);
	const installedId = installed ? installed.info.id : null;
	useEffect(() => { if (gone) onRoot(); }, [gone, onRoot]);
	// Once installed, the installed detail is the one place for enabling, settings and uninstalling.
	useEffect(() => { if (installedId !== null) onInstalled(installedId); }, [installedId, onInstalled]);
	if (!entry) {
		const problem = source === "website" ? catalog.problem : catalog.repositoriesProblem;
		return status === "failed" && problem
			? <div role="alert" className="space-y-2 px-6 py-5 text-sm text-destructive"><p>{problem}</p><Button type="button" variant="outline" size="sm" onClick={catalog.retry}>Refresh</Button></div>
			: <p role="status" className="px-6 py-5 text-xs text-muted-foreground">Loading community plugins…</p>;
	}
	if (installed) return null;
	return <>
		<Breadcrumb current={entry.name} onRoot={onRoot} />
		<section data-testid="plugin-catalog-detail" aria-label={`Details for ${entry.name}`} className="space-y-4 px-6 py-5">
			<h2 tabIndex={-1} className="break-words font-title text-2xl tracking-tight outline-none">{entry.name}</h2>
			<CatalogEntryDetail entry={entry} operation={snapshot.catalogOperation} actionCurrent={catalog.actionCurrent(entry)}
				onInstall={offer => void manager?.installFromCatalog(offer)} onInstallFromRepository={plugin => void manager?.installFromStore(plugin)} />
		</section>
	</>;
}

/** The Plugins page: a list, an installed plugin's detail, or Advanced. */
export function PluginsPage({ target, onEntryPointChange }: {
	/** Where to land. A new object (even equal in value) re-targets the page. */
	target: PluginsView;
	onEntryPointChange?: (pluginId: string, entryPoint: PluginEntryPoint) => void;
}) {
	const { snapshot } = usePlugins();
	const [view, setView] = useState<PluginsView>(target);
	const [filter, setFilter] = useState<PluginFilter>(() => target.view === "list" && target.filter === "available" ? "available" : "installed");
	const [query, setQuery] = useState("");
	const pageRef = useRef<HTMLDivElement>(null);
	// Where focus goes once the next view has rendered; set by whoever navigates.
	const focusPlan = useRef<{ to: "heading" } | { to: "list"; rowKey?: string } | null>(null);
	const openedFrom = useRef<string | undefined>(undefined);
	const detailSeen = useRef(false);
	useEffect(() => {
		setView(target);
		setFilter(target.view === "list" && target.filter === "available" ? "available" : "installed");
		setQuery("");
	}, [target]);
	const detailId = view.view === "detail" ? view.id : null;
	const plugin = detailId === null ? undefined : snapshot.plugins.find(entry => entry.info.id === detailId);
	// Keep a deep link pending while discovery loads; once it settles a missing
	// (unknown or uninstalled) plugin returns to the list.
	const missing = detailId !== null && !plugin && !snapshot.loading;
	const catalogKey = view.view === "catalog" ? view.key : null;
	const catalogBlocked = catalogKey !== null && snapshot.communityEnabled !== true;
	const advanced = view.view === "advanced";
	useEffect(() => {
		if (plugin) { detailSeen.current = true; return; }
		if (!missing) return;
		// A plugin that was open and vanished was uninstalled; a deep link to an unknown one is not a navigation.
		focusPlan.current = detailSeen.current ? { to: "list" } : null;
		detailSeen.current = false;
		setView({ view: "list" });
	}, [plugin, missing]);
	useEffect(() => { if (catalogBlocked) setView({ view: "list" }); }, [catalogBlocked]);
	useEffect(() => {
		const plan = focusPlan.current;
		focusPlan.current = null;
		const page = pageRef.current;
		if (!plan || !page) return;
		if (plan.to === "heading") {
			const heading = page.querySelector<HTMLElement>("h2");
			if (heading) { heading.tabIndex = -1; heading.focus(); }
			return;
		}
		const row = plan.rowKey === undefined ? undefined : [...page.querySelectorAll<HTMLElement>("[data-row-key]")].find(node => node.dataset.rowKey === plan.rowKey);
		(row ?? page.querySelector<HTMLElement>('input[type="search"]'))?.focus();
	}, [view]);
	const toList = useCallback(() => {
		focusPlan.current = { to: "list", rowKey: openedFrom.current };
		detailSeen.current = false;
		setView({ view: "list" });
	}, []);
	const open = (next: PluginsView, rowKey?: string) => { openedFrom.current = rowKey; focusPlan.current = { to: "heading" }; setView(next); };
	const openDetail = (id: string) => open({ view: "detail", id }, id);
	const openAdvanced = () => open({ view: "advanced" });
	const openCatalog = (key: string) => open({ view: "catalog", key }, key);
	const crumb = plugin ? pluginName(plugin.info) : advanced ? "Advanced" : null;
	return <CommunityCatalogProvider allowed={snapshot.communityEnabled === true && !snapshot.communityChanging}>
		<div ref={pageRef} data-testid="plugins-page">
			{catalogKey !== null ? !catalogBlocked && <CatalogView key={catalogKey} entryKey={catalogKey} onRoot={toList} onInstalled={openDetail} />
				: <>
					{crumb !== null && <Breadcrumb current={crumb} onRoot={toList} />}
					{detailId !== null && !missing ? plugin ? <PluginDetail key={detailId} plugin={plugin} onEntryPointChange={onEntryPointChange} />
							: <p role="status" className="px-6 py-5 text-xs text-muted-foreground">Loading plugins…</p>
						: advanced ? <PluginAdvanced />
							: <PluginList filter={filter} onFilterChange={setFilter} query={query} onQueryChange={setQuery} openDetail={openDetail} openAdvanced={openAdvanced} openCatalog={openCatalog} />}
				</>}
		</div>
	</CommunityCatalogProvider>;
}
