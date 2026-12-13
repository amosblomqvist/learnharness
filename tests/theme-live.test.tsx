import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { BUILTIN_THEMES, DEFAULT_THEME, parseHex, type AppearanceSettings, type GraphSnapshot, type Theme } from "../src/core/index.ts";
import { AppearanceProvider, useAppearance } from "../components/settings/appearance.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { GraphView } from "../components/graph-view.tsx";
import { GraphCanvasRenderer, type CanvasData } from "../components/graph-canvas.ts";

(globalThis as Record<string, unknown>).React = React;

it("same-mode theme/override changes feed new paint to the mounted graph without refetching data or rebuilding its renderer", async t => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const snapshot = {
		nodes: [{ id: "n1", name: "Synthetic node", statement: "A fixture", depth: 0 }],
		edges: [], logicalEdges: [], impLinks: [], clusters: [], nodeSessions: {},
		positions: { n1: { x: 10, y: 20 } },
	} as unknown as GraphSnapshot;
	let graphReads = 0;
	const customs: Theme[] = [];
	let failGraphRead = false;
	const globals = {
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, Node: dom.window.Node, SVGElement: dom.window.SVGElement,
		navigator: { maxTouchPoints: 0, userAgent: "fixture" }, IS_REACT_ACT_ENVIRONMENT: true,
		ResizeObserver: class { observe() {} disconnect() {} },
		Path2D: class {}, localStorage: { getItem: () => null, setItem() {} },
		requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
		getComputedStyle: (element: Element) => ({
			fontFamily: "fixture-mono",
			getPropertyValue: (name: string) => (element as HTMLElement).style.getPropertyValue(name),
		}),
		fetch: async (input: unknown) => {
			switch (String(input)) {
				case "/api/themes": return Response.json({ themes: [...BUILTIN_THEMES, ...customs] });
				case "/api/graph": graphReads++; return failGraphRead ? Response.json({ error: "Unavailable" }, { status: 503 }) : Response.json(snapshot);
				case "/api/graph/render-settings": return Response.json({});
				case "/api/graph/status": return Response.json({ runs: [] });
				case "/api/graph/costs": return Response.json(null);
				default: throw new Error(`Unexpected fixture fetch: ${input}`);
			}
		},
	};
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const canvasProto = Object.getPrototypeOf(dom.document.createElement("canvas"));
	const previousContext = Object.getOwnPropertyDescriptor(canvasProto, "getContext");
	Object.defineProperty(canvasProto, "getContext", { configurable: true, value() {
		return {
			fillStyle: "#000000", setTransform() {}, fillRect() {},
			getImageData(this: { fillStyle: string }) {
				const hex = this.fillStyle.slice(1);
				return { data: [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)).concat(255) };
			},
		};
	} });
	const feeds: CanvasData[] = [], renderers: GraphCanvasRenderer[] = [];
	t.mock.method(GraphCanvasRenderer.prototype, "setData", function (this: GraphCanvasRenderer, data: CanvasData) { feeds.push(data); renderers.push(this); });
	for (const method of ["setSettings", "setVisible", "setRegionTuning", "setPhysicsTuning"] as const) t.mock.method(GraphCanvasRenderer.prototype, method, () => {});
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	let live!: ReturnType<typeof useAppearance>;
	function Probe() { live = useAppearance(); return <GraphView />; }
	const mocha = BUILTIN_THEMES.find(theme => theme.id === "catppuccin-mocha")!;
	const gruvbox = BUILTIN_THEMES.find(theme => theme.id === "gruvbox-dark")!;
	try {
		await act(async () => root.render(
			<InteractionLayersProvider><ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
				<AppearanceProvider initialAppearance={{ theme: mocha.id }} initialTheme={mocha}><Probe /></AppearanceProvider>
			</ServerEventsProvider></InteractionLayersProvider>,
		));
		assert.ok(feeds.length > 0, "real GraphView reaches its canvas feed");
		assert.equal(feeds.at(-1)!.colors.label, mocha.colors.textMuted);
		const count = feeds.length;
		await act(async () => live.onAppearanceChange({ theme: gruvbox.id }));
		assert.equal(live.resolvedMode, "dark");
		assert.ok(feeds.length > count, "dark→dark palette switching refreshes captured canvas paint");
		assert.equal(feeds.at(-1)!.colors.node, gruvbox.colors.text);
		assert.equal(feeds.at(-1)!.colors.edge, gruvbox.colors.textMuted);
		customs.push({ ...gruvbox, id: "gruvbox-ink", name: "Gruvbox Ink", builtin: false, basedOn: gruvbox.id, colors: { ...gruvbox.colors, text: parseHex("#123456"), textMuted: parseHex("#654321") } });
		await act(async () => live.refreshThemes());
		await act(async () => live.onAppearanceChange({ theme: "gruvbox-ink" }));
		assert.equal(feeds.at(-1)!.colors.hoverText, "#123456");
		assert.equal(feeds.at(-1)!.colors.label, "#654321");
		assert.equal(new Set(renderers).size, 1, "palette changes preserve the renderer/camera instance");
		assert.equal(graphReads, 1, "no snapshot event is needed to refresh the palette");
		const canvas = document.querySelector("canvas");
		assert.ok(canvas);
		failGraphRead = true;
		t.mock.method(console, "error", () => {});
		await act(async () => window.dispatchEvent(new dom.window.Event("lh:graph-revision")));
		assert.equal(graphReads, 2, "revision triggers a refresh");
		assert.equal(document.querySelector("canvas"), canvas, "failed refresh preserves the populated canvas");
		assert.ok(!document.body.textContent?.includes("Unable to load knowledge graph."));
	} finally {
		await act(async () => root.unmount());
		t.mock.restoreAll();
		if (previousContext) Object.defineProperty(canvasProto, "getContext", previousContext); else Reflect.deleteProperty(canvasProto, "getContext");
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});

it("a server palette refresh cannot overwrite newer live colors or mode; typography resets still clear inline overrides", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const dawn = BUILTIN_THEMES.find(theme => theme.id === "rose-pine-dawn")!;
	const inked: Theme = {
		...dawn, id: "dawn-ink", name: "Dawn Ink", builtin: false, basedOn: dawn.id, sessionNameSerif: false,
		colors: { ...dawn.colors, text: parseHex("#123456") }, fonts: { ui: null, reading: "Georgia" },
	};
	const globals = { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async () => Response.json({ themes: [...BUILTIN_THEMES, inked] }) };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	let live!: ReturnType<typeof useAppearance>;
	function Probe() { live = useAppearance(); return null; }
	const render = (initialAppearance: AppearanceSettings, initialTheme = DEFAULT_THEME) => root.render(
		<AppearanceProvider initialAppearance={initialAppearance} initialTheme={initialTheme}><Probe /></AppearanceProvider>,
	);
	try {
		await act(async () => render({}));
		await act(async () => live.refreshThemes());
		await act(async () => live.onAppearanceChange({ theme: inked.id }));
		assert.equal(document.documentElement.style.getPropertyValue("--foreground"), "#123456");
		// Simulate <html> rewritten by a refreshed layout before provider effects.
		document.documentElement.className = "dark";
		document.documentElement.removeAttribute("data-style");
		document.documentElement.style.setProperty("--foreground", "#111111");
		await act(async () => render({}, { ...DEFAULT_THEME, mode: "light" }));
		assert.equal(document.documentElement.classList.contains("light"), true);
		assert.equal(document.documentElement.getAttribute("data-style"), "default");
		assert.equal(document.documentElement.style.getPropertyValue("--foreground"), "#123456");
		assert.match(document.documentElement.style.getPropertyValue("--font-prose"), /Georgia/);
		await act(async () => live.onAppearanceChange({ theme: dawn.id }));
		assert.equal(document.documentElement.style.getPropertyValue("--foreground"), dawn.colors.text);
		assert.equal(document.documentElement.style.getPropertyValue("--font-prose"), "");
		assert.equal(document.documentElement.style.getPropertyValue("--font-title"), "");
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});

it("saveTheme copies a preset once, repaints without refetching the catalog, surfaces failures, and delete falls back", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const mocha = BUILTIN_THEMES.find(theme => theme.id === "catppuccin-mocha")!;
	const copyId = "catppuccin-mocha-custom";
	let copy: Theme | null = null;
	let catalogReads = 0, copiesMade = 0, failNext = false;
	const patches: string[] = [];
	const fetcher = async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		if (url === "/api/themes") { catalogReads++; return Response.json({ themes: [...BUILTIN_THEMES, ...(copy ? [copy] : [])] }); }
		const method = init?.method;
		if (method === "PATCH") {
			patches.push(url);
			await new Promise(resolve => setTimeout(resolve, 10));
			if (failNext) { failNext = false; return Response.json({ error: "nope" }, { status: 400 }); }
			const edit = JSON.parse(String(init?.body)) as { colors?: Record<string, string>; headingWeight?: number };
			const created = url === `/api/themes/${mocha.id}`;
			if (created) { copiesMade++; copy = { ...mocha, id: copyId, name: "Mocha (custom)", builtin: false, basedOn: mocha.id }; }
			assert.ok(copy, "a copy exists before the copy id is patched");
			copy = { ...copy, ...(edit.headingWeight ? { headingWeight: edit.headingWeight } : {}), colors: { ...copy.colors, ...edit.colors } as Theme["colors"] };
			return Response.json({ theme: copy, created }, { status: created ? 201 : 200 });
		}
		if (method === "DELETE") return Response.json({ theme: copy, active: mocha.id });
		throw new Error(`Unexpected fixture fetch: ${url}`);
	};
	const globals = { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true, fetch: fetcher };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	let live!: ReturnType<typeof useAppearance>;
	function Probe() { live = useAppearance(); return null; }
	const style = () => document.documentElement.style;
	try {
		await act(async () => root.render(<AppearanceProvider initialAppearance={{ theme: mocha.id }} initialTheme={mocha}><Probe /></AppearanceProvider>));
		const mountReads = catalogReads;
		const before = style().getPropertyValue("--foreground");
		assert.equal(before, mocha.colors.text);

		await act(async () => {
			const first = live.saveTheme(mocha.id, { colors: { text: "#123456" } });
			const second = live.saveTheme(mocha.id, { headingWeight: 700 });
			await Promise.all([first, second]);
		});
		assert.equal(copiesMade, 1, "two rapid saves of a preset make one copy");
		assert.deepEqual(patches, [`/api/themes/${mocha.id}`, `/api/themes/${copyId}`]);
		assert.equal(live.activeTheme.id, copyId);
		assert.equal(copy!.colors.text, "#123456");
		assert.equal(copy!.headingWeight, 700);
		assert.equal(style().getPropertyValue("--foreground"), "#123456");
		assert.equal(catalogReads, mountReads, "no catalog refetch after saving");

		failNext = true;
		await act(async () => {
			await assert.rejects(live.saveTheme(copyId, { colors: { text: "#abcdef" } }), /nope/);
		});
		assert.equal(style().getPropertyValue("--foreground"), "#123456", "failed save leaves the vars as before");
		assert.equal(live.activeTheme.id, copyId);

		await act(async () => { assert.equal(await live.deleteTheme(copyId), mocha.id); });
		assert.equal(live.activeTheme.id, mocha.id);
		assert.equal(style().getPropertyValue("--foreground"), mocha.colors.text);
		assert.ok(!live.themes.some(theme => theme.id === copyId));
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});
