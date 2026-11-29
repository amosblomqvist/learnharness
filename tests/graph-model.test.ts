import assert from "node:assert/strict";
import { test } from "node:test";
import { buildGraphModel, degree, fadeFor, groupLinks, hops, lineage, litArgs } from "../components/graph/graph-model.ts";

const prop = (id: string) => ({ id, name: id.toUpperCase(), statement: `Statement ${id}`, aliases: [], createdAt: "", provenance: [] });
const chain = (id: string, premises: string[], conclusion: string) => ({ id, premises, conclusion, provenance: [], createdAt: "" });

// a → b; (b, c) → d; d → e. f is unrelated. n came only from notes.
const snap = {
	propositions: ["a", "b", "c", "d", "e", "f", "n"].map(prop),
	chains: [chain("x1", ["a"], "b"), chain("x2", ["b", "c"], "d"), chain("x3", ["d"], "e")],
	sessions: { s1: "Gradient descent", s2: "Hash tables" },
	fileSources: { src_1: "/notes/linear-algebra.md" },
	nodeSessions: { a: ["s1"], b: ["s1", "s2"], c: ["s1"], d: ["s1"], e: ["s1"], f: ["s2"], n: ["src_1"] },
};

test("claims group by their first lesson, notes-only claims by file name", () => {
	const m = buildGraphModel(snap);
	assert.deepEqual(m.byId.get("b")!.group, ["Gradient descent"]);
	assert.deepEqual(m.byId.get("f")!.group, ["Hash tables"]);
	assert.deepEqual(m.byId.get("n")!.group, ["linear-algebra.md"]);
	assert.deepEqual(m.byId.get("n")!.sessions, []);
	assert.deepEqual(m.byId.get("n")!.files, ["src_1"]);
	assert.deepEqual(m.groups.map((g) => [g.name, g.members.length]), [["Gradient descent", 5], ["Hash tables", 1], ["linear-algebra.md", 1]]);
});

test("lineage and hops follow the chain, joint premises included", () => {
	const m = buildGraphModel(snap);
	const { up, down } = lineage(m, "d");
	assert.deepEqual([...up].sort(), ["a", "b", "c"]);
	assert.deepEqual([...down], ["e"]);
	const h = hops(m, "d");
	assert.deepEqual(Object.fromEntries(h), { d: 0, b: 1, c: 1, e: 1, a: 2 });
	assert.equal(h.has("f"), false);
	const lit = litArgs(m, "d", h);
	assert.deepEqual(Object.fromEntries(lit), { x1: 2, x2: 1, x3: 1 });
	assert.equal(degree(m, "b"), 2);
});

test("hops does not light a premise's other conclusions", () => {
	// c is a premise of d; asking from e must not light c's siblings beyond the chain.
	const m = buildGraphModel({ ...snap, chains: [...snap.chains, chain("x4", ["c"], "f")] });
	const h = hops(m, "e");
	assert.equal(h.has("f"), false);
	assert.equal(h.get("c"), 2);
});

test("cycles terminate", () => {
	const m = buildGraphModel({ ...snap, chains: [chain("y1", ["a"], "b"), chain("y2", ["b"], "a")] });
	const { up, down } = lineage(m, "a");
	assert.deepEqual([...up], ["b"]);
	assert.deepEqual([...down], ["b"]);
	assert.deepEqual(Object.fromEntries(hops(m, "a")), { a: 0, b: 1 });
});

test("fade steps and floor", () => {
	assert.equal(fadeFor(0), 1);
	assert.equal(fadeFor(1), 0.82);
	assert.equal(fadeFor(9), 0.28);
	assert.equal(fadeFor(undefined), 0.07);
});

test("group links count arguments crossing groups", () => {
	const m = buildGraphModel({ ...snap, chains: [...snap.chains, chain("x5", ["f"], "a")] });
	const gd = m.groups.find((g) => g.name === "Gradient descent")!;
	const { buildsOn, usedBy } = groupLinks(m, gd);
	assert.deepEqual(buildsOn.map(([g, n]) => [g.name, n]), [["Hash tables", 1]]);
	assert.deepEqual(usedBy, []);
});

test("chains naming a missing claim are dropped", () => {
	const m = buildGraphModel({ ...snap, chains: [chain("z", ["a", "gone"], "b")] });
	assert.equal(m.args.length, 0);
});
