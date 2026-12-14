/**
 * Pure-helper tests for the 3D renderer (components/graph-canvas-3d.ts —
 * approved 3D-graph plan, 2026-12-07). The renderer class is WebGL/DOM
 * bound and verified live; the math it runs per frame — framing, picking,
 * arrow geometry, the glow profile, the camera shape check — is pinned
 * here.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	arrowGeometry3D,
	boundingSphere,
	fitDistance,
	glowCore,
	glowKernel,
	glowThresholds,
	isCamera3D,
	pickProjected,
} from "../components/graph-canvas-3d.ts";

const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps;

describe("boundingSphere", () => {
	it("is null for no points and centers on the bbox otherwise", () => {
		assert.equal(boundingSphere([]), null);
		const s = boundingSphere([
			{ x: -2, y: 0, z: 0 },
			{ x: 2, y: 0, z: 0 },
			{ x: 0, y: 1, z: 0 },
		])!;
		assert.deepEqual(s.center, { x: 0, y: 0.5, z: 0 });
		assert.ok(close(s.radius, Math.hypot(2, 0.5)));
	});
});

describe("fitDistance", () => {
	it("frames the sphere within the tighter half-angle", () => {
		// Square viewport, 90° fov: half-angle 45° → r / sin 45° × padding.
		const d = fitDistance(10, 90, 1);
		assert.ok(close(d, (10 / Math.sin(Math.PI / 4)) * 1.08, 1e-6));
		// A portrait viewport is bounded by the narrower horizontal angle.
		assert.ok(fitDistance(10, 50, 0.5) > fitDistance(10, 50, 1));
		// A landscape viewport is bounded by the vertical angle — same as square.
		assert.ok(close(fitDistance(10, 50, 2), fitDistance(10, 50, 1), 1e-9));
	});
	it("never collapses to zero for a single point", () => {
		assert.ok(fitDistance(0, 50, 1) > 0);
	});
});

describe("pickProjected", () => {
	const p = (id: string, x: number, y: number, r: number, depth: number) => ({ id, x, y, r, depth });
	it("a direct hit prefers the node nearest the camera", () => {
		const hit = pickProjected([p("far", 100, 100, 20, 500), p("near", 105, 100, 10, 50)], 104, 100, 10);
		assert.equal(hit?.id, "near");
	});
	it("outside every silhouette, the closest edge within the pad wins", () => {
		const hit = pickProjected([p("a", 0, 0, 5, 10), p("b", 30, 0, 5, 10)], 12, 0, 10);
		assert.equal(hit?.id, "a");
		assert.equal(pickProjected([p("a", 0, 0, 5, 10)], 40, 0, 10), null, "beyond the pad: nothing");
	});
});

describe("arrowGeometry3D", () => {
	it("clears both spheres and puts the tip on the target sphere", () => {
		const g = arrowGeometry3D({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 10 }, 1, 2, 3)!;
		assert.deepEqual(g.dir, { x: 0, y: 0, z: 1 });
		assert.deepEqual(g.shaftFrom, { x: 0, y: 0, z: 1 });
		assert.deepEqual(g.tip, { x: 0, y: 0, z: 8 });
		assert.deepEqual(g.shaftTo, { x: 0, y: 0, z: 5 });
	});
	it("an imp junction (radius 0, no head) ends at the center", () => {
		const g = arrowGeometry3D({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 }, 1, 0, 0)!;
		assert.deepEqual(g.shaftTo, { x: 3, y: 4, z: 0 });
	});
	it("coincident endpoints draw nothing", () => {
		assert.equal(arrowGeometry3D({ x: 1, y: 1, z: 1 }, { x: 1, y: 1, z: 1 }, 1, 1, 1), null);
	});
});

describe("glowCore", () => {
	it("is the solid dilation share of the glow reach, clamped below 1", () => {
		assert.ok(close(glowCore(20, 40), 1 / 3));
		assert.equal(glowCore(0, 40), 0);
		assert.ok(glowCore(40, 0) < 1, "smoothstep needs a non-empty falloff band");
		assert.equal(glowCore(0, 0), 0);
	});
});

describe("glowKernel / glowThresholds (the cloud field)", () => {
	it("the kernel is 1 at the center, 0 at the rim, monotone between", () => {
		assert.equal(glowKernel(0), 1);
		assert.equal(glowKernel(1), 0);
		assert.equal(glowKernel(2), 0);
		assert.ok(glowKernel(0.3) > glowKernel(0.6));
	});
	it("an isolated node is solid out to its dilation share, and lo < hi always", () => {
		const { lo, hi } = glowThresholds(20, 40);
		assert.ok(close(hi, glowKernel(1 / 3)), "hi = the kernel at the solid-core radius");
		assert.ok(lo < hi);
		const crisp = glowThresholds(40, 0);
		assert.ok(crisp.hi > crisp.lo, "blur 0 still has a (thin) smoothstep band");
	});
});

describe("isCamera3D", () => {
	it("accepts a finite position/target pair and rejects everything else", () => {
		assert.ok(isCamera3D({ position: { x: 0, y: 0, z: 10 }, target: { x: 0, y: 0, z: 0 } }));
		assert.ok(!isCamera3D(null));
		assert.ok(!isCamera3D({ k: 1, x: 0, y: 0 }), "the 2D camera shape is not a 3D camera");
		assert.ok(!isCamera3D({ position: { x: 0, y: 0, z: Number.NaN }, target: { x: 0, y: 0, z: 0 } }));
		assert.ok(!isCamera3D({ position: { x: 1, y: 1, z: 1 }, target: { x: 1, y: 1, z: 1 } }), "no view direction");
	});
});
