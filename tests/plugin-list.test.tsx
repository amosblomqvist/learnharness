import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsContext } from "../components/plugins.tsx";
import { PluginsPage, type PluginsView } from "../components/settings/plugins/plugins-page.tsx";
import type { FrontendPlugin, PluginSnapshot } from "../components/plugin-manager.ts";

(globalThis as Record<string, unknown>).React = React;

function plugin(id: string, name: string, origin: "core" | "community", extra: { author?: string; description?: string; repository?: string } = {}): FrontendPlugin {
	const { repository, ...manifest } = extra;
	return {
		info: { id, origin, enabled: true, status: "active", revision: "1", ...(repository ? { repository } : {}), manifest: { id, name, version: "1.0.0", ...manifest } },
		phase: "active", views: [], actions: [], placements: [], actionBusy: [],
	} as unknown as FrontendPlugin;
}

const offer = (id: string, name: string) => ({ listing: { id, name, author: "Fixture", description: `${name} listing`, repository: `fixture/${id}`, releases: [] }, release: null, action: null, uninstallable: false });
const PLUGINS = [
	plugin("zeta", "Zeta Core", "core", { description: "A core plugin" }),
	plugin("beta", "Beta Community", "community", { author: "Ann", description: "Community beta", repository: "fixture/beta" }),
	plugin("alpha", "Alpha Core", "core", { author: "Bob" }),
];

let root: Root;
let restore: () => void;
let catalogReads: number;
const defaultCatalog = async () => Response.json({ offers: [offer("beta", "Beta Community"), offer("gamma", "Gamma Available")] });
const defaultStore = async () => Response.json({ repositories: [], plugins: [] });
let catalogHandler = defaultCatalog;
let storeHandler = defaultStore;
const saved = new Map<string, PropertyDescriptor | undefined>();

beforeEach(async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(dom.document, { oninput: null });
	catalogReads = 0;
	catalogHandler = defaultCatalog;
	storeHandler = defaultStore;
	for (const [key, value] of Object.entries({
		window: dom.window, self: dom.window, document: dom.document, Element: dom.window.Element, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement, Event: dom.window.Event, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
		MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } }, requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0), cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
		fetch: async (url: string) => {
			if (url === "/api/plugin-catalog") { catalogReads++; return catalogHandler(); }
			if (url === "/api/plugins/store") return storeHandler();
			return Response.json({ readme: null });
		},
	})) {
		saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	restore = () => { for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } };
	// React detects native input support when react-dom/client first loads, so it must load after the DOM exists.
	const { createRoot } = await import("react-dom/client");
	const proto = dom.window.HTMLElement.prototype as unknown as { focus: (this: HTMLElement) => void };
	let active: Element | null = null;
	proto.focus = function focus(this: HTMLElement) { active = this; };
	Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => active });
	root = createRoot(document.getElementById("root")!);
});

afterEach(async () => { await act(async () => root.unmount()); restore(); });

async function show(communityEnabled: boolean, calls: boolean[] = [], target: PluginsView = { view: "list" }, extra: Record<string, unknown> = {}, onRefresh: () => void = () => {}) {
	const snapshot = { plugins: PLUGINS, codeBlocks: [], toolRenderers: [], directory: "", conflicts: [], loading: false, refreshing: false, communityEnabled, ...extra } as unknown as PluginSnapshot;
	const manager = { setEnabled: async () => {}, setCommunityEnabled: async (enabled: boolean) => { calls.push(enabled); }, refresh: async () => { onRefresh(); } };
	await act(async () => root.render(<PluginsContext.Provider value={{ manager, snapshot, uiStore: null } as never}><InteractionLayersProvider><PluginsPage target={target} /></InteractionLayersProvider></PluginsContext.Provider>));
}
const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const click = async (selector: string) => { const element = q(selector); assert.ok(element, selector); await act(async () => { element.click(); }); };
const rows = () => [...document.querySelectorAll('[data-testid="plugins-installed-list"] > div > [data-testid^="plugin-"]')].map(node => node.getAttribute("data-testid"));
const filter = (value: string) => `[data-testid="plugins-filter"] [data-option-value="${value}"]`;

it("Installed is the default and lists core and community plugins alphabetically", async () => {
	await show(true);
	assert.equal(q(`${filter("installed")}`)?.getAttribute("aria-checked"), "true");
	assert.deepEqual(rows(), ["plugin-alpha", "plugin-beta", "plugin-zeta"]);
	assert.ok(q('[data-testid="plugin-alpha"]')!.textContent!.includes("v1.0.0 · Bob"));
	assert.ok(q('[data-testid="plugin-alpha"]')!.textContent!.includes("Built-in"));
	assert.ok(q('[data-testid="plugin-zeta"]')!.textContent!.includes("Built-in"));
	assert.equal(q('[data-testid="plugin-beta"]')!.textContent!.includes("Built-in"), false);
	assert.equal(q('[data-testid="plugins-community-off"]'), null);
	assert.equal(catalogReads, 0);
});

it("the toolbar menu lists Refresh, Advanced and no folder action in the browser; Refresh calls the manager", async () => {
	let refreshed = 0;
	await show(true, [], { view: "list" }, {}, () => { refreshed++; });
	await click('[data-testid="plugins-menu-button"]');
	assert.deepEqual([...document.querySelectorAll('[data-testid="plugins-menu"] [role="menuitem"]')].map(node => node.textContent), ["Refresh plugins", "Advanced settings"]);
	assert.equal(q('[data-testid="plugins-menu-folder"]'), null);
	await click('[data-testid="plugins-menu-refresh"]');
	assert.equal(refreshed, 1);
	assert.equal(q('[data-testid="plugins-menu"]'), null, "the menu closes after an action");
});

it("arrow keys move the filter selection and only the checked radio is tabbable", async () => {
	await show(true);
	const radio = (value: string) => q(filter(value))!;
	assert.equal(radio("installed").getAttribute("tabindex"), "0");
	assert.equal(radio("available").getAttribute("tabindex"), "-1");
	const press = async (key: string) => {
		const event = new Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, { key });
		await act(async () => { radio("installed").dispatchEvent(event); });
	};
	await press("ArrowRight");
	await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
	assert.equal(radio("available").getAttribute("aria-checked"), "true");
});

const keydown = async (selector: string, key: string) => {
	const event = new Event("keydown", { bubbles: true, cancelable: true });
	Object.assign(event, { key });
	await act(async () => { q(selector)!.dispatchEvent(event); });
	await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
};
const checked = () => q('[data-testid="plugins-filter"] [aria-checked="true"]')?.getAttribute("data-option-value");

it("ArrowDown and ArrowUp move the filter like ArrowRight and ArrowLeft", async () => {
	await show(true);
	await keydown(filter("installed"), "ArrowDown");
	assert.equal(checked(), "available");
	await keydown(filter("available"), "ArrowUp");
	assert.equal(checked(), "installed");
});

it("the toolbar menu is a labelled menu with a separator", async () => {
	await show(true);
	await click('[data-testid="plugins-menu-button"]');
	const menu = q('[data-testid="plugins-menu"] [role="menu"]');
	assert.equal(menu?.getAttribute("aria-label"), "More plugin actions");
	assert.ok(menu!.querySelector('hr[role="separator"]'));
});

it("focus returns to the menu button after Refresh", async () => {
	await show(true);
	await click('[data-testid="plugins-menu-button"]');
	await click('[data-testid="plugins-menu-refresh"]');
	assert.equal(document.activeElement, q('[data-testid="plugins-menu-button"]'));
});

it("Turn on is disabled while it cannot act and becomes Turning on… while changing", async () => {
	await show(false, [], { view: "list" }, { refreshing: true });
	const turnOn = () => q('[data-testid="plugins-community-off"] button');
	assert.equal(turnOn()!.hasAttribute("disabled"), true);
	await show(false);
	assert.equal(turnOn()!.hasAttribute("disabled"), false);
	await show(false, [], { view: "list" }, { communityChanging: true });
	assert.equal(turnOn(), null);
	assert.ok(q('[data-testid="plugins-community-off"]')!.textContent!.includes("Turning on…"));
});

it("the community confirmation disappears when community plugins turn on elsewhere", async () => {
	await show(false);
	await click('[data-testid="plugins-community-off"] button');
	assert.ok(q('[data-testid="community-plugins-confirm"]'));
	await show(true);
	assert.equal(q('[data-testid="community-plugins-confirm"]'), null);
});

it("focus returns to + Add repository after Escape closes the form", async () => {
	await show(true, [], { view: "advanced" });
	await click('[data-testid="add-plugin-repo-open"]');
	const input = q('[data-testid="add-plugin-repo-input"]')!;
	await act(async () => { input.dispatchEvent(Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" })); });
	await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
	assert.equal(q('[data-testid="add-plugin-repo-input"]'), null);
	assert.equal(document.activeElement, q('[data-testid="add-plugin-repo-open"]'));
});

it("installed rows place the toggle before the chevron button", async () => {
	await show(true);
	const row = q('[data-testid="plugin-alpha"]')!;
	const toggle = row.querySelector('[role="switch"]')!;
	const chevron = row.querySelector('span[aria-hidden="true"]')!;
	const order = [...row.querySelectorAll("*")];
	assert.ok(order.indexOf(toggle) < order.indexOf(chevron), "the chevron follows the toggle");
});

it("search filters the active view by name, author, description and id", async () => {
	await show(true);
	const search = async (value: string) => {
		const input = q('input[aria-label="Search plugins"]') as HTMLInputElement;
		await act(async () => {
			// Bypass React's programmatic-value tracker, like a native edit.
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
	};
	await search("ANN");
	assert.deepEqual(rows(), ["plugin-beta"]);
	await search("core plugin");
	assert.deepEqual(rows(), ["plugin-zeta"]);
	await search("alpha");
	assert.deepEqual(rows(), ["plugin-alpha"]);
	await search("nothing");
	assert.match(q('[data-testid="section-plugins"]')!.textContent!, /No plugins match\./);
});

it("a row opens the detail with a breadcrumb, while the toggle does not", async () => {
	await show(true);
	await click('[data-testid="plugin-alpha"] [role="switch"]');
	assert.equal(q('[data-testid="plugins-breadcrumb"]'), null);
	assert.equal(q('[data-testid="plugin-alpha"] button [role="switch"]'), null, "the toggle is not nested in a button");
	await click('[data-testid="plugin-alpha"] button');
	assert.equal(q('[data-testid="plugins-breadcrumb"]')?.textContent, "Plugins/Alpha Core");
	await click('[data-testid="plugins-breadcrumb-root"]');
	assert.ok(q('[data-testid="plugins-installed-list"]'));
});

it("community off shows one line with Turn on, dims community rows and disables their toggle", async () => {
	const calls: boolean[] = [];
	await show(false, calls);
	const line = q('[data-testid="plugins-community-off"]')!;
	assert.equal(line.textContent!.replace(/\s+/g, " ").trim(), "Community plugins are off. Turn on");
	assert.ok(q('[data-testid="plugin-beta"]')!.hasAttribute("data-dimmed"));
	assert.equal(q('[data-testid="plugin-beta"] [role="switch"]')!.hasAttribute("disabled"), true);
	assert.equal(q('[data-testid="plugin-alpha"]')!.hasAttribute("data-dimmed"), false);
	assert.equal(q('[data-testid="plugin-alpha"] [role="switch"]')!.hasAttribute("disabled"), false);
	await click(filter("available"));
	assert.ok(q('[data-testid="plugins-community-off"]'));
	assert.equal(q('[data-testid="plugins-available-list"]'), null);
	assert.equal(catalogReads, 0, "the catalog is not fetched in restricted mode");
	await act(async () => { [...line.querySelectorAll("button")].find(button => button.textContent === "Turn on")!.click(); });
	assert.ok(q('[data-testid="community-plugins-confirm"]'), "Turn on opens the confirmation");
	assert.deepEqual(calls, []);
	await click('[data-testid="community-plugins-confirm-ok"]');
	assert.deepEqual(calls, [true]);
});

it("Available lists only entries that are not installed and opens the catalog detail", async () => {
	await show(true);
	await click(filter("available"));
	await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
	assert.equal(catalogReads, 1);
	assert.equal(q('[data-testid="plugin-available-beta"]'), null, "installed community plugins are not offered");
	assert.ok(q('[data-testid="community-plugin-credit"]'));
	assert.equal(q('[data-testid="plugin-available-gamma"] [role="switch"]'), null);
	await click('[data-testid="plugin-available-gamma"]');
	assert.equal(q('[data-testid="plugins-breadcrumb"]')?.textContent, "Plugins/Gamma Available");
	assert.ok(q('[data-testid="plugin-catalog-detail"]'));
	await click('[data-testid="plugins-breadcrumb-root"]');
	assert.ok(q('[data-testid="section-plugins"]'));
});

it("Available renders cards with name, author and description, and focus returns to the card", async () => {
	await show(true);
	await click(filter("available"));
	await settle();
	const card = q('[data-testid="plugin-available-gamma"]')!;
	assert.equal(card.tagName, "BUTTON");
	assert.equal(card.getAttribute("aria-label"), "Gamma Available");
	assert.match(card.textContent!, /Gamma Available/);
	assert.match(card.textContent!, /Fixture/);
	assert.match(card.textContent!, /Gamma Available listing/);
	assert.equal(card.querySelector('[data-testid="plugin-repository-source"]'), null, "website entries have no source line");
	await click('[data-testid="plugin-available-gamma"]');
	assert.ok(q('[data-testid="plugin-catalog-detail"]'));
	await click('[data-testid="plugins-breadcrumb-root"]');
	await settle();
	assert.equal(document.activeElement, q('[data-testid="plugin-available-gamma"]'));
});

it("Advanced opens from the list with its four blocks in order, and the breadcrumb root returns to the list", async () => {
	await show(true);
	await click('[data-testid="plugins-menu-button"]');
	await click('[data-testid="plugins-menu-advanced"]');
	assert.equal(q('[data-testid="plugins-breadcrumb"]')?.textContent, "Plugins/Advanced");
	const advanced = q('[data-testid="section-plugins-advanced"]')!;
	assert.ok(advanced, "Advanced section renders");
	const text = advanced.textContent!;
	const order = ["Community plugins", "Plugin repositories", "Build a plugin", "Manual installation"].map(label => text.indexOf(label));
	assert.ok(order.every(index => index >= 0), "all four blocks render");
	assert.deepEqual(order, [...order].sort((a, b) => a - b), "blocks render in order");
	assert.ok(q('[data-testid="plugin-repositories"]'));
	assert.ok(q('[data-testid="plugin-authoring-help"] [data-testid="download-plugin-authoring"]'));
	assert.ok(q('[data-testid="plugin-install-help"]'));
	assert.equal(q('[data-testid="section-plugins"]'), null, "the list is not rendered under Advanced");
	const visibleAdvanced = [...document.querySelectorAll("*")].filter(node => node.children.length === 0 && node.textContent === "Advanced" && !node.closest(".sr-only"));
	assert.equal(visibleAdvanced.length, 1, "exactly one visible Advanced title, in the breadcrumb");
	assert.ok(q('[data-testid="plugins-breadcrumb"]')!.contains(visibleAdvanced[0]!));
	assert.equal(document.activeElement, advanced.querySelector("h2"), "focus lands on the heading");
	await click('[data-testid="plugins-breadcrumb-root"]');
	assert.equal(q('[data-testid="plugins-breadcrumb"]'), null);
	assert.ok(q('[data-testid="plugins-installed-list"]'), "root returns to the list");
});

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const deferred = () => { let resolve!: (response: Response) => void; const promise = new Promise<Response>(done => { resolve = done; }); return { promise, resolve }; };
const GAMMA = '[data-testid="plugin-catalog-detail"]';

it("a catalog entry does not bounce to the list while its own source is still loading", async () => {
	const website = deferred();
	catalogHandler = () => website.promise;
	await show(true, [], { view: "catalog", key: "catalog:gamma" });
	await settle();
	assert.equal(q('[data-testid="section-plugins"]'), null, "the repositories store answering first does not leave the catalog view");
	assert.match(q('[data-testid="plugins-page"]')!.textContent!, /Loading community plugins…/);
	await act(async () => { website.resolve(await defaultCatalog()); });
	await settle();
	assert.ok(q(GAMMA), "the entry shows once the website catalog answers");
});

it("a repository entry waits for the repositories store, not the website catalog", async () => {
	const store = deferred();
	storeHandler = () => store.promise;
	await show(true, [], { view: "catalog", key: "repository:default:repo" });
	await settle();
	assert.equal(q('[data-testid="section-plugins"]'), null, "the website catalog answering first does not leave the catalog view");
	await act(async () => { store.resolve(Response.json({ repositories: [], plugins: [] })); });
	await settle();
	assert.ok(q('[data-testid="section-plugins"]'), "a settled source without the entry returns to the list");
});

it("a failing source shows its error and Refresh inside the catalog view", async () => {
	let fail = true;
	catalogHandler = async () => fail ? Response.json({ error: "Catalog unavailable" }, { status: 503 }) : defaultCatalog();
	await show(true, [], { view: "catalog", key: "catalog:gamma" });
	await settle();
	assert.equal(q('[data-testid="section-plugins"]'), null);
	assert.match(q('[data-testid="plugins-page"] [role="alert"]')!.textContent!, /Catalog unavailable/);
	fail = false;
	await click('[data-testid="plugins-page"] [role="alert"] button');
	await settle();
	assert.ok(q(GAMMA), "Refresh retries and shows the entry");
});

it("the catalog is fetched once across Available, an entry and back", async () => {
	await show(true);
	await click(filter("available"));
	await settle();
	await click('[data-testid="plugin-available-gamma"]');
	await click('[data-testid="plugins-breadcrumb-root"]');
	await settle();
	assert.equal(q(filter("available"))?.getAttribute("aria-checked"), "true");
	assert.ok(q('[data-testid="plugin-available-gamma"]'));
	assert.equal(document.activeElement, q('[data-row-key="catalog:gamma"]'));
	assert.equal(catalogReads, 1);
});

it("Available shows a loading line under a partial list and the empty copy when nothing is offered", async () => {
	const store = deferred();
	storeHandler = () => store.promise;
	await show(true);
	await click(filter("available"));
	await settle();
	const available = q('[data-testid="plugins-available-list"]')!;
	assert.ok(available.querySelector('[data-testid="plugin-available-gamma"]'));
	assert.match(available.textContent!, /Loading community plugins…/);
	assert.doesNotMatch(available.textContent!, /No plugins available\./);
	await act(async () => { store.resolve(Response.json({ repositories: [], plugins: [] })); });
	await settle();
	assert.doesNotMatch(q('[data-testid="plugins-available-list"]')!.textContent!, /Loading community plugins…/);
});

it("Available says no plugins are available when the sources are empty", async () => {
	catalogHandler = async () => Response.json({ offers: [] });
	await show(true);
	await click(filter("available"));
	await settle();
	assert.match(q('[data-testid="plugins-available-list"]')!.textContent!, /No plugins available\./);
});

it("Available shows the loading status while community mode is changing", async () => {
	await show(true, [], { view: "list" }, { communityChanging: true });
	await click(filter("available"));
	assert.equal(q('[data-testid="plugins-available-list"]'), null);
	assert.match(q('[data-testid="section-plugins"]')!.textContent!, /Loading community plugins…/);
	assert.equal(catalogReads, 0);
});

const disabled = (selector: string) => q(selector)!.hasAttribute("disabled");
const uninstallButton = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="section-plugin-beta"] button')].find(button => button.textContent === "Uninstall")!;

it("a community plugin's detail in restricted mode disables its toggle and Uninstall and says why", async () => {
	await show(false, [], { view: "detail", id: "beta" }, { catalogRemovableIds: ["beta"] });
	assert.equal(disabled('[data-testid="section-plugin-beta"] [role="switch"]'), true);
	assert.equal(uninstallButton().hasAttribute("disabled"), true);
	assert.match(q('[data-testid="section-plugin-beta"]')!.textContent!, /Turn on community plugins to change or uninstall this plugin\./);
});

it("the detail page hides Uninstall when the server cannot remove the plugin", async () => {
	await show(true, [], { view: "detail", id: "beta" }, { catalogRemovableIds: [] });
	assert.equal(uninstallButton(), undefined);
	await show(true, [], { view: "detail", id: "beta" }, { catalogRemovableIds: ["beta"] });
	assert.ok(uninstallButton());
});

it("a community plugin's detail is editable outside restricted mode, and a core plugin's detail is never restricted", async () => {
	await show(true, [], { view: "detail", id: "beta" });
	assert.equal(disabled('[data-testid="section-plugin-beta"] [role="switch"]'), false);
	assert.doesNotMatch(q('[data-testid="section-plugin-beta"]')!.textContent!, /Turn on community plugins to change/);
	await show(false, [], { view: "detail", id: "alpha" });
	assert.equal(disabled('[data-testid="section-plugin-alpha"] [role="switch"]'), false);
	assert.doesNotMatch(q('[data-testid="section-plugin-alpha"]')!.textContent!, /Turn on community plugins to change/);
});

it("the detail page shows the snapshot error and this plugin's catalog operation error", async () => {
	await show(true, [], { view: "detail", id: "beta" }, { error: "Plugin discovery failed", catalogOperation: { id: "beta", phase: "error", message: "Could not uninstall Beta Community: it is still stopping." } });
	const alerts = [...document.querySelectorAll('[data-testid="section-plugin-beta"] [role="alert"]')].map(node => node.textContent);
	assert.ok(alerts.includes("Plugin discovery failed"));
	assert.ok(alerts.includes("Could not uninstall Beta Community: it is still stopping."));
	await show(true, [], { view: "detail", id: "beta" }, { catalogOperation: { id: "other", phase: "error", message: "Could not uninstall Other." } });
	assert.doesNotMatch(q('[data-testid="section-plugin-beta"]')!.textContent!, /Could not uninstall Other/);
});

it("no community-off line shows while the first response is loading", async () => {
	await show(undefined as unknown as boolean, [], { view: "list" }, { loading: true });
	assert.equal(q('[data-testid="plugins-community-off"]'), null);
	await show(false);
	assert.ok(q('[data-testid="plugins-community-off"]'));
});

it("moving to a view focuses its heading, and the breadcrumb returns focus to the originating row", async () => {
	await show(true);
	await click('[data-testid="plugin-beta"] button');
	assert.equal(document.activeElement, q("h2"));
	assert.equal(q("h2")!.getAttribute("tabindex"), "-1");
	await click('[data-testid="plugins-breadcrumb-root"]');
	assert.equal(document.activeElement, q('[data-testid="plugin-beta"] button'));
});

it("a plugin that vanishes while its detail is open returns to the list with focus on search", async () => {
	await show(true);
	await click('[data-testid="plugins-installed-list"] [data-testid="plugin-beta"] button');
	await show(true, [], { view: "detail", id: "beta" }, { plugins: PLUGINS.filter(entry => entry.info.id !== "beta") });
	await settle();
	assert.equal(document.activeElement, q('input[aria-label="Search plugins"]'));
});

it("the search query survives a round trip through a catalog entry", async () => {
	await show(true);
	await click(filter("available"));
	await settle();
	const input = q('input[type="search"]') as HTMLInputElement;
	await act(async () => { Object.defineProperty(input, "value", { configurable: true, writable: true, value: "gamma" }); input.dispatchEvent(new window.Event("input", { bubbles: true })); });
	await click('[data-testid="plugin-available-gamma"]');
	await click('[data-testid="plugins-breadcrumb-root"]');
	await settle();
	assert.equal((q('input[type="search"]') as HTMLInputElement).value, "gamma");
});

it("a target with the available filter lands on Available, and a fresh target resets to Installed", async () => {
	await show(true, [], { view: "list", filter: "available" });
	await settle();
	assert.equal(q(filter("available"))?.getAttribute("aria-checked"), "true");
	await show(true, [], { view: "list" });
	assert.equal(q(filter("installed"))?.getAttribute("aria-checked"), "true");
});

it("the Available filter shows a loading line while plugins load", async () => {
	await show(undefined as unknown as boolean, [], { view: "list", filter: "available" }, { loading: true });
	assert.match(q('[data-testid="section-plugins"]')!.textContent!, /Loading plugins…/);
});

it("row buttons have a short accessible name and a description", async () => {
	await show(true);
	const button = q('[data-testid="plugin-alpha"] button')!;
	assert.equal(button.getAttribute("aria-label"), "Alpha Core");
	assert.ok(button.getAttribute("aria-describedby"));
});

it("Advanced Community plugins toggle reflects communityEnabled and turning off is immediate", async () => {
	const calls: boolean[] = [];
	await show(true, calls, { view: "advanced" });
	const toggle = () => q('[data-testid="toggle-community-plugins"]')!;
	assert.equal(toggle().getAttribute("aria-checked"), "true");
	assert.ok(q('[data-testid="section-plugins-advanced"]')!.textContent!.includes("Run plugins made by third parties. They aren't sandboxed."));
	await click('[data-testid="toggle-community-plugins"]');
	assert.deepEqual(calls, [false]);
	assert.equal(q('[data-testid="community-plugins-confirm"]'), null, "no dialog when turning off");
});

it("Advanced Community plugins toggle is off in restricted mode and disabled while loading or changing", async () => {
	await show(false, [], { view: "advanced" });
	assert.equal(q('[data-testid="toggle-community-plugins"]')!.getAttribute("aria-checked"), "false");
	assert.equal(q('[data-testid="plugin-install-help"]'), null);
	await show(false, [], { view: "advanced" }, { loading: true });
	assert.equal(q('[data-testid="toggle-community-plugins"]')!.hasAttribute("disabled"), true);
	await show(true, [], { view: "advanced" }, { communityChanging: true });
	assert.equal(q('[data-testid="toggle-community-plugins"]')!.hasAttribute("disabled"), true);
});

it("the filter pills keep the same box in both states and the list has no visible title", async () => {
	await show(true);
	const group = q('[data-testid="plugins-filter"]')!;
	assert.match(group.className, /\bgrid-cols-2\b/, "equal-width columns");
	assert.doesNotMatch(group.className, /\bborder\b/, "borderless track");
	const strip = (node: Element) => node.className.split(/\s+/).filter(name => !/^(bg-transparent|bg-background|text-foreground|text-muted-foreground|shadow-sm|hover:text-foreground)$/.test(name)).join(" ");
	assert.equal(strip(q(filter("installed"))!), strip(q(filter("available"))!), "pills differ only by selected-state colors");
	assert.equal(q('[data-testid="section-plugins"] h2'), null, "no Plugins title heading");
});
