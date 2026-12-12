import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsContext } from "../components/plugins.tsx";
import { PluginsPage } from "../components/settings/plugins/plugins-page.tsx";
import { PLUGIN_TRUST_WARNING } from "../components/settings/plugins/plugin-trust.tsx";
import type { PluginSnapshot } from "../components/plugin-manager.ts";
import { installModalDom } from "./modal-dom.ts";

(globalThis as Record<string, unknown>).React = React;

let root: Root;
let restore: () => void;
const saved = new Map<string, PropertyDescriptor | undefined>();

beforeEach(async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(dom.document, { oninput: null });
	for (const [key, value] of Object.entries({ window: dom.window, self: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true, fetch: async () => Response.json({ plugins: [], offers: [], repositories: [] }) })) {
		saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const restoreModal = installModalDom(dom);
	restore = () => { restoreModal(); for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } };
	const { createRoot } = await import("react-dom/client");
	root = createRoot(document.getElementById("root")!);
});

afterEach(async () => { await act(async () => root.unmount()); await new Promise(resolve => setTimeout(resolve, 10)); restore(); });

const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const click = async (selector: string) => { const element = q(selector); assert.ok(element, selector); await act(async () => { element.click(); }); };

async function show(calls: boolean[]) {
	const snapshot = { plugins: [], codeBlocks: [], toolRenderers: [], directory: "", conflicts: [], loading: false, refreshing: false, communityEnabled: false } as unknown as PluginSnapshot;
	const manager = { setCommunityEnabled: async (enabled: boolean) => { calls.push(enabled); }, refresh: async () => {} };
	await act(async () => root.render(<InteractionLayersProvider><PluginsContext.Provider value={{ manager, snapshot, uiStore: null } as never}><PluginsPage target={{ view: "advanced" }} /></PluginsContext.Provider></InteractionLayersProvider>));
}

it("turning community plugins on asks first; Cancel does nothing", async () => {
	const calls: boolean[] = [];
	await show(calls);
	await click('[data-testid="toggle-community-plugins"]');
	const dialog = q('[data-testid="community-plugins-confirm"]')!;
	assert.ok(dialog);
	assert.ok(dialog.textContent!.includes("Turn on community plugins?"));
	assert.ok(dialog.textContent!.includes(PLUGIN_TRUST_WARNING));
	assert.ok(dialog.textContent!.includes("Plugins you enabled before will start again."));
	assert.deepEqual(calls, []);
	await click('[data-testid="community-plugins-confirm-cancel"]');
	assert.equal(q('[data-testid="community-plugins-confirm"]'), null);
	assert.deepEqual(calls, []);
});

it("confirming turns community plugins on", async () => {
	const calls: boolean[] = [];
	await show(calls);
	await click('[data-testid="toggle-community-plugins"]');
	await click('[data-testid="community-plugins-confirm-ok"]');
	assert.deepEqual(calls, [true]);
	assert.equal(q('[data-testid="community-plugins-confirm"]'), null);
});
