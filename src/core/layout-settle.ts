import type { GraphChain, GraphNode, Position } from "./contracts.ts";
import { incrementalLayout, incrementalLayoutAsync } from "./layout.ts";
import { runIncrementalLayoutInWorker } from "./layout-worker.ts";
import { attachImpToCommunities, birthSessionPartition } from "./session-clusters.ts";
import { deriveView, getGraph, type DerivedGraph } from "./graph.ts";

export interface SettleLayoutStore {
	readNodes(): GraphNode[];
	readChains(): GraphChain[];
	readPositions(): Record<string, Position>;
	writePositions(positions: Record<string, Position>): void;
	getPositionsVersion?(): string;
	getGraphLedgerVersion?(): string;
}

export interface SettlePrecomputed {
	graph?: DerivedGraph;
	view?: ReturnType<typeof deriveView>;
	previous?: Record<string, Position>;
}

function hasFinitePosition(positions: Record<string, Position>, id: string): boolean {
	const p = positions[id];
	return p !== undefined && Number.isFinite(p.x) && Number.isFinite(p.y);
}

function positionsSnapshotKey(store: SettleLayoutStore, fallback?: Record<string, Position>): string {
	if (store.getPositionsVersion) return store.getPositionsVersion();
	const pos = fallback ?? store.readPositions();
	return JSON.stringify(Object.entries(pos).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function graphSnapshotKey(store: SettleLayoutStore, view: ReturnType<typeof deriveView>): string {
	if (store.getGraphLedgerVersion) return store.getGraphLedgerVersion();
	return view.nodes.map((n) => n.id).sort().join("\0");
}

function prepareSettleInputs(graphStore: SettleLayoutStore, precomputed?: SettlePrecomputed) {
	const graph = precomputed?.graph ?? getGraph(graphStore);
	if (graph.nodes.length === 0) return null;
	const view = precomputed?.view ?? deriveView(graph);
	const previous = new Map(Object.entries(precomputed?.previous ?? graphStore.readPositions()));
	// The cluster partition for the centroid pull: the SAME birth-session
	// partition the snapshot renders (derived from provenance on read —
	// core/session-clusters.ts, wave 7) — one cluster concept everywhere.
	// PROPOSITIONS ONLY (owner, 2026-09-30): implication nodes never
	// partition; the stored world clusters, its image follows.
	const communities = birthSessionPartition(graph.nodes);
	// The SAME imp-node assignment the snapshot renders (majority among
	// premises' births — core/session-clusters.ts): the resting ledger and
	// the live sim must agree on where bundles belong, or the first live
	// tick would fight the settle. Unfiltered here (settle pulls every
	// community, hulls are a canvas-only concern).
	attachImpToCommunities(communities, graph.nodes, graph.chains);
	return { view, previous, communities };
}

/**
 * The merge-time settle: recompute the resting layout from the CURRENT
 * graph + the positions ledger, and replace the ledger. Called by the
 * extraction pipeline after every merge (the sole writer) and by the
 * positions-commit endpoint when the graph grew under a live-physics
 * commit (client positions become the anchor set). Synchronous — it must
 * finish before the next /api/graph fetch reflects the change.
 */
export function settleGraphLayout(graphStore: SettleLayoutStore, precomputed?: SettlePrecomputed): void {
	const inputs = prepareSettleInputs(graphStore, precomputed);
	if (!inputs) return;
	const next = incrementalLayout(inputs.view.nodes, inputs.view.edges, inputs.previous, {
		clusters: inputs.communities,
		logicalEdges: inputs.view.logicalEdges,
		impLinks: inputs.view.impLinks,
	});
	graphStore.writePositions(Object.fromEntries(next));
}

/** Non-blocking merge-time settle: runs force physics off the main thread in a
 *  reusable Worker (falling back to time-sliced incrementalLayoutAsync) and
 *  persists the settled positions ledger only if a newer commit has not already
 *  covered the live graph while the worker ran. */
export async function settleGraphLayoutAsync(graphStore: SettleLayoutStore, precomputed?: SettlePrecomputed): Promise<void> {
	let currentPrecomputed = precomputed;
	for (let attempt = 0; attempt < 3; attempt++) {
		const inputs = prepareSettleInputs(graphStore, currentPrecomputed);
		if (!inputs) return;
		const posVersionBefore = positionsSnapshotKey(graphStore, currentPrecomputed?.previous);
		const graphVersionBefore = graphSnapshotKey(graphStore, inputs.view);
		let next: Map<string, Position>;
		if (attempt === 2) {
			next = incrementalLayout(inputs.view.nodes, inputs.view.edges, inputs.previous, {
				clusters: inputs.communities,
				logicalEdges: inputs.view.logicalEdges,
				impLinks: inputs.view.impLinks,
			});
		} else {
			try {
				next = await runIncrementalLayoutInWorker(
					inputs.view.nodes,
					inputs.view.edges,
					inputs.previous,
					inputs.communities,
				);
			} catch {
				next = await incrementalLayoutAsync(inputs.view.nodes, inputs.view.edges, inputs.previous, {
					clusters: inputs.communities,
					logicalEdges: inputs.view.logicalEdges,
					impLinks: inputs.view.impLinks,
				});
			}
		}

		// Compare-and-swap guard: if positions or graph ledgers moved while the
		// worker ran, never overwrite a newer commit that already covers every node.
		const posVersionAfter = positionsSnapshotKey(graphStore);
		const graphVersionAfter = graphSnapshotKey(graphStore, inputs.view);
		if (posVersionAfter === posVersionBefore && graphVersionAfter === graphVersionBefore) {
			graphStore.writePositions(Object.fromEntries(next));
			return;
		}
		const liveGraph = getGraph(graphStore);
		if (liveGraph.nodes.length === 0) return;
		const liveView = deriveView(liveGraph);
		const livePositions = graphStore.readPositions();
		if (liveView.nodes.every((n) => hasFinitePosition(livePositions, n.id))) {
			return;
		}
		currentPrecomputed = { graph: liveGraph, view: liveView, previous: livePositions };
	}
}
