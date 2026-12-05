// `measure` decides line breaks and widths. The browser passes real font measurement; the server and first
// client render pass `chartMeasure`, an estimate that breaks only at spaces, so hydration matches.
// Words never split: a word wider than the line cap widens its box.

// dagre-d3-es is the fork mermaid ships, so plans are placed like mermaid graphs. Its index also loads the
// d3-based renderer, so only graphlib is imported.
import { Graph } from "dagre-d3-es/src/graphlib/index.js";
import { layout as dagreLayout } from "dagre-d3-es/src/dagre/index.js";
// curveBasis through dagre's waypoints is mermaid's default flowchart curve.
import { curveBasis, line } from "d3-shape";

export interface LayoutNode {
	id: string;
	title: string;
}

/** All px. `lines` never breaks inside a word; line height and the line cap derive from `fontSize`. */
export interface LabelMeasure {
	lines: (title: string, maxWidth: number) => string[];
	width: (line: string) => number;
	fontSize: number;
}

/** Equals the vertical padding a single line gets in the minimum-height box: (44 − 11) / 2 ≈ 16. */
export const PAD_X = 16;
/** A 2-line box at 11px is 2 × 13 + 2 × 9 = 44, the minimum height. */
const PAD_Y = 9;
export const NODE_W_MIN = 96;
/** 13px at 11px. */
const LINE_HEIGHT = 13 / 11;
/** ≈140px at 11px; wider fonts wrap onto more lines instead of widening the box. The browser's line breaker gets the same cap in CSS. */
export const MAX_LINE_EM = 12.75;
export const GAP_X = 24;
export const GAP_Y = 48;

// Stand-in measure: per-character-class rates fitted to Source Sans 3 at 11px (within ±4px per line),
// wrapping at spaces. Only right for that font; the browser replaces it after hydration.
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
export const chartMeasure: LabelMeasure = {
	fontSize: 11,
	width: chartWidth,
	lines(title, maxWidth) {
		const lines: string[] = [];
		for (const word of title.trim().split(/\s+/)) {
			const last = lines[lines.length - 1];
			if (last !== undefined && chartWidth(`${last} ${word}`) <= maxWidth) lines[lines.length - 1] = `${last} ${word}`;
			else lines.push(word);
		}
		return lines;
	},
};

export type PlanLayout = ReturnType<typeof blockLayout>;

/** Dagre returns node centers; we return top-lefts. Dangling edges are ignored, since a ghost endpoint would spawn an unmeasured node. */
export function blockLayout(
	nodes: readonly LayoutNode[],
	edges: ReadonlyArray<{ from: string; to: string }>,
	measure: LabelMeasure,
) {
	const x = new Map<string, number>();
	const y = new Map<string, number>();
	const nodeH = new Map<string, number>();
	const nodeW = new Map<string, number>();
	const lines = new Map<string, string[]>();
	const lineH = measure.fontSize * LINE_HEIGHT;
	/** Keyed `${from}->${to}`; each route starts and ends on the node borders. */
	const edgePts = new Map<string, Array<{ x: number; y: number }>>();
	if (nodes.length === 0) return { x, y, nodeH, nodeW, lines, lineH, fontSize: measure.fontSize, edgePts, originX: 0, originY: 0, width: 0, height: 0 };
	const ids = new Set(nodes.map((n) => n.id));
	const routed: Array<{ from: string; to: string }> = [];
	const g = new Graph({ compound: false, multigraph: true });
	// Dagre keys plain objects by node id, so ids like "constructor" or "__proto__" crash layout or vanish.
	// Namespace the ids dagre sees; everything else uses the record's own ids.
	const graphId = (id: string) => `node:${id}`;
	g.setGraph({ rankdir: "TB", nodesep: GAP_X, ranksep: GAP_Y, marginx: 0, marginy: 0 });
	const minH = 2 * lineH + 2 * PAD_Y;
	for (const n of nodes) {
		const wrapped = measure.lines(n.title, MAX_LINE_EM * measure.fontSize);
		const widest = Math.max(1, ...wrapped.map(measure.width));
		const w = Math.max(NODE_W_MIN, Math.ceil(widest) + 2 * PAD_X);
		const h = Math.max(minH, wrapped.length * lineH + 2 * PAD_Y);
		lines.set(n.id, wrapped);
		nodeW.set(n.id, w);
		nodeH.set(n.id, h);
		g.setNode(graphId(n.id), { width: w, height: h });
	}
	for (const e of edges) {
		if (ids.has(e.from) && ids.has(e.to)) {
			g.setEdge(graphId(e.from), graphId(e.to), { label: "", width: 0, height: 0 });
			routed.push(e);
		}
	}
	// (the d.ts marks opts required; the runtime ignores it)
	dagreLayout(g, undefined);
	for (const n of nodes) {
		const pos = g.node(graphId(n.id));
		if (pos) {
			x.set(n.id, pos.x - nodeW.get(n.id)! / 2);
			y.set(n.id, pos.y - nodeH.get(n.id)! / 2);
		}
	}
	for (const e of routed) {
		const pts: Array<{ x: number; y: number }> | undefined = g.edge(graphId(e.from), graphId(e.to))?.points;
		if (pts) edgePts.set(`${e.from}->${e.to}`, pts.map((pt) => ({ x: pt.x, y: pt.y })));
	}
	// Dagre's extent covers nodes only, and edge curves can bow past it and get clipped. Union in each edge
	// path's control-point hull (a bezier never leaves it); M/L/C coordinates alternate x/y. Dagre's extent stays the floor.
	let inkMinX = Infinity;
	let inkMinY = Infinity;
	let inkMaxX = -Infinity;
	let inkMaxY = -Infinity;
	const stretch = (px: number, py: number) => {
		if (px < inkMinX) inkMinX = px;
		if (py < inkMinY) inkMinY = py;
		if (px > inkMaxX) inkMaxX = px;
		if (py > inkMaxY) inkMaxY = py;
	};
	for (const n of nodes) {
		const nx = x.get(n.id);
		const ny = y.get(n.id);
		if (nx === undefined || ny === undefined) continue;
		stretch(nx, ny);
		stretch(nx + nodeW.get(n.id)!, ny + nodeH.get(n.id)!);
	}
	for (const e of routed) {
		const pts = edgePts.get(`${e.from}->${e.to}`);
		const tx = x.get(e.to);
		const ty = y.get(e.to);
		if (!pts) continue;
		const target = tx !== undefined && ty !== undefined ? { x: tx, y: ty, w: nodeW.get(e.to)!, h: nodeH.get(e.to)! } : undefined;
		const nums = edgePathD(pts, target).match(/-?\d+(?:\.\d+)?/g);
		if (!nums) continue;
		for (let i = 0; i + 1 < nums.length; i += 2) {
			stretch(parseFloat(nums[i]!), parseFloat(nums[i + 1]!));
		}
	}
	// Dagre coordinates start at 0; only ink past zero on the negative
	// side moves the origin (viewBox x/y shift with it).
	const originX = Math.min(0, inkMinX === Infinity ? 0 : inkMinX);
	const originY = Math.min(0, inkMinY === Infinity ? 0 : inkMinY);
	return {
		x,
		y,
		nodeH,
		nodeW,
		lines,
		lineH,
		fontSize: measure.fontSize,
		edgePts,
		originX,
		originY,
		width: Math.max((g.graph().width ?? 0) - originX, inkMaxX === -Infinity ? 0 : inkMaxX - originX, 1),
		height: Math.max((g.graph().height ?? 0) - originY, inkMaxY === -Infinity ? 0 : inkMaxY - originY, 1),
	};
}

export const STROKE_W = 1;
/** Scales with the stroke so the head:shaft proportion holds; 16 was tuned for 1.5px lines. */
export const HEAD_H = 16 * (STROKE_W / 1.5);
const HEAD_SCALE = HEAD_H / 104;
export const HEAD_W = 50.2 * HEAD_SCALE;
/** The line ends at the notch mouth (refX 27.2) so it never shows through the narrow tip; edges shorten by this overhang. */
const HEAD_TIP_OVERHANG = (50.2 - 27.2) * HEAD_SCALE;
/** The tip floats about half a head length off the target face. */
const DOCK_GAP = 4 * (STROKE_W / 1.5);
/** Straight run before the head: control points from Q on sit on the approach line, so the head lands on a straight shaft. */
const STRAIGHT_RUN = 12;
/** Past ±40° off the face's perpendicular one barb crosses the tip's level and the head breaks; steeper approaches swing to the cone edge. */
const ENTRY_ANGLE_LIMIT = (40 * Math.PI) / 180;
const edgeLine = line<{ x: number; y: number }>()
	.x((p) => p.x)
	.y((p) => p.y)
	.curve(curveBasis);

/** Outward unit normal of whichever face of the target box dagre's border point sits on. */
function faceNormal(
	border: { x: number; y: number },
	box: { x: number; y: number; w: number; h: number },
): { x: number; y: number } {
	const d = { top: border.y - box.y, bottom: box.y + box.h - border.y, left: border.x - box.x, right: box.x + box.w - border.x };
	const face = (Object.keys(d) as Array<keyof typeof d>).reduce((a, b) => (d[a] <= d[b] ? a : b));
	switch (face) {
		case "top":
			return { x: 0, y: -1 };
		case "bottom":
			return { x: 0, y: 1 };
		case "left":
			return { x: -1, y: 0 };
		default:
			return { x: 1, y: 0 };
	}
}

/** Dagre's waypoints through curveBasis. The tip floats DOCK_GAP off the border along the face normal; with a target box the entry is clamped to ±ENTRY_ANGLE_LIMIT. */
export function edgePathD(
	points: Array<{ x: number; y: number }>,
	target?: { x: number; y: number; w: number; h: number },
): string {
	const pts = points.map((p) => ({ ...p }));
	if (pts.length >= 2) {
		const last = pts[pts.length - 1]!;
		const prev = pts[pts.length - 2]!;
		const dx = last.x - prev.x;
		const dy = last.y - prev.y;
		const len = Math.hypot(dx, dy) || 1;
		let ux = dx / len;
		let uy = dy / len;
		// The tip: DOCK_GAP outside the face along its normal (or along the
		// approach when no box is known).
		let tipx: number;
		let tipy: number;
		if (target) {
			const n = faceNormal(last, target);
			tipx = last.x + n.x * DOCK_GAP;
			tipy = last.y + n.y * DOCK_GAP;
			// Clamp the approach to the ±LIMIT cone around the normal: if
			// the outgoing direction -u tilts past ENTRY_ANGLE_LIMIT, swing
			// it to the cone edge (same rotation side as the route).
			const v = { x: -ux, y: -uy };
			const vn = v.x * n.x + v.y * n.y;
			if (vn < Math.cos(ENTRY_ANGLE_LIMIT)) {
				const t = { x: v.x - vn * n.x, y: v.y - vn * n.y };
				const tl = Math.hypot(t.x, t.y);
				const that = tl > 0 ? { x: t.x / tl, y: t.y / tl } : { x: -n.y, y: n.x };
				const c = Math.cos(ENTRY_ANGLE_LIMIT);
				const s = Math.sin(ENTRY_ANGLE_LIMIT);
				v.x = c * n.x + s * that.x;
				v.y = c * n.y + s * that.y;
				ux = -v.x;
				uy = -v.y;
			}
		} else {
			tipx = last.x - ux * DOCK_GAP;
			tipy = last.y - uy * DOCK_GAP;
		}
		// The mouth: overhang back from the tip along the (clamped) approach.
		const M = { x: tipx - ux * HEAD_TIP_OVERHANG, y: tipy - uy * HEAD_TIP_OVERHANG };
		// From Q the control points are collinear, so Q→M renders straight and the end tangent is the approach.
		// Don't repeat M: a zero-length last segment makes orient="auto" fall back to 0°.
		const Q = { x: M.x - ux * STRAIGHT_RUN, y: M.y - uy * STRAIGHT_RUN };
		pts.splice(pts.length - 1, 1, Q, M);
	}
	return edgeLine(pts) ?? "";
}
