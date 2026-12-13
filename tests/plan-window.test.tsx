import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PlanMarginalia, planExists } from "../components/plan-window.tsx";
import type { PopupMessage } from "../components/plan-block.tsx";
import type { PlanTree } from "../src/core/contracts.ts";

// The plan marginalia: the bare diagram in the dock band's right flank —
// full plan (padded frame, meet-fit), statuses + glow live by derivation,
// nothing until a tree exists. Positioning and fade live in DockOverlay.

const CHAIN: PlanTree = {
	nodes: [
		{ id: "a", title: "Alpha" },
		{ id: "b", title: "Beta" },
		{ id: "c", title: "Gamma" },
	],
	edges: [
		{ from: "a", to: "b" },
		{ from: "b", to: "c" },
	],
	version: 1,
};

/** A transcript with a successful plan_init (carrying `tree`) and
 *  optionally tagged quiz calls. */
function transcript(tree: PlanTree, taggedNodeIds: string[] = []): PopupMessage[] {
	return [
		{ id: "m1", role: "user", parts: [] } as never,
		{
			id: "m2",
			role: "assistant",
			parts: [{ type: "tool-plan_init", state: "output-available", output: { ok: true, tree } }],
		} as never,
		...taggedNodeIds.map((nodeId, index) => ({
			id: `q${index}`,
			role: "assistant",
			parts: [{ type: "tool-quiz", state: "input-available", input: { nodeId } }],
		}) as never),
	];
}

function nodeClasses(html: string, id: string): string {
	const match = new RegExp(`<g class="(pele-node[^"]*)" data-id="${id}"`).exec(html);
	assert.ok(match, `node ${id} rendered`);
	return match[1]!;
}

describe("planExists", () => {
	it("false without a tree — the phantom-click gate (owner report, 2026-10-01)", () => {
		// A JSX element is always truthy; the WRAPPER must gate on real
		// presence or an invisible clickable button sits in the flank.
		assert.equal(planExists([]), false);
		assert.equal(planExists(transcript({ nodes: [], edges: [], version: 0 })), false);
	});

	it("true once the transcript holds a plan tree", () => {
		assert.equal(planExists(transcript(CHAIN)), true);
	});
});

describe("PlanMarginalia render", () => {
	it("renders nothing until a tree exists", () => {
		assert.equal(renderToStaticMarkup(<PlanMarginalia messages={[]} />), "");
	});

	it("renders the FULL plan (padded frame), meet-fitted into the band", () => {
		const html = renderToStaticMarkup(<PlanMarginalia messages={transcript(CHAIN)} />);
		// The viewBox covers the whole graph plus the glow-clearing pad
		// (MARGIN_PAD = GRAPH_PAD + 16 = 24) — pinned against a known-good
		// render, never the retired window's 2:1 crop.
		assert.match(html, /<svg[^>]*viewBox="0 0 120 267"/);
		assert.ok(!/viewBox="-?\d+(\.\d+)? -?\d+(\.\d+)? 360 180"/.test(html), "the windowed viewBox is retired");
		// Meet-fit mode: the holder fills the band box, letting
		// preserveAspectRatio contain the diagram in the flank.
		assert.match(html, /data-testid="plan-diagram"[^>]*class="plan-diagram block plan-fill h-full w-full mx-auto"/);
	});

	it("glows the current node and dims the not-yet-visited (live statuses)", () => {
		const html = renderToStaticMarkup(<PlanMarginalia messages={transcript(CHAIN, ["b"])} />);
		// The current node carries the class the glow CSS targets…
		assert.equal(nodeClasses(html, "n1"), "pele-node pele-shape-rect current");
		assert.equal(nodeClasses(html, "n0"), "pele-node pele-shape-rect upcoming");
		// …and every arrow touching an upcoming node is dimmed.
		const dim = [...html.matchAll(/<g class="pele-edge plan-edge-dim" data-id="L_([^"]+)">/g)].map((m) => m[1]);
		assert.deepEqual(dim, ["n0_n1_0", "n1_n2_0"]);
	});
});

// ─── A real plan ────────────────────────────────────────────────────────────
// The owner's REAL linear-algebra plan (chat_mv19m6xe, plan_init's mermaid
// parsed to nodes/edges — golden fixtures use real data, owner ruling
// 2026-10-10). Pinned dimensions catch a pele layout change: the plan must
// stay readable at this size.
const LINEAR_ALGEBRA_NODES = [
	{ id: "vector-space-axioms", title: "What a vector space is" },
	{ id: "span-basis-dimension", title: "Span, basis, dimension" },
	{ id: "matrix-as-map", title: "Matrices as maps" },
	{ id: "elimination-rank", title: "Elimination exposes rank" },
	{ id: "determinant-volume", title: "Det as volume scaling" },
	{ id: "orthogonality-complements", title: "Orthogonality and complements" },
	{ id: "projection-theorem", title: "The projection theorem" },
	{ id: "transpose-adjoint", title: "The transpose as bridge" },
	{ id: "normal-equations", title: "Least squares, normal equations" },
	{ id: "eigen-diagonalization", title: "Eigenvectors as coordinates" },
	{ id: "spectral-theorem", title: "The spectral theorem" },
	{ id: "pca-synthesis", title: "Goal: PCA and least-squares derivations" },
];
const LINEAR_ALGEBRA_EDGES = [
	{ from: "span-basis-dimension", to: "matrix-as-map" },
	{ from: "matrix-as-map", to: "elimination-rank" },
	{ from: "matrix-as-map", to: "determinant-volume" },
	{ from: "matrix-as-map", to: "orthogonality-complements" },
	{ from: "span-basis-dimension", to: "orthogonality-complements" },
	{ from: "orthogonality-complements", to: "projection-theorem" },
	{ from: "orthogonality-complements", to: "transpose-adjoint" },
	{ from: "matrix-as-map", to: "transpose-adjoint" },
	{ from: "projection-theorem", to: "normal-equations" },
	{ from: "transpose-adjoint", to: "normal-equations" },
	{ from: "matrix-as-map", to: "normal-equations" },
	{ from: "determinant-volume", to: "eigen-diagonalization" },
	{ from: "matrix-as-map", to: "eigen-diagonalization" },
	{ from: "span-basis-dimension", to: "eigen-diagonalization" },
	{ from: "eigen-diagonalization", to: "spectral-theorem" },
	{ from: "transpose-adjoint", to: "spectral-theorem" },
	{ from: "orthogonality-complements", to: "spectral-theorem" },
	{ from: "spectral-theorem", to: "pca-synthesis" },
	{ from: "normal-equations", to: "pca-synthesis" },
];

describe("a real plan", () => {
	const tree: PlanTree = { nodes: LINEAR_ALGEBRA_NODES, edges: LINEAR_ALGEBRA_EDGES, version: 1 };

	it("lays out every box and every arrow at pinned dimensions", () => {
		const html = renderToStaticMarkup(<PlanMarginalia messages={transcript(tree)} />);
		assert.equal((html.match(/<g class="pele-node /g) ?? []).length, LINEAR_ALGEBRA_NODES.length);
		assert.equal((html.match(/<path class="pele-marker"/g) ?? []).length, LINEAR_ALGEBRA_EDGES.length);
		assert.match(html, /<svg[^>]*viewBox="0 0 829 619"/); // 781×571 graph + 2×24 pad
	});
});
