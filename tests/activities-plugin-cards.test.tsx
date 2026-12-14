import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";

import { ActivitiesCatalog } from "../components/activities-catalog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsContext } from "../components/plugins.tsx";
import type { FrontendPlugin } from "../components/plugin-manager.ts";
import { _resetGeneralSettingsForTest, _setGeneralSettingsForTest } from "../components/settings/general-settings.ts";
import { installModalDom } from "./modal-dom.ts";
import type { PluginAction, PluginActionContext, PluginModeMetadata } from "../src/core";

const mode = (over: Partial<PluginModeMetadata> = {}): PluginModeMetadata => ({
	id: "paging-lab", pluginId: "os-simulators", name: "Memory Lab", description: "Page tables.",
	category: "Operating Systems", icon: "Brain", difficulty: "beginner", ...over,
});

function plugin(id: string, over: { origin?: "core" | "community"; name?: string; description?: string } = {}): FrontendPlugin {
	const action: PluginAction = { id: "run", name: `Action ${id}`, run() {}, icon: "<svg data-icon-marker=\"1\"></svg>" };
	return {
		info: {
			id, origin: over.origin ?? "community", enabled: true, status: "active", revision: "r1",
			manifest: { apiVersion: 1, id, name: over.name ?? `Plugin ${id}`, version: "2.1.0", minAppVersion: "0.4.1", description: over.description ?? `Does ${id} things.`, author: "Ada" },
		},
		phase: "active", views: [], actions: [action], placements: [{ id: "side", actionId: "run", location: "sidebar" }],
		actionBusy: [], selectionActions: [], busy: false,
	} as FrontendPlugin;
}

interface Mounted { document: Document; runs: { id: string; action: PluginAction; context: PluginActionContext }[]; fetched: string[]; setPlugins(plugins: FrontendPlugin[]): Promise<void>; click(el: Element): Promise<void>; type(value: string): Promise<void>; close(): Promise<void> }

async function mount(plugins: FrontendPlugin[], general: { activities?: boolean; sidebarPlugins?: string[] } = {}, modes: PluginModeMetadata[] = [mode()], readme: (url: string) => Promise<Response> | Response = () => Response.json({ readme: "# Plugin readme body" })): Promise<Mounted> {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const saved = ["window", "self", "document", "HTMLElement", "Element", "Node", "IS_REACT_ACT_ENVIRONMENT", "fetch"].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
	const win = dom.window as unknown as Record<string, unknown>;
	if (!win.requestIdleCallback) {
		win.requestIdleCallback = (cb: () => void) => setTimeout(cb, 1);
		win.cancelIdleCallback = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
	}
	const fetched: string[] = [];
	Object.assign(globalThis, {
		window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (input: unknown) => {
			if (String(input) === "/api/settings") return Response.json({ settings: { version: 1, general: { activities: general.activities ?? true, sidebarPlugins: general.sidebarPlugins ?? [] } } });
			fetched.push(String(input));
			return readme(String(input));
		},
	});
	const restoreModal = installModalDom(dom);
	_setGeneralSettingsForTest({ autoUpdate: true, notes: true, activities: general.activities ?? true, sidebarPlugins: general.sidebarPlugins ?? [] } as never);
	const runs: Mounted["runs"] = [];
	const manager = { runAction: async (id: string, action: PluginAction, context: PluginActionContext) => { runs.push({ id, action, context }); } };
	const root = createRoot(dom.document.getElementById("root")!);
	const draw = (list: FrontendPlugin[]) => act(async () => {
		root.render(
			<InteractionLayersProvider>
				<PluginsContext.Provider value={{ manager: manager as never, snapshot: { plugins: list } as never, uiStore: null }}>
					<ActivitiesCatalog modes={modes} modeRenderers={modes.map(m => ({ pluginId: m.pluginId, modeId: m.id }))}
						plugins={[{ info: { id: "os-simulators", enabled: true }, phase: "active" }]} isLoading={false} />
				</PluginsContext.Provider>
			</InteractionLayersProvider>,
		);
	});
	await draw(plugins);
	const d = dom.document as unknown as Document;
	return {
		document: d, runs, fetched,
		async setPlugins(list) { await draw(list); },
		async click(el) { await act(async () => { (el as HTMLElement).click(); }); },
		async type(value) {
			const input = d.querySelector('[data-testid="activities-search-input"]') as HTMLInputElement;
			const key = Object.keys(input).find(k => k.startsWith("__reactProps"))!;
			const props = (input as unknown as Record<string, { onChange(event: { target: { value: string } }): void }>)[key];
			await act(async () => { props?.onChange({ target: { value } }); });
		},
		async close() {
			await act(async () => { root.unmount(); });
			restoreModal();
			for (const [k, desc] of saved) { if (desc) Object.defineProperty(globalThis, k, desc); else delete (globalThis as Record<string, unknown>)[k]; }
		},
	};
}

const card = (m: Mounted, id = "alpha") => m.document.querySelector(`[data-testid="activities-plugin-card-${id}/side"]`);
const q = (m: Mounted, testid: string) => m.document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
const need = (m: Mounted, testid: string): HTMLElement => { const el = q(m, testid); assert.ok(el, testid); return el; };

describe("Activities plugin cards", () => {
	afterEach(() => _resetGeneralSettingsForTest());

	it("shows a card for an eligible community plugin by default, with plugin label and icon", async () => {
		const m = await mount([plugin("alpha")]);
		try {
			const el = card(m);
			assert.ok(el, "plugin card rendered");
			assert.ok(el.textContent?.includes("Action alpha"));
			assert.ok(el.textContent?.includes("Plugin alpha"));
			assert.ok(el.textContent?.includes("Does alpha things."));
			assert.ok(el.querySelector('[data-slot="plugin-badge"]'));
			assert.equal(el.querySelector('[data-slot="difficulty-badge"]'), null);
			assert.ok(el.querySelector("[data-icon-marker]"), "action svg icon rendered");
			assert.ok(q(m, "activities-mode-card-os-simulators:paging-lab"), "mode card still present in same grid");
		} finally { await m.close(); }
	});

	it("is hidden when sidebarPlugins lists the id, activities is off, or the plugin is core", async () => {
		const cases: [{ activities?: boolean; sidebarPlugins?: string[] }, FrontendPlugin][] = [
			[{ sidebarPlugins: ["alpha"] }, plugin("alpha")],
			[{ activities: false }, plugin("alpha")],
			[{}, plugin("alpha", { origin: "core" })],
		];
		for (const [general, p] of cases) {
			const m = await mount([p], general);
			try { assert.equal(card(m), null); } finally { await m.close(); }
		}
	});

	it("catalog with only plugin cards is not empty", async () => {
		const m = await mount([plugin("alpha")], {}, []);
		try {
			assert.equal(q(m, "activities-empty"), null);
			assert.ok(card(m));
		} finally { await m.close(); }
	});

	it("Plugins topic isolates plugin cards and another topic hides them", async () => {
		const m = await mount([plugin("alpha"), plugin("beta")], {}, [mode(), mode({ id: "x", name: "Tree", category: "Plugins" }), mode({ id: "y", name: "Net", category: "Networking" })]);
		try {
			const plugins = need(m, "filter-category-plugin-cards");
			assert.ok(plugins.textContent?.includes("(2)"));
			await m.click(plugins);
			assert.ok(card(m) && card(m, "beta"));
			assert.equal(q(m, "activities-mode-card-os-simulators:paging-lab"), null);
			assert.equal(q(m, "activities-mode-card-os-simulators:x"), null, "mode with literal Plugins category does not collide");
			await m.click(need(m, "filter-category-networking"));
			assert.equal(card(m), null);
			assert.ok(q(m, "activities-mode-card-os-simulators:y"));
		} finally { await m.close(); }
	});

	it("an active difficulty filter hides plugin cards", async () => {
		const m = await mount([plugin("alpha")]);
		try {
			await m.click(need(m, "filter-difficulty-beginner"));
			assert.equal(card(m), null);
			assert.ok(q(m, "activities-mode-card-os-simulators:paging-lab"));
		} finally { await m.close(); }
	});

	it("search matches plugin cards by plugin name", async () => {
		const m = await mount([plugin("alpha", { name: "Zebra Toolkit" }), plugin("beta")]);
		try {
			await m.type("zebra");
			assert.ok(card(m));
			assert.equal(card(m, "beta"), null);
			assert.equal(q(m, "activities-mode-card-os-simulators:paging-lab"), null);
		} finally { await m.close(); }
	});

	it("opens the README dialog from the plugin readme endpoint and Open runs the action with the sidebar context", async () => {
		const m = await mount([plugin("alpha")]);
		try {
			await m.click(need(m, "activities-plugin-card-alpha/side"));
			const dialog = q(m, "activities-plugin-readme-dialog");
			assert.ok(dialog, "dialog opened");
			assert.deepEqual(m.fetched, ["/api/plugins/alpha/readme"]);
			assert.ok(dialog.textContent?.includes("Plugin readme body"));
			const meta = need(m, "activities-plugin-meta");
			assert.ok(meta.textContent?.includes("Plugin alpha") && meta.textContent.includes("v2.1.0") && meta.textContent.includes("Ada"));
			await m.click(need(m, "activities-readme-open-button"));
			assert.equal(m.runs.length, 1);
			assert.equal(m.runs[0]?.id, "alpha");
			assert.equal(m.runs[0]?.action.id, "run");
			assert.deepEqual(m.runs[0]?.context, { placement: "sidebar", surface: "sidebar" });
			assert.equal(q(m, "activities-plugin-readme-dialog"), null, "dialog closes when the action starts");
		} finally { await m.close(); }
	});

	it("the card Open button runs the action too", async () => {
		const m = await mount([plugin("alpha")]);
		try {
			await m.click(need(m, "open-plugin-action-alpha/side"));
			assert.equal(m.runs.length, 1);
			assert.deepEqual(m.runs[0]?.context, { placement: "sidebar", surface: "sidebar" });
		} finally { await m.close(); }
	});

	it("closes the README dialog when the plugin's card disappears", async () => {
		const m = await mount([plugin("alpha")]);
		try {
			await m.click(need(m, "activities-plugin-card-alpha/side"));
			assert.ok(q(m, "activities-plugin-readme-dialog"));
			await m.setPlugins([]);
			assert.equal(q(m, "activities-plugin-readme-dialog"), null);
		} finally { await m.close(); }
	});

	it("a slow first README response does not overwrite the second dialog", async () => {
		const pending = new Map<string, (r: Response) => void>();
		const m = await mount([plugin("alpha"), plugin("beta")], {}, [mode()], url => new Promise<Response>(resolve => pending.set(url, resolve)));
		try {
			await m.click(need(m, "activities-plugin-card-alpha/side"));
			await m.click(need(m, "activities-close-readme"));
			await m.click(need(m, "activities-plugin-card-beta/side"));
			await act(async () => { pending.get("/api/plugins/beta/readme")!(Response.json({ readme: "# Beta body" })); });
			await act(async () => { pending.get("/api/plugins/alpha/readme")!(Response.json({ readme: "# Alpha body" })); });
			const text = need(m, "activities-plugin-readme-dialog").textContent ?? "";
			assert.ok(text.includes("Beta body"), text);
			assert.ok(!text.includes("Alpha body"), text);
			await m.click(need(m, "activities-close-readme"));
			await new Promise(resolve => setTimeout(resolve, 10));
		} finally { await m.close(); }
	});
});
