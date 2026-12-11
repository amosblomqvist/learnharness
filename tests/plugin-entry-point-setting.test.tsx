import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { PluginsContext } from "../components/plugins.tsx";
import type { FrontendPlugin, PluginSnapshot } from "../components/plugin-manager.ts";
import { PluginsSection } from "../components/settings/plugins-section.tsx";
import { _resetGeneralSettingsForTest, _setGeneralSettingsForTest } from "../components/settings/general-settings.ts";
import type { PluginInfo } from "../src/core/index.ts";

let root: Root | undefined;
let restoreDom: (() => void) | undefined;
const originalFetch = globalThis.fetch;

interface GeneralFixture {
	autoUpdate: boolean;
	activities: boolean;
	sidebarPlugins: string[];
	notes: boolean;
}

function plugin(id: string, origin: "core" | "community", location: "sidebar" | "graph" | null): FrontendPlugin {
	const info: PluginInfo = {
		id,
		origin,
		enabled: true,
		status: "active",
		revision: "1",
		manifest: { id, name: `Plugin ${id}`, version: "1.0.0", description: "Fixture" } as PluginInfo["manifest"],
	};
	return {
		info,
		phase: "active",
		views: [],
		actions: [],
		placements: location ? [{ id: `${id}-placement`, actionId: "open", location }] as unknown as FrontendPlugin["placements"] : [],
		actionBusy: [],
	} as unknown as FrontendPlugin;
}

async function setup(general: GeneralFixture, plugins: FrontendPlugin[], origin: "core" | "community" = "community") {
	_resetGeneralSettingsForTest();
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const globals = {
		React,
		window: dom.window,
		self: dom.window,
		document: dom.document,
		Element: dom.window.Element,
		Node: dom.window.Node,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		CustomEvent: dom.window.CustomEvent,
		Event: dom.window.Event,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	Object.assign(globalThis, globals);
	restoreDom = () => {
		for (const [k, desc] of saved) {
			if (desc) Object.defineProperty(globalThis, k, desc);
			else Reflect.deleteProperty(globalThis, k);
		}
	};

	globalThis.fetch = async (input) => {
		if (String(input) === "/api/settings") return Response.json({ settings: { version: 1, general } });
		return Response.json({});
	};

	const snapshot = {
		plugins,
		codeBlocks: [],
		toolRenderers: [],
		directory: "",
		conflicts: [],
		loading: false,
		refreshing: false,
		communityEnabled: true,
	} as unknown as PluginSnapshot;

	const { createRoot } = await import("react-dom/client");
	root = createRoot(dom.document.querySelector("#root")!);
	const writes: string[][] = [];
	await act(async () => {
		root!.render(
			<PluginsContext.Provider value={{ manager: null, snapshot, uiStore: null }}>
				<PluginsSection origin={origin} onEntryPointChange={(id, entryPoint) => {
					const others = general.sidebarPlugins.filter(entry => entry !== id);
					const ids = entryPoint === "sidebar" ? [...others, id] : others;
					writes.push(ids);
					// The dialog's write is saved and re-read; mirror that in the store.
					_setGeneralSettingsForTest({ ...general, sidebarPlugins: ids });
				}} />
			</PluginsContext.Provider>,
		);
	});
	const doc = dom.document;
	const click = (element: Element) => act(async () => {
		element.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
	});
	return { doc, writes, click };
}

afterEach(async () => {
	if (root) {
		await act(async () => root!.unmount());
		root = undefined;
	}
	restoreDom?.();
	restoreDom = undefined;
	globalThis.fetch = originalFetch;
	_resetGeneralSettingsForTest();
});

const ON = { autoUpdate: true, activities: true, sidebarPlugins: [], notes: true };

it("shows the entry point selector for an eligible community plugin with a sidebar placement", async () => {
	const f = await setup(ON, [plugin("acme", "community", "sidebar")]);
	const group = f.doc.querySelector('[data-testid="plugin-entry-point-acme"]');
	assert.ok(group, "selector renders");
	const checked = [...group!.querySelectorAll('[role="radio"][aria-checked="true"]')].map((el) => el.textContent?.trim());
	assert.deepEqual(checked, ["Activities"], "default choice is Activities");
	assert.match(f.doc.body.textContent ?? "", /Where the plugin's entry point appears/);
});

it("hides the selector for a core plugin and for a community plugin without a sidebar placement", async () => {
	const core = await setup(ON, [plugin("core-tool", "core", "sidebar")], "core");
	assert.equal(core.doc.querySelector('[data-testid="plugin-entry-point-core-tool"]'), null);
	await act(async () => root!.unmount());
	root = undefined;
	restoreDom?.();
	const graphOnly = await setup(ON, [plugin("graph-only", "community", "graph")]);
	assert.equal(graphOnly.doc.querySelector('[data-testid="plugin-entry-point-graph-only"]'), null);
});

it("choosing Sidebar adds the plugin to sidebarPlugins and choosing Activities removes it", async () => {
	const f = await setup({ ...ON, sidebarPlugins: ["other"] }, [plugin("acme", "community", "sidebar")]);
	const group = f.doc.querySelector('[data-testid="plugin-entry-point-acme"]')!;
	const option = (label: string) => [...group.querySelectorAll('[role="radio"]')].find((el) => el.textContent?.trim() === label) as Element;
	await f.click(option("Sidebar"));
	assert.deepEqual(f.writes.at(-1), ["other", "acme"]);
	await f.click(option("Activities"));
	assert.deepEqual(f.writes.at(-1), ["other"]);
});

it("is disabled with a note, and shows the stored choice, when Activities is off", async () => {
	const f = await setup({ ...ON, activities: false, sidebarPlugins: ["acme"] }, [plugin("acme", "community", "sidebar")]);
	const group = f.doc.querySelector('[data-testid="plugin-entry-point-acme"]')!;
	const radios = [...group.querySelectorAll('[role="radio"]')] as HTMLButtonElement[];
	assert.ok(radios.every((el) => el.disabled), "every option disabled");
	const checked = radios.filter((el) => el.getAttribute("aria-checked") === "true").map((el) => el.textContent?.trim());
	assert.deepEqual(checked, ["Sidebar"], "stored choice shown");
	assert.match(f.doc.body.textContent ?? "", /Turn on Activities in General to use this/);
	const activities = radios.find((el) => el.textContent?.trim() === "Activities");
	assert.ok(activities, "Activities option renders");
	await f.click(activities);
	assert.equal(f.writes.length, 0, "disabled control does not write");
});

