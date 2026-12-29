import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { placeBesideControl, placeSideThread } from "../components/side-thread-float.ts";
import { clampDragged, fitFloatingHeightAt as fitSideThreadFrame, fitFloatingFrame as fitResizableSideThreadFrame, resizeFloatingFrame as resizeSideThread, FLOATING_WINDOW_MIN_HEIGHT as SIDE_THREAD_MIN_HEIGHT, FLOATING_WINDOW_WIDTH as SIDE_THREAD_WIDTH, type FloatingResizeEdge as SideThreadResizeEdge } from "../components/floating-window-geometry.ts";

const viewport = { width: 1400, height: 900 };

describe("placeBesideControl", () => {
	it("opens beside the control when there is room, else above it at the right edge, without moving as it grows", () => {
		const roomy = { left: 900, right: 924, top: 700, bottom: 724 };
		assert.deepEqual(placeBesideControl({ rect: roomy, viewport, contentHeight: 100 }).style, { left: 940, width: SIDE_THREAD_WIDTH, bottom: 176 });
		const tight = { left: 1100, right: 1124, top: 700, bottom: 724 };
		const small = placeBesideControl({ rect: tight, viewport, contentHeight: 100 });
		assert.deepEqual(small.style, { left: viewport.width - SIDE_THREAD_WIDTH - 8, width: SIDE_THREAD_WIDTH, bottom: 208 });
		assert.deepEqual(placeBesideControl({ rect: tight, viewport, contentHeight: 2000 }), small);
	});
	it("stays usable and inside the page for a control at or beyond an edge", () => {
		for (const rect of [{ left: 1100, right: 1124, top: 4, bottom: 28 }, { left: 1100, right: 1124, top: -300, bottom: -276 }, { left: 20, right: 44, top: 890, bottom: 1200 }, { left: -300, right: -276, top: 400, bottom: 424 }]) {
			const { style, maxHeight } = placeBesideControl({ rect, viewport, contentHeight: 300 });
			assert.ok(maxHeight >= SIDE_THREAD_MIN_HEIGHT); assert.ok(style.left >= 8 && style.left + style.width <= viewport.width - 8);
			assert.ok(style.bottom! >= 8 && style.bottom! + maxHeight <= viewport.height - 8);
		}
	});
});

describe("placeSideThread", () => {
	it("sits right above a composer anchor at its exact width", () => {
		const p = placeSideThread({ kind: "composer", rect: { left: 492, right: 1196, top: 790, bottom: 845 }, viewport, contentHeight: 300 });
		assert.deepEqual(p.style, { left: 492, width: 704, bottom: 900 - 790 + 8 });
		assert.equal(p.maxHeight, Math.min(0.6 * 900, 790 - 8 - 8));
	});

	it("keeps a dock-anchored popover inside a short viewport even when it must overlap the dock", () => {
		const viewport = { width: 650, height: 220 };
		const p = placeSideThread({ kind: "dock", rect: { left: 30, right: 620, top: 28, bottom: 185 }, viewport, contentHeight: 300 });
		assert.equal(p.maxHeight, 0.6 * viewport.height);
		assert.equal(viewport.height - p.style.bottom! - p.maxHeight, 8);
	});

	it("opens below a passage, and flips above when the content no longer fits below", () => {
		const rect = { left: 900, right: 1300, top: 520, bottom: 545 };
		const small = placeSideThread({ kind: "rect", rect, viewport, contentHeight: 200 });
		assert.equal(small.style.top, 545 + 4);
		assert.equal(small.style.width, SIDE_THREAD_WIDTH);
		const grown = placeSideThread({ kind: "rect", rect, viewport, contentHeight: 500 });
		assert.equal(grown.style.top, undefined);
		assert.equal(grown.style.bottom, 900 - 520 + 4);
	});

	it("keeps a narrow window's popover inside it", () => {
		const p = placeSideThread({ kind: "rect", rect: { left: 10, right: 50, top: 100, bottom: 120 }, viewport: { width: 300, height: 900 }, contentHeight: 100 });
		assert.equal(p.style.width, 300 - 16);
	});
});

describe("clampDragged", () => {
	it("keeps a dragged popover fully inside the window", () => {
		assert.deepEqual(clampDragged({ x: -50, y: -20 }, { width: 416, height: 300 }, viewport), { x: 8, y: 8 });
		assert.deepEqual(clampDragged({ x: 1300, y: 800 }, { width: 416, height: 300 }, viewport), { x: 1400 - 416 - 8, y: 900 - 300 - 8 });
		assert.deepEqual(clampDragged({ x: 200, y: 150 }, { width: 416, height: 300 }, viewport), { x: 200, y: 150 });
	});
});

describe("native traffic-light corner", () => {
	const desktop = { ...viewport, trafficLights: { width: 92, height: 60 } };
	it("excludes only the corner, using the closest available edge", () => {
		assert.deepEqual(clampDragged({ x: 80, y: 10 }, { width: 416, height: 300 }, desktop), { x: 92, y: 10 });
		assert.deepEqual(clampDragged({ x: 8, y: 50 }, { width: 416, height: 300 }, desktop), { x: 8, y: 60 });
		assert.deepEqual(clampDragged({ x: 200, y: 8 }, { width: 416, height: 300 }, desktop), { x: 200, y: 8 });
	});
	it("also protects anchored openings, not just dragged windows", () => {
		const placed = placeSideThread({ kind: "rect", rect: { left: 8, right: 40, top: 12, bottom: 28 }, viewport: desktop, contentHeight: 300 });
		assert.ok(placed.style.left >= 92 || (placed.style.top ?? 0) >= 60);
	});
	it("fits resized/full-width frames below the corner across native zoom factors", () => {
		for (const zoom of [0.8, 1, 1.5, 2]) {
			const vp = { width: 350, height: 300, trafficLights: { width: 92 / zoom, height: 60 / zoom } };
			for (const width of [200, 334]) for (const height of [160, 900]) for (const x of [-50, 8, 80, 300]) for (const y of [-10, 8, 50, 280]) {
				const frame = fitSideThreadFrame({ x, y, height }, width, vp);
				assert.ok(frame.x >= 8 && frame.y >= 8);
				assert.ok(frame.x + width <= vp.width - 8);
				assert.ok(frame.y + frame.height <= vp.height - 8);
				assert.ok(frame.x >= vp.trafficLights.width || frame.y >= vp.trafficLights.height);
			}
		}
	});
});

it("a host window can clear right-hand desktop controls without reserving the entire top edge", () => {
	const vp = { width: 900, height: 600, windowControls: { width: 140, height: 36 } };
	assert.deepEqual(clampDragged({ x: 470, y: 8 }, { width: 416, height: 300 }, vp), { x: 470, y: 36 });
	assert.deepEqual(clampDragged({ x: 350, y: 8 }, { width: 416, height: 300 }, vp), { x: 344, y: 8 });
	assert.deepEqual(fitResizableSideThreadFrame({ x: 0, y: 0, width: 1950, height: 1950 }, vp), { x: 8, y: 36, width: 884, height: 556 });
});

describe("eight-edge/corner resizing", () => {
	const frame = { x: 400, y: 300, width: 600, height: 300 };
	it("keeps the opposite edge fixed for every handle", () => {
		for (const edge of ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as SideThreadResizeEdge[]) {
			const next = resizeSideThread(frame, edge, { x: 40, y: 30 }, viewport);
			assert.equal(next.x, edge.includes("w") ? 440 : 400, edge);
			assert.equal(next.y, edge.includes("n") ? 330 : 300, edge);
			assert.equal(next.width, edge.includes("w") ? 560 : edge.includes("e") ? 640 : 600, edge);
			assert.equal(next.height, edge.includes("n") ? 270 : edge.includes("s") ? 330 : 300, edge);
		}
	});
	it("retains the default width and vertical minimum, with viewport bounds winning", () => {
		assert.equal(resizeSideThread(frame, "e", { x: -2000, y: 0 }, viewport).width, SIDE_THREAD_WIDTH);
		const west = resizeSideThread(frame, "w", { x: 2000, y: 0 }, viewport);
		assert.equal(west.width, SIDE_THREAD_WIDTH); assert.equal(west.x + west.width, frame.x + frame.width);
		assert.equal(resizeSideThread(frame, "s", { x: 0, y: -2000 }, viewport).height, SIDE_THREAD_MIN_HEIGHT);
		assert.equal(resizeSideThread(frame, "s", { x: 0, y: 2000 }, viewport).height, 900 - 300 - 8);
		assert.equal(resizeSideThread(frame, "n", { x: 0, y: 2000 }, viewport).height, SIDE_THREAD_MIN_HEIGHT);
		assert.equal(resizeSideThread({ ...frame, height: 100 }, "e", { x: 100, y: 0 }, viewport).height, 100, "horizontal changes don't force a taller composer");
		const tiny = fitResizableSideThreadFrame(frame, { width: 300, height: 100 });
		assert.equal(tiny.width, 284); assert.equal(tiny.height, 84);
	});
	it("bounds all eight handles at extreme pointer positions and native zooms", () => {
		for (const zoom of [0.5, 0.8, 1, 1.5, 2]) for (const windowWidth of [300, 800, 1400]) {
			const vp = { width: windowWidth, height: 300, trafficLights: { width: 92 / zoom, height: 60 / zoom } };
			for (const edge of ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as SideThreadResizeEdge[]) for (const travel of [{ x: -5000, y: -5000 }, { x: 5000, y: 5000 }]) {
				const next = resizeSideThread(frame, edge, travel, vp);
				assert.ok(next.width >= Math.min(SIDE_THREAD_WIDTH, vp.width - 16));
				assert.ok(next.x >= 8 && next.y >= 8);
				assert.ok(next.x + next.width <= vp.width - 8); assert.ok(next.y + next.height <= vp.height - 8);
				assert.ok(next.x >= vp.trafficLights.width || next.y >= vp.trafficLights.height);
			}
		}
	});
	it("keeps a chosen width on subsequent drag/fit operations", () => {
		const wide = resizeSideThread(frame, "w", { x: -250, y: 0 }, viewport);
		assert.equal(wide.width, 850);
		assert.equal(fitResizableSideThreadFrame({ ...wide, x: 700 }, viewport).width, 850);
	});
});
