import type {
	GraphChain,
	GraphNode,
} from "./contracts.ts";
import type { GraphStore } from "./ports.ts";

// preserve-graph drops only coverage/checkpoint rows; delete-nodes removes every trace and orphaned nodes.
// The API requires `mode` with no default, so a destructive choice is never accidental.
export type ChatDeleteMode = "preserve-graph" | "delete-nodes";

export interface ChatDeletionStats {
	nodesRemoved: number;
	// Chain lines, not distinct chains.
	chainsRemoved: number;
	coverageRemoved: number;
	checkpointsRemoved: number;
}

const EMPTY_STATS: ChatDeletionStats = {
	nodesRemoved: 0,
	chainsRemoved: 0,
	coverageRemoved: 0,
	checkpointsRemoved: 0,
};

/**
 * Must stay synchronous: with no awaits, no extraction append can interleave with the rewrite.
 * Idempotent.
 */
export function deleteChatTraces(graphStore: GraphStore, chatId: string, mode: ChatDeleteMode): ChatDeletionStats {
	return deleteSourcesTraces(graphStore, new Set([chatId]), mode);
}

// One ledger rewrite for the whole batch rather than one per source.
export function deleteSourcesTraces(graphStore: GraphStore, sourceIds: ReadonlySet<string>, mode: ChatDeleteMode): ChatDeletionStats {
	if (mode !== "preserve-graph" && mode !== "delete-nodes") {
		throw new Error(`Unknown deletion mode: ${mode as string}`);
	}

	// Coverage and checkpoints are extraction state, so they die in both modes.
	if (sourceIds.size === 0) return { ...EMPTY_STATS };
	const coverage = graphStore.readCoverage().filter((row) => !sourceIds.has(row.chatId));
	const checkpoints = graphStore.readCheckpoints().filter((row) => !sourceIds.has(row.chatId));
	const stats: ChatDeletionStats = {
		...EMPTY_STATS,
		coverageRemoved: graphStore.readCoverage().length - coverage.length,
		checkpointsRemoved: graphStore.readCheckpoints().length - checkpoints.length,
	};

	if (mode === "preserve-graph") {
		if (stats.coverageRemoved > 0 || stats.checkpointsRemoved > 0) {
			graphStore.rewriteLedgers({ coverage, checkpoints });
		}
		return stats;
	}

	const nodeLines = graphStore.readNodes();
	const chainLines = graphStore.readChains();

	// Skip the node/chain rewrite when untouched so file mtimes (the graph revision) don't move.
	const touched =
		nodeLines.some((line) => line.provenance.some((pt) => sourceIds.has(pt.chatId))) ||
		chainLines.some((line) => line.provenance.some((pt) => sourceIds.has(pt.chatId)));
	if (!touched) {
		if (stats.coverageRemoved > 0 || stats.checkpointsRemoved > 0) {
			graphStore.rewriteLedgers({ coverage, checkpoints });
		}
		return stats;
	}

	// A node lives iff another source's provenance point remains on any of its lines.
	// Chain membership deliberately does not keep a node alive; that would dangle chains.
	const survives = (points: ReadonlyArray<{ chatId: string }>): boolean =>
		points.some((pt) => !sourceIds.has(pt.chatId));
	const touchedNodes = new Set(nodeLines.filter((line) => line.provenance.some((pt) => sourceIds.has(pt.chatId))).map((line) => line.id));
	const live = new Set<string>();
	for (const line of nodeLines) {
		// Nodes this deletion never touched stay, even provenance-free legacy ones.
		if (!touchedNodes.has(line.id) || survives(line.provenance)) live.add(line.id);
	}

	const outNodes: GraphNode[] = [];
	const seenIds = new Set<string>();
	for (const line of nodeLines) {
		if (!live.has(line.id)) continue;
		const first = !seenIds.has(line.id);
		seenIds.add(line.id);
		const points = line.provenance.filter((pt) => !sourceIds.has(pt.chatId));
		if (points.length === line.provenance.length) {
			outNodes.push(line);
			continue;
		}
		if (points.length > 0) {
			outNodes.push({ ...line, provenance: points });
			continue;
		}
		if (first) {
			// The create line holds the node's shared identity (name/statement/createdAt), so it stays;
			// the deleted source's aliases and provenance go.
			outNodes.push({ ...line, provenance: [], aliases: [] });
		}
		// A link line whose points were all deleted dies with its aliases.
	}

	// Only members that existed as nodes and died here kill a chain; unresolved members are foreign data left alone.
	const deadNodes = new Set([...new Set(nodeLines.map((line) => line.id))].filter((id) => !live.has(id)));
	const outChains: GraphChain[] = [];
	for (const line of chainLines) {
		if (deadNodes.has(line.conclusion) || line.premises.some((premise) => deadNodes.has(premise))) continue;
		const points = line.provenance.filter((pt) => !sourceIds.has(pt.chatId));
		// A line that already had no points is legacy data, not this source's trace; keep it.
		if (line.provenance.length > 0 && points.length === 0) continue;
		outChains.push(points.length === line.provenance.length ? line : { ...line, provenance: points });
	}

	stats.nodesRemoved = [...new Set(nodeLines.map((line) => line.id))].filter((id) => !live.has(id)).length;
	stats.chainsRemoved = chainLines.length - outChains.length;

	graphStore.rewriteLedgers({
		nodes: outNodes,
		chains: outChains,
		coverage,
		checkpoints,
	});

	// Dead chains have positions too: an argument's derived node carries the chain's arg_ id.
	const deadChainIds = new Set(
		chainLines
			.filter((line) => !outChains.includes(line))
			.map((line) => line.id),
	);
	const positions = graphStore.readPositions();
	const knownNodeIds = new Set(nodeLines.map((line) => line.id));
	const prunedPositions = Object.fromEntries(
		Object.entries(positions).filter(
			([id]) => (live.has(id) || !knownNodeIds.has(id)) && !deadChainIds.has(id),
		),
	);
	if (Object.keys(prunedPositions).length !== Object.keys(positions).length) {
		graphStore.writePositions(prunedPositions);
	}

	return stats;
}

export interface NodeDeletionStats {
	chainsRemoved: number;
}

function nodeLinesOf(graphStore: GraphStore, nodeId: string): GraphNode[] {
	return graphStore.readNodes().filter((line) => line.id === nodeId);
}

/**
 * Unlike chat deletion, references from other sessions do not keep the node alive, and every chain
 * naming it dies. An arg_ id deletes that chain only and spares its member nodes. Null when not found.
 * Synchronous for the same reason as deleteChatTraces.
 */
export function deleteNodeTraces(graphStore: GraphStore, nodeId: string): NodeDeletionStats | null {
	const chainLines = graphStore.readChains();

	if (nodeId.startsWith("arg_")) {
		const outChains = chainLines.filter((line) => line.id !== nodeId);
		if (outChains.length === chainLines.length) return null;
		graphStore.rewriteLedgers({ chains: outChains });
		const positions = graphStore.readPositions();
		if (positions[nodeId] !== undefined) {
			const { [nodeId]: _dead, ...rest } = positions;
			graphStore.writePositions(rest);
		}
		return { chainsRemoved: chainLines.length - outChains.length };
	}

	const nodeLines = nodeLinesOf(graphStore, nodeId);
	if (nodeLines.length === 0) return null;

	const outChains = chainLines.filter(
		(line) => line.conclusion !== nodeId && !line.premises.includes(nodeId),
	);

	// Rewrite chains only when rows drop, so unchanged files keep their mtimes.
	const outNodes = graphStore.readNodes().filter((line) => line.id !== nodeId);
	graphStore.rewriteLedgers({
		nodes: outNodes,
		...(outChains.length !== chainLines.length ? { chains: outChains } : {}),
	});

	const deadChainIds = new Set(chainLines.filter((line) => !outChains.includes(line)).map((line) => line.id));
	const positions = graphStore.readPositions();
	const prunedPositions = Object.fromEntries(
		Object.entries(positions).filter(([id]) => id !== nodeId && !deadChainIds.has(id)),
	);
	if (Object.keys(prunedPositions).length !== Object.keys(positions).length) {
		graphStore.writePositions(prunedPositions);
	}

	return {
		chainsRemoved: chainLines.length - outChains.length,
	};
}
