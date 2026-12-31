import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { GraphView } from "../components/graph-view.tsx";
import { GraphCanvasRenderer, type CanvasData } from "../components/graph-canvas.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import {
	ARROW_LENGTH_LADDER, CHARGE_RANGE, CLUSTER_LABEL_SIZE_LADDER, DEFAULT_RENDER_SETTINGS,
	NODE_SIZE_LADDER,
	REGION_BITMAP_OPTIONS, REGION_BLUR_LADDER, REGION_DILATION_LADDER, REGION_EDGE_ALPHA_LADDER,
	type GraphRenderSettings,
} from "../src/core/render-settings.ts";
import type { GraphSnapshot, LayoutNode, Position } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

it("opening and restoring defaults leave the layout still; a drag and a manual physics edit move and save it", async (t) => {
	const dom = parseHTML("<html><body><main></main></body></html>");
	const globals = {
		window: dom.window, document: dom.document, Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement, SVGElement: dom.window.SVGElement, IS_REACT_ACT_ENVIRONMENT: true,
		Path2D: class {}, ResizeObserver: class { observe() {} disconnect() {} },
	};
	const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreDom = installModalDom(dom);
	const computedStyle = globalThis.getComputedStyle;
	t.mock.method(globalThis, "getComputedStyle", (element: Element) => ({ ...computedStyle(element), getPropertyValue: () => "" }));
	// No paint in this synthetic DOM. The renderer's real data feed, frame
	// loop, d3 simulation, settle detection and commit debounce all run.
	t.mock.method(dom.window.HTMLCanvasElement.prototype, "getContext", function (this: HTMLCanvasElement) {
		// No viewport fit in linkedom: world and synthetic pointer coordinates coincide.
		Object.defineProperties(this, { clientWidth: { value: 0 }, clientHeight: { value: 0 } });
		return { setTransform() {} };
	});
	t.mock.method(GraphCanvasRenderer.prototype as unknown as { draw(): void }, "draw", () => {});
	let drawnSettings: GraphRenderSettings | undefined;
	const setSettings = GraphCanvasRenderer.prototype.setSettings;
	t.mock.method(GraphCanvasRenderer.prototype, "setSettings", function (this: GraphCanvasRenderer, next: GraphRenderSettings) {
		drawnSettings = next;
		setSettings.call(this, next);
	});
	// Observe the tuning at the real simulation build, not just the saved preferences.
	type PhysicsBuild = { buildSim(): void; physicsTuning: GraphRenderSettings["physics"] };
	const builds: GraphRenderSettings["physics"][] = [];
	const renderer = GraphCanvasRenderer.prototype as unknown as PhysicsBuild;
	const buildSim = renderer.buildSim;
	t.mock.method(renderer, "buildSim", function (this: PhysicsBuild) {
		builds.push({ ...this.physicsTuning });
		buildSim.call(this);
	});
	let data: CanvasData | undefined;
	const setData = GraphCanvasRenderer.prototype.setData;
	t.mock.method(GraphCanvasRenderer.prototype, "setData", function (this: GraphCanvasRenderer, next: CanvasData) {
		data = next;
		setData.call(this, next);
	});
	const frames = new Map<number, FrameRequestCallback>();
	let nextFrame = 0;
	t.mock.method(globalThis, "requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; });
	t.mock.method(globalThis, "cancelAnimationFrame", (id: number) => { frames.delete(id); });
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const stepFrames = (limit: number) => {
		for (let step = 0; step < limit && frames.size > 0; step++) {
			const pending = [...frames.values()];
			frames.clear();
			for (const frame of pending) frame(performance.now());
		}
	};
	const drain = async () => {
		await act(async () => {
			stepFrames(500);
			assert.equal(frames.size, 0, "the layout reaches rest");
			t.mock.timers.tick(1000); // commit and settings debounce windows
		});
	};
	const positions = { a: { x: 70, y: 50 }, b: { x: 95, y: 80 } };
	const defaults = DEFAULT_RENDER_SETTINGS;
	const other = (choices: readonly number[], current: number) => choices.find(choice => choice !== current)!;
	const customized: GraphRenderSettings = {
		...defaults,
		nodeSize: other(NODE_SIZE_LADDER, defaults.nodeSize),
		arrowLength: other(ARROW_LENGTH_LADDER, defaults.arrowLength),
		// These three preferences can be saved off their slider ladders.
		edgeWidth: 0.37,
		labelSize: 2.18,
		labelZoom: 0.0625,
		clusterLabels: !defaults.clusterLabels,
		clusterLabelSize: other(CLUSTER_LABEL_SIZE_LADDER, defaults.clusterLabelSize),
		regions: {
			enabled: !defaults.regions.enabled,
			dilation: other(REGION_DILATION_LADDER, defaults.regions.dilation),
			blur: other(REGION_BLUR_LADDER, defaults.regions.blur),
			bitmap: other(REGION_BITMAP_OPTIONS, defaults.regions.bitmap),
			edgeAlpha: other(REGION_EDGE_ALPHA_LADDER, defaults.regions.edgeAlpha),
		},
		physics: {
			...defaults.physics,
			chargeStrength: other([CHARGE_RANGE.min, CHARGE_RANGE.max], defaults.physics.chargeStrength),
			depthMode: defaults.physics.depthMode === "radial" ? "vertical" : "radial",
		},
	};
	const nodes = Object.keys(positions).map(id => ({ id, name: id, statement: id, aliases: [], createdAt: "now", provenance: [] }));
	const graph: GraphSnapshot = {
		nodes, propositions: nodes, chains: [], edges: [{ from: "a", to: "b" }], logicalEdges: [{ from: "a", to: "b" }],
		impLinks: [], sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [], positions,
	};
	let snapshot = graph;
	let resolveSettings!: (response: Response) => void;
	const settings = new Promise<Response>(resolve => { resolveSettings = resolve; });
	const commits: Record<string, Position>[] = [];
	const preferences: GraphRenderSettings[] = [];
	t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
		switch (url) {
			case "/api/graph": return Response.json(snapshot);
			case "/api/graph/render-settings": {
				if (init?.method !== "PUT") return settings;
				const saved = JSON.parse(init.body as string) as GraphRenderSettings;
				preferences.push(saved);
				return Response.json(saved);
			}
			case "/api/graph/positions":
				assert.equal(init?.method, "PUT");
				commits.push(JSON.parse(init!.body as string));
				return Response.json({});
			case "/api/graph/status": return Response.json({ runs: [] });
			case "/api/graph/costs": return Response.json({ runs: [] });
			case "/api/graph/sources?view=organization": return Response.json({ organization: { version: 1, folders: [], placements: {} } });
			default: throw new Error(`Unexpected fixture request: ${url}`);
		}
	});
	const currentPositions = () => {
		assert.ok(data, "renderer received the graph");
		return Object.fromEntries(data.nodes.map(({ id, x, y }) => [id, { x, y }]));
	};
	const root = createRoot(dom.document.querySelector("main")!);
	try {
		await act(async () => root.render(<InteractionLayersProvider><ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}><GraphView /></ServerEventsProvider></InteractionLayersProvider>));
		await drain();
		assert.deepEqual(currentPositions(), positions, "default tuning before settings arrive leaves the layout still");
		assert.deepEqual(commits, []);
		await act(async () => resolveSettings(Response.json(customized)));
		await drain();
		assert.deepEqual(currentPositions(), positions, "saved tuning after graph load leaves the layout still");
		assert.deepEqual(drawnSettings, customized);
		assert.deepEqual(commits, []);
		assert.deepEqual(preferences, []);

		const pointer = (kind: string, clientX: number, clientY: number) => dom.document.querySelector("canvas")!.dispatchEvent(Object.assign(
			new dom.window.Event(kind, { bubbles: true, cancelable: true }), { button: 0, pointerId: 1, clientX, clientY },
		));
		await act(async () => { pointer("pointerdown", positions.a.x, positions.a.y); });
		const pinned = data!.nodes.find(node => node.id === "a") as LayoutNode;
		const free = data!.nodes.find(node => node.id === "b") as LayoutNode;
		assert.deepEqual([pinned.fx, pinned.fy], [positions.a.x, positions.a.y]);
		assert.ok(free.fx == null && free.fy == null);
		const openSettings = async () => {
			const gear = dom.document.querySelector(".lucide-settings")!.closest("button")!;
			if (gear.getAttribute("aria-expanded") !== "true") await act(async () => gear.click());
		};
		const restoreDefaults = async () => {
			await openSettings();
			const reset = Array.from(dom.document.querySelectorAll("button")).find(button => button.textContent?.trim() === "Restore defaults");
			assert.ok(reset, "the open settings panel offers Restore defaults");
			await act(async () => reset.click());
		};
		await restoreDefaults();
		await act(async () => {
			stepFrames(120); // enough for a reheated sim to move an unpinned node
			t.mock.timers.tick(1000);
		});
		assert.deepEqual(currentPositions(), positions, "reset leaves pinned and unpinned coordinates exactly as they were");
		assert.deepEqual([pinned.fx, pinned.fy], [positions.a.x, positions.a.y], "reset leaves the drag pin in place");
		assert.deepEqual(commits, [], "reset never requests a positions write");
		assert.deepEqual(preferences, [defaults], "reset PUTs the current defaults via the preferences endpoint");
		assert.deepEqual(drawnSettings, defaults, "all render controls feed the reset values to the canvas");

		await act(async () => { pointer("pointerup", positions.a.x, positions.a.y); });
		await drain();
		assert.deepEqual(currentPositions(), positions);
		assert.deepEqual(commits, [], "releasing a pin without dragging does not leave a pending reset commit");

		await restoreDefaults();
		await drain();
		assert.deepEqual(currentPositions(), positions, "resetting settings that already match the defaults is layout-neutral");
		assert.deepEqual(commits, []);

		await act(async () => {
			pointer("pointerdown", positions.a.x, positions.a.y);
			pointer("pointermove", positions.a.x + 45, positions.a.y + 20);
			stepFrames(2);
			pointer("pointerup", positions.a.x + 45, positions.a.y + 20);
		});
		await drain();
		const dragged = currentPositions();
		assert.notDeepEqual(dragged, positions, "a subsequent real drag still moves the layout");
		assert.deepEqual(commits, [dragged], "the drag still saves its final positions");

		const setNonDefaultDepth = async () => {
			await openSettings();
			const depth = dom.document.querySelector<HTMLButtonElement>('button[aria-label="Depth anchor"]')!;
			assert.ok(depth, "physics control is available");
			await act(async () => depth.click());
			const menu = dom.document.getElementById(depth.getAttribute("aria-controls")!)!;
			const edit = menu.querySelector<HTMLButtonElement>(`[role="menuitemradio"][value="${customized.physics.depthMode}"]`)!;
			await act(async () => {
				edit.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
				edit.click();
			});
			assert.equal(depth.isConnected, true, "clicking the portaled menu leaves graph settings open");
			await drain();
		};
		await setNonDefaultDepth();
		assert.notDeepEqual(currentPositions(), dragged, "a deliberate physics edit still moves the graph");
		assert.deepEqual(commits, [dragged, currentPositions()], "only the drag and edited layout are saved");

		const refresh = async (next: GraphSnapshot) => {
			snapshot = next;
			await act(async () => { window.dispatchEvent(new dom.window.Event("lh:graph-revision")); });
			await drain();
		};
		const recreate = async (positions: Record<string, Position>) => {
			await refresh({ ...graph, nodes: [], propositions: [], edges: [], logicalEdges: [], positions: {} });
			assert.equal(dom.document.querySelector("canvas"), null);
			await refresh({ ...graph, positions });
			assert.ok(dom.document.querySelector("canvas"));
			assert.deepEqual(currentPositions(), positions, "recreated canvas loads the resting coordinates unchanged");
		};
		const resting = commits[1]!;
		await recreate(resting);
		assert.deepEqual(commits, [dragged, resting], "renderer recreation is not another physics edit");

		// Play the same drag with no reset, continued after a mid-drag reset,
		// and with a reset after settle has scheduled (but not sent) its PUT.
		const replayDrag = async (resetAt: "none" | "moving" | "pending") => {
			await setNonDefaultDepth();
			await recreate(positions);
			assert.deepEqual(builds.at(-1), { ...defaults.physics, depthMode: customized.physics.depthMode });
			const buildCount = builds.length;
			const commitCount = commits.length;
			await act(async () => {
				pointer("pointerdown", positions.a.x, positions.a.y);
				pointer("pointermove", positions.a.x + 15, positions.a.y + 10);
				stepFrames(2);
			});
			assert.notDeepEqual(currentPositions(), positions, "the drag has started before the reset");
			if (resetAt === "moving") await restoreDefaults();
			await act(async () => {
				pointer("pointermove", positions.a.x + 45, positions.a.y + 20);
				stepFrames(2);
				pointer("pointerup", positions.a.x + 45, positions.a.y + 20);
				stepFrames(500);
			});
			assert.equal(frames.size, 0, "at rest, with the position commit still pending");
			assert.equal(commits.length, commitCount, "commit debounce has not elapsed");
			if (resetAt === "pending") await restoreDefaults();
			await drain();
			const final = currentPositions();
			assert.equal(builds.length, buildCount, "the reset never rebuilds an existing drag or settle");
			assert.deepEqual(commits.slice(commitCount), [final], "exactly the pre-existing drag saves its positions");
			return final;
		};
		const control = await replayDrag("none");
		assert.deepEqual(await replayDrag("moving"), control, "continuing the drag produces the same saved layout after reset");
		assert.deepEqual(await replayDrag("pending"), control, "reset preserves the already-pending positions commit");

		const buildCount = builds.length;
		const start = currentPositions().a!;
		await act(async () => { pointer("pointerdown", start.x, start.y); });
		assert.equal(builds.length, buildCount, "only real movement consumes the pending tuning");
		await act(async () => { pointer("pointermove", start.x + 45, start.y + 20); });
		assert.deepEqual(builds.slice(buildCount), [defaults.physics], "the next real drag builds with the factory physics");
		await act(async () => { pointer("pointerup", start.x + 45, start.y + 20); });
		await drain();
	} finally {
		await act(async () => root.unmount());
		t.mock.restoreAll();
		restoreDom();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});
