/**
 * The client's view of session kinds and record kinds (session/record kinds
 * stage C, owner principles C1–C4 confirmed 2026-11-19): one pure derivation
 * over the plugin snapshot that home, the new-session draft, the sidebar and
 * the delete dialog all read, so every surface agrees on which kinds exist.
 *
 * Native kinds are fixed: teach and practice. Plugin kinds and records come
 * from ACTIVE plugins' server listings; a record is shown on home only when
 * its plugin also registered a record view (C1: the body is plugin-owned).
 */

import type { ChatKind, PluginRecordKindSummary, PluginSessionKindSummary, PluginSessionShape } from "@/src/core";
import { parsePluginKindId } from "@/src/core";
import type { PluginMount, PluginSnapshot } from "./plugin-manager.ts";

export const GRAPH_RECORD_ID = "graph";
export const GRAPH_RECORD_LABEL = "Knowledge graph";

export interface CatalogSessionKind extends PluginSessionKindSummary {
	pluginId: string;
	pluginName: string;
}
export interface CatalogRecordKind extends PluginRecordKindSummary {
	pluginId: string;
	pluginName: string;
}
/** A record home can show: the graph (native body) or a plugin record view. */
export type HomeRecord =
	| { id: typeof GRAPH_RECORD_ID; label: string }
	| { id: string; label: string; pluginId: string; mount: PluginMount; mountTopBar?: PluginMount };
/** One entry of home's mode switch / the draft's kind. */
export interface HomeKind {
	id: ChatKind;
	label: string;
	/** The lifecycle the kind runs (practice: problems from turn 1). */
	shape: PluginSessionShape;
	icon?: string;
}

export interface KindCatalog {
	/** False until the plugin manager's first listing lands — an absent
	 *  kind is only "unavailable" once the catalog is ready. */
	ready: boolean;
	sessionKinds: readonly CatalogSessionKind[];
	recordKinds: readonly CatalogRecordKind[];
	homeRecords: readonly HomeRecord[];
}

export function kindCatalog(snapshot: Pick<PluginSnapshot, "plugins" | "recordViews"> & { loading?: boolean }): KindCatalog {
	const sessionKinds: CatalogSessionKind[] = [];
	const recordKinds: CatalogRecordKind[] = [];
	for (const plugin of snapshot.plugins) {
		const { info } = plugin;
		if (!info.enabled || info.status !== "active") continue;
		const pluginName = info.manifest?.name ?? info.id;
		for (const kind of info.sessionKinds ?? []) sessionKinds.push({ ...kind, pluginId: info.id, pluginName });
		for (const record of info.recordKinds ?? []) recordKinds.push({ ...record, pluginId: info.id, pluginName });
	}
	const homeRecords: HomeRecord[] = [{ id: GRAPH_RECORD_ID, label: GRAPH_RECORD_LABEL }];
	for (const view of snapshot.recordViews ?? []) {
		const record = recordKinds.find((kind) => kind.id === view.recordKindId && kind.pluginId === view.pluginId);
		if (record) homeRecords.push({ id: record.id, label: record.label, pluginId: record.pluginId, mount: view.mount, ...(view.mountTopBar && { mountTopBar: view.mountTopBar }) });
	}
	return { ready: snapshot.loading !== true, sessionKinds, recordKinds, homeRecords };
}

/** The session kinds that write into a record, in switch order: on the
 *  graph Teach, Practice, then plugin kinds naming the graph (q42/q50). */
export function kindsForRecord(catalog: KindCatalog, recordId: string): HomeKind[] {
	const plugin = catalog.sessionKinds
		.filter((kind) => kind.record === recordId)
		.map((kind) => ({ id: kind.id as ChatKind, label: kind.label, shape: kind.shape ?? "teaching", ...(kind.icon ? { icon: kind.icon } : {}) }));
	return recordId === GRAPH_RECORD_ID
		? [{ id: "teach", label: "Teach", shape: "teaching" }, { id: "practice", label: "Practice", shape: "practice" }, ...plugin]
		: plugin;
}

export function sessionKindOf(catalog: KindCatalog, kind: ChatKind | undefined): CatalogSessionKind | undefined {
	return catalog.sessionKinds.find((entry) => entry.id === kind);
}

/** Whether a new session of this kind can start from knowledge-graph picks:
 *  native practice, and practice-shaped plugin kinds that record to the graph.
 *  `summary` is the plugin kind's listing (live catalog or first-paint). */
export function graphPicksFor(kind: ChatKind | undefined, summary: { shape?: PluginSessionShape; record?: string } | undefined): boolean {
	if (kind === "practice") return true;
	return summary?.shape === "practice" && summary.record === GRAPH_RECORD_ID;
}

/** What a chat of this kind extracts into, as the client can know it now. */
export type ChatRecordView =
	| { status: "graph" }
	| { status: "none" }
	| { status: "plugin"; record: CatalogRecordKind }
	/** The kind's plugin, or its record's plugin, is not active. */
	| { status: "unavailable"; label: string | null };

export function recordOfKind(catalog: KindCatalog, kind: ChatKind | undefined, hasRecord?: false): ChatRecordView {
	if (hasRecord === false) return { status: "none" };
	if (kind === undefined || kind === "teach") return { status: "graph" };
	if (kind === "practice") return { status: "none" };
	const session = sessionKindOf(catalog, kind);
	if (!session) return { status: "unavailable", label: null };
	if (session.record === GRAPH_RECORD_ID) return { status: "graph" };
	const record = catalog.recordKinds.find((entry) => entry.id === session.record);
	return record ? { status: "plugin", record } : { status: "unavailable", label: null };
}

/** Sidebar filter segments: All / Teaching / Practice / one per plugin with
 *  active session kinds. A plugin's segment covers every session saved under its
 *  id, including kinds it no longer registers. Sessions of a plugin without a
 *  segment show under All only. `<pluginId>:*` can't be a kind id. */
export type SessionFilter = "teach" | "practice" | "all" | `${string}:*`;
export function sessionFilters(catalog: KindCatalog): { id: SessionFilter; label: string }[] {
	const plugins = new Map(catalog.sessionKinds.map((kind) => [kind.pluginId, kind.pluginName]));
	return [
		{ id: "all", label: "All" },
		{ id: "teach", label: "Teaching" },
		{ id: "practice", label: "Practice" },
		...[...plugins].map(([id, label]) => ({ id: `${id}:*` as const, label })),
	];
}
export function matchesSessionFilter(kind: ChatKind | undefined, filter: SessionFilter): boolean {
	if (filter === "all") return true;
	if (filter === "teach" || filter === "practice") return (kind ?? "teach") === filter;
	const owner = parsePluginKindId(kind);
	return owner !== null && `${owner.pluginId}:*` === filter;
}
/** Reads a saved filter. One saved for a single plugin kind becomes its plugin's. */
export function savedSessionFilter(saved: string | null): SessionFilter {
	if (saved === "teach" || saved === "practice") return saved;
	const plugin = parsePluginKindId(saved?.replace(/:\*$/, ":any"));
	return plugin ? `${plugin.pluginId}:*` : "all";
}
