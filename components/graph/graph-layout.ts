import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { groupKey, type GraphModel, type GroupNode } from "./graph-model.ts";

export type LayoutNode = SimulationNodeDatum & {
	id: string;
	kind: "claim" | "junction";
	/** Key of the claim's leaf group (junctions take their conclusion's). */
	group: string;
};

export type LayoutLink = SimulationLinkDatum<LayoutNode> & {
	/** The argument this segment belongs to. */
	arg: string;
	/** The segment that ends at the conclusion carries the arrow. */
	arrow: boolean;
};

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** Cluster anchors on a sunflower spiral, biggest group in the middle.
 *  Spacing grows with the square root of a group's size so large groups
 *  get room. Deterministic for a given input. */
export function groupAnchors(groups: readonly { key: string; size: number }[], w: number, h: number, minUnit = 0): Map<string, { x: number; y: number }> {
	const order = [...groups].sort((a, b) => b.size - a.size || a.key.localeCompare(b.key));
	const unit = Math.max(minUnit, 80 + 30 * Math.sqrt(Math.max(1, order[0]?.size ?? 1)));
	const out = new Map<string, { x: number; y: number }>();
	order.forEach((g, i) => {
		const r = unit * Math.sqrt(i);
		out.set(g.key, { x: w / 2 + r * Math.cos(i * GOLDEN), y: h / 2 + r * Math.sin(i * GOLDEN) });
	});
	return out;
}

/** Anchors for every leaf group, keeping each top-level group together:
 *  top-level groups sit on the outer spiral, and their subgroups sit on a
 *  small spiral around them. Claims filed directly under a top-level group
 *  (no subgroup) anchor at its centre. Keyed by `groupKey(path)`. */
export function hierarchicalAnchors(groups: readonly GroupNode[]): Map<string, { x: number; y: number }> {
	const top = groups.filter((g) => g.depth === 1);
	const subsOf = (t: GroupNode) => groups
		.filter((g) => g.depth === 2 && g.path[0] === t.path[0])
		.sort((a, b) => b.members.length - a.members.length || a.key.localeCompare(b.key));
	const subUnit = (subs: GroupNode[]) => 40 + 16 * Math.sqrt(Math.max(1, subs[0]?.members.length ?? 1));
	// Each top-level group's footprint: the reach of its subgroup spiral
	// plus room for the subgroups' own points. The outer spiral spaces
	// groups by the widest footprint so neighbours never interleave.
	const footprint = (t: GroupNode) => {
		const subs = subsOf(t);
		return subs.length === 0 ? 0 : subUnit(subs) * Math.sqrt(subs.length - 1 + 0.6) + 26 * Math.sqrt(subs[0]!.members.length);
	};
	const widest = Math.max(0, ...top.map(footprint));
	const outer = groupAnchors(top.map((g) => ({ key: g.key, size: g.members.length })), 0, 0, 2.2 * widest);
	const out = new Map<string, { x: number; y: number }>();
	for (const t of top) {
		const center = outer.get(t.key)!;
		out.set(t.key, center);
		const subs = subsOf(t);
		if (subs.length === 0) continue;
		const unit = subUnit(subs);
		subs.forEach((g, i) => {
			const r = unit * Math.sqrt(i + (subs.length > 1 ? 0.6 : 0));
			out.set(g.key, { x: center.x + r * Math.cos(i * GOLDEN), y: center.y + r * Math.sin(i * GOLDEN) });
		});
	}
	return out;
}

export function layoutGraph(model: GraphModel): { nodes: LayoutNode[]; links: LayoutLink[] } {
	const leaf = (id: string) => groupKey(model.byId.get(id)!.group);
	const nodes: LayoutNode[] = model.claims.map((c) => ({ id: c.id, kind: "claim", group: groupKey(c.group) }));
	const links: LayoutLink[] = [];
	for (const a of model.args) {
		if (a.premises.length === 1) {
			links.push({ source: a.premises[0]!, target: a.conclusion, arg: a.id, arrow: true });
			continue;
		}
		const j: LayoutNode = { id: `j:${a.id}`, kind: "junction", group: leaf(a.conclusion) };
		nodes.push(j);
		for (const p of a.premises) links.push({ source: p, target: j.id, arg: a.id, arrow: false });
		links.push({ source: j.id, target: a.conclusion, arg: a.id, arrow: true });
	}
	return { nodes, links };
}

/** The force simulation: links pull chains together, charge spreads
 *  points, and each point is pulled toward its group's anchor. */
export function createSimulation(
	nodes: LayoutNode[],
	links: LayoutLink[],
	anchors: Map<string, { x: number; y: number }>,
	seed?: Map<string, { x: number; y: number }>,
): Simulation<LayoutNode, LayoutLink> {
	for (const n of nodes) {
		const s = seed?.get(n.id);
		const a = anchors.get(n.group) ?? { x: 0, y: 0 };
		// Deterministic jitter so points do not start stacked on the anchor.
		let hash = 0;
		for (let i = 0; i < n.id.length; i++) hash = (hash * 31 + n.id.charCodeAt(i)) | 0;
		n.x = s?.x ?? a.x + ((hash & 0xff) - 128) / 4;
		n.y = s?.y ?? a.y + (((hash >> 8) & 0xff) - 128) / 4;
	}
	const isJ = (d: LayoutNode | string | number) => typeof d === "object" && d.kind === "junction";
	const topOf = (d: LayoutNode | string | number) => (typeof d === "object" ? d.group.split("\u0000")[0] : String(d));
	return forceSimulation<LayoutNode, LayoutLink>(nodes)
		// Links across top-level groups pull gently, so a few cross-field
		// arguments do not drag whole clusters into each other.
		.force("link", forceLink<LayoutNode, LayoutLink>(links).id((d) => d.id)
			.distance((l) => (isJ(l.source) || isJ(l.target) ? 30 : 60))
			.strength((l) => (topOf(l.source) === topOf(l.target) ? 0.6 : 0.04)))
		.force("charge", forceManyBody<LayoutNode>().strength((d) => (d.kind === "junction" ? -20 : -280)).distanceMax(600))
		.force("x", forceX<LayoutNode>((d) => anchors.get(d.group)?.x ?? 0).strength(0.16))
		.force("y", forceY<LayoutNode>((d) => anchors.get(d.group)?.y ?? 0).strength(0.16))
		.force("collide", forceCollide<LayoutNode>((d) => (d.kind === "junction" ? 4 : 26)))
		.stop();
}
