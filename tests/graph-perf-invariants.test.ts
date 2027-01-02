/**
 * Permanent invariants for Stage 4 Core graph canvas, graph view, and chain
 * table performance upgrades (Tasks 4.1, 4.2, and 4.3).
 *
 * Every guard checks deterministic behavior, pixel/label parity, or zero-alloc
 * contracts rather than fragile wall-clock thresholds.
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { zoomIdentity } from "d3-zoom";
import {
	boxBlurRound,
	CLUSTER_LIGHTNESS,
	GraphCanvasRenderer,
	isImpNodeId,
	pickNearest,
	type CanvasData,
} from "../components/graph-canvas.ts";
import { ChainTableBody } from "../components/chain-table.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { formatChainLine } from "../src/core/chains.ts";
import { DEFAULT_RENDER_SETTINGS } from "../src/core/render-settings.ts";
import type { GraphChain, GraphNode } from "../src/core/contracts.ts";

interface MockCounters {
	measureText: number;
	fillText: string[];
	getImageData: number;
	putImageData: number;
	drawImageAlpha: number | null;
	getBoundingClientRect: number;
	strokeStyles: string[];
	segments: Array<{ x0: number; y0: number; x1: number; y1: number; style: string }>;
}

function createCounters(): MockCounters {
	return {
		measureText: 0,
		fillText: [],
		getImageData: 0,
		putImageData: 0,
		drawImageAlpha: null,
		getBoundingClientRect: 0,
		strokeStyles: [],
		segments: [],
	};
}

function makeMockCanvas(width: number, height: number, counters: MockCounters) {
	let w = width;
	let h = height;
	let pixels = new Uint8ClampedArray(w * h * 4);
	let font = "500 12px sans-serif";
	let strokeStyle = "#000";
	let fillStyle = "#000";
	let lineWidth = 1;
	let globalAlpha = 1;
	const alphaStack: number[] = [];
	let curPath: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
	let curX = 0;
	let curY = 0;
	const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
	const rect = { left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0, toJSON() {} };

	const ensureSize = () => {
		const size = Math.max(1, w | 0) * Math.max(1, h | 0) * 4;
		if (pixels.length !== size) pixels = new Uint8ClampedArray(size);
	};

	const ctx = {
		get font() { return font; },
		set font(v: string) { font = v; },
		get strokeStyle() { return strokeStyle; },
		set strokeStyle(v: string) { strokeStyle = v; },
		get fillStyle() { return fillStyle; },
		set fillStyle(v: string) { fillStyle = v; },
		get lineWidth() { return lineWidth; },
		set lineWidth(v: number) { lineWidth = v; },
		get globalAlpha() { return globalAlpha; },
		set globalAlpha(v: number) { globalAlpha = v; },
		lineCap: "butt",
		textAlign: "left",
		textBaseline: "alphabetic",
		imageSmoothingEnabled: true,
		setTransform() {},
		save() { alphaStack.push(globalAlpha); },
		restore() { if (alphaStack.length > 0) globalAlpha = alphaStack.pop()!; },
		clearRect() { ensureSize(); pixels.fill(0); },
		beginPath() { curPath = []; },
		moveTo(x: number, y: number) { curX = x; curY = y; },
		lineTo(x: number, y: number) { curPath.push({ x0: curX, y0: curY, x1: x, y1: y }); curX = x; curY = y; },
		arc() {},
		closePath() {},
		stroke(pathArg?: unknown) {
			if (pathArg) return;
			if (curPath.length > 0) counters.strokeStyles.push(strokeStyle);
			for (const seg of curPath) counters.segments.push({ ...seg, style: strokeStyle });
			ensureSize();
			if (pixels.length >= 4) {
				pixels[0] = 120;
				pixels[1] = 160;
				pixels[2] = 220;
				pixels[3] = 255;
			}
		},
		fill() {},
		drawImage() { counters.drawImageAlpha = globalAlpha; },
		createRadialGradient() { return { addColorStop() {} }; },
		measureText(text: string) {
			counters.measureText++;
			const match = /([\d.]+)px/.exec(font);
			const px = match ? Number(match[1]) : 12;
			return { width: text.length * px * 0.56 };
		},
		fillText(text: string) { counters.fillText.push(text); },
		getImageData(_sx: number, _sy: number, sw: number, sh: number) {
			counters.getImageData++;
			ensureSize();
			const out = new Uint8ClampedArray(sw * sh * 4);
			out.set(pixels.subarray(0, out.length));
			return { data: out, width: sw, height: sh };
		},
		putImageData(img: { data: Uint8ClampedArray }) {
			counters.putImageData++;
			ensureSize();
			pixels.set(img.data.subarray(0, pixels.length));
		},
	};

	const canvas = {
		get width() { return w; },
		set width(v: number) { w = v; ensureSize(); },
		get height() { return h; },
		set height(v: number) { h = v; ensureSize(); },
		clientWidth: width,
		clientHeight: height,
		style: { cursor: "" },
		ownerDocument: null as unknown,
		getContext() { return ctx; },
		getBoundingClientRect() {
			counters.getBoundingClientRect++;
			return rect;
		},
		addEventListener(type: string, fn: (...args: unknown[]) => void) {
			let set = listeners.get(type);
			if (!set) { set = new Set(); listeners.set(type, set); }
			set.add(fn);
		},
		removeEventListener(type: string, fn: (...args: unknown[]) => void) {
			listeners.get(type)?.delete(fn);
		},
		dispatch(type: string, evt: unknown) {
			for (const fn of listeners.get(type) ?? []) fn(evt);
		},
		listenerCount(type: string) { return listeners.get(type)?.size ?? 0; },
		setPointerCapture() {},
		releasePointerCapture() {},
		setAttribute() {},
		getAttribute() { return null; },
		removeAttribute() {},
	};

	return { canvas, ctx, rect };
}

function setupRendererEnv() {
	const dom = parseHTML("<html><body><main></main></body></html>");
	const counters = createCounters();
	const resizeCallbacks: Array<() => void> = [];
	const winListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
	const origWinAdd = dom.window.addEventListener.bind(dom.window);
	const origWinRemove = dom.window.removeEventListener.bind(dom.window);
	dom.window.addEventListener = (type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
		let set = winListeners.get(type);
		if (!set) { set = new Set(); winListeners.set(type, set); }
		set.add(fn);
		origWinAdd(type, fn, opts as boolean | AddEventListenerOptions | undefined);
	};
	dom.window.removeEventListener = (type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
		winListeners.get(type)?.delete(fn);
		origWinRemove(type, fn, opts as boolean | AddEventListenerOptions | undefined);
	};

	const origCreate = dom.document.createElement.bind(dom.document);
	(dom.document as { createElement: (tag: string) => unknown }).createElement = (tag: string) => {
		if (tag.toLowerCase() === "canvas") {
			const c = makeMockCanvas(256, 256, counters);
			c.canvas.ownerDocument = dom.document;
			return c.canvas;
		}
		return origCreate(tag);
	};

	const globals: Record<string, unknown> = {
		window: dom.window,
		document: dom.document,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		SVGElement: dom.window.SVGElement,
		Path2D: class { moveTo() {} lineTo() {} arc() {} closePath() {} },
		ResizeObserver: class {
			constructor(cb: () => void) { resizeCallbacks.push(cb); }
			observe() {}
			disconnect() {}
		},
		requestAnimationFrame: () => 1,
		cancelAnimationFrame: () => {},
		devicePixelRatio: 1,
	};
	const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	Object.assign(globalThis, globals);
	(dom.window as unknown as Record<string, unknown>).devicePixelRatio = 1;

	const main = makeMockCanvas(800, 600, counters);
	main.canvas.ownerDocument = dom.document;
	const renderer = new GraphCanvasRenderer(
		main.canvas as unknown as HTMLCanvasElement,
		{ onSelect() {}, onContext() {}, onStageClick() {}, onCameraMove() {}, onCommit() {} },
		{ k: 1, x: 400, y: 300 },
	);

	const cleanup = () => {
		renderer.destroy();
		for (const [key, desc] of saved) {
			if (desc) Object.defineProperty(globalThis, key, desc);
			else Reflect.deleteProperty(globalThis, key);
		}
	};

	return { renderer, rAny: renderer as unknown as Record<string, unknown>, counters, main, dom, resizeCallbacks, winListeners, cleanup };
}

function sampleData(): CanvasData {
	return {
		nodes: [
			{ id: "n1", x: 0, y: 0, label: "Alpha node" },
			{ id: "n2", x: 50, y: 0, label: "Beta node" },
			{ id: "n3", x: 200, y: 0, label: "Gamma node" },
			{ id: "n4", x: 250, y: 0, label: "Delta node" },
			{ id: "arg_1", x: 25, y: 10, label: "" },
		],
		edges: [
			{ from: "n1", to: "n2" },
			{ from: "n3", to: "n4" },
		],
		clusters: [
			{ id: "c1", label: "First cluster", members: ["n1", "n2"] },
			{ id: "c2", label: "Second cluster", members: ["n3", "n4"] },
		],
		colors: {
			node: "#9aa5ce",
			edge: "#565f89",
			label: "#a9b1d6",
			hoverText: "#c0caf5",
			clusterLightness: CLUSTER_LIGHTNESS.dark,
		},
		fontFamily: "sans-serif",
	};
}

describe("Stage 4 Core graph canvas invariants", () => {
	it("position-only drag ticks run zero measureText calls and preserve setClusterLabels patches", () => {
		const env = setupRendererEnv();
		try {
			const data = sampleData();
			env.renderer.setData(data);
			// Patch before the first draw().
			env.renderer.setClusterLabels(new Map([["c1", "Renamed before draw"]]));
			env.renderer.setSettings({ ...DEFAULT_RENDER_SETTINGS, clusterLabels: true });
			(env.rAny.draw as () => void).call(env.renderer);

			// Patch after draw(), then drive 30 active physics ticks.
			env.renderer.setClusterLabels(new Map([["c2", "Renamed after draw"]]));
			const sim = env.rAny.sim as { alpha: (v: number) => void; alphaTarget: (v: number) => void };
			sim.alpha(0.8);
			sim.alphaTarget(0.3);
			env.rAny.simActive = true;
			env.rAny.dragId = "n1";
			env.counters.measureText = 0;
			for (let f = 0; f < 30; f++) {
				(env.rAny.advanceSim as () => boolean).call(env.renderer);
				(env.rAny.draw as () => void).call(env.renderer);
			}
			assert.equal(env.counters.measureText, 0, "drag frames must not re-wrap labels");
			const meta = env.rAny.regionMeta as Array<{ id: string; label: string | null; lines: string[] | null }>;
			assert.equal(meta.find((m) => m.id === "c1")?.label, "Renamed before draw");
			assert.equal(meta.find((m) => m.id === "c2")?.label, "Renamed after draw");
			assert.ok((meta.find((m) => m.id === "c2")?.lines?.length ?? 0) > 0);
		} finally {
			env.cleanup();
		}
	});

	it("revealing hidden clusters during throttled active physics still wraps their labels", () => {
		const env = setupRendererEnv();
		try {
			env.renderer.setData(sampleData());
			env.renderer.setSettings({ ...DEFAULT_RENDER_SETTINGS, clusterLabels: true });
			env.renderer.setVisible(new Set(["n1", "n2"]));
			(env.rAny.draw as () => void).call(env.renderer);

			env.rAny.simActive = true;
			env.rAny.frameCount = 0; // next draws hit 1 (%3=1), 2 (%3=2), 3 (%3=0)
			env.renderer.setVisible(null);
			(env.rAny.draw as () => void).call(env.renderer);
			(env.rAny.draw as () => void).call(env.renderer);
			(env.rAny.draw as () => void).call(env.renderer);

			const meta = env.rAny.regionMeta as Array<{ id: string; lines: string[] | null; width: number }>;
			const c2 = meta.find((m) => m.id === "c2");
			assert.ok(c2, "revealed cluster appears in regionMeta");
			assert.deepEqual(c2.lines, ["Second cluster"]);
			assert.ok(c2.width > 0);
		} finally {
			env.cleanup();
		}
	});

	it("buildRegions preserves cluster paint order, visibility filter, zero-blur fast path, and pools Float32Arrays", () => {
		const env = setupRendererEnv();
		try {
			env.renderer.setData(sampleData());
			env.renderer.setSettings({ ...DEFAULT_RENDER_SETTINGS, clusterLabels: true });
			env.renderer.setRegionTuning({ enabled: true, bitmap: 128, blur: 20, dilation: 20, edgeAlpha: 0.25 });

			env.counters.strokeStyles.length = 0;
			(env.rAny.draw as () => void).call(env.renderer);
			assert.equal(env.counters.strokeStyles.length, 2, "c1 and c2 painted in order");

			// Visibility filter drops edges with either endpoint hidden.
			env.counters.segments.length = 0;
			env.renderer.setVisible(new Set(["n1", "n3", "n4"]));
			(env.rAny.draw as () => void).call(env.renderer);
			assert.equal(env.counters.segments.length, 1, "only fully visible c2 edge strokes");

			// Steady-size rebuilds allocate zero new Float32Arrays.
			env.renderer.setVisible(null);
			(env.rAny.draw as () => void).call(env.renderer);
			const origF32 = globalThis.Float32Array;
			let f32Allocs = 0;
			globalThis.Float32Array = new Proxy(origF32, {
				construct(target, args, newTarget) {
					f32Allocs++;
					return Reflect.construct(target, args, newTarget);
				},
			});
			try {
				for (let i = 0; i < 15; i++) (env.rAny.buildRegions as () => void).call(env.renderer);
			} finally {
				globalThis.Float32Array = origF32;
			}
			assert.equal(f32Allocs, 0, "pooled blur buffers must allocate zero Float32Arrays");

			// Zero-blur path skips getImageData/putImageData and restores globalAlpha.
			env.counters.getImageData = 0;
			env.counters.putImageData = 0;
			env.counters.drawImageAlpha = null;
			env.rAny.regionTuning = { ...(env.rAny.regionTuning as object), blur: 0, edgeAlpha: 0.3 };
			env.rAny.regionBuiltVersion = -2;
			(env.rAny.draw as () => void).call(env.renderer);
			assert.equal(env.counters.getImageData, 0);
			assert.equal(env.counters.putImageData, 0);
			assert.equal(env.counters.drawImageAlpha, 0.3);
			assert.equal(env.main.ctx.globalAlpha, 1);
		} finally {
			env.cleanup();
		}
	});

	it("boxBlurRound matches clamped reference across edge dimensions", () => {
		// 1x1 with radius > width
		const one = new Float32Array([10, 20, 30, 100]);
		const oneDst = new Float32Array(4);
		boxBlurRound(one, new Float32Array(4), oneDst, 1, 1, 5);
		assert.ok(Math.abs(oneDst[3]! - 100) < 1e-3);

		// radius 0 exact copy
		const small = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]);
		const zeroDst = new Float32Array(8);
		boxBlurRound(small, new Float32Array(8), zeroDst, 2, 1, 0);
		assert.deepEqual([...zeroDst], [...small]);

		// non-square 3x2 with radius 10 matches naive clamped-window blur
		const w = 3, h = 2, r = 10, div = r * 2 + 1;
		const src = new Float32Array(w * h * 4);
		src[0] = 180;
		src[3] = 180;
		const refTmp = new Float32Array(src.length);
		const refDst = new Float32Array(src.length);
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				for (let ch = 0; ch < 4; ch++) {
					let s = 0;
					for (let dx = -r; dx <= r; dx++) s += src[(y * w + Math.min(Math.max(x + dx, 0), w - 1)) * 4 + ch]!;
					refTmp[(y * w + x) * 4 + ch] = s / div;
				}
			}
		}
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				for (let ch = 0; ch < 4; ch++) {
					let s = 0;
					for (let dy = -r; dy <= r; dy++) s += refTmp[(Math.min(Math.max(y + dy, 0), h - 1) * w + x) * 4 + ch]!;
					refDst[(y * w + x) * 4 + ch] = s / div;
				}
			}
		}
		const dst = new Float32Array(src.length);
		boxBlurRound(src, new Float32Array(src.length), dst, w, h, r);
		for (let i = 0; i < dst.length; i++) assert.ok(Math.abs(dst[i]! - refDst[i]!) < 1e-3);
	});

	it("frustum culling skips off-screen node and cluster labels without culling visible ones", () => {
		const env = setupRendererEnv();
		try {
			const data: CanvasData = {
				...sampleData(),
				nodes: [
					{ id: "n_in", x: 0, y: 0, label: "Visible multi line label text" },
					{ id: "n_out", x: 5000, y: 5000, label: "Offscreen node" },
				],
				edges: [],
				clusters: [
					{ id: "c_in", label: "Visible cluster", members: ["n_in"] },
					{ id: "c_out", label: "Offscreen cluster", members: ["n_out"] },
				],
			};
			env.renderer.setData(data);
			env.renderer.setSettings({ ...DEFAULT_RENDER_SETTINGS, clusterLabels: true });

			// Zoomed in so node labels render.
			env.rAny.transform = zoomIdentity.translate(400, 300).scale(8);
			env.counters.fillText.length = 0;
			(env.rAny.draw as () => void).call(env.renderer);
			assert.ok(env.counters.fillText.some((t) => t.includes("Visible")));
			assert.ok(!env.counters.fillText.some((t) => t.includes("Offscreen")));

			// Zoomed out so cluster labels render.
			env.rAny.transform = zoomIdentity.translate(400, 300).scale(0.1);
			env.counters.fillText.length = 0;
			(env.rAny.draw as () => void).call(env.renderer);
			assert.ok(env.counters.fillText.includes("Visible cluster"));
			assert.ok(!env.counters.fillText.includes("Offscreen cluster"));
		} finally {
			env.cleanup();
		}
	});

	it("pickAt preserves screen-space parity, first-wins tie-break, isImpNodeId exclusion, and cached rect invalidation", () => {
		const env = setupRendererEnv();
		try {
			const data: CanvasData = {
				...sampleData(),
				nodes: [
					{ id: "arg_imp", x: 50, y: 0, label: "" },
					{ id: "n_first", x: 47, y: 0, label: "First" },
					{ id: "n_second", x: 53, y: 0, label: "Second" },
				],
				edges: [],
				clusters: [],
			};
			env.renderer.setData(data);
			env.renderer.setSettings(DEFAULT_RENDER_SETTINGS);
			const pickAt = env.rAny.pickAt as (px: number, py: number) => { id: string } | null;

			for (const t of [zoomIdentity, zoomIdentity.translate(120, -40).scale(2.5), zoomIdentity.translate(300, 200).scale(0.4)]) {
				env.rAny.transform = t;
				const maxDist = DEFAULT_RENDER_SETTINGS.nodeSize * t.k + 10;
				const ref = data.nodes
					.filter((n) => !isImpNodeId(n.id))
					.map((n) => ({ id: n.id, x: n.x * t.k + t.x, y: n.y * t.k + t.y }));
				for (const wx of [44, 47, 50, 53, 120]) {
					const px = wx * t.k + t.x;
					const py = t.y;
					assert.equal(pickAt.call(env.renderer, px, py)?.id ?? null, pickNearest(ref, px, py, maxDist)?.id ?? null);
				}
				// Equidistant tie-break picks first non-imp node.
				assert.equal(pickAt.call(env.renderer, 50 * t.k + t.x, t.y)?.id, "n_first");
			}

			// Rect cache: 50 pointermoves read once; invalidation events clear it.
			env.counters.getBoundingClientRect = 0;
			for (let i = 0; i < 50; i++) env.main.canvas.dispatch("pointermove", { clientX: 100 + i, clientY: 100 });
			assert.equal(env.counters.getBoundingClientRect, 1);
			for (const fire of [
				() => env.resizeCallbacks.forEach((cb) => cb()),
				() => env.dom.window.dispatchEvent(new env.dom.window.Event("scroll")),
				() => env.dom.window.dispatchEvent(new env.dom.window.Event("resize")),
				() => env.main.canvas.dispatch("pointerenter", {}),
				() => env.main.canvas.dispatch("pointerdown", { button: 0, clientX: 10, clientY: 10, pointerId: 1, preventDefault() {} }),
				() => env.main.canvas.dispatch("contextmenu", { clientX: 10, clientY: 10, preventDefault() {} }),
			]) {
				const before = env.counters.getBoundingClientRect;
				fire();
				env.main.canvas.dispatch("pointermove", { clientX: 100, clientY: 100 });
				assert.ok(env.counters.getBoundingClientRect > before, "invalidation event must refresh cached rect");
			}

			// destroy() detaches window and canvas listeners cleanly.
			env.renderer.destroy();
			assert.equal(env.winListeners.get("scroll")?.size ?? 0, 0);
			assert.equal(env.winListeners.get("resize")?.size ?? 0, 0);
			assert.equal(env.main.canvas.listenerCount("pointerenter"), 0);
		} finally {
			env.cleanup();
		}
	});

	it("GraphView defers settings and physicsMode as one atomic pair", () => {
		const src = readFileSync(new URL("../components/graph-view.tsx", import.meta.url), "utf8");
		assert.match(src, /const deferredRenderSettings = useDeferredValue\(renderSettings\);/);
		assert.match(src, /rendererRef\.current\?\.setSettings\(deferredSettings\);/);
		assert.match(src, /rendererRef\.current\?\.setRegionTuning\(deferredRegionTuning\);/);
		assert.match(src, /renderer\.setPhysicsTuning\(deferredPhysicsTuning, mode\);/);
		assert.doesNotMatch(src, /useDeferredValue\(settings\)/);
		assert.doesNotMatch(src, /useDeferredValue\(physicsTuning\)/);
	});

	it("ChainTableBody preserves exact formatChainLine aria-label parity across multi-premise, singleton, and missing nodes", () => {
		const nodes: GraphNode[] = [
			{ id: "a", name: "First premise", statement: "A", aliases: [], createdAt: "2026-09-20T10:00:00.000Z", provenance: [{ chatId: "chat1", messageId: "m1" }] },
			{ id: "b", name: "Second premise", statement: "B", aliases: [], createdAt: "2026-09-20T10:00:00.000Z", provenance: [{ chatId: "chat1", messageId: "m2" }] },
			{ id: "c", name: "Conclusion", statement: "C", aliases: [], createdAt: "2026-09-20T10:00:00.000Z", provenance: [{ chatId: "chat1", messageId: "m3" }] },
			{ id: "solo", name: "Standalone", statement: "S", aliases: [], createdAt: "2026-09-20T10:00:00.000Z", provenance: [{ chatId: "chat1", messageId: "m4" }] },
		];
		const chains: GraphChain[] = [
			{ id: "arg_1", premises: ["b", "a"], conclusion: "c", provenance: [], createdAt: "2026-09-20T10:00:00.000Z" },
		];
		const html = renderToStaticMarkup(
			React.createElement(
				InteractionLayersProvider,
				null,
				React.createElement(ChainTableBody, {
					nodes,
					chains,
					sessions: { chat1: "Lesson one" },
					fileSources: {},
					query: "",
					onQuery() {},
					sort: { col: "name", dir: 1 },
					onSort() {},
					selection: new Set<string>(),
					expandedClusters: new Set(["chat1"]),
					expandedChains: new Set<string>(),
					onToggleCluster() {},
					onToggleChain() {},
					onToggleNodes() {},
					onClear() {},
					onDelete() {},
					onClose() {},
				}),
			),
		);
		const doc = parseHTML(html).document;
		const byId = Object.fromEntries(nodes.map((n) => [n.id, { name: n.name }]));
		assert.equal(
			doc.querySelector('[data-testid="chain-row-arg_1"]')?.getAttribute("aria-label"),
			formatChainLine({ premises: ["b", "a"], conclusion: "c" }, byId),
		);
		assert.equal(
			doc.querySelector('[data-testid="chain-row-solo"]')?.getAttribute("aria-label"),
			formatChainLine({ premises: [], conclusion: "solo" }, byId),
		);
	});
});
