import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { placeBelowControls, placeSideThread } from "../components/side-thread-float.ts";
import { clampDragged, fitFloatingHeightAt as fitSideThreadFrame, fitFloatingFrame as fitResizableSideThreadFrame, resizeFloatingFrame as resizeSideThread, FLOATING_WINDOW_MIN_HEIGHT as SIDE_THREAD_MIN_HEIGHT, FLOATING_WINDOW_WIDTH as SIDE_THREAD_WIDTH, type FloatingResizeEdge as SideThreadResizeEdge } from "../components/floating-window-geometry.ts";

const viewport = { width: 1400, height: 900 };

describe("placeBelowControls", () => {
	it("opens at the top right below the page controls and clear of a right panel", () => {
		assert.deepEqual(placeBelowControls(viewport, { top: 60, right: 1400 }), { style: { left: 1400 - SIDE_THREAD_WIDTH - 8, width: SIDE_THREAD_WIDTH, top: 68 }, maxHeight: 540 });
		assert.equal(placeBelowControls(viewport, { top: 60, right: 1048 }).style.left, 1048 - SIDE_THREAD_WIDTH - 8);
	});
	it("stays inside a small page and below the native window controls", () => {
		const small = placeBelowControls({ width: 360, height: 320 }, { top: 60, right: 360 });
		assert.deepEqual(small, { style: { left: 8, width: 344, top: 68 }, maxHeight: 192 });
		assert.equal(placeBelowControls({ ...viewport, windowControls: { width: 140, height: 40 } }, { top: 0, right: 1400 }).style.top, 40);
		assert.equal(placeBelowControls({ width: 440, height: 900, trafficLights: { width: 80, height: 44 } }, { top: 0, right: 440 }).style.top, 44);
	});
});

describe("placeSideThread", () => {
	it("aligns to the right below the session header", () => {
		const p = placeSideThread(viewport, { top: 68, right: 1400 });
		assert.deepEqual(p.style, { left: 1400 - SIDE_THREAD_WIDTH - 8, top: 76, width: SIDE_THREAD_WIDTH });
		assert.equal(p.maxHeight, 540);
	});

	it("keeps the session float below the native controls on the right", () => {
		const viewport = { width: 900, height: 600, windowControls: { width: 140, height: 36 } };
		assert.equal(placeSideThread(viewport, { top: 0, right: 900 }).style.top, 36);
		assert.equal(placeSideThread(viewport, { top: 0, right: 600 }).style.top, 8);
	});

	it("fits below a wrapped header in a narrow window", () => {
		const p = placeSideThread({ width: 300, height: 340 }, { top: 144, right: 300 });
		assert.deepEqual(p.style, { left: 8, top: 152, width: 284 });
		assert.equal(p.maxHeight, 180);
	});

	it("keeps a tall dock usable without overflowing a short viewport", () => {
		const viewport = { width: 650, height: 220 };
		const p = placeSideThread(viewport, { right: 650, top: 0 }, { left: 30, right: 620, top: 28 });
		assert.equal(p.maxHeight, 0.6 * viewport.height);
		assert.equal(p.style.top, 8);
		assert.ok(p.style.top + p.maxHeight <= viewport.height - 8);
	});

	it("keeps the input usable beside a right panel in a narrow split", () => {
		const p = placeSideThread({ width: 640, height: 750 }, { top: 60, right: 416 });
		assert.deepEqual(p.style, { left: 8, top: 68, width: 400 });
	});

	it("keeps the opening under the session controls as the dock changes at desktop zoom", () => {
		for (const zoom of [1, 1.25, 1.75, 2]) {
			const viewport = { width: 660 / zoom, height: 700 / zoom, trafficLights: { width: 92 / zoom, height: 60 / zoom } };
			const body = { right: viewport.width - 80 / zoom, top: 72 / zoom };
			const composer = { left: 16, right: body.right - 12, top: viewport.height - 46 };
			const quiz = { ...composer, top: viewport.height - 200 };
			const a = placeSideThread(viewport, body, composer);
			const b = placeSideThread(viewport, body, quiz);
			assert.deepEqual(a.style, b.style, "changing dock must not dislodge the float");
			assert.ok(b.style.top >= Math.max(body.top + 8, viewport.trafficLights.height));
			assert.equal(b.style.left + b.style.width, body.right - 8);
			assert.ok(b.maxHeight <= a.maxHeight);
			assert.ok(b.style.top + b.maxHeight <= viewport.height - 8);
		}
	});

	it("leaves space for an overlapping composer without clipping a helper beside it", () => {
		const body = { top: 60, right: 960 };
		const dock = { left: 112, right: 848, top: 310 };
		const short = { width: 960, height: 480 };
		const p = placeSideThread(short, body, dock);
		assert.equal(p.style.top + p.maxHeight, dock.top - 8);
		assert.equal(placeSideThread(short, body, { ...dock, right: 500 }).maxHeight, 288);
		assert.equal(placeSideThread(short, body, { top: 80, left: 800, right: 800 }).maxHeight, 288, "a zero-width dock reserves no space");
		assert.equal(placeSideThread(short, body, { ...dock, top: 80 }).maxHeight, SIDE_THREAD_MIN_HEIGHT);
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
	it("clears native controls when the opening spans the window", () => {
		const placed = placeSideThread({ ...desktop, width: 390 });
		assert.equal(placed.style.top, 60);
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
