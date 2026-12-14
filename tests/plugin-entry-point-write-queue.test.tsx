import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { DEFAULT_THEME } from "../src/core/index.ts";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SettingsDialogBody } from "../components/settings/settings-dialog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsContext } from "../components/plugins.tsx";
import type { FrontendPlugin, PluginSnapshot } from "../components/plugin-manager.ts";
import { _resetGeneralSettingsForTest } from "../components/settings/general-settings.ts";

(globalThis as Record<string, unknown>).React = React;

function plugin(id: string): FrontendPlugin {
	return {
		info: { id, origin: "community", enabled: true, status: "active", revision: "1", manifest: { id, name: `Plugin ${id}`, version: "1.0.0", description: "Fixture" } },
		phase: "active", views: [], actions: [],
		placements: [{ id: `${id}-placement`, actionId: "open", location: "sidebar" }], actionBusy: [],
	} as unknown as FrontendPlugin;
}

type Body = { sidebarPlugins?: string[]; activities?: boolean; notes?: boolean };

async function withDialog(
	handlePut: (body: Body, index: number) => Promise<Response | null>,
	run: (ctx: { writes: Body[]; click: (selector: string) => Promise<void> }) => Promise<void>,
) {
	_resetGeneralSettingsForTest();
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const writes: Body[] = [];
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			if (init?.method === "PUT") {
				const body = JSON.parse(String(init.body)) as Body;
				writes.push(body);
				const custom = await handlePut(body, writes.length - 1);
				return custom ?? Response.json({ settings: { version: 1, general: body } });
			}
			if (url === "/api/settings") return Response.json({ settings: { version: 1, general: { sidebarPlugins: [] } } });
			return Response.json({ themes: [DEFAULT_THEME] });
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const snapshot = { plugins: [plugin("one"), plugin("two")], codeBlocks: [], toolRenderers: [], directory: "", conflicts: [], loading: false, refreshing: false, communityEnabled: true } as unknown as PluginSnapshot;
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	try {
		await act(async () => root.render(
			<InteractionLayersProvider><AppearanceProvider initialAppearance={{}} initialTheme={DEFAULT_THEME}>
				<PluginsContext.Provider value={{ manager: null, snapshot, uiStore: null }}>
					<SettingsDialogBody initialSection="plugins" onClose={() => {}} />
				</PluginsContext.Provider>
			</AppearanceProvider></InteractionLayersProvider>,
		));
		await run({ writes, click: async selector => { await act(async () => document.querySelector<HTMLElement>(selector)!.click()); } });
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
		_resetGeneralSettingsForTest();
	}
}

const pick = (id: string) => `[data-testid="plugin-entry-point-${id}"] [data-option-value="sidebar"]`;
type Click = (selector: string) => Promise<void>;
/** The entry point setting lives on the plugin's detail page. */
async function choose(click: Click, id: string) {
	await click(`[data-testid="plugin-${id}"] button`);
	await click(pick(id));
	await click('[data-testid="plugins-breadcrumb-root"]');
}

it("two quick entry point choices on different plugins both persist, even with the first write unacknowledged", async () => {
	let acknowledge!: () => void;
	await withDialog(async (_body, index) => {
		if (index === 0) await new Promise<void>(resolve => { acknowledge = resolve; });
		return null;
	}, async ({ writes, click }) => {
		await choose(click, "one");
		await choose(click, "two");
		await act(async () => acknowledge());
		assert.equal(writes.length, 2);
		assert.deepEqual(writes[0]!.sidebarPlugins, ["one"]);
		assert.deepEqual(writes[1]!.sidebarPlugins, ["one", "two"]);
	});
});

it("a General toggle clicked while an entry point write is in flight keeps the entry point choice", async () => {
	let acknowledge!: () => void;
	await withDialog(async (_body, index) => {
		if (index === 0) await new Promise<void>(resolve => { acknowledge = resolve; });
		return null;
	}, async ({ writes, click }) => {
		await choose(click, "one");
		await click('[data-testid="settings-nav-general"]');
		await click('[data-testid="row-activities"] [role="switch"]');
		await click('[data-testid="row-notes"] [role="switch"]');
		assert.equal(writes.length, 1);
		await act(async () => acknowledge());
		assert.equal(writes.length, 3);
		assert.deepEqual(writes[1]!.sidebarPlugins, ["one"]);
		assert.equal(writes[1]!.activities, false);
		assert.deepEqual(writes[2]!.sidebarPlugins, ["one"]);
		assert.equal(writes[2]!.activities, false);
		assert.equal(writes[2]!.notes, false);
	});
});

it("a failed entry point write does not wedge the queue", async () => {
	await withDialog(async (_body, index) => (index === 0 ? new Response("{}", { status: 500 }) : null), async ({ writes, click }) => {
		await choose(click, "one");
		await choose(click, "two");
		assert.equal(writes.length, 2);
		assert.ok(writes[1]!.sidebarPlugins?.includes("two"));
	});
});
