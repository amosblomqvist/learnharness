"use client";

/**
 * The knowledge-graph "Filter" section of the display-settings popover.
 * Presentational + a data hook; the semantics (AND across criteria, OR
 * within, descendant folders) live in src/core/graph-filter.ts.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ChevronDownIcon, ChevronRightIcon, FunnelIcon } from "lucide-react";
import {
	NOTES_FOLDER_ID,
	UNASSIGNED_TOPIC_ID,
	isGraphFilterActive,
	type ChatFolder,
	type GraphFilter,
	type GraphNodeKind,
	type GraphSourceKind,
	type TopicOrganization,
} from "@/src/core";
import { useNotifyHub } from "@/components/server-events";
import { cn } from "@/lib/utils";

export interface GraphFilterChat {
	id: string;
	title: string;
	folderId: string | null;
	archivedAt?: string | null;
}

export interface GraphFilterTopic {
	id: string;
	label: string;
}

/** Per-device persistence key (beside the camera one; never server-side). */
export const GRAPH_FILTER_STORAGE_KEY = "lh.graph.filter.v1";

const SINCE_PRESETS: ReadonlyArray<{ label: string; days: number | null }> = [
	{ label: "Any time", days: null },
	{ label: "Last 7 days", days: 7 },
	{ label: "Last 30 days", days: 30 },
	{ label: "Last 90 days", days: 90 },
];

/** Start of the local day `days` ago — deterministic within a day so the
 *  stored value maps back to its preset. */
export function sinceForDays(days: number, now: number): number {
	const d = new Date(now);
	d.setHours(0, 0, 0, 0);
	d.setDate(d.getDate() - days);
	return d.getTime();
}

export function toggleInList<T extends string>(list: ReadonlyArray<T>, value: T): T[] {
	return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export interface GraphFilterData {
	folders: ChatFolder[];
	chats: GraphFilterChat[];
	topics: GraphFilterTopic[];
	/** True once the respective fetch succeeded (pruning needs real lists). */
	orgLoaded: boolean;
	topicsLoaded: boolean;
	/** True once both fetches finished, successfully or not. */
	settled: boolean;
	topicOrg: TopicOrganization | null;
	placements: Record<string, { folderId: string | null }>;
}

/** Lazily loads chat folders/placements/titles and topics once `enabled`;
 *  refreshes on 'topics-changed' and chat-organization changes. Failures
 *  leave empty lists. */
export function useGraphFilterData(enabled: boolean): GraphFilterData {
	const [org, setOrg] = useState<{
		folders: ChatFolder[];
		chats: GraphFilterChat[];
		placements: Record<string, { folderId: string | null }>;
	} | null>(null);
	const [topicOrg, setTopicOrg] = useState<TopicOrganization | null>(null);
	const [orgTried, setOrgTried] = useState(false);
	const [topicsTried, setTopicsTried] = useState(false);

	const fetchOrg = useCallback(() => {
		fetch("/api/chats/organization?includeArchived=true")
			.then((res) => (res.ok ? (res.json() as Promise<unknown>) : null))
			.then((raw) => {
				const r = raw as {
					organization?: { folders?: ChatFolder[]; placements?: Record<string, { folderId: string | null }> };
					chats?: GraphFilterChat[];
				} | null;
				if (r && Array.isArray(r.organization?.folders) && Array.isArray(r.chats)) {
					setOrg({
						folders: r.organization.folders,
						placements: r.organization.placements ?? {},
						chats: r.chats.map((c) => ({
							id: c.id,
							title: c.title,
							folderId: c.folderId ?? null,
							archivedAt: c.archivedAt ?? null,
						})),
					});
				}
			})
			.catch(() => {})
			.finally(() => setOrgTried(true));
	}, []);

	const fetchTopics = useCallback(() => {
		fetch("/api/graph/topics")
			.then((res) => (res.ok ? (res.json() as Promise<TopicOrganization>) : null))
			.then((data) => {
				if (data && Array.isArray(data.topics) && Array.isArray(data.unassigned)) setTopicOrg(data);
			})
			.catch(() => {})
			.finally(() => setTopicsTried(true));
	}, []);

	useEffect(() => {
		if (!enabled) return;
		fetchOrg();
		fetchTopics();
	}, [enabled, fetchOrg, fetchTopics]);

	const hub = useNotifyHub();
	useEffect(() => {
		if (!enabled || !hub) return;
		const off = hub.subscribe("topics-changed", fetchTopics);
		return () => {
			off();
		};
	}, [enabled, hub, fetchTopics]);

	useEffect(() => {
		if (!enabled) return;
		window.addEventListener("lh:chat-organization-changed", fetchOrg);
		return () => window.removeEventListener("lh:chat-organization-changed", fetchOrg);
	}, [enabled, fetchOrg]);

	return {
		folders: org?.folders ?? [],
		chats: org?.chats ?? [],
		placements: org?.placements ?? {},
		topics: (topicOrg?.topics ?? []).map((t) => ({ id: t.id, label: t.label })),
		topicOrg,
		orgLoaded: org !== null,
		topicsLoaded: topicOrg !== null,
		settled: orgTried && topicsTried,
	};
}

function CriterionSection({
	title,
	count,
	children,
	defaultOpen = false,
}: {
	title: string;
	count: number;
	children: ReactNode;
	defaultOpen?: boolean;
}) {
	const [open, setOpen] = useState(defaultOpen);
	const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
	return (
		<div data-testid={`graph-filter-${title.toLowerCase().replace(/\s+/g, "-")}`} className="border-t border-border/60 pt-1.5 first:border-t-0 first:pt-0">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen((o) => !o)}
				className="flex w-full items-center gap-1 rounded-md px-0.5 py-0.5 text-left text-xs text-foreground hover:bg-accent"
			>
				<Chevron className="size-3 shrink-0 text-muted-foreground" />
				<span className="min-w-0 flex-1 truncate">{title}</span>
				{count > 0 && (
					<span
						data-testid="graph-filter-count"
						className="rounded-full bg-accent px-1.5 text-[10px] tabular-nums text-foreground"
					>
						{count}
					</span>
				)}
			</button>
			{open && <div className="mt-1 flex flex-col gap-0.5 pl-1">{children}</div>}
		</div>
	);
}

function CheckRow({
	label,
	checked,
	onChange,
	dimmed,
	depth = 0,
}: {
	label: string;
	checked: boolean;
	onChange: () => void;
	dimmed?: boolean;
	depth?: number;
}) {
	return (
		<label
			style={depth > 0 ? { paddingLeft: depth * 12 } : undefined}
			className={cn("flex cursor-pointer items-center gap-1.5 py-0.5 text-xs", dimmed && "opacity-50")}
		>
			<input type="checkbox" checked={checked} onChange={onChange} className="size-3 shrink-0 accent-primary" />
			<span className="min-w-0 flex-1 truncate" title={label}>
				{label}
			</span>
		</label>
	);
}

function folderRows(
	folders: ReadonlyArray<ChatFolder>,
	parentId: string | null,
	depth: number,
	filter: GraphFilter,
	toggle: (id: string) => void,
	seen: Set<string>,
): ReactNode[] {
	const children = folders
		.filter((f) => f.parentId === parentId && !seen.has(f.id))
		.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name));
	const out: ReactNode[] = [];
	for (const f of children) {
		seen.add(f.id);
		out.push(
			<CheckRow
				key={f.id}
				label={f.name}
				depth={depth}
				checked={filter.folders.includes(f.id)}
				onChange={() => toggle(f.id)}
				dimmed={Boolean(f.archivedAt)}
			/>,
			...folderRows(folders, f.id, depth + 1, filter, toggle, seen),
		);
	}
	return out;
}

const CHAT_SEARCH_THRESHOLD = 8;

function ChatList({
	chats,
	selected,
	onToggle,
}: {
	chats: ReadonlyArray<GraphFilterChat>;
	selected: ReadonlyArray<string>;
	onToggle: (id: string) => void;
}) {
	const [q, setQ] = useState("");
	const needle = q.trim().toLowerCase();
	const shown = needle ? chats.filter((c) => c.title.toLowerCase().includes(needle)) : chats;
	return (
		<>
			{chats.length > CHAT_SEARCH_THRESHOLD && (
				<input
					value={q}
					onChange={(e) => setQ(e.target.value)}
					placeholder="Search chats…"
					aria-label="Search chats"
					spellCheck={false}
					className="mb-1 h-6 w-full rounded-md border bg-transparent px-1.5 text-xs outline-none placeholder:text-muted-foreground focus:border-ring"
				/>
			)}
			<div className="flex max-h-40 flex-col gap-0.5 overflow-y-auto">
				{shown.map((c) => (
					<CheckRow
						key={c.id}
						label={c.title || "Untitled chat"}
						checked={selected.includes(c.id)}
						onChange={() => onToggle(c.id)}
						dimmed={Boolean(c.archivedAt)}
					/>
				))}
				{shown.length === 0 && <p className="py-0.5 text-xs text-muted-foreground">No chats.</p>}
			</div>
		</>
	);
}

export function GraphFilterSection({
	filter,
	onChange,
	onClear,
	folders,
	chats,
	topics,
	shown,
	total,
	now,
}: {
	filter: GraphFilter;
	onChange: (next: GraphFilter) => void;
	onClear: () => void;
	folders: ReadonlyArray<ChatFolder>;
	chats: ReadonlyArray<GraphFilterChat>;
	topics: ReadonlyArray<GraphFilterTopic>;
	shown: number;
	total: number;
	now?: number;
}) {
	const active = isGraphFilterActive(filter);
	const clock = now ?? Date.now();
	const toggleFolder = (id: string) => onChange({ ...filter, folders: toggleInList(filter.folders, id) });
	const sinceRows = SINCE_PRESETS.map((p) => ({
		label: p.label,
		value: p.days === null ? null : sinceForDays(p.days, clock),
	}));
	const customSince = filter.since !== null && !sinceRows.some((r) => r.value === filter.since) ? filter.since : null;
	return (
		<div data-testid="graph-filter" className="flex flex-col gap-1.5">
			<div className="flex items-center gap-1.5">
				<FunnelIcon className="size-3.5 shrink-0 text-muted-foreground" />
				<span className="min-w-0 flex-1 text-xs font-medium">Filter</span>
				{active && (
					<button
						type="button"
						data-testid="graph-filter-clear"
						onClick={onClear}
						className="rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
					>
						Clear filters
					</button>
				)}
			</div>
			{active && (
				<p data-testid="graph-filter-summary" className="text-[11px] tabular-nums text-muted-foreground">
					{shown} of {total} nodes shown
				</p>
			)}
			{active && shown === 0 && (
				<p data-testid="graph-filter-empty" className="rounded-md border border-dashed px-2 py-1.5 text-xs text-muted-foreground">
					No nodes match these filters. Clear them to see the whole graph again.
				</p>
			)}
			<CriterionSection title="Folders" count={filter.folders.length}>
				<CheckRow
					label="Notes"
					checked={filter.folders.includes(NOTES_FOLDER_ID)}
					onChange={() => toggleFolder(NOTES_FOLDER_ID)}
				/>
				<div className="flex max-h-40 flex-col gap-0.5 overflow-y-auto">
					{folderRows(folders, null, 0, filter, toggleFolder, new Set())}
				</div>
			</CriterionSection>
			<CriterionSection title="Chats" count={filter.chats.length}>
				<ChatList
					chats={chats}
					selected={filter.chats}
					onToggle={(id) => onChange({ ...filter, chats: toggleInList(filter.chats, id) })}
				/>
			</CriterionSection>
			<CriterionSection title="Topics" count={filter.topics.length}>
				<div className="flex max-h-40 flex-col gap-0.5 overflow-y-auto">
					<CheckRow
						label="Unassigned"
						checked={filter.topics.includes(UNASSIGNED_TOPIC_ID)}
						onChange={() => onChange({ ...filter, topics: toggleInList(filter.topics, UNASSIGNED_TOPIC_ID) })}
					/>
					{topics.map((t) => (
						<CheckRow
							key={t.id}
							label={t.label}
							checked={filter.topics.includes(t.id)}
							onChange={() => onChange({ ...filter, topics: toggleInList(filter.topics, t.id) })}
						/>
					))}
				</div>
			</CriterionSection>
			<CriterionSection title="Source" count={filter.sourceKinds.length}>
				{(["chat", "notes"] as GraphSourceKind[]).map((k) => (
					<CheckRow
						key={k}
						label={k === "chat" ? "Chats" : "Notes"}
						checked={filter.sourceKinds.includes(k)}
						onChange={() => onChange({ ...filter, sourceKinds: toggleInList(filter.sourceKinds, k) })}
					/>
				))}
			</CriterionSection>
			<CriterionSection title="Node kind" count={filter.nodeKinds.length}>
				{(["proposition", "implication"] as GraphNodeKind[]).map((k) => (
					<CheckRow
						key={k}
						label={k === "proposition" ? "Propositions" : "Implications"}
						checked={filter.nodeKinds.includes(k)}
						onChange={() => onChange({ ...filter, nodeKinds: toggleInList(filter.nodeKinds, k) })}
					/>
				))}
			</CriterionSection>
			<CriterionSection title="Created" count={filter.since !== null ? 1 : 0}>
				{sinceRows.map((r) => (
					<label key={r.label} className="flex cursor-pointer items-center gap-1.5 py-0.5 text-xs">
						<input
							type="radio"
							name="graph-filter-since"
							checked={filter.since === r.value}
							onChange={() => onChange({ ...filter, since: r.value })}
							className="size-3 shrink-0 accent-primary"
						/>
						{r.label}
					</label>
				))}
				{customSince !== null && (
					<label className="flex items-center gap-1.5 py-0.5 text-xs">
						<input type="radio" name="graph-filter-since" checked readOnly className="size-3 shrink-0 accent-primary" />
						Since {new Date(customSince).toLocaleDateString()}
					</label>
				)}
			</CriterionSection>
		</div>
	);
}

/** Canvas overlay when an active filter hides every node. */
export function GraphFilterEmptyState({ onClear }: { onClear: () => void }) {
	return (
		<div
			data-testid="graph-filter-empty-overlay"
			className="pointer-events-none absolute inset-0 z-[5] flex items-center justify-center"
		>
			<div className="pointer-events-auto flex flex-col items-center gap-2 rounded-xl border bg-card/85 px-4 py-3 text-xs shadow-lg backdrop-blur">
				<p className="text-muted-foreground">No nodes match the current filters.</p>
				<button type="button" onClick={onClear} className="rounded-md border px-2 py-1 text-foreground hover:bg-accent">
					Clear filters
				</button>
			</div>
		</div>
	);
}

/** Everything GraphChromeRow/GraphSettingsControl need to show the filter. */
export interface GraphFilterControls {
	filter: GraphFilter;
	onChange: (next: GraphFilter) => void;
	onClear: () => void;
	data: GraphFilterData;
	shown: number;
	total: number;
	/** Called when the popover opens: starts the lazy data load. */
	onOpen: () => void;
}
