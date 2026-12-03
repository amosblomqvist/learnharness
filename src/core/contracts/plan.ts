export interface PlanNode {
	/** Agent-chosen slug, stable across edits. */
	id: string;
	title: string;
	summary?: string;
}

export interface PlanEdge {
	/** Prerequisite of `to`. */
	from: string;
	to: string;
}

export interface PlanTree {
	nodes: PlanNode[];
	edges: PlanEdge[];
	/** Increments on every mutation. */
	version: number;
}

// The tree stores structure only; node status is derived from the transcript at render time.
export type PlanNodeStatus = "current" | "visited" | "upcoming";

interface PartsCarrier {
	parts: Array<{ type: string; state?: string; input?: unknown; output?: unknown }>;
}

export interface DerivedPlanStatuses {
	/** Null before any tagged call. */
	current: string | null;
	visited: ReadonlySet<string>;
}

export function derivedNodeStatus(statuses: DerivedPlanStatuses, nodeId: string): PlanNodeStatus {
	if (statuses.current === nodeId) return "current";
	if (statuses.visited.has(nodeId)) return "visited";
	return "upcoming";
}

// Position comes from quiz/explain calls (their nodeId), never from results: current is the node of the
// latest tagged call, visited is every node of an earlier stay. Node ids missing from the tree are ignored.
export function derivePlanStatuses(tree: PlanTree, messages: readonly PartsCarrier[]): DerivedPlanStatuses {
	const ids = new Set(tree.nodes.map((n) => n.id));
	const runs: string[] = []; // consecutive duplicates collapsed: several checks on one node are one stay
	for (const m of messages) {
		for (const part of m.parts) {
			if (part.type !== "tool-quiz" && part.type !== "tool-explain") continue;
			const nodeId = (part.input as { nodeId?: unknown } | undefined)?.nodeId;
			if (typeof nodeId !== "string" || !ids.has(nodeId)) continue;
			if (runs.at(-1) !== nodeId) runs.push(nodeId);
		}
	}
	const current = runs.at(-1) ?? null;
	// A revisit (a→b→a) puts a in both visited and current; current wins at render.
	const visited = new Set(runs.slice(0, -1));
	return { current, visited };
}

import type { LhMessage } from "../native-messages.ts";

/** Same derivation over native messages; a dangling call still moves position. */
export function derivePlanStatusesLh(tree: PlanTree, messages: readonly LhMessage[]): DerivedPlanStatuses {
	const ids = new Set(tree.nodes.map((n) => n.id));
	const runs: string[] = [];
	for (const m of messages) {
		if ((m as { role?: string }).role !== "assistant") continue;
		const content = (m as { content?: unknown }).content;
		if (!Array.isArray(content)) continue;
		for (const block of content as Array<{ type?: string; name?: string; arguments?: unknown }>) {
			if (block.type !== "toolCall") continue;
			if (block.name !== "quiz" && block.name !== "explain") continue;
			const nodeId = (block.arguments as { nodeId?: unknown } | undefined)?.nodeId;
			if (typeof nodeId !== "string" || !ids.has(nodeId)) continue;
			if (runs.at(-1) !== nodeId) runs.push(nodeId);
		}
	}
	const current = runs.at(-1) ?? null;
	const visited = new Set(runs.slice(0, -1));
	return { current, visited };
}
