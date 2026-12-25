/**
 * The 3D view's layout ledger, server side (GET/PUT
 * /api/graph/positions-3d — approved 3D-graph plan, 2026-12-07).
 *
 * The 3D ledger is SEPARATE from the 2D one and CLIENT-computed: the 3D
 * view settles in the browser (core/layout-3d.ts) and PUTs its rest
 * state — after a settle that placed new nodes, and after every drag.
 * Unlike the 2D commit this NEVER runs a server settle: nodes the
 * payload lacks are simply absent, and the next 3D open places them.
 *
 * Every body is sanitized exactly like the 2D commit: known ids only
 * (the derived view's nodes — propositions AND arg_ implication nodes),
 * finite coordinates clamped to ±MAX_COORD, nothing throws. The write
 * REPLACES the whole ledger (the client always sends every node it
 * laid out), so stale ids drop on the next commit as a side effect.
 */
import type { Position3D } from "../core/contracts.ts";
import { deriveView, getGraph } from "../core/graph.ts";
import { stores } from "./stores.ts";

const MAX_COORD = 1e6;

/** Pure sanitizer, exported for tests: keep only `known` ids with three
 *  finite numeric coordinates, clamped to ±MAX_COORD. */
export function sanitizePositions3D(input: unknown, known: ReadonlySet<string>): Record<string, Position3D> {
	if (typeof input !== "object" || input === null || Array.isArray(input)) return {};
	const clamp = (v: number) => Math.min(Math.max(v, -MAX_COORD), MAX_COORD);
	const out: Record<string, Position3D> = {};
	for (const [id, value] of Object.entries(input as Record<string, unknown>)) {
		if (!known.has(id)) continue;
		if (typeof value !== "object" || value === null) continue;
		const { x, y, z } = value as Record<string, unknown>;
		if (
			typeof x !== "number" || !Number.isFinite(x) ||
			typeof y !== "number" || !Number.isFinite(y) ||
			typeof z !== "number" || !Number.isFinite(z)
		)
			continue;
		out[id] = { x: clamp(x), y: clamp(y), z: clamp(z) };
	}
	return out;
}

/** The 3D ledger as the client may use it: entries for ids the current
 *  view no longer has are filtered out (deletion prunes them anyway). */
export function readPositions3D(): Record<string, Position3D> {
	const known = new Set(deriveView(getGraph(stores.graphStore)).nodes.map((n) => n.id));
	return sanitizePositions3D(stores.graphStore.readPositions3D(), known);
}

/** Sanitize and persist a 3D commit. Returns what was written (an empty
 *  object = nothing written: no known ids survived). */
export function commitPositions3D(input: unknown): Record<string, Position3D> {
	const known = new Set(deriveView(getGraph(stores.graphStore)).nodes.map((n) => n.id));
	const positions = sanitizePositions3D(input, known);
	if (Object.keys(positions).length === 0) return {};
	stores.graphStore.writePositions3D(positions);
	return positions;
}
