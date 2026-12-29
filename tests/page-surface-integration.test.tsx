import React, { act, type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Home } from "../components/home.tsx";
import { GraphCanvasRenderer } from "../components/graph-canvas.ts";
import { DraftShell, NewSession } from "../components/new-session.tsx";
import { PluginViewScreen } from "../components/plugin-view.tsx";
import { PluginWidgets } from "../components/plugins.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { findCurrentSurfaceBoundary, findSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import type { PluginUi, PluginWidgetHandle, PluginSurfaceProps } from "../src/core/plugin-ui.ts";
import type { GraphSnapshot } from "../src/core/contracts.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { renderWithInteractionLayers } from "./interaction-layer-render.tsx";
import { parseHTML } from "linkedom";

const draft = <DraftShell busy={false} text="Preserved draft" onChange={() => {}} onSend={() => {}} />;
type Page = { name: string; path: string; node: ReactNode; floating: boolean; content: string };
const pages: Page[] = [
	{ name: "Home graph", path: "/", node: <Home initialConfigured rendering />, floating: true, content: '[data-testid="home-mode-switch"]' },
	{ name: "Home chains", path: "/", node: <Home initialConfigured rendering={false} />, floating: true, content: '[data-testid="open-chain-table"]' },
	{ name: "New draft", path: "/chat/new", node: draft, floating: true, content: '[data-testid="composer"]' },
	{ name: "Plugin view", path: "/plugins/fixture/overview", node: <PluginViewScreen pluginId="fixture" viewId="overview" />, floating: false, content: '[data-page-plugin-input]' },
	{ name: "Unavailable plugin view", path: "/plugins/fixture/missing", node: <PluginViewScreen pluginId="fixture" viewId="missing" />, floating: false, content: 'a[href="/"]' },
];

/** Real page components and real surface host; only browser geometry/fetch are
 * synthetic. No application directory, model, audio or graph IO is performed. */
async function withPage(page: Page, run: (f: {
	document: Document;
	controller: InteractionLayersController;
	ui: PluginUi;
	activationSignal: AbortSignal;
	viewCleanups: number;
	registerView(): Promise<void>;
	unregisterView(): Promise<void>;
	render(path?: string, hidden?: boolean): Promise<void>;
	open(): Promise<PluginWidgetHandle<PluginSurfaceProps>>;
}) => Promise<void>, options?: Parameters<typeof mountPluginChrome>[2]) {
	let ui!: PluginUi;
	let controller!: InteractionLayersController;
	let activationSignal!: AbortSignal;
	let registerView!: () => void;
	let unregisterView!: () => void;
	let viewCleanups = 0;
	function Capture() { controller = useInteractionLayers(); return null; }
	const wrap = (path = page.path, hidden = false) => <PathnameContext.Provider value={path}><SettingsDialogProvider>
		<Capture /><aside data-page-sidebar=""><button>Fixture sidebar</button></aside>
		<main data-page-main="" className="relative isolate"><React.Activity mode={hidden ? "hidden" : "visible"}>{page.node}</React.Activity></main>
		<PluginWidgets />
	</SettingsDialogProvider></PathnameContext.Provider>;
	const observerDescriptor = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, writable: true, value: class {
		observe() {} unobserve() {} disconnect() {}
	} });
	try {
	const f = await mountPluginChrome({ activate(ctx) {
		ui = ctx.ui;
		activationSignal = ctx.signal;
		registerView = () => {
			unregisterView = ctx.registerView({ id: "overview", name: "Fixture overview", mount(container) {
				const input = container.ownerDocument.createElement("input"); input.dataset.pagePluginInput = ""; input.value = "Uncontrolled page draft"; container.append(input);
				input.focus();
				return () => { viewCleanups++; };
			} });
		};
		registerView();
	} }, wrap(), options);
	try {
		await run({ document: f.document as unknown as Document, get controller() { return controller; }, get ui() { return ui; },
			get activationSignal() { return activationSignal; }, get viewCleanups() { return viewCleanups; },
			registerView: async () => { await act(async () => { registerView(); }); },
			unregisterView: async () => { await act(async () => { unregisterView(); }); },
			render: async (path, hidden) => { await f.render(wrap(path, hidden)); },
			open: async () => {
				const boundary = findCurrentSurfaceBoundary(document); assert.ok(boundary?.stack);
				let handle!: PluginWidgetHandle<PluginSurfaceProps>;
				await act(async () => { handle = ui.openSurface({ title: "Page overlay", content(container) {
					const input = container.ownerDocument.createElement("input"); input.setAttribute("aria-label", "Overlay draft"); container.append(input);
				} }, { signal: new AbortController().signal }); });
				return handle;
			},
		});
	} finally { await f.close(); }
	} finally {
		if (observerDescriptor) Object.defineProperty(globalThis, "ResizeObserver", observerDescriptor);
		else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
}

for (const page of pages) it(`${page.name}: covers page content but not native chrome, preserving page geometry and shared paint stratum`, async () => withPage(page, async f => {
	const boundary = findCurrentSurfaceBoundary(f.document); assert.ok(boundary?.stack);
	const body = boundary.body;
	const content = f.document.querySelector<HTMLElement>(page.content); assert.ok(content);
	assert.ok(body.contains(content));
	const header = f.document.querySelector<HTMLElement>("header"); assert.ok(header);
	assert.equal(body.contains(header), false, "host chrome is outside inert page-content coverage");
	assert.equal(header.style.zIndex || "", "", "no-surface chrome has no invented rank");
	assert.equal(body.style.isolation || "", ""); assert.equal(body.style.transform || "", ""); assert.equal(body.style.zIndex || "", "");
	assert.doesNotMatch(body.className, /\bisolate\b|\bz-\d+\b|\btransform\b/);
	assert.doesNotMatch(boundary.stack.className, /\bisolate\b|\bz-\d+\b|\btransform\b/);
	if (page.name.startsWith("Home")) {
		assert.equal(body.className, "absolute inset-0 flex");
		assert.ok(body.querySelector('main.absolute.inset-0'));
		assert.ok(body.querySelector('[data-testid="home-mode-switch"]'), "graph and composer share coverage");
	} else if (page.floating) assert.equal(body.className, "relative flex min-h-0 flex-1");
	else {
		assert.equal(body.className, "relative flex min-h-0 min-w-0 flex-1");
		const viewport = content.closest("[data-plugin-view-scroll]"); assert.ok(viewport);
		assert.equal(viewport.parentElement, body, "only plugin content enters the bounded scroll viewport");
		assert.equal(viewport.className, "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto");
		assert.equal(body.children.length, 2, "scroll viewport and surface region stay direct siblings");
		assert.equal(viewport.contains(boundary.stack), false, "surface overlays never join the background scroll viewport");
	}
	const panel = boundary.rightPanel?.region;
	assert.ok(panel); assert.equal(panel.parentElement, boundary.frame); assert.equal(panel.hidden, true);
	const probe = boundary.frame.querySelector<HTMLElement>("[data-right-panel-wco-probe]");
	assert.equal(probe?.parentElement, boundary.frame, "probe remains measurable while aside is hidden");
	assert.ok(probe); assert.equal(probe.style.width, "var(--lh-wco-right, 0px)");
	assert.equal(probe.getAttribute("aria-hidden"), "true");
	assert.equal(boundary.frame.hasAttribute("data-page-frame"), true);
	assert.equal(body.contains(panel), false);
	assert.equal(header.parentElement?.parentElement, boundary.frame, "main chrome shares a column distinct from companion");
	const originalClass = body.className;
	if (page.floating) {
		const reveal = header.querySelector<HTMLElement>("[data-right-panel-reveal]");
		assert.ok(reveal);
		assert.ok(reveal.classList.contains("lh-wco-reveal"), "a flex child reserves actual native right gutter as margin");
		for (const name of ["relative", "z-30", "bg-background", "pointer-events-auto", "transition-colors"]) assert.ok(reveal.classList.contains(name), `reveal retains opaque hit priority above overflowing rail: ${name}`);
		if (page.name.startsWith("Home")) assert.ok(body.querySelector("[data-graph-right-chrome].lh-wco-floating.absolute"), "graph/chain chrome shares additive gutter");
		const shell = header.parentElement!;
		assert.ok(shell.firstElementChild?.classList.contains("lh-drag"), "window drag mask remains first");
		const orderedElements = [...shell.querySelectorAll("*")];
		assert.ok(orderedElements.indexOf(body) < orderedElements.indexOf(header), "floating chrome follows body and surface region in DOM order");
	} else {
		for (const token of ["w-full", "min-w-0", "max-w-full"]) assert.ok(header.classList.contains(token));
		const flow = header.querySelector<HTMLElement>("[data-top-bar-flow]"); assert.ok(flow);
		assert.equal(flow.parentElement, header); assert.ok(flow.classList.contains("contents"));
		assert.equal(header.querySelector("[data-right-panel-reveal]")?.parentElement, header, "reveal stays outside overflowing main chrome");
	}
	let companion!: ReturnType<PluginUi["openSidePanel"]>;
	await act(async () => { companion = f.ui.openSidePanel({ title: "Companion", content(container) { const input = container.ownerDocument.createElement("input"); input.dataset.companionInput = ""; container.append(input); } }, { signal: f.activationSignal }); });
	const panelField = panel.querySelector<HTMLElement>("[data-companion-input]")!;
	assert.equal(panel.hidden, false);
	const handle = await f.open();
	try {
		assert.equal(panelField.closest("[inert]"), null, "cover excludes full-height companion");
		assert.equal(f.controller.getTopLayerFor(panelField), null);
		assert.ok(content.closest("[inert]"), "all underlying page controls are covered");
		assert.equal(header.closest("[inert]"), null);
		assert.equal(f.document.querySelector("[data-page-sidebar]")?.closest("[inert]"), null);
		assert.equal(f.document.querySelector('[aria-modal="true"]'), null);
		assert.equal(body.className, originalClass, "opening changes coverage, not page layout classes");
		const layer = f.controller.getTopLayer(); assert.equal(layer?.kind, "view");
		const frame = body.querySelector<HTMLElement>("[data-plugin-session-surface-frame]"); assert.ok(frame);
		assert.equal(Number(frame.style.zIndex), 100 + layer!.order);
		if (page.floating) {
			assert.equal(Number(header.style.zIndex), Number(frame.style.zIndex));
			// A later main-pane picker retains the higher shared rank. The
			// floating chrome must not rise above unrelated foreground views.
			const picker = f.document.createElement("div"); f.document.querySelector("[data-page-main]")!.append(picker);
			let unregister!: () => void;
			await act(async () => { unregister = f.controller.register({ id: "later-pane-picker", kind: "view", rootRef: { current: picker } }); });
			assert.ok(100 + f.controller.getLayer("later-pane-picker")!.order > Number(header.style.zIndex));
			await act(async () => { unregister(); picker.remove(); });
		}
	} finally { await act(async () => { handle.dispose(); companion.dispose(); }); }
	assert.equal(content.closest("[inert]"), null);
	assert.equal(header.style.zIndex || "", "");
}));

it("the graph folder filter and its open panel become ineligible under a page surface", async t => {
	const node = { id: "one", name: "Fixture node", statement: "A known proposition", aliases: [], createdAt: "2026-11-01T00:00:00Z", provenance: [] };
	const snapshot: GraphSnapshot = {
		nodes: [node], propositions: [node], edges: [], logicalEdges: [], impLinks: [], chains: [],
		sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [], positions: { one: { x: 0, y: 0 } },
	};
	await withPage(pages[0]!, async f => {
		const trigger = f.document.querySelector<HTMLElement>('[data-testid="graph-folder-filter"]'); assert.ok(trigger);
		assert.equal(f.controller.isElementEligible(trigger), true);
		await act(async () => { trigger.dispatchEvent(new window.Event("click", { bubbles: true })); });
		const panel = f.document.querySelector<HTMLElement>('[data-testid="graph-folder-filter-panel"]'); assert.ok(panel);
		assert.equal(f.controller.isElementEligible(panel), true);
		const handle = await f.open();
		try {
			assert.equal(f.controller.isElementEligible(trigger), false, "covered filter cannot claim input");
			assert.ok(trigger.closest('[inert][aria-hidden="true"]'), "filter shares graph coverage");
			assert.equal(f.controller.isElementEligible(panel), false, "an already-open panel cannot claim input either");
			assert.ok(panel.closest("[inert]"));
		} finally { await act(async () => { handle.dispose(); }); }
		assert.ok(!trigger.closest("[inert]"));
		assert.equal(f.controller.isElementEligible(panel), true, "retained panel resumes after uncovering");
	}, {
		prepareDom(dom) {
			const globals = { Path2D: class {}, SVGElement: dom.window.SVGElement };
			const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
			Object.assign(globalThis, globals);
			t.mock.method(dom.window.HTMLCanvasElement.prototype, "getContext", () => ({ setTransform() {} }));
			t.mock.method(GraphCanvasRenderer.prototype as unknown as { draw(): void }, "draw", () => {});
			return () => {
				for (const [key, descriptor] of saved) {
					if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
				}
			};
		},
		async fetch(input) {
			switch (String(input)) {
				case "/api/graph": return Response.json(snapshot);
				case "/api/graph/sources": return Response.json({ sources: [], organization: { version: 1, folders: [], placements: {} } });
				default: return new Response(null, { status: 503 });
			}
		},
	});
});

it("standard TopBar bounds overlay padding and gives the visible reveal a non-scrolling sibling slot", () => {
	const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
	assert.match(css, /padding-right: calc\(0\.75rem \+ min\(var\(--lh-wco-right, 0px\), max\(0px,/);
	assert.match(css, /header\.lh-wco-gutter:has\(> \[data-right-panel-reveal\]:not\(\[hidden\]\)\)\s*\{\s*padding-right: calc\(0\.75rem \+ var\(--lh-wco-right, 0px\)\);/);
	const rail = /header:has\(> \[data-right-panel-reveal\]:not\(\[hidden\]\)\) > \[data-top-bar-flow\]\s*\{([^}]*)\}/.exec(css)?.[1];
	assert.ok(rail); assert.match(rail, /min-width: 0;/); assert.match(rail, /overflow-x: auto;/);
	assert.match(css, /\.lh-electron \.lh-drag:has\(> \[data-right-panel-reveal\]:not\(\[hidden\]\)\) > \[data-top-bar-flow\]\[data-top-bar-overflow\]\s*\{\s*-webkit-app-region: no-drag;/);
});

it("clickable native elements in a top bar, labels among them, don't drag the window", () => {
	const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
	const elements = /\.lh-electron \.lh-drag :is\(([^)]*)\)\s*\{\s*-webkit-app-region: no-drag;/.exec(css)?.[1]?.split(", ");
	for (const name of ["button", "input", "select", "label", "a"]) assert.ok(elements?.includes(name), name);
});

it("floating reveal and graph chrome reserve additive native overlay clearance", () => {
	const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
	assert.match(css, /\.lh-wco-reveal\s*\{\s*margin-right: var\(--lh-wco-right, 0px\);/);
	const graph = /\.lh-wco-floating\s*\{([^}]*)\}/.exec(css)?.[1];
	assert.ok(graph);
	assert.match(graph, /right: calc\(0\.5rem \+ var\(--lh-wco-right, 0px\) \+ var\(--lh-panel-reveal-offset, 0px\)\)/);
	assert.match(graph, /max-width: max\(0px, calc\(100% - 5\.5rem - var\(--lh-wco-right, 0px\) - var\(--lh-panel-reveal-offset, 0px\)\)\)/);
	assert.match(css, /\[data-page-frame\]:has\(\[data-right-panel-reveal\]:not\(\[hidden\]\)\) \[data-graph-right-chrome\]\s*\{\s*--lh-panel-reveal-offset: 3rem;/);
});

it("plugin loading content is inside the same body boundary while TopBar stays outside", () => {
	const { document } = parseHTML(renderWithInteractionLayers(<PluginViewScreen pluginId="fixture" viewId="overview" />));
	const region = document.querySelector("[data-session-surface-region]"); assert.ok(region);
	const body = region.parentElement!;
	const status = body.querySelector('[role="status"]');
	assert.ok(status?.textContent?.includes("Loading plugin"));
	assert.equal(status?.parentElement?.hasAttribute("data-plugin-view-scroll"), true);
	assert.ok(status?.parentElement?.classList.contains("overflow-y-auto"));
	assert.equal(body.querySelector("header"), null);
	assert.ok(document.querySelector('header [aria-label="Plugin settings"]'));
});

it("page boundary expires on exact-path mismatch without disposing preserved plugin DOM", async () => withPage(pages[3]!, async f => {
	const old = findCurrentSurfaceBoundary(f.document); assert.ok(old);
	const input = f.document.querySelector<HTMLInputElement>("[data-page-plugin-input]")!;
	input.value = "Keep the page draft";
	await f.open();
	await f.render("/plugins/fixture/elsewhere");
	assert.equal(old.signal.aborted, true); assert.equal(findSurfaceBoundary(old.target), undefined);
	assert.equal(findCurrentSurfaceBoundary(f.document), undefined);
	assert.equal(f.document.querySelector("[data-plugin-session-surface]"), null);
	assert.equal(f.document.querySelector("[data-page-plugin-input]"), input);
	assert.equal(input.value, "Keep the page draft");
	await f.render();
	const current = findCurrentSurfaceBoundary(f.document); assert.ok(current);
	assert.notEqual(current.target, old.target);
}));

it("unregistering an active plugin view keeps its replacement unavailable branch covered by the activation-owned surface", async () => withPage(pages[3]!, async f => {
	const input = f.document.querySelector<HTMLInputElement>("[data-page-plugin-input]")!;
	input.value = "Keep until actual unregistration";
	const handle = await f.open();
	const surface = f.document.querySelector<HTMLElement>("[data-plugin-session-surface]"); assert.ok(surface);
	assert.ok(f.document.querySelector("[data-page-plugin-input]") === input);
	assert.equal(input.value, "Keep until actual unregistration");
	assert.equal(f.viewCleanups, 0, "opening a surface does not remount the background view");
	await f.unregisterView();
	assert.equal(f.activationSignal.aborted, false, "supported view unregistration does not end plugin activation");
	assert.equal(f.viewCleanups, 1, "actual view unregistration cleans up its mount exactly once");
	assert.ok(f.document.querySelector("[data-plugin-session-surface]") === surface, "activation-owned overlay remains alive");
	const back = f.document.querySelector<HTMLElement>('a[href="/"]'); assert.ok(back);
	assert.ok(back.closest("[inert]"), "new unavailable branch inherits existing coverage");
	assert.equal(f.controller.isElementEligible(back), false);
	await act(async () => { handle.dispose(); });
	assert.ok(!back.closest("[inert]"), "closing the surface restores replacement content");
}));

it("registering a replacement view under an activation-owned surface retains coverage before plugin autofocus", async () => withPage(pages[3]!, async f => {
	await f.unregisterView();
	const handle = await f.open();
	const overlayInput = f.document.querySelector<HTMLInputElement>('[aria-label="Overlay draft"]'); assert.ok(overlayInput);
	await act(async () => { overlayInput.focus(); });
	await f.registerView();
	const input = f.document.querySelector<HTMLInputElement>("[data-page-plugin-input]"); assert.ok(input);
	assert.equal(f.activationSignal.aborted, false);
	assert.ok(input.closest("[inert]"), "new mount frame inherits coverage before mount/autofocus");
	assert.equal(f.controller.isElementEligible(input), false);
	assert.ok(f.document.activeElement === overlayInput, "background plugin autofocus cannot steal foreground focus");
	input.value = "Replacement draft";
	await act(async () => { handle.dispose(); });
	assert.ok(f.document.querySelector("[data-page-plugin-input]") === input);
	assert.equal(input.value, "Replacement draft");
	assert.equal(f.viewCleanups, 1, "closing the surface does not remount the replacement view");
	assert.ok(!input.closest("[inert]"));
}));

it("a pending NewDraft picker becomes the interactive foreground above a later-opened surface and returns to it on close", async () => withPage({
	...pages[2]!, node: <NewSession initialConfigured mode="practice" />,
}, async f => {
	let resolveGraph!: (response: Response) => void;
	const graph = new Promise<Response>(resolve => { resolveGraph = resolve; });
	const originalFetch = globalThis.fetch;
	let graphRequests = 0;
	globalThis.fetch = async (url, options) => {
		if (url === "/api/graph") { graphRequests++; return graph; }
		if (url === "/api/graph/sources") return Response.json({ sources: [], organization: { version: 1, folders: [], placements: {} } });
		return originalFetch(url, options);
	};
	try {
		const pick = f.document.querySelector<HTMLElement>('[data-testid="practice-props-chip"]'); assert.ok(pick);
		await act(async () => { pick.dispatchEvent(new window.Event("click", { bubbles: true })); });
		assert.equal(graphRequests, 1); assert.equal(f.document.querySelector('[data-testid="chain-table-overlay"]'), null);
		const handle = await f.open();
		const surface = f.document.querySelector<HTMLElement>("[data-plugin-session-surface]"); assert.ok(surface);
		const overlayInput = surface.querySelector<HTMLInputElement>('[aria-label="Overlay draft"]'); assert.ok(overlayInput);
		await act(async () => { resolveGraph(Response.json({ propositions: [], chains: [], sessions: {}, fileSources: {} })); });
		const picker = f.document.querySelector<HTMLElement>('[data-testid="chain-table-overlay"]'); assert.ok(picker);
		assert.equal(picker.hasAttribute("data-page-surface-frame"), true);
		assert.ok(picker.classList.contains("pointer-events-auto"), "the shared frame overrides the surface region's inherited pointer-events:none");
		assert.equal(picker.parentElement, findCurrentSurfaceBoundary(f.document)?.stack, "the frame needs no separate pointer handoff wrapper");
		const search = picker.querySelector<HTMLInputElement>('[aria-label="Search nodes"]'); assert.ok(search);
		assert.ok(!picker.closest("[inert]"), "late native picker is not covered as ordinary page content");
		assert.equal(f.controller.isElementEligible(search), true);
		assert.ok(f.controller.getTopLayer()?.rootRef.current === picker);
		assert.ok(surface.closest("[inert]"), "older surface becomes covered rather than claiming native picker input");
		assert.equal(f.controller.isElementEligible(overlayInput), false);
		await act(async () => { search.focus(); });
		assert.ok(f.document.activeElement === search);
		const close = picker.querySelector<HTMLElement>('[aria-label="Close chains"]'); assert.ok(close);
		await act(async () => { close.dispatchEvent(new window.Event("click", { bubbles: true })); });
		assert.equal(f.document.querySelector('[data-testid="chain-table-overlay"]'), null);
		assert.ok(f.document.querySelector("[data-plugin-session-surface]") === surface);
		assert.ok(!surface.closest("[inert]"));
		assert.equal(f.controller.isElementEligible(overlayInput), true);
		assert.ok(f.controller.getTopLayer()?.rootRef.current === surface);
		await act(async () => { handle.dispose(); });
	} finally { globalThis.fetch = originalFetch; }
}));

it("Activity hide expires the boundary and surfaces; show reconnects without replaying them or resetting native draft DOM", async () => withPage(pages[2]!, async f => {
	const old = findCurrentSurfaceBoundary(f.document); assert.ok(old);
	const input = f.document.querySelector<HTMLElement>('[data-testid="composer"] [contenteditable]'); assert.ok(input);
	const text = input.textContent;
	await f.open();
	await f.render(undefined, true);
	assert.equal(old.signal.aborted, true); assert.equal(findCurrentSurfaceBoundary(f.document), undefined);
	assert.equal(f.document.querySelector("[data-plugin-session-surface]"), null);
	assert.ok(f.document.querySelector('[data-testid="composer"] [contenteditable]') === input);
	await f.render();
	const current = findCurrentSurfaceBoundary(f.document); assert.ok(current);
	assert.notEqual(current.target, old.target);
	assert.equal(f.document.querySelector("[data-plugin-session-surface]"), null);
	assert.ok(f.document.querySelector('[data-testid="composer"] [contenteditable]') === input);
	assert.equal(input.textContent, text);
}));
