/**
 * PLAN DIAGRAM ADAPTER — the plan tree as a Mermaid flowchart, laid out and
 * drawn by pele (the chat diagrams' renderer). Pure: no DOM, no React.
 * Shared by the in-chat block, the popup and the dock marginalia
 * (components/plan-block.tsx, components/plan-window.tsx).
 *
 * Usage: `planToMermaid(plan, statuses)` turns the tree into flowchart
 * source with synthetic node ids and per-status classes;
 * `renderPlanSvg(source, options)` renders it. The caller owns the font:
 * before mount it passes `chartTextMeasurer` (a per-character-class estimate
 * of Source Sans 3 at 11px) so SSR and hydration agree, after mount the real
 * prose font family so pele measures with canvas (#671: labels wrap with the
 * font the text actually draws in).
 *
 * Words never split: pele wraps at the line cap but leaves a word wider than
 * it on one line, widening its box.
 *
 * Does NOT promise: the old dagre coordinates or the custom bezier skins.
 * Pele has its own layered layout and basis curves; the plan view keeps its
 * own colors, rectangular boxes and arrowhead through the post-pass here and
 * the plan-scoped CSS in app/globals.css.
 *
 * KNOWN LOOK DELTAS (intentional; documented here so they are not silently
 * reverted to dagre):
 *   - Box sizing: pele hugs the label with its own padding and has no 96px
 *     minimum (NODE_W_MIN), so short titles get narrower boxes: a 2-node
 *     block 96×136 → 86×130, a 3-node chain 96×228 → 72×219.
 *   - Height: pele's line metrics and rank spacing grow tall plans: the real
 *     12-node linear-algebra plan 776×504 → 781×571 (+13% height).
 *   - Edges: pele routes its own way (orthogonal stubs at the ports,
 *     basis-curved middles) instead of dagre waypoints through curveBasis;
 *     the old ±40° entry clamp is gone, the head follows pele's last
 *     segment.
 *   - Glow: a CSS drop shadow (outer halo) replaces the blurred yellow fill
 *     that also tinted the box interior.
 *   - Label weight: the current node keeps its ink but not font-weight 500
 *     (pele measures every label at normal weight; a heavier drawn label
 *     could overflow).
 *   - Base size: labels lay out at 11px (the chart estimate's size); the old
 *     post-mount probe read the CSS label size (text-xs, 12px at a 16px
 *     root). The on-screen cap math keeps capped text the same size.
 */

import { render as renderMermaid, type RenderOptions, type TextMeasurer } from "pele";
import type { PlanNodeStatus } from "@/src/core";

/** A node for diagram purposes — the payload's shape and the tree's shape agree. */
export interface LayoutNode {
	id: string;
	title: string;
}

/** The geometry the diagram depends on: nodes and their dependency edges. */
export interface PlanGeometry {
	nodes: readonly LayoutNode[];
	edges: ReadonlyArray<{ from: string; to: string }>;
}

/** Per-node status, already derived by the caller (snapshot or live). */
export type PlanStatuses = ReadonlyMap<string, PlanNodeStatus>;

// ─── The label measure ───────────────────────────────────────────────────────

/** Longest line before wrapping, as a multiple of the label font size
 *  (owner, #671 design: ≈140px at 11px — default-font boxes keep their
 *  look, wider fonts wrap onto more lines instead of widening the box). */
export const MAX_LINE_EM = 12.75;
/** Sibling gap and rank gap handed to pele (the old dagre separations). */
const GAP_X = 24;
const GAP_Y = 48;

/** The server's and first render's stand-in measure: per-character-CLASS
 *  rates least-squares-fitted against getComputedTextLength() of the live
 *  plan titles in Source Sans 3 at 11px (2026-10-07 smoke; residuals within
 *  ±4px per line). Only right for that font and spaced scripts — the
 *  browser replaces it with the real prose font right after hydration. */
const NARROW_CHARS = new Set(" ijltfr.,:;'!|()[]-\\");
const WIDE_CHARS = new Set("mwMW@");
const CAP_DIGIT = /[A-Z0-9]/;
function chartWidth(text: string): number {
	let w = 0;
	for (const ch of text) {
		if (NARROW_CHARS.has(ch)) w += 3.1;
		else if (WIDE_CHARS.has(ch)) w += 9.2;
		else if (CAP_DIGIT.test(ch)) w += 6.0;
		else w += 5.4;
	}
	return w;
}
export const chartMeasure = {
	fontSize: 11,
	width: chartWidth,
};

/** The pure measurer pele gets before the browser font is known: the chart
 *  estimate scaled from its tuned 11px to whatever size pele lays out at.
 *  Deterministic, so server HTML and the first client render agree. */
export const chartTextMeasurer: TextMeasurer = {
	width: (text, size) => chartMeasure.width(text) * (size / chartMeasure.fontSize),
};

// ─── Mermaid source ──────────────────────────────────────────────────────────

/** Characters Mermaid's flowchart grammar would otherwise interpret
 *  (quotes, markup, escapes, shape delimiters) or decode as an entity,
 *  written as the numeric entities pele decodes back to the same text. */
const ENTITY: Record<string, string> = {
	"\\": "#92;",
	'"': "#quot;",
	"`": "#96;",
	"&": "#amp;",
	"<": "#lt;",
	">": "#gt;",
	"#": "#35;",
	"[": "#91;",
	"]": "#93;",
	"{": "#123;",
	"}": "#125;",
	"|": "#124;",
};

/** One title as a quoted flowchart label. Whitespace collapses the way the
 *  old browser line breaker collapsed it (a title is one logical line); an
 *  empty title gets a no-break space so the box still has a label. */
function labelText(title: string): string {
	const text = title.replace(/\s+/g, " ").trim();
	if (text === "") return "#160;";
	let out = "";
	for (const ch of text) out += ENTITY[ch] ?? ch;
	return out;
}

export interface PlanSource {
	/** Flowchart source handed to pele. */
	text: string;
	/** Synthetic pele id for each plan node id, in plan order. */
	ids: ReadonlyMap<string, string>;
	/** Synthetic pairs ("n0->n1") whose arrows render dimmed: either end
	 *  not yet visited. Empty in monochrome mode. */
	dimEdges: ReadonlySet<string>;
}

/** PlanTree (+ statuses) → Mermaid flowchart source.
 *
 *  Synthetic ids (`n0`, `n1`, …) keep agent-chosen plan ids out of the
 *  flowchart grammar entirely: an id like `__proto__` or `constructor` is
 *  just data in the maps here, never a key in pele's parser. Statuses become
 *  plain classes (`visited`, `current`, `upcoming`; `mono` for the
 *  in-chat block, which never shows status); app/globals.css owns their ink.
 *  Dangling edges are dropped defensively, matching the old layout. */
export function planToMermaid(
	plan: PlanGeometry,
	statuses?: PlanStatuses,
	monochrome = false,
): PlanSource {
	const ids = new Map(plan.nodes.map((node, index) => [node.id, `n${index}`] as const));
	const lines = ["flowchart TB"];
	for (const node of plan.nodes) lines.push(`  ${ids.get(node.id)}["${labelText(node.title)}"]`);
	for (const edge of plan.edges) {
		const from = ids.get(edge.from);
		const to = ids.get(edge.to);
		if (from !== undefined && to !== undefined) lines.push(`  ${from} --> ${to}`);
	}
	// One resolution for both decisions below: a node the map omits renders
	// upcoming, so its box class AND its arrows must agree on that.
	const resolvedStatus = (id: string) => statuses?.get(id) ?? "upcoming";
	const grouped = new Map<string, string[]>();
	for (const node of plan.nodes) {
		const id = ids.get(node.id)!;
		const cls = monochrome ? "mono" : resolvedStatus(node.id);
		const list = grouped.get(cls);
		if (list) list.push(id);
		else grouped.set(cls, [id]);
	}
	// Fixed order so equal trees always serialize to equal source.
	for (const cls of ["visited", "current", "upcoming", "mono"]) {
		const list = grouped.get(cls);
		if (list?.length) lines.push(`  class ${list.join(",")} ${cls}`);
	}
	const dimEdges = new Set<string>();
	if (!monochrome) {
		for (const edge of plan.edges) {
			const from = ids.get(edge.from);
			const to = ids.get(edge.to);
			if (from === undefined || to === undefined) continue;
			// White needs BOTH ends white: a gray box's outgoing arrows stay gray.
			if (resolvedStatus(edge.from) === "upcoming" || resolvedStatus(edge.to) === "upcoming") {
				dimEdges.add(`${from}->${to}`);
			}
		}
	}
	return { text: lines.join("\n"), ids, dimEdges };
}

// ─── Rendering ──────────────────────────────────────────────────────────────

/** The owner's arrowhead (plan-graph round 5), baked from arrowhead_1.svg
 *  (the CM/MJX long-arrow head), transform chain collapsed: viewBox
 *  0 0 50.2 104, tip at (50.2, 52), notch mouth at x 27.2 with a 9.6-tall
 *  opening. Replaces pele's small triangle so the plan keeps its own head. */
export const ARROW_HEAD = "M48,55.2C49.4,54.6 50.2,53.4 50.2,52C50.2,50.6 49.4,49.4 48,48.8C38.2,45.6 29.2,38.8 21,28.4C15.2,21.4 11.4,13.2 9.6,3.8C9,1.2 7.4,0 4.8,0C1.6,0 0,1.6 0,5L0.2,5.6C3.6,23 12.6,36.8 27.2,47.2L27.2,56.8C12.6,67.2 3.6,81 0.2,98.4L0,99C0,102.4 1.6,104 4.8,104C7.4,104 9,102.8 9.6,100.2C11.4,90.8 15.2,82.6 21,75.6C29.2,65.2 38.2,58.4 48,55.2Z";
/** The old 1px-line geometry: head height (its 104-unit span) and the
 *  docking gap between tip and node face. */
const HEAD_H = 16 / 1.5;
const HEAD_SCALE = HEAD_H / 104;
const DOCK_GAP = 4 / 1.5;

export interface PlanRenderOptions {
	/** The diagram's font family; omit before mount so `measurer` applies. */
	fontFamily?: string;
	/** Pure stand-in measurer (SSR / first client render). */
	measurer?: TextMeasurer;
	fontSize?: number;
	/** SVG-unit padding around the graph (the old GRAPH_PAD / glow reach). */
	padding?: number;
}

export interface PlanDiagram {
	svg: string;
	width: number;
	height: number;
	/** Label size in SVG units (the viewBox's scale reference). */
	fontSize: number;
}

const round = (n: number, digits = 3): number => Math.round(n * 10 ** digits) / 10 ** digits;

/** Pele's marker triangle → the owner's arrowhead, rotated onto the edge's
 *  final direction, docked off the node face, keeping the marker's ink
 *  (the dim pass repaints it through CSS). */
const MARKER = /<path class="pele-marker" d="M([-\d.]+),([-\d.]+)L([-\d.]+),([-\d.]+)L([-\d.]+),([-\d.]+)Z" fill="([^"]*)" stroke="none"\/>/g;
function replaceMarkers(svg: string): string {
	return svg.replace(MARKER, (_whole, tx, ty, ax, ay, bx, by, fill) => {
		const tip = { x: Number(tx), y: Number(ty) };
		const base = { x: (Number(ax) + Number(bx)) / 2, y: (Number(ay) + Number(by)) / 2 };
		const dx = tip.x - base.x;
		const dy = tip.y - base.y;
		const len = Math.hypot(dx, dy) || 1;
		const docked = { x: tip.x - (dx / len) * DOCK_GAP, y: tip.y - (dy / len) * DOCK_GAP };
		const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
		return `<path class="pele-marker" d="${ARROW_HEAD}" transform="translate(${round(docked.x)},${round(docked.y)}) rotate(${round(deg)}) scale(${round(HEAD_SCALE, 5)}) translate(-50.2,-52)" fill="${fill}"/>`;
	});
}

/** Add the dim class to every edge group whose synthetic endpoints are in
 *  `dim`. Pele's edge ids are `L_<from>_<to>_<n>` (parallel edges share the
 *  prefix), so the pair decides all copies. */
function dimEdgeGroups(svg: string, dim: ReadonlySet<string>): string {
	if (dim.size === 0) return svg;
	return svg.replace(/<g class="pele-edge" data-id="L_([^"]+)">/g, (whole, rest: string) => {
		const match = /^(n\d+)_(n\d+)_/.exec(rest);
		if (!match || !dim.has(`${match[1]}->${match[2]}`)) return whole;
		return `<g class="pele-edge plan-edge-dim" data-id="L_${rest}">`;
	});
}

/** Render the adapted plan through pele and re-skin the result: the host
 *  owns sizing (pele's inline width cap is dropped), every diagram names
 *  itself, arrowheads are the owner's, and dim edges carry their class. */
export function renderPlanSvg(source: PlanSource, options: PlanRenderOptions = {}): PlanDiagram {
	const fontSize = options.fontSize ?? chartMeasure.fontSize;
	const renderOptions: RenderOptions = {
		fontSize,
		padding: options.padding ?? 0,
		images: false,
		links: false,
		config: {
			flowchart: {
				wrappingWidth: MAX_LINE_EM * fontSize,
				nodeSpacing: GAP_X,
				rankSpacing: GAP_Y,
			},
		},
		...(options.fontFamily === undefined ? {} : { fontFamily: options.fontFamily }),
		...(options.measurer === undefined ? {} : { measurer: options.measurer }),
	};
	const result = renderMermaid(source.text, renderOptions);
	let svg = result.svg;
	// The wrapper decides width/height (w-full, natural px, or meet-fit);
	// pele's inline cap would pin every mode to its intrinsic size.
	svg = svg.replace('style="max-width:100%;height:auto;', 'style="');
	svg = svg.replace("<svg ", '<svg aria-label="Plan diagram" ');
	svg = replaceMarkers(svg);
	svg = dimEdgeGroups(svg, source.dimEdges);
	return { svg, width: result.width, height: result.height, fontSize };
}
