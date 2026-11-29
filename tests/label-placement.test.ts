import assert from "node:assert/strict";
import { test } from "node:test";
import { placeClaimLabels, placeGroupLabels, type Rect } from "../components/graph/label-placement.ts";

const view = { w: 800, h: 600 };
const overlaps = (a: Rect, b: Rect) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

test("two labels at the same point take different sides", () => {
	const out = placeClaimLabels([
		{ id: "a", x: 400, y: 300, w: 120, h: 20, priority: 0 },
		{ id: "b", x: 400, y: 300, w: 120, h: 20, priority: 1 },
	], [], [{ x: 400, y: 300 }], view);
	assert.equal(out.size, 2);
	const a = out.get("a")!, b = out.get("b")!;
	assert.ok(a.x > 400, "first choice is the right side");
	assert.ok(!overlaps([a.x, a.y, a.x + 120, a.y + 20], [b.x, b.y, b.x + 120, b.y + 20]));
});

test("a label boxed in by points is hidden, a forced one is not", () => {
	const ring = [];
	for (let dx = -140; dx <= 140; dx += 12) for (let dy = -40; dy <= 40; dy += 12) ring.push({ x: 400 + dx, y: 300 + dy });
	const out = placeClaimLabels([
		{ id: "hidden", x: 400, y: 300, w: 120, h: 20, priority: 0 },
		{ id: "forced", x: 400, y: 300, w: 120, h: 20, priority: 5, force: true },
	], [], ring, view);
	assert.equal(out.has("hidden"), false);
	assert.ok(out.has("forced"));
});

test("labels stay inside the viewport", () => {
	const out = placeClaimLabels([{ id: "edge", x: 790, y: 5, w: 120, h: 20, priority: 0 }], [], [], view);
	const p = out.get("edge")!;
	assert.ok(p.x >= 0 && p.x + 120 <= 800 && p.y >= 0 && p.y + 20 <= 600);
});

test("obstacles block claim labels", () => {
	const block: Rect = [0, 0, 800, 600];
	assert.equal(placeClaimLabels([{ id: "a", x: 400, y: 300, w: 50, h: 20, priority: 0 }], [block], [], view).size, 0);
});

test("the cap limits placed labels", () => {
	const items = Array.from({ length: 50 }, (_, i) => ({ id: `n${i}`, x: 40 + (i % 10) * 75, y: 40 + Math.floor(i / 10) * 110, w: 20, h: 14, priority: i }));
	assert.equal(placeClaimLabels(items, [], [], view, 10).size, 10);
});

test("group labels never stack", () => {
	const out = placeGroupLabels([
		{ key: "a", w: 100, h: 20, cx: 400, top: 300, opacity: 1 },
		{ key: "b", w: 100, h: 20, cx: 420, top: 305, opacity: 1 },
		{ key: "c", w: 100, h: 20, cx: 100, top: 200, opacity: 1 },
	], view);
	assert.deepEqual(out.map((g) => g.opacity), [1, 0, 1]);
	assert.equal(out[0]!.y, 300 - 20 - 14);
});
