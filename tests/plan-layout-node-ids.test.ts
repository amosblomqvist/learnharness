/**
 * Plan ids are authoring data: a title like "func NewUser() *User" may
 * reasonably be keyed "constructor". The flowchart adapter maps every plan
 * id to a synthetic pele id (n0, n1, …), so ids naming Object.prototype
 * members are ordinary data in our own maps and never keys in a parser's
 * plain objects. This used to crash dagre layout; keep it pinned.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { chartTextMeasurer, planToMermaid, renderPlanSvg } from "../components/plan-layout.ts";
import type { PlanNodeStatus } from "../src/core/contracts/plan.ts";

const RESERVED_IDS = ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"];

const NODES = RESERVED_IDS.map((id) => ({ id, title: `Step ${id}` }));
const EDGES = RESERVED_IDS.slice(0, -1).map((id, index) => ({ from: id, to: RESERVED_IDS[index + 1]! }));

test("plan node ids that collide with Object.prototype keys render", () => {
	const statuses = new Map<string, PlanNodeStatus>(RESERVED_IDS.map((id, index) => [id, index === 0 ? "current" : "upcoming"]));
	const source = planToMermaid({ nodes: NODES, edges: EDGES }, statuses);
	assert.deepEqual([...source.ids.values()], RESERVED_IDS.map((_, index) => `n${index}`));
	const diagram = renderPlanSvg(source, { measurer: chartTextMeasurer });

	for (const id of RESERVED_IDS) {
		assert.match(diagram.svg, new RegExp(`<g class="pele-node[^"]*" data-id="${source.ids.get(id)}"`), `node for ${id}`);
	}
	assert.ok(diagram.width > 0);
	assert.ok(diagram.height > 0);
});

test("ordinary ids keep their dependency direction", () => {
	const source = planToMermaid({
		nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }],
		edges: [{ from: "a", to: "b" }],
	});
	const diagram = renderPlanSvg(source, { measurer: chartTextMeasurer });
	const y = (id: string) => {
		const match = new RegExp(`data-id="${id}" transform="translate\\([-\\d.]+,(-?[\\d.]+)\\)"`).exec(diagram.svg);
		assert.ok(match, `node ${id} positioned`);
		return Number(match[1]);
	};
	assert.ok(y("n1") > y("n0"), "the dependent node sits below its prerequisite");
});
