import * as fs from "node:fs";
import { LEDGER_FILES, POSITIONS_FILE } from "../../config.ts";
import type { Cluster, GraphChain, GraphNode, GraphSnapshot } from "../core/contracts.ts";
import type { GraphCostSummary } from "../core/cost-summary.ts";
import { graphCostSummary } from "../core/cost-summary.ts";
import { MIN_CLUSTER_SIZE } from "../core/clusters.ts";
import { deriveView, getGraph, graphSnapshot, type DerivedGraph } from "../core/graph.ts";
import { attachImpToCommunities, birthSessionPartition } from "../core/session-clusters.ts";
import { sourceFileLabel } from "../core/source-label.ts";
import {
	deleteNodeTraces,
	type NodeDeletionStats,
} from "../core/graph-deletion.ts";
import { extractionStatuses } from "../agent/subagents/extraction.ts";
import { chatStore as defaultChatStore, getChatTitleSync, getChatTitlesAsync, listChatExtractions, listChatExtractionsAsync } from "../store/chats.ts";
import { graphStore as defaultGraphStore, readGraphLedgerRefs, readPositionsRef, readSourceMapRef } from "../store/graph.ts";
import { readSourceOrganizationRef, sourceOrganizationStore as defaultSourceOrgStore } from "../store/source-organization.ts";
import { warmLayoutWorker } from "../core/layout-worker.ts";
import { stores } from "./stores.ts";
import { callCost } from "./pricing.ts";

interface CachedDerivedParts {
	nodesRef: readonly GraphNode[];
	chainsRef: readonly GraphChain[];
	graph: DerivedGraph;
	view: ReturnType<typeof deriveView>;
	nodeChats: Map<string, Set<string>>;
	sourceIds: Set<string>;
	communities: ReturnType<typeof birthSessionPartition>;
	filteredCommunities: Array<{ id: string; members: string[] }>;
}

const derivedHost = globalThis as typeof globalThis & { __lhDerivedGraphParts?: CachedDerivedParts };

export function getCachedDerivedGraphParts(): CachedDerivedParts {
	const { nodes: nodesRef, chains: chainsRef } = readGraphLedgerRefs();
	const prev = derivedHost.__lhDerivedGraphParts;
	if (prev && prev.nodesRef === nodesRef && prev.chainsRef === chainsRef) return prev;
	const graph = getGraph({ readNodes: () => nodesRef as GraphNode[], readChains: () => chainsRef as GraphChain[] });
	const view = deriveView(graph);
	const nodeChats = new Map<string, Set<string>>();
	const sourceIds = new Set<string>();
	for (const node of view.nodes) {
		for (const pt of node.provenance) {
			let chats = nodeChats.get(node.id);
			if (!chats) {
				chats = new Set();
				nodeChats.set(node.id, chats);
			}
			chats.add(pt.chatId);
			sourceIds.add(pt.chatId);
		}
	}
	const communities = birthSessionPartition(graph.nodes);
	const filteredCommunities = communities
		.filter((c) => c.members.length >= MIN_CLUSTER_SIZE)
		.map((c) => ({ id: c.id, members: [...c.members] }));
	attachImpToCommunities(filteredCommunities, graph.nodes, graph.chains);
	const next: CachedDerivedParts = { nodesRef, chainsRef, graph, view, nodeChats, sourceIds, communities, filteredCommunities };
	derivedHost.__lhDerivedGraphParts = next;
	return next;
}

function assembleGraphSnapshot(
	parts: CachedDerivedParts,
	chatTitles: ReadonlyMap<string, string>,
	sourcePaths: ReadonlyMap<string, string>,
	sourceNames: Readonly<Record<string, string>>,
	positions: Record<string, { x: number; y: number }>,
): GraphSnapshot {
	const sessions: Record<string, string> = {};
	const fileSources: Record<string, string> = {};
	for (const id of parts.sourceIds) {
		const title = chatTitles.get(id);
		if (title !== undefined) {
			sessions[id] = title;
			continue;
		}
		const filePath = sourcePaths.get(id);
		if (filePath !== undefined) fileSources[id] = filePath;
	}
	const nodeSessions: Record<string, string[]> = {};
	for (const [nodeId, chats] of parts.nodeChats) {
		const ids = [...chats].filter((id) => sessions[id] !== undefined || fileSources[id] !== undefined);
		if (ids.length > 0) nodeSessions[nodeId] = ids;
	}
	const clusters: Cluster[] = parts.filteredCommunities.map((community) => {
		const file = fileSources[community.id];
		return {
			id: community.id,
			label: sessions[community.id] ?? (file === undefined ? null : sourceNames[community.id] ?? sourceFileLabel(file)),
			members: community.members,
		};
	});
	return {
		nodes: parts.view.nodes,
		propositions: parts.graph.nodes,
		edges: parts.view.edges,
		logicalEdges: parts.view.logicalEdges,
		impLinks: parts.view.impLinks,
		chains: parts.graph.chains,
		sessions,
		fileSources,
		nodeSessions,
		clusters,
		...(Object.keys(positions).length > 0 ? { positions } : {}),
	};
}

/**
 * Server-side graph entry for the home view (GET /api/graph). A PURE READ:
 * the extraction pipeline (the sole graph writer) is triggered by quiz
 * answers in sessions (turn-service), never from here — the home view
 * reflects whatever the pipeline has merged so far.
 */
export function graphView(): GraphSnapshot {
	const organization = stores.sourceOrganizationStore.read();
	const names = Object.fromEntries(Object.entries(organization.placements).flatMap(([id, p]) => p.name === undefined ? [] : [[id, p.name]]));
	if (stores.graphStore !== defaultGraphStore || stores.chatStore !== defaultChatStore) {
		return graphSnapshot(stores, names);
	}
	const parts = getCachedDerivedGraphParts();
	const sourcePaths = new Map(stores.graphStore.readSources().map((s) => [s.id, s.filePath]));
	const chatTitles = new Map<string, string>();
	for (const id of parts.sourceIds) {
		const title = getChatTitleSync(id);
		if (title !== null) chatTitles.set(id, title);
	}
	return assembleGraphSnapshot(parts, chatTitles, sourcePaths, names, stores.graphStore.readPositions());
}

interface CachedGraphJson {
	parts: CachedDerivedParts;
	positionsRef: Readonly<Record<string, { x: number; y: number }>>;
	sourcesRef: Readonly<Record<string, import("../core/contracts.ts").NotesSource>>;
	orgRef: ReturnType<typeof readSourceOrganizationRef>;
	chatTitles: Map<string, string>;
	bytes: Uint8Array<ArrayBuffer>;
}

const graphJsonHost = globalThis as typeof globalThis & { __lhGraphViewJsonCache?: CachedGraphJson };

function sameTitleMap(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
	if (a.size !== b.size) return false;
	for (const [k, v] of a) if (b.get(k) !== v) return false;
	return true;
}

/** Async non-blocking graph view for GET /api/graph (parallel chat stat checks). */
export async function graphViewAsync(): Promise<GraphSnapshot> {
	const organization = stores.sourceOrganizationStore.read();
	const names = Object.fromEntries(Object.entries(organization.placements).flatMap(([id, p]) => p.name === undefined ? [] : [[id, p.name]]));
	if (stores.graphStore !== defaultGraphStore || stores.chatStore !== defaultChatStore) {
		return graphSnapshot(stores, names);
	}
	const parts = getCachedDerivedGraphParts();
	const sourcePaths = new Map(Object.values(readSourceMapRef()).map((s) => [s.id, s.filePath]));
	const chatTitles = parts.sourceIds.size > 0 ? await getChatTitlesAsync(parts.sourceIds) : new Map<string, string>();
	return assembleGraphSnapshot(parts, chatTitles, sourcePaths, names, readPositionsRef() as Record<string, { x: number; y: number }>);
}

/** Pre-serialized UTF-8 JSON bytes for GET /api/graph. Avoids re-stringifying
 *  large graph snapshots when every stat-validated input reference is unchanged. */
export async function graphViewJsonAsync(): Promise<Uint8Array<ArrayBuffer>> {
	// Pre-warm the background layout worker off the critical path so the first
	// drag-commit settle doesn't pay worker boot latency.
	setImmediate(() => warmLayoutWorker());
	if (
		stores.graphStore !== defaultGraphStore ||
		stores.chatStore !== defaultChatStore ||
		stores.sourceOrganizationStore !== defaultSourceOrgStore
	) {
		return new TextEncoder().encode(JSON.stringify(await graphViewAsync()));
	}
	const orgRef = readSourceOrganizationRef();
	const parts = getCachedDerivedGraphParts();
	const sourcesRef = readSourceMapRef();
	const positionsRef = readPositionsRef();
	const chatTitles = parts.sourceIds.size > 0 ? await getChatTitlesAsync(parts.sourceIds) : new Map<string, string>();
	const prev = graphJsonHost.__lhGraphViewJsonCache;
	if (
		prev &&
		prev.parts === parts &&
		prev.positionsRef === positionsRef &&
		prev.sourcesRef === sourcesRef &&
		prev.orgRef === orgRef &&
		sameTitleMap(prev.chatTitles, chatTitles)
	) {
		return prev.bytes;
	}
	const names = Object.fromEntries(Object.entries(orgRef.placements).flatMap(([id, p]) => p.name === undefined ? [] : [[id, p.name]]));
	const sourcePaths = new Map(Object.values(sourcesRef).map((s) => [s.id, s.filePath]));
	const snapshot = assembleGraphSnapshot(parts, chatTitles, sourcePaths, names, positionsRef as Record<string, { x: number; y: number }>);
	const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
	graphJsonHost.__lhGraphViewJsonCache = { parts, positionsRef, sourcesRef, orgRef, chatTitles, bytes };
	return bytes;
}

/** The graph view's cost surface (GET /api/graph/costs — the 2026-09 cost
 *  pill): fold every usage channel into stage totals + recent runs. A pure
 *  read over the chat records (chat-front-door runs), the notes sources
 *  (notes-front-door runs), and the naming ledger (graph-global runs);
 *  dollars are inferred by the pure core fold (core/cost-summary.ts +
 *  prices.ts) — nothing here stores or caches money. */
export function graphCosts(): GraphCostSummary {
	const chats = stores.chatStore === defaultChatStore
		? listChatExtractions()
		: stores.chatStore
			.listChats()
			.flatMap((summary) => {
				const record = stores.chatStore.getChat(summary.id);
				return record?.extractions?.length
					? [{ title: record.title ?? summary.id, extractions: record.extractions }]
					: [];
			});
	const sources = stores.graphStore
		.readSources()
		.filter((s) => s.extractions?.length)
		.map((s) => ({ filePath: s.filePath, extractions: s.extractions! }));
	return graphCostSummary({ chats, sources }, callCost);
}

/** Async non-blocking cost summary for GET /api/graph/costs. */
export async function graphCostsAsync(): Promise<GraphCostSummary> {
	const chats = stores.chatStore === defaultChatStore
		? await listChatExtractionsAsync()
		: stores.chatStore
			.listChats()
			.flatMap((summary) => {
				const record = stores.chatStore.getChat(summary.id);
				return record?.extractions?.length
					? [{ title: record.title ?? summary.id, extractions: record.extractions }]
					: [];
			});
	const sources = stores.graphStore
		.readSources()
		.filter((s) => s.extractions?.length)
		.map((s) => ({ filePath: s.filePath, extractions: s.extractions! }));
	return graphCostSummary({ chats, sources }, callCost);
}

const REVISION_FILES = [
	LEDGER_FILES.nodes,
	LEDGER_FILES.chains,
	LEDGER_FILES.sessions,
	LEDGER_FILES.coverage,
	POSITIONS_FILE,
] as const;

/** The graph's version stamp (session-deletion wave 6): the max mtime
 * across every graph data file — ledgers, positions. Moves on ANY
 * graph write (merge append, settle, or a deletion's atomic rewrite),
 * never moves on reads, and needs no bookkeeping of its own: the fs
 * IS the counter. Consumers poll it (the activity feed
 *  carries it; the DELETE response returns it) to know clusters/layout
 *  must refetch — the "graph changed underneath me" signal. */
export function graphRevision(): number {
	let revision = 0;
	for (const file of REVISION_FILES) {
		try {
			revision = Math.max(revision, fs.statSync(file).mtimeMs);
		} catch {
			/* absent — nothing has ever written it */
		}
	}
	return revision;
}

export async function graphRevisionAsync(): Promise<number> {
	const mtimes = await Promise.all(
		REVISION_FILES.map((file) =>
			fs.promises.stat(file).then((s) => s.mtimeMs, () => 0),
		),
	);
	let revision = 0;
	for (const m of mtimes) if (m > revision) revision = m;
	return revision;
}

// ─── single-node deletion (node interlude, owner-locked full-death) ──────────

/** What deleteGraphNode did — the route maps it straight to HTTP. */
export type NodeDeleteOutcome =
	| { ok: false; status: 404; code: "not_found"; error: string }
	| { ok: false; status: 409; code: "extraction_running"; error: string }
	| { ok: true; stats: NodeDeletionStats; graphRevision: number };

/**
 * Delete one node by id — FULL DEATH (core/graph-deletion.ts for the
 * ledger semantics). The guard family is deliberately NOT the chat
 * one, and the reasoning is worth writing down:
 *
 *   - No turn/jobs gates. Turns and background jobs never write the
 *     graph ledgers; a turn's follow-up extraction registers as a run,
 *     and every code path here is synchronous — nothing can register
 *     or merge between the gate and the ledger rewrite (the event loop
 *     never yields inside this function).
 *   - THE EXTRACTION GATE — 409 while ANY pipeline run is registered,
 *     anywhere. A mid-flight run holds findings extracted from
 *     transcripts that predate the deletion; its merges could re-add
 *     aliases, provenance, or events to the dying node (the
 *     re-reference risk the dispatch flags). Unlike chat deletion we
 *     do NOT abort the run: it belongs to some session, and killing
 *     that session's spend is outside this deletion's blast radius —
 *     the UI retries once the dock drains. A run that starts AFTER
 *     the deletion is legitimate re-learning: it reads post-deletion
 *     ledgers, mints a fresh node for a re-taught topic, and
 *     mergeFindings ignores linkTo ids that no longer exist (the
 *     existingIds guard) — no dangling edges, no resurrection.
 */
export function deleteGraphNode(nodeId: string): NodeDeleteOutcome {
	if (extractionStatuses().length > 0) {
		return {
			ok: false,
			status: 409,
			code: "extraction_running",
			error: "An extraction is running — try again when it finishes",
		};
	}
	// THE SYNC BLOCK — no awaits below (the doc above): the gate and the
	// rewrite are one atomic stretch of the event loop.
	const stats = deleteNodeTraces(stores.graphStore, nodeId);
	if (stats === null) {
		return { ok: false, status: 404, code: "not_found", error: "No such node" };
	}
	return { ok: true, stats, graphRevision: graphRevision() };
}

