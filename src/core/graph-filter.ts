import type { GraphChain, GraphNode } from "./contracts.ts";
import { attachImpToTopicClusters } from "./session-clusters.ts";

export const NOTES_FOLDER_ID = "__notes__";
export const UNASSIGNED_TOPIC_ID = "__unassigned__";

export type GraphSourceKind = "chat" | "notes";
export type GraphNodeKind = "proposition" | "implication";

export interface GraphFilter {
	folders: string[];
	chats: string[];
	topics: string[];
	sourceKinds: GraphSourceKind[];
	nodeKinds: GraphNodeKind[];
	/** Epoch ms; nodes created before it are hidden. null = no limit. */
	since: number | null;
}

export const EMPTY_GRAPH_FILTER: GraphFilter = {
	folders: [],
	chats: [],
	topics: [],
	sourceKinds: [],
	nodeKinds: [],
	since: null,
};

export interface GraphFilterSnapshot {
	nodes: ReadonlyArray<Pick<GraphNode, "id" | "createdAt">>;
	nodeSessions: Readonly<Record<string, ReadonlyArray<string>>>;
	chains: ReadonlyArray<Pick<GraphChain, "id" | "premises" | "conclusion">>;
}

export interface GraphFilterOrganization {
	folders: ReadonlyArray<{ id: string; parentId: string | null }>;
	placements: Readonly<Record<string, { folderId: string | null }>>;
}

export interface GraphFilterTopics {
	topics: ReadonlyArray<{ id: string; members: ReadonlyArray<string> }>;
	unassigned: ReadonlyArray<string>;
}

export interface GraphFilterKnownIds {
	folders: Iterable<string>;
	chats: Iterable<string>;
	topics: Iterable<string>;
}

const isNotesSource = (id: string): boolean => id.startsWith("src_");

export function isGraphFilterActive(filter: GraphFilter): boolean {
	return (
		filter.folders.length > 0 ||
		filter.chats.length > 0 ||
		filter.topics.length > 0 ||
		filter.sourceKinds.length > 0 ||
		filter.nodeKinds.length > 0 ||
		filter.since !== null
	);
}

function strings(raw: unknown, allowed?: ReadonlySet<string>): string[] {
	if (!Array.isArray(raw)) return [];
	const out = new Set<string>();
	for (const v of raw) {
		if (typeof v === "string" && v !== "" && (!allowed || allowed.has(v))) out.add(v);
	}
	return [...out];
}

export function sanitizeGraphFilter(raw: unknown, known?: GraphFilterKnownIds): GraphFilter {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...EMPTY_GRAPH_FILTER };
	const r = raw as Record<string, unknown>;
	const knownFolders = known ? new Set([...known.folders, NOTES_FOLDER_ID]) : undefined;
	const knownChats = known ? new Set(known.chats) : undefined;
	const knownTopics = known ? new Set([...known.topics, UNASSIGNED_TOPIC_ID]) : undefined;
	return {
		folders: strings(r.folders, knownFolders),
		chats: strings(r.chats, knownChats),
		topics: strings(r.topics, knownTopics),
		sourceKinds: strings(r.sourceKinds, new Set(["chat", "notes"])) as GraphSourceKind[],
		nodeKinds: strings(r.nodeKinds, new Set(["proposition", "implication"])) as GraphNodeKind[],
		since: typeof r.since === "number" && Number.isFinite(r.since) ? r.since : null,
	};
}

function expandFolders(selected: ReadonlyArray<string>, org: GraphFilterOrganization): Set<string> {
	const result = new Set<string>();
	const queue = selected.filter((id) => id !== NOTES_FOLDER_ID);
	for (const id of queue) result.add(id);
	while (queue.length > 0) {
		const current = queue.shift()!;
		for (const f of org.folders) {
			if (f.parentId === current && !result.has(f.id)) {
				result.add(f.id);
				queue.push(f.id);
			}
		}
	}
	return result;
}

/** Visible node ids under the filter, or null when the filter is inactive. */
export function computeGraphFilterVisibleIds(
	snapshot: GraphFilterSnapshot,
	filter: GraphFilter,
	organization: GraphFilterOrganization,
	topicOrganization: GraphFilterTopics,
): Set<string> | null {
	if (!isGraphFilterActive(filter)) return null;

	const folderIds = expandFolders(filter.folders, organization);
	const includeNotes = filter.folders.includes(NOTES_FOLDER_ID);
	const chatIds = new Set(filter.chats);
	const sourceKinds = new Set(filter.sourceKinds);
	const nodeKinds = new Set(filter.nodeKinds);

	const folderActive = folderIds.size > 0 || includeNotes;
	const matchesFolder = (source: string): boolean => {
		if (isNotesSource(source)) return includeNotes;
		const folderId = Object.hasOwn(organization.placements, source) ? organization.placements[source]!.folderId : null;
		return folderId !== null && folderIds.has(folderId);
	};
	const matchesKind = (source: string): boolean => sourceKinds.has(isNotesSource(source) ? "notes" : "chat");

	let topicMembership: Map<string, Set<string>> | null = null;
	if (filter.topics.length > 0) {
		topicMembership = new Map();
		const clusters = topicOrganization.topics.map((t) => ({ id: t.id, members: [...t.members] }));
		attachImpToTopicClusters(clusters, snapshot.nodes, snapshot.chains);
		for (const c of clusters) {
			for (const m of c.members) {
				let set = topicMembership.get(m);
				if (!set) topicMembership.set(m, (set = new Set()));
				set.add(c.id);
			}
		}
		const unassigned = new Set(topicOrganization.unassigned);
		for (const node of snapshot.nodes) {
			const set = topicMembership.get(node.id);
			const isUnassigned = !set || (unassigned.has(node.id) && !node.id.startsWith("arg_"));
			if (isUnassigned) topicMembership.set(node.id, set ?? new Set()).get(node.id)!.add(UNASSIGNED_TOPIC_ID);
		}
	}

	const visible = new Set<string>();
	for (const node of snapshot.nodes) {
		const implication = node.id.startsWith("arg_");
		if (nodeKinds.size > 0 && !nodeKinds.has(implication ? "implication" : "proposition")) continue;
		if (filter.since !== null) {
			const created = Date.parse(node.createdAt);
			if (!Number.isFinite(created) || created < filter.since) continue;
		}
		const sources = snapshot.nodeSessions[node.id] ?? [];
		if (folderActive && !sources.some(matchesFolder)) continue;
		if (chatIds.size > 0 && !sources.some((s) => chatIds.has(s))) continue;
		if (sourceKinds.size > 0 && !sources.some(matchesKind)) continue;
		if (topicMembership) {
			const set = topicMembership.get(node.id);
			if (!set || !filter.topics.some((t) => set.has(t))) continue;
		}
		visible.add(node.id);
	}
	return visible;
}
