/**
 * The 3D layout engine — the 2D force set (core/layout.ts), lifted into
 * three dimensions with d3-force-3d (approved 3D-graph plan, 2026-12-07).
 *
 * ONE MEANING, TWO SPACES: links, charge, gravity, the cluster-centroid
 * pull, the imp-node half-length links, the ORPHAN RULE and the IMP
 * MIDPOINT ANCHOR are the 2D rules verbatim (shared helpers
 * depthStructure / linkShape live in layout.ts). Only the depth modes
 * change shape:
 *  - vertical: each inference level is a HORIZONTAL PLANE (y = level,
 *    x and z free) — arrows point up; gravity and cluster pull act in
 *    the x/z plane only (y belongs to the levels).
 *  - radial: each level is a SPHERE SHELL around the center —
 *    foundations at the core; cluster pull is tangential to the shell.
 *
 * Coordinates are three.js world space: Y IS UP. The 2D ledger is
 * y-down (canvas), so a 2D seed maps (x, y) → (x, −y).
 *
 * The 3D ledger (data/positions-3d.json) is SEPARATE from the 2D one and
 * CLIENT-written: incrementalLayout3D runs in the browser when the 3D
 * view opens and the ledger is missing nodes; the live sim's drag
 * commits replace it. Nothing here touches the 2D layout.
 *
 * Kept OUT of the core barrel on purpose: the 3D renderer and this
 * engine load through a dynamic import() only when the user switches to
 * 3D, so the 2D page bundle never carries d3-force-3d. Import directly.
 *
 * PURE + DETERMINISTIC, like layout.ts: seeds derive from node ids.
 */

import {
	forceLink,
	forceManyBody,
	forceSimulation,
	forceX,
	forceY,
	forceZ,
	type ForceSimulation,
	type SimulationLinkDatum,
	type SimulationNodeDatum,
} from "d3-force-3d";
import type { Position, Position3D } from "./contracts.ts";
import {
	ANCHOR_RETENTION,
	BOOTSTRAP_GRAVITY,
	CHARGE_STRENGTH,
	CLUSTER_PULL_STRENGTH,
	INCREMENTAL_GRAVITY,
	LINK_DISTANCE,
	depthStructure,
	linkShape,
	type DepthAnchorMode,
	type ImpLink,
	type LayoutEdge,
} from "./layout.ts";
import { seededRandom } from "./question-core.ts";

/** A node the 3D simulation mutates (x/y/z, velocities; fx/fy/fz pin). */
export interface LayoutNode3D extends SimulationNodeDatum {
	id: string;
}

type SimLink3D = SimulationLinkDatum<LayoutNode3D>;
export type Simulation3D = ForceSimulation<LayoutNode3D>;

export interface DepthAnchor3D {
	mode: DepthAnchorMode;
	strength: number;
	/** Distance between consecutive levels (world units). */
	spacing: number;
	/** Vertical: .y is the level-0 plane. Radial: the shell center. */
	center?: Position3D;
	/** Inner shell radius (radial only). */
	baseRadius?: number;
}

export interface SimOptions3D {
	linkDistance?: number;
	linkStrength?: number;
	chargeStrength?: number;
	gravity?: Position3D & { strength: number };
	alphaDecay?: number;
	velocityDecay?: number;
	depthAnchor?: DepthAnchor3D;
	logicalEdges?: ReadonlyArray<LayoutEdge>;
	impLinks?: ReadonlyArray<ImpLink>;
	clusterPull?: {
		clusters: ReadonlyArray<{ members: ReadonlyArray<string> }>;
		strength: number;
	};
}

/**
 * The 3D force set. Returns a STOPPED simulation — callers tick it
 * (per frame live, or a bounded loop when settling). Mutates `nodes`
 * in place (d3 semantics).
 */
export function createGraphSimulation3D(
	nodes: LayoutNode3D[],
	edges: ReadonlyArray<LayoutEdge>,
	options: SimOptions3D = {},
): Simulation3D {
	const shape = linkShape(edges, options.linkDistance ?? LINK_DISTANCE, options.linkStrength ?? 1);
	const sim = forceSimulation<LayoutNode3D>(nodes, 3)
		.force(
			"link",
			forceLink<LayoutNode3D, SimLink3D>(edges.map((e) => ({ source: e.from, target: e.to })))
				.id((d) => d.id)
				.distance((l) => shape.distance(l as Parameters<typeof shape.distance>[0]))
				.strength((l) => shape.strength(l as Parameters<typeof shape.strength>[0])),
		)
		.force("charge", forceManyBody<LayoutNode3D>().strength(options.chargeStrength ?? CHARGE_STRENGTH))
		.alphaDecay(options.alphaDecay ?? 0.0228)
		.velocityDecay(options.velocityDecay ?? 0.4)
		.stop();

	const mode = options.depthAnchor?.mode ?? "off";
	let orphan: Uint8Array | null = null;
	let depths: Map<string, number> | null = null;
	if (mode !== "off") {
		const structure = depthStructure(nodes, options.logicalEdges ?? edges, options.impLinks);
		depths = structure.depths;
		orphan = structure.orphan;
	}

	// Gravity, mode-projected (the 2D rules, one more axis): off → full
	// x/y/z; vertical → x/z only, for EVERY node (y belongs to the level
	// planes); radial → orphans keep the full pull, structured nodes get
	// none (the shells own the radius).
	const g = options.gravity;
	if (g && mode === "off") {
		sim.force("x", forceX<LayoutNode3D>(g.x).strength(g.strength));
		sim.force("y", forceY<LayoutNode3D>(g.y).strength(g.strength));
		sim.force("z", forceZ<LayoutNode3D>(g.z).strength(g.strength));
	} else if (g) {
		const orphanMask = orphan!;
		sim.force("gravity", (alpha: number) => {
			for (let i = 0; i < nodes.length; i++) {
				const n = nodes[i]!;
				if (mode === "vertical") {
					n.vx = (n.vx ?? 0) + (g.x - (n.x ?? 0)) * g.strength * alpha;
					n.vz = (n.vz ?? 0) + (g.z - (n.z ?? 0)) * g.strength * alpha;
				} else if (orphanMask[i]) {
					n.vx = (n.vx ?? 0) + (g.x - (n.x ?? 0)) * g.strength * alpha;
					n.vy = (n.vy ?? 0) + (g.y - (n.y ?? 0)) * g.strength * alpha;
					n.vz = (n.vz ?? 0) + (g.z - (n.z ?? 0)) * g.strength * alpha;
				}
			}
		});
	}

	// Cluster centroid pull: off → full 3D; vertical → x/z; radial →
	// tangential to the shell (u − (u·r̂)r̂); orphans always full.
	const cp = options.clusterPull;
	if (cp && cp.strength > 0 && cp.clusters.length > 0) {
		const clusterIdx = new Map<string, number>();
		cp.clusters.forEach((c, i) => {
			for (const id of c.members) clusterIdx.set(id, i);
		});
		const nodeCluster = nodes.map((n) => clusterIdx.get(n.id) ?? -1);
		const k = cp.clusters.length;
		const sumX = new Float64Array(k);
		const sumY = new Float64Array(k);
		const sumZ = new Float64Array(k);
		const cnt = new Float64Array(k);
		const strength = cp.strength;
		const c0 = options.depthAnchor?.center ?? { x: 0, y: 0, z: 0 };
		sim.force("clusterPull", (alpha: number) => {
			sumX.fill(0);
			sumY.fill(0);
			sumZ.fill(0);
			cnt.fill(0);
			for (let i = 0; i < nodes.length; i++) {
				const ci = nodeCluster[i]!;
				if (ci < 0) continue;
				const n = nodes[i]!;
				sumX[ci] = sumX[ci]! + (n.x ?? 0);
				sumY[ci] = sumY[ci]! + (n.y ?? 0);
				sumZ[ci] = sumZ[ci]! + (n.z ?? 0);
				cnt[ci] = cnt[ci]! + 1;
			}
			for (let i = 0; i < nodes.length; i++) {
				const ci = nodeCluster[i]!;
				if (ci < 0 || (cnt[ci] ?? 0) < 2) continue;
				const n = nodes[i]!;
				const px = n.x ?? 0;
				const py = n.y ?? 0;
				const pz = n.z ?? 0;
				const ux = sumX[ci]! / cnt[ci]! - px;
				const uy = sumY[ci]! / cnt[ci]! - py;
				const uz = sumZ[ci]! / cnt[ci]! - pz;
				if ((orphan && orphan[i]) || mode === "off") {
					n.vx = (n.vx ?? 0) + ux * strength * alpha;
					n.vy = (n.vy ?? 0) + uy * strength * alpha;
					n.vz = (n.vz ?? 0) + uz * strength * alpha;
				} else if (mode === "vertical") {
					n.vx = (n.vx ?? 0) + ux * strength * alpha;
					n.vz = (n.vz ?? 0) + uz * strength * alpha;
				} else {
					const rx = px - c0.x;
					const ry = py - c0.y;
					const rz = pz - c0.z;
					const r2 = rx * rx + ry * ry + rz * rz;
					if (r2 > 1e-18) {
						const dot = (ux * rx + uy * ry + uz * rz) / r2;
						n.vx = (n.vx ?? 0) + (ux - dot * rx) * strength * alpha;
						n.vy = (n.vy ?? 0) + (uy - dot * ry) * strength * alpha;
						n.vz = (n.vz ?? 0) + (uz - dot * rz) * strength * alpha;
					}
				}
			}
		});
	}

	// Depth anchoring: level planes (vertical, Y-up — level d sits at
	// base + d·spacing) or sphere shells (radial). Orphans are exempt.
	const da = options.depthAnchor;
	if (da && da.mode !== "off" && da.strength > 0 && depths) {
		const strength = da.strength;
		const spacing = da.spacing;
		const c = da.center ?? { x: 0, y: 0, z: 0 };
		const orphanMask = orphan;
		const levels = depths;
		if (da.mode === "vertical") {
			sim.force("depth", (alpha: number) => {
				for (let i = 0; i < nodes.length; i++) {
					if (orphanMask?.[i]) continue;
					const n = nodes[i]!;
					const targetY = c.y + (levels.get(n.id) ?? 0) * spacing;
					n.vy = (n.vy ?? 0) + (targetY - (n.y ?? 0)) * strength * alpha;
				}
			});
		} else {
			const baseR = da.baseRadius ?? 0;
			sim.force("depth", (alpha: number) => {
				for (let i = 0; i < nodes.length; i++) {
					if (orphanMask?.[i]) continue;
					const n = nodes[i]!;
					const dx = (n.x ?? 0) - c.x;
					const dy = (n.y ?? 0) - c.y;
					const dz = (n.z ?? 0) - c.z;
					const r = Math.hypot(dx, dy, dz);
					// Degenerate direction at the exact center: a fixed axis.
					const ux = r > 1e-9 ? dx / r : 1;
					const uy = r > 1e-9 ? dy / r : 0;
					const uz = r > 1e-9 ? dz / r : 0;
					const target = baseR + (levels.get(n.id) ?? 0) * spacing;
					const mag = (target - r) * strength * alpha;
					n.vx = (n.vx ?? 0) + ux * mag;
					n.vy = (n.vy ?? 0) + uy * mag;
					n.vz = (n.vz ?? 0) + uz * mag;
				}
			});
		}
	}
	return sim;
}

export interface IncrementalLayout3DOptions {
	ticks?: number;
	anchorRetention?: number;
	clusters?: ReadonlyArray<{ members: ReadonlyArray<string> }>;
	clusterPullStrength?: number;
	logicalEdges?: ReadonlyArray<LayoutEdge>;
	impLinks?: ReadonlyArray<ImpLink>;
}

/** The depth (z) a 2D-seeded node starts at: a deterministic spread
 *  proportional to the 2D layout's radius, so the first 3D settle starts
 *  from a roughly spherical cloud instead of a flat sheet (charge alone
 *  inflates a z≈0 sheet far too slowly). Exported for tests. */
export function seedDepth(id: string, radius: number): number {
	const rand = seededRandom(`z:${id}`);
	return (rand() * 2 - 1) * radius;
}

/**
 * One incremental 3D settle (the 2D incrementalLayout's evolution model,
 * one axis up). `previous` is the 3D ledger; `seed2D` is the 2D ledger.
 *
 *  - FIRST OPEN (3D ledger empty): every node starts from its 2D spot
 *    mapped to Y-up (x, −y) plus a seeded depth (seedDepth), and the
 *    settle runs FREE (no anchors) so the sheet inflates into 3D.
 *    Nodes the 2D ledger lacks too get a seeded scatter.
 *  - LATER OPENS: 3D-ledger nodes are anchors (warm start + the
 *    ANCHOR_RETENTION re-blend); new nodes seed near their positioned
 *    3D neighbors, else on a rim sphere outside the core (anchored
 *    there — "not yet connected knowledge", the 2D orphan rule).
 *
 * Returns positions for EVERY node in `nodes`.
 */
export function incrementalLayout3D(
	nodes: ReadonlyArray<{ id: string }>,
	edges: ReadonlyArray<LayoutEdge>,
	previous: ReadonlyMap<string, Position3D>,
	seed2D: ReadonlyMap<string, Position>,
	options: IncrementalLayout3DOptions = {},
): Map<string, Position3D> {
	const ticks = options.ticks ?? 300;
	const retention = options.anchorRetention ?? ANCHOR_RETENTION;

	const anchors = new Map<string, Position3D>();
	for (const node of nodes) {
		const prev = previous.get(node.id);
		if (prev) anchors.set(node.id, { x: prev.x, y: prev.y, z: prev.z });
	}
	const hasCore = anchors.size > 0;

	let cx = 0;
	let cy = 0;
	let cz = 0;
	for (const a of anchors.values()) {
		cx += a.x;
		cy += a.y;
		cz += a.z;
	}
	if (hasCore) {
		cx /= anchors.size;
		cy /= anchors.size;
		cz /= anchors.size;
	}

	const adjacency = new Map<string, string[]>();
	const linkTo = (a: string, b: string): void => {
		if (a === b) return;
		let list = adjacency.get(a);
		if (!list) adjacency.set(a, (list = []));
		list.push(b);
	};
	for (const e of edges) {
		linkTo(e.from, e.to);
		linkTo(e.to, e.from);
	}

	// Rim sphere: the connected core's mean radius × 1.7 (the 2D rule —
	// orphans never inflate it, so batches cannot run the rim away).
	let rimRadius = 0;
	let connectedAnchored = 0;
	let maxR = 0;
	for (const [id, a] of anchors) {
		const r = Math.hypot(a.x - cx, a.y - cy, a.z - cz);
		if (r > maxR) maxR = r;
		if ((adjacency.get(id)?.length ?? 0) === 0) continue;
		connectedAnchored++;
		rimRadius += r;
	}
	if (connectedAnchored > 0) rimRadius = (rimRadius / connectedAnchored) * 1.7;
	else if (hasCore) rimRadius = Math.max(maxR, 1) * 1.15;
	rimRadius += 4;

	// First-open seeding frame: the 2D ledger's centroid + radius.
	let sx2 = 0;
	let sy2 = 0;
	let seeded2D = 0;
	for (const node of nodes) {
		const p = seed2D.get(node.id);
		if (!p) continue;
		sx2 += p.x;
		sy2 += p.y;
		seeded2D++;
	}
	if (seeded2D > 0) {
		sx2 /= seeded2D;
		sy2 /= seeded2D;
	}
	let radius2D = 0;
	for (const node of nodes) {
		const p = seed2D.get(node.id);
		if (p) radius2D = Math.max(radius2D, Math.hypot(p.x - sx2, p.y - sy2));
	}
	const depthSpread = Math.max(radius2D * 0.5, 20);

	const simNodes: LayoutNode3D[] = nodes.map((node) => {
		const rand = seededRandom(node.id);
		const anchor = anchors.get(node.id);
		let x: number;
		let y: number;
		let z: number;
		if (anchor) {
			({ x, y, z } = anchor);
		} else if (!hasCore) {
			const p = seed2D.get(node.id);
			if (p) {
				// Centered on the 2D centroid, Y flipped to Y-up.
				x = p.x - sx2;
				y = -(p.y - sy2);
				z = seedDepth(node.id, depthSpread);
			} else {
				x = (rand() - 0.5) * 100;
				y = (rand() - 0.5) * 100;
				z = (rand() - 0.5) * 100;
			}
		} else {
			let nx = 0;
			let ny = 0;
			let nz = 0;
			let found = 0;
			for (const nbr of adjacency.get(node.id) ?? []) {
				const na = anchors.get(nbr);
				if (!na) continue;
				nx += na.x;
				ny += na.y;
				nz += na.z;
				found++;
			}
			if (found > 0) {
				x = nx / found + (rand() - 0.5) * 8;
				y = ny / found + (rand() - 0.5) * 8;
				z = nz / found + (rand() - 0.5) * 8;
			} else {
				// A uniform direction on the sphere (seeded), rim radius.
				const u = rand() * 2 - 1;
				const theta = rand() * Math.PI * 2;
				const s = Math.sqrt(1 - u * u);
				const r = rimRadius + rand() * 8;
				x = cx + s * Math.cos(theta) * r;
				y = cy + u * r;
				z = cz + s * Math.sin(theta) * r;
				anchors.set(node.id, { x, y, z });
			}
		}
		if (x === 0 && y === 0 && z === 0) x = 0.5;
		return { id: node.id, x, y, z };
	});

	const sim = createGraphSimulation3D(simNodes, edges, {
		gravity: {
			x: cx,
			y: cy,
			z: cz,
			strength: hasCore ? INCREMENTAL_GRAVITY : BOOTSTRAP_GRAVITY,
		},
		clusterPull: options.clusters
			? { clusters: options.clusters, strength: options.clusterPullStrength ?? CLUSTER_PULL_STRENGTH }
			: undefined,
		logicalEdges: options.logicalEdges,
		impLinks: options.impLinks,
	});
	const byId = new Map(simNodes.map((n) => [n.id, n]));
	for (let i = 0; i < ticks; i++) {
		sim.tick();
		if (hasCore && retention < 1) {
			for (const [id, a] of anchors) {
				const n = byId.get(id);
				if (!n || n.fx != null || n.fy != null || n.fz != null) continue;
				n.x = a.x + ((n.x ?? 0) - a.x) * retention;
				n.y = a.y + ((n.y ?? 0) - a.y) * retention;
				n.z = a.z + ((n.z ?? 0) - a.z) * retention;
			}
		}
	}

	const out = new Map<string, Position3D>();
	for (const n of simNodes) out.set(n.id, { x: n.x ?? 0, y: n.y ?? 0, z: n.z ?? 0 });
	return out;
}
