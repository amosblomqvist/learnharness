import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
const renderToStaticMarkup = (node: ReactNode) => renderMarkup(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PlanBlock, PlanPopup, type PopupMessage } from "../components/plan-block.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { DEFAULT_THEME } from "../src/core/themes.ts";
import type { PlanBlockData, PlanTree } from "../src/core/contracts.ts";

// Plan blocks: the frozen-snapshot rendering (full = borderless,
// column-filling, monochrome, capped at prose size) and the popup's LIVE
// status derivation, glow and dimmed arrows. Diagrams are pele flowcharts
// (components/plan-layout.ts); their geometry is pinned in
// tests/plan-layout.test.ts, this file pins the React wiring.

const CHAIN: PlanTree = {
	nodes: [
		{ id: "a", title: "Alpha node" },
		{ id: "b", title: "Beta node" },
		{ id: "c", title: "Gamma node" },
	],
	edges: [
		{ from: "a", to: "b" },
		{ from: "b", to: "c" },
	],
	version: 1,
};

/** The class list of one rendered node group. */
function nodeClasses(html: string, id: string): string {
	const match = new RegExp(`<g class="(pele-node[^"]*)" data-id="${id}"`).exec(html);
	assert.ok(match, `node ${id} rendered`);
	return match[1]!;
}

describe("plan block render", () => {
	it("full block: borderless, column-filling, monochrome, capped at the prose size", () => {
		const data: PlanBlockData = {
			kind: "full",
			at: "2026-09-09T12:00:00Z",
			current: null,
			nodes: [
				{ id: "a", title: "Alpha node", status: "visited" },
				{ id: "b", title: "Beta node", status: "upcoming" },
			],
			edges: [{ from: "a", to: "b" }],
		};
		const html = renderToStaticMarkup(<PlanBlock data={data} onOpen={() => {}} />);
		assert.match(html, /data-testid="plan-block-full"/);
		// Borderless: the trigger carries no border/rounded chrome.
		assert.ok(!/data-testid="plan-block-full"[^>]*border/.test(html), "no wrapping chrome");
		// The holder fills the column; the svg scales to it.
		assert.match(html, /data-testid="plan-diagram"[^>]*class="plan-diagram block w-full mx-auto"/);
		// The cap: extent × prose size / label size, so node text never
		// renders past the chat's reading size (owner, plan-graph round 1).
		assert.match(html, /max-width:148\.36px/); // 102 × 16 / 11
		assert.match(html, /<svg aria-label="Plan diagram"/);
		assert.match(html, /class="pele pele-flowchart"/);
		// The in-chat block is monochrome: statuses never show in the
		// transcript, so every node is "mono" and none carries a status.
		assert.equal(nodeClasses(html, "n0"), "pele-node pele-shape-rect mono");
		assert.equal(nodeClasses(html, "n1"), "pele-node pele-shape-rect mono");
		assert.doesNotMatch(html, /pele-node[^"]*(visited|current|upcoming)/);
		assert.ok(!/stroke-white|fill-white/.test(html), "no hardcoded white ink");
		assert.ok(html.includes('aria-label="Open the full plan"'), "the trigger names itself");

		const big = renderToStaticMarkup(
			<AppearanceProvider initialAppearance={{ proseFontSize: 20 }} initialTheme={DEFAULT_THEME}>
				<PlanBlock data={data} onOpen={() => {}} />
			</AppearanceProvider>,
		);
		assert.match(big, /max-width:185\.45px/); // 102 × 20 / 11
	});
});

describe("plan popup (live derivation)", () => {
	function messages(): PopupMessage[] {
		return [
			{
				parts: [
					{
						type: "tool-plan_init",
						state: "output-available",
						output: { ok: true, tree: CHAIN },
					},
				],
			},
			{
				parts: [
					{
						type: "tool-quiz",
						state: "output-available",
						input: { nodeId: "a" },
						output: { correct: true },
					},
				],
			},
			{
				parts: [
					{
						type: "tool-quiz",
						state: "input-available",
						input: { nodeId: "b" },
					},
				],
			},
		];
	}

	it("derives statuses at click time: latest tagged call → current, earlier → visited", () => {
		const html = renderToStaticMarkup(<PlanPopup messages={messages()} onClose={() => {}} />);
		assert.match(html, /data-testid="plan-popup"/);
		assert.equal(nodeClasses(html, "n0"), "pele-node pele-shape-rect visited");
		assert.equal(nodeClasses(html, "n1"), "pele-node pele-shape-rect current");
		assert.equal(nodeClasses(html, "n2"), "pele-node pele-shape-rect upcoming");
		// Arrows into not-yet-visited nodes are grayed out (owner, round 6).
		assert.match(html, /<g class="pele-edge plan-edge-dim" data-id="L_n1_n2_0">/);
		assert.match(html, /<g class="pele-edge" data-id="L_n0_n1_0">/);
		// No top-left flash: at static render settled=false, so the diagram
		// wrapper paints at opacity 0 — the fit runs in an effect AFTER the
		// first paint and the chart would otherwise flash at the initial
		// top-left zoom:1 state for a frame (owner report, 2026-09-19;
		// transition-gating alone didn't hide it).
		assert.match(html, /opacity: ?0[;,}]/, "diagram hidden until the first fit applies");
	});

	it("uses the named host cover without a visible heading or inner canvas box", () => {
		const html = renderToStaticMarkup(<PlanPopup messages={messages()} onClose={() => {}} />);
		assert.match(html, /role="region" aria-label="The full plan"/);
		assert.match(html, /data-page-surface-frame=""/);
		assert.doesNotMatch(html, /(?:>The plan<|live — statuses derive from your check outcomes)/);
		const viewport = /<div [^>]*data-plan-viewport=""[^>]*>/.exec(html)?.[0];
		assert.ok(viewport);
		assert.doesNotMatch(viewport, /\b(?:rounded\S*|border\S*)\b/);
		assert.match(html, /Drag to pan · scroll to zoom/);
		for (const label of ["Close", "Zoom out", "Fit plan to screen", "Zoom in"]) {
			assert.equal(html.split(`aria-label="${label}"`).length - 1, 1);
		}
	});

	it("dims an arrow when EITHER end is gray — white needs both ends white (owner, 2026-09-26)", () => {
		// x upcoming → y visited: the OLD target-only rule painted this
		// white; the new rule keeps it gray. y → z (visited → current)
		// stays white: BOTH ends white.
		const tree: PlanTree = {
			nodes: [
				{ id: "x", title: "Gray origin" },
				{ id: "y", title: "Covered middle" },
				{ id: "z", title: "Covered latest" },
			],
			edges: [
				{ from: "x", to: "y" },
				{ from: "y", to: "z" },
			],
			version: 1,
		};
		const msgs: PopupMessage[] = [
			{ parts: [{ type: "tool-plan_init", state: "output-available", output: { ok: true, tree } }] },
			{ parts: [{ type: "tool-quiz", state: "output-available", input: { nodeId: "y" }, output: { correct: true } }] },
			{ parts: [{ type: "tool-quiz", state: "output-available", input: { nodeId: "z" }, output: { correct: true } }] },
		];
		const html = renderToStaticMarkup(<PlanPopup messages={msgs} onClose={() => {}} />);
		assert.equal(nodeClasses(html, "n0"), "pele-node pele-shape-rect upcoming");
		assert.equal(nodeClasses(html, "n1"), "pele-node pele-shape-rect visited");
		assert.equal(nodeClasses(html, "n2"), "pele-node pele-shape-rect current");
		const dim = [...html.matchAll(/<g class="pele-edge plan-edge-dim" data-id="L_([^"]+)">/g)].map((m) => m[1]);
		assert.deepEqual(dim, ["n0_n1_0"], "only the gray-origin edge dims");
	});

	it("renders the empty state when the session has no plan", () => {
		const html = renderToStaticMarkup(<PlanPopup messages={[{ parts: [] }]} onClose={() => {}} />);
		assert.match(html, /No plan in this session yet\./);
	});
});