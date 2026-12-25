/**
 * The 3D layout engine (core/layout-3d.ts — approved 3D-graph plan,
 * 2026-12-07): the 2D force set lifted into three dimensions. Pins the
 * properties the plan promised: deterministic; the first open grows out
 * of the 2D layout (x kept, y flipped to Y-up, a real depth spread);
 * later opens EVOLVE from the 3D ledger (anchored nodes stay put, new
 * nodes land near their neighbors, orphans on a rim sphere); and the
 * depth modes mean level PLANES (vertical) and level SHELLS (radial),
 * with the orphan rule intact.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	createGraphSimulation3D,
	incrementalLayout3D,
	seedDepth,
	type LayoutNode3D,
} from "../src/core/layout-3d.ts";
import type { Position, Position3D } from "../src/core/contracts.ts";

const edge = (from: string, to: string) => ({ from, to });
const ids = (...xs: string[]) => xs.map((id) => ({ id }));
const dist = (a: Position3D, b: Position3D) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

describe("incrementalLayout3D — first open (empty 3D ledger)", () => {
	const nodes = ids("a", "b", "c", "d", "e", "f");
	const edges = [edge("a", "b"), edge("b", "c"), edge("c", "d"), edge("d", "e"), edge("e", "f")];
	const seed2D = new Map<string, Position>([
		["a", { x: -100, y: 0 }],
		["b", { x: -60, y: 10 }],
		["c", { x: -20, y: -10 }],
		["d", { x: 20, y: 10 }],
		["e", { x: 60, y: -10 }],
		["f", { x: 100, y: 0 }],
	]);

	it("is deterministic and returns finite 3D positions for every node", () => {
		const first = incrementalLayout3D(nodes, edges, new Map(), seed2D);
		const second = incrementalLayout3D(nodes, edges, new Map(), seed2D);
		assert.equal(first.size, nodes.length);
		for (const [id, p] of first) {
			assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), `finite ${id}`);
			assert.deepEqual(p, second.get(id), `deterministic ${id}`);
		}
	});

	it("grows out of the 2D layout: the x order survives and the cloud has real depth", () => {
		const out = incrementalLayout3D(nodes, edges, new Map(), seed2D);
		// The chain was laid out left→right in 2D; the 3D settle starts
		// from those spots, so the ends stay on their sides.
		assert.ok(out.get("a")!.x < out.get("f")!.x, "the 2D left/right arrangement carries over");
		const zs = [...out.values()].map((p) => p.z);
		assert.ok(Math.max(...zs) - Math.min(...zs) > 5, "not a flat sheet");
	});

	it("seeds depth deterministically within ±radius", () => {
		for (const id of ["a", "node_x", "arg_123"]) {
			const z = seedDepth(id, 50);
			assert.equal(z, seedDepth(id, 50));
			assert.ok(Math.abs(z) <= 50);
		}
		assert.notEqual(seedDepth("a", 50), seedDepth("b", 50));
	});

	it("scatters nodes the 2D ledger lacks too (never NaN, never all at the origin)", () => {
		const out = incrementalLayout3D(ids("p", "q", "r"), [edge("p", "q")], new Map(), new Map());
		const pts = [...out.values()];
		for (const p of pts) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
		assert.ok(pts.some((p) => Math.hypot(p.x, p.y, p.z) > 1));
	});
});

describe("incrementalLayout3D — later opens (evolve from the 3D ledger)", () => {
	const nodes = ids("a", "b", "c", "d");
	const edges = [edge("a", "b"), edge("b", "c"), edge("c", "d"), edge("d", "a")];
	const settled = incrementalLayout3D(nodes, edges, new Map(), new Map([
		["a", { x: -40, y: -40 }],
		["b", { x: 40, y: -40 }],
		["c", { x: 40, y: 40 }],
		["d", { x: -40, y: 40 }],
	]));

	it("anchored nodes barely move when nothing changed", () => {
		const again = incrementalLayout3D(nodes, edges, settled, new Map());
		for (const n of nodes) {
			assert.ok(dist(again.get(n.id)!, settled.get(n.id)!) < 5, `${n.id} stays recognizable`);
		}
	});

	it("a new node lands near its positioned neighbor; an orphan lands on the rim", () => {
		const grown = incrementalLayout3D(
			[...nodes, { id: "new" }, { id: "lonely" }],
			[...edges, edge("a", "new")],
			settled,
			new Map(),
		);
		const a = grown.get("a")!;
		const center = [...nodes].reduce(
			(acc, n) => {
				const p = grown.get(n.id)!;
				return { x: acc.x + p.x / nodes.length, y: acc.y + p.y / nodes.length, z: acc.z + p.z / nodes.length };
			},
			{ x: 0, y: 0, z: 0 },
		);
		const coreR = Math.max(...nodes.map((n) => dist(grown.get(n.id)!, center)));
		assert.ok(dist(grown.get("new")!, a) < coreR * 2, "the linked newcomer joins its neighbor");
		assert.ok(dist(grown.get("lonely")!, center) > coreR, "the orphan sits outside the core");
	});
});

describe("createGraphSimulation3D — depth modes", () => {
	// A three-level chain plus one orphan: depth 0 → 1 → 2.
	const build = (mode: "vertical" | "radial") => {
		const nodes: LayoutNode3D[] = [
			{ id: "base", x: 10, y: 5, z: -8 },
			{ id: "mid", x: -12, y: -3, z: 6 },
			{ id: "top", x: 4, y: -9, z: 12 },
			{ id: "orphan", x: 30, y: 30, z: 30 },
		];
		const sim = createGraphSimulation3D(nodes, [edge("base", "mid"), edge("mid", "top")], {
			gravity: { x: 0, y: 0, z: 0, strength: 0.1 },
			depthAnchor: { mode, strength: 0.9, spacing: 80, baseRadius: 60, center: { x: 0, y: 0, z: 0 } },
		});
		for (let i = 0; i < 400; i++) sim.tick();
		return new Map(nodes.map((n) => [n.id, n]));
	};

	it("vertical: each level is a horizontal plane, foundations at the bottom (Y-up)", () => {
		const n = build("vertical");
		const y = (id: string) => n.get(id)!.y!;
		assert.ok(y("base") < y("mid") && y("mid") < y("top"), "arrows point up");
		assert.ok(Math.abs(y("base") - 0) < 15, "level 0 sits on its plane");
		assert.ok(Math.abs(y("mid") - 80) < 15, "level 1 one spacing above");
		assert.ok(Math.abs(y("top") - 160) < 15, "level 2 two spacings above");
	});

	it("radial: each level is a sphere shell, foundations at the core", () => {
		const n = build("radial");
		const r = (id: string) => Math.hypot(n.get(id)!.x!, n.get(id)!.y!, n.get(id)!.z!);
		assert.ok(r("base") < r("mid") && r("mid") < r("top"), "shells grow outward with depth");
		assert.ok(Math.abs(r("base") - 60) < 20, "level 0 on the base shell");
		assert.ok(Math.abs(r("top") - 220) < 25, "level 2 two spacings out");
	});

	it("the orphan rule: an unconnected node is exempt from the level planes", () => {
		const n = build("vertical");
		// Pulled by gravity in x/z only (y belongs to the levels) and by
		// nothing in y: its y never snaps onto level 0's plane.
		assert.ok(Math.abs(n.get("orphan")!.y! - 0) > 10, "the orphan keeps its own height");
	});
});
