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
import { DEFAULT_RENDER_SETTINGS } from "../src/core/render-settings.ts";
import type { GraphSnapshot, Position } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

it("opening and recreating the canvas preserve saved positions; a physics edit moves and commits them", async (t) => {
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
	t.mock.method(dom.window.HTMLCanvasElement.prototype, "getContext", () => ({ setTransform() {} }));
	t.mock.method(GraphCanvasRenderer.prototype as unknown as { draw(): void }, "draw", () => {});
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
	const drain = async () => {
		await act(async () => {
			for (let step = 0; frames.size > 0; step++) {
				assert.ok(step < 500, "the layout reaches rest");
				const pending = [...frames.values()];
				frames.clear();
				for (const frame of pending) frame(performance.now());
			}
			t.mock.timers.tick(1000); // commit and settings debounce windows
		});
	};
	const positions = { a: { x: -15, y: -10 }, b: { x: 10, y: 20 } };
	const nodes = Object.keys(positions).map(id => ({ id, name: id, statement: id, aliases: [], createdAt: "now", provenance: [] }));
	const graph: GraphSnapshot = {
		nodes, propositions: nodes, chains: [], edges: [{ from: "a", to: "b" }], logicalEdges: [{ from: "a", to: "b" }],
		impLinks: [], sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [], positions,
	};
	let snapshot = graph;
	let resolveSettings!: (response: Response) => void;
	const settings = new Promise<Response>(resolve => { resolveSettings = resolve; });
	const commits: Record<string, Position>[] = [];
	t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
		switch (url) {
			case "/api/graph": return Response.json(snapshot);
			case "/api/graph/render-settings": return init?.method === "PUT" ? Response.json({}) : settings;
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
		await act(async () => resolveSettings(Response.json({ ...DEFAULT_RENDER_SETTINGS, physics: { ...DEFAULT_RENDER_SETTINGS.physics, depthMode: "vertical" } })));
		await drain();
		assert.deepEqual(currentPositions(), positions, "saved tuning after graph load leaves the layout still");
		assert.deepEqual(commits, []);

		const gear = dom.document.querySelector(".lucide-settings")!.closest("button")!;
		await act(async () => gear.click());
		const depth = dom.document.querySelector<HTMLButtonElement>('button[aria-label="Depth anchor"]')!;
		assert.ok(depth, "physics control is available");
		await act(async () => depth.click());
		const menu = dom.document.getElementById(depth.getAttribute("aria-controls")!)!;
		const radial = menu.querySelector<HTMLButtonElement>('[role="menuitemradio"][value="radial"]')!;
		await act(async () => {
			radial.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
			radial.click();
		});
		assert.equal(depth.isConnected, true, "clicking the portaled menu leaves graph settings open");
		await drain();
		assert.notDeepEqual(currentPositions(), positions, "a deliberate physics edit moves the graph");
		assert.deepEqual(commits, [currentPositions()], "only the edited layout is saved");

		const refresh = async (next: GraphSnapshot) => {
			snapshot = next;
			await act(async () => { window.dispatchEvent(new dom.window.Event("lh:graph-revision")); });
			await drain();
		};
		const resting = commits[0]!;
		await refresh({ ...graph, nodes: [], propositions: [], edges: [], logicalEdges: [], positions: {} });
		assert.equal(dom.document.querySelector("canvas"), null);
		await refresh({ ...graph, positions: resting });
		assert.ok(dom.document.querySelector("canvas"));
		assert.deepEqual(currentPositions(), resting, "recreated canvas loads the new resting positions unchanged");
		assert.deepEqual(commits, [resting], "renderer recreation is not another physics edit");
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
