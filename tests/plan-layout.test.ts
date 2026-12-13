/**
 * The plan diagram adapter: PlanTree (+ statuses) → Mermaid flowchart text
 * → pele SVG. These pin the contract the plan views rely on: synthetic ids
 * (authoring ids never reach the flowchart grammar), titles that survive the
 * round trip, status classes, dimmed arrows, deterministic output, and the
 * owner's arrowhead.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { TextMeasurer } from "pele";
import {
	ARROW_HEAD,
	chartMeasure,
	chartTextMeasurer,
	MAX_LINE_EM,
	planToMermaid,
	renderPlanSvg,
} from "../components/plan-layout.ts";
import type { PlanNodeStatus } from "../src/core/contracts/plan.ts";

const PLAN = {
	nodes: [
		{ id: "a", title: "Alpha node" },
		{ id: "b", title: "Beta node" },
		{ id: "c", title: "Gamma node" },
	],
	edges: [
		{ from: "a", to: "b" },
		{ from: "b", to: "c" },
	],
};

const STATUSES = new Map<string, PlanNodeStatus>([
	["a", "visited"],
	["b", "current"],
	["c", "upcoming"],
]);

function render(plan = PLAN, statuses?: Map<string, PlanNodeStatus>, monochrome = false, padding = 0) {
	const source = planToMermaid(plan, statuses, monochrome);
	return { source, diagram: renderPlanSvg(source, { measurer: chartTextMeasurer, padding }) };
}

/** The text pele drew in a node, XML entities decoded (the inverse of its escaping). */
function labelOf(svg: string, id: string): string {
	const group = new RegExp(`<g class="pele-node[^"]*" data-id="${id}"[\\s\\S]*?</g>`).exec(svg);
	assert.ok(group, `node ${id} rendered`);
	const text = /<text[^>]*>([\s\S]*?)<\/text>/.exec(group[0]);
	assert.ok(text, `node ${id} has a label`);
	return text[1]!
		.replace(/<\/tspan>\s*<tspan[^>]*>/g, " ")
		.replace(/<[^>]+>/g, "")
		.replace(/&quot;/g, '"')
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}

describe("planToMermaid", () => {
	it("declares nodes with synthetic ids in plan order and routes only real edges", () => {
		const plan = {
			nodes: [{ id: "start", title: "Start" }, { id: "goal", title: "Goal" }],
			edges: [{ from: "start", to: "goal" }, { from: "ghost", to: "goal" }],
		};
		const source = planToMermaid(plan);
		assert.equal(
			source.text,
			["flowchart TB", '  n0["Start"]', '  n1["Goal"]', "  n0 --> n1", "  class n0,n1 upcoming"].join("\n"),
		);
		assert.deepEqual([...source.ids], [["start", "n0"], ["goal", "n1"]]);
	});

	it("maps statuses to classes: one class line per status, in a fixed order", () => {
		const source = planToMermaid(PLAN, STATUSES);
		assert.match(source.text, /^  class n0 visited$/m);
		assert.match(source.text, /^  class n1 current$/m);
		assert.match(source.text, /^  class n2 upcoming$/m);
	});

	it("monochrome assigns one class to every node and dims nothing", () => {
		const source = planToMermaid(PLAN, STATUSES, true);
		assert.match(source.text, /^  class n0,n1,n2 mono$/m);
		assert.doesNotMatch(source.text, /visited|current|upcoming/);
		assert.equal(source.dimEdges.size, 0);
	});

	it("dims every arrow with an upcoming end, and only those", () => {
		const statuses = new Map<string, PlanNodeStatus>([
			["a", "visited"],
			["b", "current"],
			["c", "upcoming"],
		]);
		const source = planToMermaid(PLAN, statuses);
		assert.deepEqual([...source.dimEdges], ["n1->n2"]);
		const covered = planToMermaid(PLAN, new Map([
			["a", "visited"],
			["b", "current"],
			["c", "visited"],
		]));
		assert.equal(covered.dimEdges.size, 0);
	});

	it("dims parallel copies of the same edge", () => {
		const plan = {
			nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }],
			edges: [{ from: "a", to: "b" }, { from: "a", to: "b" }],
		};
		const { diagram } = render(plan, new Map([["a", "visited"], ["b", "upcoming"]]));
		assert.equal((diagram.svg.match(/plan-edge-dim/g) ?? []).length, 2);
	});
});

describe("label round trip", () => {
	const TITLES = [
		"He said \"hi\"",
		"back\\slash and \\n literal",
		"brackets [x] and (y) and {z}",
		"pipe | and semicolon ; and hash #",
		"angle <b>bold?</b> & ampersand",
		"line1\nline2",
		"emoji 🚀 👨‍👩‍👧‍👦",
		"مرحبا بالعالم",
		"a --> b",
		"#quot; literal entity",
		"`code` title",
		"&nbsp; stays literal",
		"傅里叶变换的直观理解与实际应用",
		"x",
	];

	for (const title of TITLES) {
		it(`renders ${JSON.stringify(title)} unchanged`, () => {
			const { diagram } = render({ nodes: [{ id: "n", title }], edges: [] });
			assert.equal(labelOf(diagram.svg, "n0").replace(/\s+/g, " ").trim(), title.replace(/\s+/g, " ").trim());
		});
	}

	it("gives an empty title a no-break space so the box still renders", () => {
		const { diagram } = render({ nodes: [{ id: "n", title: "" }], edges: [] });
		assert.ok(diagram.width > 16, "a box was drawn");
		assert.equal(labelOf(diagram.svg, "n0"), "\u00a0");
	});
});

describe("renderPlanSvg", () => {
	it("is deterministic: same plan, same SVG bytes", () => {
		const first = render(PLAN, new Map(STATUSES));
		const second = render(structuredClone(PLAN), new Map(STATUSES));
		assert.equal(first.source.text, second.source.text);
		assert.equal(first.diagram.svg, second.diagram.svg);
		assert.equal(first.diagram.width, second.diagram.width);
		assert.equal(first.diagram.height, second.diagram.height);
	});

	it("wraps at MAX_LINE_EM × fontSize and every wrapped line fits", () => {
		const title = "Chain rule intuition and fluency for everyone in the room today";
		const { diagram } = render({ nodes: [{ id: "n", title }], edges: [] });
		const cap = MAX_LINE_EM * chartMeasure.fontSize;
		const lines = [...diagram.svg.matchAll(/<tspan[^>]*>(.*?)<\/tspan>/g)].map((m) => m[1]!);
		assert.ok(lines.length > 1, "the long title wrapped");
		for (const line of lines) assert.ok(chartMeasure.width(line) <= cap, `"${line}" fits ${cap}`);
	});

	it("pads the frame by the requested SVG units", () => {
		const tight = render(PLAN, STATUSES, false, 0).diagram;
		const padded = render(PLAN, STATUSES, false, 8).diagram;
		assert.equal(padded.width, tight.width + 16);
		assert.equal(padded.height, tight.height + 16);
	});

	it("draws the owner's arrowhead on every edge, never pele's triangle", () => {
		const { diagram } = render(PLAN, STATUSES);
		const markers = [...diagram.svg.matchAll(/<path class="pele-marker"[^>]*>/g)].map((m) => m[0]);
		assert.equal(markers.length, PLAN.edges.length);
		for (const marker of markers) {
			assert.ok(marker.includes(`d="${ARROW_HEAD}"`), "the house head");
			assert.match(marker, /transform="translate\([-\d.]+,[-\d.]+\) rotate\([-\d.]+\) scale\([\d.]+\) translate\(-50.2,-52\)"/);
			assert.doesNotMatch(marker, /d="M[\d.]+,?[\d.]*L/, "no triangle");
		}
	});

	it("names the diagram and drops pele's inline width cap", () => {
		const { diagram } = render();
		assert.match(diagram.svg, /^<svg aria-label="Plan diagram" /);
		assert.doesNotMatch(diagram.svg, /max-width:100%;height:auto/);
	});
});


// #671: the box must fit its text in WHATEVER the label renders in — the
// measurer IS the font. These run the same renderer with fonts the chart was
// never tuned on (pele measures and wraps with each).
describe("plan diagram fits any font (#671)", () => {
	const TITLES = [
		"Fitting is unidentifiable",
		"Correct step: condition on the response",
		"Two noise numbers: slip, guess",
		"Belief updates by Bayes' rule",
		"Item response theory (IRT) vs BKT",
		"Antidisestablishmentarianism and supercalifragilisticexpialidocious",
		"INTRODUCTION TO EIGENVALUES AND EIGENVECTORS",
		"傅里叶变换的直观理解与实际应用",
		"フーリエ変換、直感的な理解。応用編",
		"🚀 Launch 🎯 targets 📈 growth 👨‍👩‍👧‍👦 family",
		"Ünïcödé àccénts — naïve café façade",
		"x",
	];
	const graphemesOf = (s: string) => [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s)].map((g) => g.segment);
	const scaled = (base: number, width: (s: string) => number): TextMeasurer => ({
		width: (text, size) => width(text) * (size / base),
	});
	/** Monospace at 11px: every grapheme 6.6px (JetBrains Mono's advance). */
	const mono = scaled(11, (s) => graphemesOf(s).length * 6.6);
	/** CJK-aware: ideographs/kana full-width (1em), the rest like mono. */
	const cjk = scaled(11, (s) =>
		graphemesOf(s).reduce((w, g) => w + (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}、。「」]/u.test(g) ? 11 : 6.6), 0),
	);

	/** The lines pele drew for one node and the box it drew them in. */
	function drawn(svg: string, id: string): { lines: string[]; boxW: number; boxH: number } {
		const group = new RegExp(`<g class="pele-node[^"]*" data-id="${id}"[\\s\\S]*?</g>`).exec(svg);
		assert.ok(group, `node ${id} rendered`);
		const box = /<rect[^>]*width="([\d.]+)" height="([\d.]+)"/.exec(group[0]);
		assert.ok(box, `node ${id} has a box`);
		const text = /<text[^>]*>([\s\S]*?)<\/text>/.exec(group[0]);
		assert.ok(text, `node ${id} has a label`);
		const tspans = [...text[1]!.matchAll(/<tspan[^>]*>([\s\S]*?)<\/tspan>/g)].map((m) => m[1]!);
		const lines = (tspans.length ? tspans : [text[1]!]).map((line) =>
			line.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"),
		);
		return { lines, boxW: Number(box[1]), boxH: Number(box[2]) };
	}

	const one = (title: string, measurer: TextMeasurer, fontSize = 11) =>
		renderPlanSvg(planToMermaid({ nodes: [{ id: "n", title }], edges: [] }), { measurer, fontSize });

	for (const [name, measurer] of [["chart (Source Sans)", chartTextMeasurer], ["monospace", mono], ["CJK full-width", cjk]] as const) {
		it(`${name}: every line fits inside its box`, () => {
			for (const title of TITLES) {
				const { lines, boxW } = drawn(one(title, measurer).svg, "n0");
				for (const line of lines) {
					assert.ok(measurer.width(line, 11, 0) <= boxW + 1e-9, `"${line}" overflows box ${boxW} in ${name}`);
				}
			}
		});
	}

	it("keeps every character, in order (spaces aside)", () => {
		for (const title of TITLES) {
			for (const measurer of [chartTextMeasurer, mono, cjk]) {
				const { lines } = drawn(one(title, measurer).svg, "n0");
				assert.equal(lines.join("").replace(/\s+/g, ""), title.replace(/\s+/g, ""), `content changed for "${title}"`);
			}
		}
	});

	it("wide fonts wrap onto more lines instead of widening the box", () => {
		const title = "Fitting is unidentifiable";
		const sans = drawn(one(title, chartTextMeasurer).svg, "n0");
		const wide = drawn(one(title, mono).svg, "n0");
		assert.equal(sans.lines.length, 1);
		assert.ok(wide.lines.length > sans.lines.length, "the wide font wrapped");
		for (const line of wide.lines) assert.ok(mono.width(line, 11, 0) <= MAX_LINE_EM * 11 + 1e-9, `"${line}" stays within the cap`);
	});

	it("the line cap scales with the font size", () => {
		const title = "Chain rule intuition and fluency for everyone";
		const small = drawn(one(title, chartTextMeasurer, 11).svg, "n0");
		const big = drawn(one(title, scaled(11, (s) => chartMeasure.width(s)), 22).svg, "n0");
		assert.deepEqual(big.lines, small.lines, "same wrap at twice the size");
	});
});
