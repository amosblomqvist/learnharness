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
/** A record home can show: the graph (native body) or a plugin record view.
 *  `composer: false`: the record asked for no new-session composer on its page. */
export type HomeRecord =
	| { id: typeof GRAPH_RECORD_ID; label: string }
	| { id: string; label: string; pluginId: string; mount: PluginMount; composer?: false };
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
		if (record) homeRecords.push({ id: record.id, label: record.label, pluginId: record.pluginId, mount: view.mount, ...(record.composer === false ? { composer: false as const } : {}) });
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

/** Whether home draws the new-session composer on this record's page: when
 *  a kind writes into it, unless the record registered `composer: false`. */
export function showsComposer(record: HomeRecord, kinds: readonly HomeKind[]): boolean {
	return kinds.length > 0 && !("composer" in record && record.composer === false);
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

export function recordOfKind(catalog: KindCatalog, kind: ChatKind | undefined): ChatRecordView {
	if (kind === undefined || kind === "teach") return { status: "graph" };
	if (kind === "practice") return { status: "none" };
	const session = sessionKindOf(catalog, kind);
	if (!session) return { status: "unavailable", label: null };
	if (session.record === GRAPH_RECORD_ID) return { status: "graph" };
	const record = catalog.recordKinds.find((entry) => entry.id === session.record);
	return record ? { status: "plugin", record } : { status: "unavailable", label: null };
}

/** Sidebar filter segments (C3/J2): Teaching / Practice / each active plugin
 *  kind, or one segment per drawn kind group in its kinds' place / All.
 *  Sessions of inactive kinds show under All only. */
export type SessionFilter = "teach" | "practice" | "all" | `${string}:${string}`;
export function sessionFilters(catalog: KindCatalog): SessionFilter[] {
	const plugin = sidebarKindEntries(catalog).map((entry) => (entry.type === "kind" ? entry.kind.id : entry.group.id) as SessionFilter);
	return ["teach", "practice", ...plugin, "all"];
}
/** `catalog` is needed only for a group filter: a session matches it when its
 *  kind is active and sits in that drawn group. */
export function matchesSessionFilter(kind: ChatKind | undefined, filter: SessionFilter, catalog?: KindCatalog): boolean {
	if (filter === "all") return true;
	if (isKindGroupFilter(filter)) {
		const session = catalog && sessionKindOf(catalog, kind);
		return Boolean(session?.group) && groupFilterId(session!) === filter && drawnGroupIds(catalog!).has(filter);
	}
	return (kind ?? "teach") === filter;
}
export function sessionFilterLabel(catalog: KindCatalog, filter: SessionFilter): string {
	if (filter === "teach") return "Teaching";
	if (filter === "practice") return "Practice";
	if (filter === "all") return "All";
	if (isKindGroupFilter(filter)) {
		for (const entry of sidebarKindEntries(catalog)) if (entry.type === "group" && entry.group.id === filter) return entry.group.label;
		return filter;
	}
	const kind = sessionKindOf(catalog, filter as ChatKind);
	return kind ? (shortFilterKind(catalog, kind) ? kind.group!.action : kind.label) : filter;
}
/** A kind that has a group but is drawn outside one (its plugin has one
 *  row, e.g. one language) is named on its tab by its group action ("Lesson")
 *  when its label repeats the row name ("Chinese lesson"); its badge then
 *  tells the tab apart. */
function shortFilterKind(catalog: KindCatalog, kind: CatalogSessionKind): boolean {
	if (!kind.group || !kind.label.toLowerCase().includes(kind.group.row.toLowerCase())) return false;
	return sidebarKindEntries(catalog).some((entry) => entry.type === "kind" && entry.kind.id === kind.id);
}
/** The badge a filter tab shows: only on a tab named by its group action. */
export function sessionFilterBadge(catalog: KindCatalog, filter: SessionFilter): string | undefined {
	if (filter === "teach" || filter === "practice" || filter === "all" || isKindGroupFilter(filter)) return undefined;
	const kind = sessionKindOf(catalog, filter as ChatKind);
	return kind?.badge && shortFilterKind(catalog, kind) ? kind.badge : undefined;
}

/* ---- Kind groups ---- */

const GROUP_FILTER_PREFIX = "group:";
/** A group filter id: "group:<pluginId>:<groupId>" (never a kind id, which has one colon). */
export function isKindGroupFilter(value: unknown): value is SessionFilter {
	return typeof value === "string" && /^group:[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}
const groupFilterId = (kind: CatalogSessionKind) => `${GROUP_FILTER_PREFIX}${kind.pluginId}:${kind.group!.id}` as SessionFilter;

/** One action of a group row. `variant` is set only while the action has more
 *  than one kind: the kind's 1-based place in plugin order. */
export interface KindGroupAction {
	label: string;
	shape: PluginSessionShape;
	kinds: readonly { kind: CatalogSessionKind; variant: string | null }[];
}
export interface KindGroupRow { label: string; actions: readonly KindGroupAction[] }
export interface KindGroup {
	/** The group's filter id ("group:<pluginId>:<groupId>"), also its open/closed key. */
	id: SessionFilter;
	label: string;
	rows: readonly KindGroupRow[];
}
/** The sidebar's plugin doors in plugin order: a plain kind, or a drawn group
 *  at its first kind's place. A group whose kinds share one row is not drawn:
 *  its kinds stay plain doors. */
export type SidebarKindEntry = { type: "kind"; kind: CatalogSessionKind } | { type: "group"; group: KindGroup };

export function sidebarKindEntries(catalog: KindCatalog): SidebarKindEntry[] {
	const groups = new Map<string, CatalogSessionKind[]>();
	for (const kind of catalog.sessionKinds) {
		if (!kind.group) continue;
		const id = groupFilterId(kind);
		groups.set(id, [...(groups.get(id) ?? []), kind]);
	}
	const entries: SidebarKindEntry[] = [];
	const placed = new Set<string>();
	for (const kind of catalog.sessionKinds) {
		const members = kind.group ? groups.get(groupFilterId(kind))! : undefined;
		if (!members || new Set(members.map((member) => member.group!.row)).size < 2) {
			entries.push({ type: "kind", kind });
			continue;
		}
		const id = groupFilterId(kind);
		if (placed.has(id)) continue;
		placed.add(id);
		entries.push({ type: "group", group: { id, label: members[0]!.group!.label, rows: groupRows(members) } });
	}
	return entries;
}

function groupRows(members: readonly CatalogSessionKind[]): KindGroupRow[] {
	const rows = new Map<string, Map<string, CatalogSessionKind[]>>();
	for (const kind of members) {
		const { row, action } = kind.group!;
		const actions = rows.get(row) ?? new Map<string, CatalogSessionKind[]>();
		actions.set(action, [...(actions.get(action) ?? []), kind]);
		rows.set(row, actions);
	}
	return [...rows].map(([label, actions]) => ({
		label,
		actions: [...actions].map(([action, kinds]) => ({
			label: action,
			shape: kinds[0]!.shape ?? "teaching",
			kinds: kinds.map((kind, index) => ({ kind, variant: kinds.length > 1 ? String(index + 1) : null })),
		})),
	}));
}

function drawnGroupIds(catalog: KindCatalog): Set<string> {
	return new Set(sidebarKindEntries(catalog).flatMap((entry) => (entry.type === "group" ? [entry.group.id] : [])));
}
