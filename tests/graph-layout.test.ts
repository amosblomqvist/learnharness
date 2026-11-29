import assert from "node:assert/strict";
import { test } from "node:test";
import { buildGraphModel } from "../components/graph/graph-model.ts";
import { createSimulation, groupAnchors, layoutGraph } from "../components/graph/graph-layout.ts";

test("group anchors are deterministic and spread apart", () => {
	const groups = Array.from({ length: 12 }, (_, i) => ({ key: `g${i}`, size: 12 - i }));
	const a = groupAnchors(groups, 1000, 800);
	const b = groupAnchors([...groups].reverse(), 1000, 800);
	assert.deepEqual([...a.entries()].sort(), [...b.entries()].sort());
	const pts = [...a.values()];
	for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
		assert.ok(Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y) > 60, `anchors ${i} and ${j} too close`);
	}
	assert.deepEqual(a.get("g0"), { x: 500, y: 400 }, "the largest group sits in the middle");
});

test("one junction per multi-premise argument, arrows only into conclusions", () => {
	const prop = (id: string) => ({ id, name: id, statement: id, aliases: [], createdAt: "", provenance: [] });
	const chain = (id: string, premises: string[], conclusion: string) => ({ id, premises, conclusion, provenance: [], createdAt: "" });
	const model = buildGraphModel({
		propositions: ["a", "b", "c", "d"].map(prop),
		chains: [chain("x1", ["a"], "b"), chain("x2", ["b", "c"], "d")],
		sessions: { s: "Lesson" }, fileSources: {}, nodeSessions: { a: ["s"], b: ["s"], c: ["s"], d: ["s"] },
	});
	const { nodes, links } = layoutGraph(model);
	assert.deepEqual(nodes.filter((n) => n.kind === "junction").map((n) => n.id), ["j:x2"]);
	assert.deepEqual(links.filter((l) => l.arrow).map((l) => `${l.source}->${l.target}`), ["a->b", "j:x2->d"]);
	const sim = createSimulation(nodes, links, groupAnchors([{ key: "Lesson", size: 4 }], 800, 600));
	sim.tick(50);
	for (const n of nodes) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y));
});

test("subgroups anchor around their own top-level group", async () => {
	const { hierarchicalAnchors } = await import("../components/graph/graph-layout.ts");
	const g = (path: string[], n: number) => ({ key: path.join("\u0000"), path, name: path.at(-1)!, depth: path.length, members: Array.from({ length: n }, (_, i) => `${path.join("-")}${i}`) });
	const groups = [g(["CS"], 60), g(["Math"], 40), g(["CS", "DB"], 30), g(["CS", "Arch"], 20), g(["CS", "SE"], 10), g(["Math", "Stats"], 40)];
	const a = hierarchicalAnchors(groups);
	const d = (p: string, q: string) => Math.hypot(a.get(p)!.x - a.get(q)!.x, a.get(p)!.y - a.get(q)!.y);
	for (const sub of ["CS\u0000DB", "CS\u0000Arch", "CS\u0000SE"]) assert.ok(d(sub, "CS") < d(sub, "Math"), `${sub} sits nearer CS`);
	assert.ok(d("Math\u0000Stats", "Math") < d("Math\u0000Stats", "CS"));
});
