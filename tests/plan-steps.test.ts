import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planSteps } from "../components/plan-steps.ts";
import type { PlanTree } from "../src/core/index.ts";

const tree = (ids: string[], edges: [string, string][]): PlanTree => ({
	nodes: ids.map((id) => ({ id, title: id.toUpperCase() })),
	edges: edges.map(([from, to]) => ({ from, to })),
	version: 1,
});

describe("planSteps — the plan as a numbered list", () => {
	it("orders a chain and carries statuses", () => {
		const steps = planSteps(tree(["a", "b", "c"], [["a", "b"], ["b", "c"]]), { current: "b", visited: new Set(["a"]) });
		assert.deepEqual(steps.map((s) => [s.index, s.id, s.status, s.title]), [
			[1, "a", "visited", "A"],
			[2, "b", "current", "B"],
			[3, "c", "upcoming", "C"],
		]);
	});

	it("lists every node of a branching DAG once, after its prerequisites", () => {
		const t = tree(["d", "c", "b", "a"], [["a", "c"], ["b", "c"], ["c", "d"]]);
		const ids = planSteps(t, { current: null, visited: new Set() }).map((s) => s.id);
		assert.deepEqual([...ids].sort(), ["a", "b", "c", "d"]);
		for (const [from, to] of [["a", "c"], ["b", "c"], ["c", "d"]]) assert.ok(ids.indexOf(from!) < ids.indexOf(to!), `${from} before ${to}`);
		assert.deepEqual(ids, ["b", "a", "c", "d"], "ties follow the tree's node order");
	});

	it("never drops nodes caught in a cycle and ignores unknown endpoints", () => {
		const ids = planSteps(tree(["a", "b", "c"], [["a", "b"], ["b", "a"], ["x", "c"]]), { current: null, visited: new Set() }).map((s) => s.id);
		assert.deepEqual(ids, ["c", "a", "b"]);
	});

	it("an empty plan is an empty list", () => {
		assert.deepEqual(planSteps(tree([], []), { current: null, visited: new Set() }), []);
	});
});
