import type { DerivedPlanStatuses, PlanTree } from "@/src/core";

export type PlanStep = {
	id: string;
	title: string;
	status: "visited" | "current" | "upcoming";
	/** 1-based position in the list. */
	index: number;
};

/** The plan as an ordered list: every node exactly once, each after all of
 *  its prerequisites (Kahn's algorithm), ties broken by the tree's own node
 *  order. Edges to unknown nodes are ignored; a cycle's leftovers append in
 *  node order so nothing is ever dropped. */
export function planSteps(tree: PlanTree, statuses: DerivedPlanStatuses): PlanStep[] {
	const order = new Map(tree.nodes.map((n, i) => [n.id, i]));
	const indegree = new Map(tree.nodes.map((n) => [n.id, 0]));
	const next = new Map<string, string[]>(tree.nodes.map((n) => [n.id, []]));
	for (const e of tree.edges) {
		if (!order.has(e.from) || !order.has(e.to) || e.from === e.to) continue;
		next.get(e.from)!.push(e.to);
		indegree.set(e.to, indegree.get(e.to)! + 1);
	}
	const ready = tree.nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id);
	const out: string[] = [];
	const placed = new Set<string>();
	while (ready.length > 0) {
		ready.sort((a, b) => order.get(a)! - order.get(b)!);
		const id = ready.shift()!;
		out.push(id);
		placed.add(id);
		for (const to of next.get(id)!) {
			const left = indegree.get(to)! - 1;
			indegree.set(to, left);
			if (left === 0) ready.push(to);
		}
	}
	for (const n of tree.nodes) if (!placed.has(n.id)) out.push(n.id);
	const title = new Map(tree.nodes.map((n) => [n.id, n.title]));
	return out.map((id, i) => ({
		id,
		title: title.get(id) ?? id,
		status: statuses.current === id ? "current" : statuses.visited.has(id) ? "visited" : "upcoming",
		index: i + 1,
	}));
}
