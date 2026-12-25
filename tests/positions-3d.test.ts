/**
 * The 3D view's separate layout ledger (approved 3D-graph plan,
 * 2026-12-07): GET/PUT /api/graph/positions-3d over
 * data/graph/positions-3d.json. Pins: the sanitizer keeps known ids with
 * three finite coordinates only (clamped); a commit replaces the 3D
 * ledger and NEVER touches the 2D one; reads filter ids the view no
 * longer has; a corrupt file reads as an empty ledger.
 *
 * Hermetic: LH_DATA_DIR → a temp dir before the first server import.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { before, describe, it } from "node:test";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pos3d-"));

type P3 = { x: number; y: number; z: number };
let sanitizePositions3D: (input: unknown, known: ReadonlySet<string>) => Record<string, P3>;
let commitPositions3D: (input: unknown) => Record<string, P3>;
let readPositions3D: () => Record<string, P3>;
let graphStore: typeof import("../src/store/graph.ts").graphStore;
let file3D: string;
let file2D: string;

before(async () => {
	({ sanitizePositions3D, commitPositions3D, readPositions3D } = await import("../src/server/commit-positions-3d.ts"));
	({ graphStore } = await import("../src/store/graph.ts"));
	file3D = path.join(process.env.LH_DATA_DIR!, "graph", "positions-3d.json");
	file2D = path.join(process.env.LH_DATA_DIR!, "graph", "positions.json");
	const node = (id: string) => ({ id, name: id, statement: `${id} statement`, aliases: [], createdAt: "2026-12-07T00:00:00.000Z", provenance: [] });
	graphStore.appendNode(node("n_a"));
	graphStore.appendNode(node("n_b"));
	graphStore.appendNode(node("n_c"));
	graphStore.appendChain({ id: "arg_1", premises: ["n_a", "n_b"], conclusion: "n_c", provenance: [], createdAt: "2026-12-07T00:00:00.000Z" });
});

describe("sanitizePositions3D", () => {
	const known = new Set(["a", "b", "c", "d"]);
	it("keeps known ids with three finite numbers, clamps, drops the rest", () => {
		assert.deepEqual(
			sanitizePositions3D(
				{
					a: { x: 1, y: 2, z: 3 },
					b: { x: 1, y: 2 }, // no z
					c: { x: 1, y: Number.NaN, z: 3 },
					d: { x: 5e9, y: -5e9, z: 0 },
					stranger: { x: 0, y: 0, z: 0 },
				},
				known,
			),
			{ a: { x: 1, y: 2, z: 3 }, d: { x: 1e6, y: -1e6, z: 0 } },
		);
	});
	it("non-object bodies sanitize to nothing", () => {
		for (const body of [null, 3, "x", [], undefined]) assert.deepEqual(sanitizePositions3D(body, known), {});
	});
});

describe("commitPositions3D / readPositions3D", () => {
	it("persists the derived view's world (propositions + arg_ nodes) and leaves the 2D ledger alone", () => {
		graphStore.writePositions({ n_a: { x: 9, y: 9 } });
		const before2D = fs.readFileSync(file2D, "utf8");
		const written = commitPositions3D({
			n_a: { x: 1, y: 2, z: 3 },
			n_b: { x: 4, y: 5, z: 6 },
			arg_1: { x: 2, y: 3, z: 4 },
			ghost: { x: 0, y: 0, z: 0 },
		});
		assert.deepEqual(Object.keys(written).sort(), ["arg_1", "n_a", "n_b"]);
		assert.deepEqual(JSON.parse(fs.readFileSync(file3D, "utf8")).positions, written);
		assert.equal(fs.readFileSync(file2D, "utf8"), before2D, "the 2D ledger is byte-identical");
	});

	it("an all-garbage commit writes nothing", () => {
		const before = fs.readFileSync(file3D, "utf8");
		assert.deepEqual(commitPositions3D({ ghost: { x: 1, y: 1, z: 1 } }), {});
		assert.equal(fs.readFileSync(file3D, "utf8"), before);
	});

	it("reads filter ids the view no longer has", () => {
		graphStore.writePositions3D({ n_a: { x: 1, y: 1, z: 1 }, gone: { x: 2, y: 2, z: 2 } });
		assert.deepEqual(readPositions3D(), { n_a: { x: 1, y: 1, z: 1 } });
	});

	it("a corrupt or malformed file reads as an empty ledger", () => {
		fs.writeFileSync(file3D, "{not json");
		assert.deepEqual(graphStore.readPositions3D(), {});
		fs.writeFileSync(file3D, JSON.stringify({ positions: { n_a: { x: 1, y: 2 } } }));
		assert.deepEqual(graphStore.readPositions3D(), {}, "a 2D-shaped entry is not a 3D position");
	});
});
