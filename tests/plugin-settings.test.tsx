import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { createPluginWindowOwner, PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { SettingsDialogBody, SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { CatalogOperationStatus } from "../components/settings/community-plugin-browser.tsx";
import type { CommunityOffer, PluginFrontendModule, PluginInfo } from "../src/core/index.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";
import { CommunityPluginBrowser } from "../components/settings/community-plugin-browser.tsx";

function info(id: string, enabled = true): PluginInfo {
	return { id, origin: id === "schema" ? "core" : "community", enabled, status: enabled ? "active" : "disabled", revision: "one", manifest: {
		apiVersion: 1, id, name: `Plugin ${id}`, version: "1.0.0", minAppVersion: "0.3.7",
		...(id === "backend" ? { backend: "backend.cjs" } : { main: "main.js" }),
	} };
}

it("catalog completion is reflected in plugin controls instead of a success banner", () => {
	assert.equal(renderToStaticMarkup(<CatalogOperationStatus operation={{ id: "fixture", phase: "success", message: "Installed" }} />), "");
	assert.match(renderToStaticMarkup(<CatalogOperationStatus operation={{ id: "fixture", phase: "pending", message: "Installing" }} />), /role="status"[^>]*>Installing/);
	assert.match(renderToStaticMarkup(<CatalogOperationStatus operation={{ id: "fixture", phase: "error", message: "Failed" }} />), /role="alert"[^>]*>Failed/);
});

it("dedicated plugin settings pages cover schema/custom/empty/loading/error, deep links, and removal", async () => {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const keys = ["window", "self", "document", "HTMLElement", "Element", "fetch", "IS_REACT_ACT_ENVIRONMENT"] as const;
	const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	const coreRequests: string[] = [];
	let rejectCore!: (error: Error) => void;
	const coreSettings = new Promise<Response>((_resolve, reject) => { rejectCore = reject; });
	const listing = { id: "synthetic", name: "Synthetic", author: "Fixture", description: "Test listing", repository: "fixture/synthetic", releases: [] };
	const offer: CommunityOffer = { listing, action: "Install", uninstallable: false, release: { version: "1.0.0", apiVersion: 1, minAppVersion: "0.7.0", publishedAt: "2026-10-01T00:00:00Z", tag: "v1.0.0", asset: "fixture.zip", sha256: "a".repeat(64) } };
	const installedOffer: CommunityOffer = { listing: { ...listing, id: "backend", name: "ZZ Backend" }, release: offer.release, action: null, uninstallable: false };
	const managedOffer: CommunityOffer = { listing: { ...listing, id: "managed", name: "ZZZ Managed" }, release: offer.release, action: null, uninstallable: true };
	let communityEnabled = true, catalogReads = 0, managedInstalled = true, catalogUnavailable = false;
	const readmeReads: string[] = [];
	let finishFirstReadme!: (response: Response) => void;
	const firstReadme = new Promise<Response>(resolve => { finishFirstReadme = resolve; });
	const readmeResponse = (markdown: string | null) => Response.json({ repository: listing.repository, commit: "b".repeat(40), path: markdown === null ? null : "docs/README.md", markdown });
	let replyToInstall!: (response: Response) => void;
	const pendingInstall = new Promise<Response>(resolve => { replyToInstall = resolve; });
	Object.assign(globalThis, { window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
		fetch: async (url: string) => {
			if (url === "/api/plugin-catalog") { catalogReads++; if (catalogUnavailable) return Response.json({ error: "Catalog unavailable" }, { status: 503 }); return Response.json({ offers: [offer, installedOffer, { ...managedOffer, action: managedInstalled ? null : "Install", uninstallable: managedInstalled }] }); }
			if (url.startsWith("/api/plugin-catalog/") && url.includes("?sha256=")) {
				readmeReads.push(url);
				if (readmeReads.length === 1) return firstReadme;
				return readmeResponse(url.includes("/synthetic?") ? "# Fixture README\n\n[Guide](guide.md)" : null);
			}
			coreRequests.push(String(url)); return coreSettings;
		}, IS_REACT_ACT_ENVIRONMENT: true });
	const restoreModalDom = installModalDom(dom);
	const getSelection = Object.getOwnPropertyDescriptor(dom.window, "getSelection");
	Object.defineProperty(dom.window, "getSelection", { configurable: true, value: () => ({ anchorNode: null, focusNode: null, anchorOffset: 0, focusOffset: 0 }) });
	let customMounts = 0, customCleanups = 0;
	const changes: boolean[] = [];
	const loading = new Promise<void>(() => {});
	const modules: Record<string, PluginFrontendModule> = {
		schema: { activate(ctx) { ctx.registerSettings({ rows: [
			{ key: "feature", label: "Feature enabled", type: "toggle", value: false, async onChange(value) { changes.push(value); } },
			{ key: "validated", label: "Validated preference", type: "toggle", value: false, validate: () => "Preference is invalid", onChange() { assert.fail("invalid values must not persist"); } },
			{ key: "failing", label: "Failing preference", type: "toggle", value: false, async onChange() { throw new Error("Plugin save failed"); } },
		] }); } },
		custom: { activate(ctx) { ctx.registerSettings(container => { customMounts++; container.textContent = "Custom preferences"; return () => { customCleanups++; }; }); } },
		loading: { activate: () => loading },
		broken: { activate() { throw new Error("Fixture activation failed"); } },
	};
	const owner = createPluginWindowOwner({
		fetch: async (url, init) => {
			if (url === "/api/plugin-catalog/synthetic") {
				assert.equal(init?.method, "POST"); assert.equal(init?.signal, undefined);
				return pendingInstall;
			}
			if (url === "/api/plugin-catalog/managed") {
				assert.equal(init?.method, "DELETE");
				assert.deepEqual(JSON.parse(String(init?.body)), { repository: listing.repository, revision: "one" });
				managedInstalled = false;
				return Response.json({ ok: true });
			}
			if (url === "/api/plugins" && init?.method === "PUT") {
				communityEnabled = JSON.parse(String(init.body)).enabled;
				return Response.json({ communityEnabled });
			}
			return Response.json({ plugins: [info("schema"), info("custom"), info("backend"), info("loading"), info("broken"), info("disabled", false), ...(managedInstalled ? [{ ...info("managed", false), repository: listing.repository }] : [])], directory: "/fixtures/plugins", communityEnabled, catalogUninstallableIds: managedInstalled ? ["managed"] : [], conflicts: [{ id: "schema", error: "Community schema skipped: reserved Core plugin ID" }] });
		},
		importModule: async url => modules[decodeURIComponent(url.split("/")[3]!)]!,
		pathname: () => "/", navigate() {},
	});
	window.__lhPluginWindow = owner;
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	const connect = () => ({ close() {}, onOpen() {}, onEvent() {} });
	const shell = (children: React.ReactNode) => <InteractionLayersProvider><AppRouterContext.Provider value={router}><ServerEventsProvider connect={connect}><PluginsProvider>{children}</PluginsProvider></ServerEventsProvider></AppRouterContext.Provider></InteractionLayersProvider>;
	const root = createRoot(document.querySelector("#root")!);
	const click = async (selector: string) => {
		const element = document.querySelector(selector);
		assert.ok(element, selector);
		await act(async () => { element.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
	};
	const page = () => document.querySelector('[data-testid="settings-content"]');
	try {
		await act(async () => { root.render(shell(<SettingsDialogBody initialSection="plugin:schema" onClose={() => {}} />)); });
		assert.ok(page()?.textContent?.includes("Feature enabled"), "deep link renders while core settings are pending");
		const nav = document.querySelector('[data-testid="settings-nav"]')!;
		assert.deepEqual([...nav.querySelectorAll("button")].map(button => button.textContent), ["Providers", "Agent", "Appearance", "Graph", "Keyboard", "General", "Core plugins", "Community plugins", "Plugin schema", "Plugin custom", "Plugin backend", "Plugin loading", "Plugin broken"]);
		assert.equal(nav.querySelectorAll("svg").length, 8, "only built-in navigation entries receive icons");
		for (const button of nav.querySelectorAll("button")) {
			if (button.getAttribute("data-testid")?.startsWith("settings-nav-plugin:")) {
				assert.equal(button.querySelector("svg"), null, "individual plugin entries remain unchanged");
			}
		}
		assert.equal(nav.querySelectorAll("hr").length, 2);
		assert.ok(nav.className.includes("overflow-y-auto"));
		await click('[data-testid="settings-nav-core-plugins"]');
		const corePage = page()!.textContent!;
		assert.ok(corePage.includes("Plugin schema"));
		for (const absent of ["Plugin custom", "trusted local code", "Refresh plugins", "/fixtures/plugins", "1.0.0", "reserved Core plugin ID"]) assert.ok(!corePage.includes(absent), absent);
		await click('[data-testid="settings-nav-plugins"]');
		assert.ok(page()!.textContent!.includes("Plugin custom")); assert.ok(!page()!.querySelector('[data-testid="plugin-schema"]'));
		assert.ok(page()!.textContent!.includes("reserved Core plugin ID")); assert.ok(page()!.textContent!.includes("1.0.0"));
		const browse = '[data-testid="section-plugins"] button[aria-haspopup="dialog"]';
		const dialog = '[data-testid="community-plugin-browser"]';
		const search = `${dialog} input[type="search"]`;
		const card = `${dialog} [aria-label="Open Synthetic"]`;
		const detail = `${dialog} [data-testid="community-plugin-details"]`;
		const install = `${dialog} [aria-label="Install Synthetic"]`;
		const gate = () => [...document.querySelectorAll("button")].find(button => /^(Exit|Turn on) restricted mode$/.test(button.textContent ?? ""))!;
		const toggleMode = async () => { await act(async () => { gate().click(); }); };
		const key = async (name: string, shiftKey = false) => {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: name, shiftKey });
			await act(async () => { document.activeElement?.dispatchEvent(event); });
		};
		(document.querySelector(browse) as HTMLElement).focus();
		await click(browse);
		assert.equal(document.activeElement, document.querySelector(search));
		assert.equal(document.querySelector(search)?.getAttribute("aria-label"), "Search plugins");
		assert.equal(document.querySelector(search)?.getAttribute("placeholder"), "Search plugins…");
		assert.equal(document.querySelector(search)?.previousElementSibling?.getAttribute("aria-hidden"), "true");
		assert.equal(document.querySelector(detail), null);
		assert.deepEqual(readmeReads, [], "no snapshot requests in the grid");
		assert.equal(document.querySelector(install), null, "install actions are never on cards");
		assert.doesNotMatch(document.querySelector(card)!.textContent!, /1\.0\.0|Oct|Plugin bugs|Listing problem/);
		await key("Tab"); assert.equal(document.activeElement, document.querySelector(card));
		await click(card);
		assert.ok(document.querySelector(detail)?.textContent?.includes("v1.0.0"));
		assert.ok(document.querySelector(`${detail} time[datetime="2026-10-01T00:00:00Z"]`));
		assert.equal(document.querySelector(card)?.getAttribute("aria-current"), "true");
		assert.ok(document.querySelector(search), "search remains available with details open");
		await click(`${dialog} [aria-label="Back to catalog"]`);
		assert.equal(document.querySelector(detail), null);
		assert.equal(document.activeElement, document.querySelector(card));
		await click(card);
		assert.deepEqual(readmeReads, Array(2).fill(`/api/plugin-catalog/synthetic?sha256=${offer.release!.sha256}`));
		const readme = `${detail} [data-testid="community-plugin-readme"]`;
		assert.match(document.querySelector(readme)!.textContent!, /Fixture README/);
		assert.equal(document.querySelector(`${readme} a`)?.getAttribute("href"), `https://github.com/${listing.repository}/blob/${"b".repeat(40)}/docs/guide.md`);
		await act(async () => { finishFirstReadme(readmeResponse("Obsolete response")); });
		assert.doesNotMatch(document.querySelector(readme)!.textContent!, /Obsolete response/);
		(document.querySelector(install) as HTMLElement).focus();
		await key("Tab"); assert.equal(document.activeElement?.textContent, "Source");
		await key("Tab", true); assert.equal(document.activeElement, document.querySelector(install));
		await click(install);
		assert.match(document.querySelector(`${dialog} [role="status"]`)!.textContent!, /Installing Synthetic/);
		assert.equal(document.querySelector(`${dialog} [aria-label="Close Browse"]`)?.hasAttribute("disabled"), false);
		await click(`${dialog} [aria-label="Close Browse"]`);
		await new Promise(resolve => setTimeout(resolve, 5));
		assert.equal(document.activeElement, document.querySelector(browse));
		assert.match(page()!.textContent!, /Installing Synthetic/);
		await toggleMode();
		assert.equal(communityEnabled, false); assert.match(page()!.textContent!, /Installing Synthetic/);
		await act(async () => { replyToInstall(Response.json({ error: "Community plugins are off." }, { status: 409 })); });
		assert.match(page()!.textContent!, /Could not install Synthetic: Community plugins are off/);
		await toggleMode(); await click(browse);
		assert.equal(catalogReads, 2);
		communityEnabled = false;
		await act(async () => { await owner.manager.reload(); });
		assert.equal(document.querySelector(dialog), null);
		communityEnabled = true;
		await act(async () => { await owner.manager.reload(); });
		assert.ok(document.querySelector(browse)); assert.equal(document.querySelector(dialog), null); assert.equal(catalogReads, 2);
		await click(browse);
		await click(`${dialog} [aria-label="Open ZZZ Managed"]`);
		const uninstall = `${detail} [aria-label="Uninstall ZZZ Managed"]`;
		assert.equal(document.querySelector(uninstall)?.hasAttribute("disabled"), false);
		await click(uninstall);
		assert.equal(managedInstalled, false);
		assert.equal(document.querySelector(uninstall), null);
		assert.ok(document.querySelector(`${detail} [aria-label="Install ZZZ Managed"]`));
		assert.doesNotMatch(document.querySelector(dialog)!.textContent!, /was uninstalled/);
		await click(`${dialog} [aria-label="Open ZZ Backend"]`);
		assert.equal(document.querySelector(`${detail} [role="switch"]`)?.getAttribute("aria-checked"), "true");
		assert.match(document.querySelector(detail)!.textContent!, /Installed v1\.0\.0 \(not from this catalog source\)/);
		await click(`${detail} [aria-label="Settings for Plugin backend"]`);
		assert.equal(document.querySelector(dialog), null);
		assert.ok(page()?.querySelector('[data-testid="section-plugin-backend"]'), "catalog gear opens existing plugin settings");
		managedInstalled = true; catalogUnavailable = true;
		await act(async () => { await owner.manager.reload(); });
		await click('[data-testid="settings-nav-plugins"]');
		await click(browse);
		assert.match(document.querySelector(dialog)!.textContent!, /Catalog unavailable/);
		await click(`${dialog} [aria-label="Close Browse"]`);
		const localUninstall = '[data-testid="plugin-managed"] [aria-label="Uninstall Plugin managed"]';
		assert.equal(document.querySelector(localUninstall)?.hasAttribute("disabled"), false);
		await click(localUninstall);
		assert.equal(managedInstalled, false, "Installed uninstalls without a catalog offer");
		assert.equal(document.querySelector(localUninstall), null);
		await click('[data-testid="settings-nav-plugin:schema"]');
		await click('[data-testid="section-plugin-schema"] [role="switch"]');
		assert.deepEqual(changes, [true]);
		await click('[data-plugin-setting="validated"] [role="switch"]');
		assert.ok(page()?.querySelector('[data-plugin-setting="validated"] [role="alert"]')?.textContent?.includes("Preference is invalid"));
		await click('[data-plugin-setting="failing"] [role="switch"]');
		assert.ok(page()?.querySelector('[data-plugin-setting="failing"] [role="alert"]')?.textContent?.includes("Plugin save failed"));
		assert.deepEqual(coreRequests, ["/api/settings"], "schema changes do not write core settings");
		await act(async () => { rejectCore(new Error("Core settings unavailable")); });
		assert.ok(page()?.textContent?.includes("Feature enabled"), "core fetch error does not gate plugin page");
		await click('[data-testid="settings-nav-plugin:custom"]');
		assert.equal(customMounts, 1); assert.ok(page()?.textContent?.includes("Custom preferences"));
		await click('[data-testid="settings-nav-plugin:backend"]');
		assert.equal(customCleanups, 1, "switching settings page tears down custom mount");
		assert.ok(page()?.textContent?.includes("No settings available."));
		await click('[data-testid="settings-nav-plugin:loading"]');
		assert.ok(page()?.textContent?.includes("Loading plugin settings…"));
		await click('[data-testid="settings-nav-plugin:broken"]');
		assert.ok(page()?.querySelector('[role="alert"]')?.textContent?.includes("Fixture activation failed"));
		await click('[data-testid="settings-nav-plugin:custom"]');
		await act(async () => { owner.manager.reconcile([info("schema"), info("backend")]); });
		assert.equal(customCleanups, 2);
		assert.ok(page()?.querySelector('[data-testid="section-plugins"]'), "uninstall active plugin returns to management");
		assert.equal(document.querySelector('[data-testid="settings-nav-plugin:custom"]'), null);
		await act(async () => { root.render(shell(<SettingsDialogBody initialSection="plugin:not-installed" onClose={() => {}} />)); });
		assert.ok(page()?.querySelector('[data-testid="section-plugins"]'), "missing deep link falls back to management");

		await act(async () => { root.render(shell(<SettingsDialogBody initialSection="plugin:schema" onClose={() => {}} />)); });
		await act(async () => { owner.manager.reconcile([info("schema", false), info("backend")]); });
		assert.ok(page()?.querySelector('[data-testid="section-core-plugins"]'), "disabled core settings return to Core management");
		await act(async () => { owner.manager.reconcile([info("schema"), info("backend")]); });

		// Backend app.openSettings uses a browser event bridge into this provider.
		await act(async () => { root.render(shell(<SettingsDialogProvider><p>App</p></SettingsDialogProvider>)); });
		await act(async () => { window.dispatchEvent(new dom.window.CustomEvent("lh:open-plugin-settings", { detail: { id: "schema" } })); });
		assert.equal(document.querySelector('[role="dialog"]'), null, "non-string event details are ignored");
		await act(async () => { window.dispatchEvent(new dom.window.CustomEvent("lh:open-plugin-settings", { detail: "schema" })); });
		assert.ok(document.querySelector('[data-testid="section-plugin-schema"]'));
		await act(async () => { window.dispatchEvent(new dom.window.CustomEvent("lh:open-plugin-settings", { detail: "backend" })); });
		assert.ok(document.querySelector('[data-testid="section-plugin-backend"]'), "an open dialog follows the next plugin deep link");
		await click('[data-testid="settings-nav-plugin:schema"]');
		await act(async () => { window.dispatchEvent(new dom.window.CustomEvent("lh:open-plugin-settings", { detail: "backend" })); });
		assert.ok(document.querySelector('[data-testid="section-plugin-backend"]'), "repeating the same open request retargets after manual navigation");
	} finally {
		await act(async () => { root.unmount(); });
		// Let FocusScope finish its unmount event before restoring globals.
		await new Promise(resolve => setTimeout(resolve, 5));
		restoreModalDom();
		if (getSelection) Object.defineProperty(dom.window, "getSelection", getSelection); else Reflect.deleteProperty(dom.window, "getSelection");
		for (const key of keys) {
			const descriptor = saved.get(key);
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});

it("Browse confirms inline in the detail pane before an Update turns off an enabled plugin", async () => {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const keys = ["window", "self", "document", "HTMLElement", "Element", "fetch", "IS_REACT_ACT_ENVIRONMENT"] as const;
	const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	const listing = { id: "running", name: "Running", author: "Fixture", description: "Enabled listing", repository: "fixture/running", releases: [] };
	const offer: CommunityOffer = { listing, action: "Update", uninstallable: false, turnsOff: true, release: { version: "1.2.0", apiVersion: 1, minAppVersion: "0.7.0", publishedAt: "2026-10-01T00:00:00Z", tag: "v1.2.0", asset: "fixture.zip", sha256: "b".repeat(64) } };
	Object.assign(globalThis, { window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
		fetch: async (url: string) => Response.json(url.includes("?sha256=") ? { repository: listing.repository, commit: "c".repeat(40), path: null, markdown: null } : { offers: [offer] }), IS_REACT_ACT_ENVIRONMENT: true });
	const restoreModalDom = installModalDom(dom);
	const root = createRoot(document.querySelector("#root")!);
	const installs: CommunityOffer[] = [];
	const click = async (element: Element | null | undefined) => {
		assert.ok(element);
		await act(async () => { element.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
	};
	const button = (text: string) => [...document.querySelectorAll("button")].find(element => element.textContent === text);
	try {
		await act(async () => { root.render(<InteractionLayersProvider><CommunityPluginBrowser onClose={() => {}} onInstall={selected => installs.push(selected)} onUninstall={() => {}} onOpenSettings={() => {}} /></InteractionLayersProvider>); });
		await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
		const confirm = '[data-testid="confirm-update-running"]';
		await click(document.querySelector('[aria-label="Open Running"]'));
		assert.ok(document.querySelector('[data-testid="community-plugin-details"]'));
		await click(document.querySelector('[aria-label="Update Running"]'));
		assert.deepEqual(installs, [], "Update on an enabled plugin waits for confirmation");
		assert.match(document.querySelector(confirm)!.textContent!, /This turns off Running, installs v1\.2\.0, then needs a restart and Enable\./);
		await click(button("Cancel"));
		assert.equal(document.querySelector(confirm), null); assert.deepEqual(installs, []);
		await click(document.querySelector('[aria-label="Update Running"]'));
		await click(button("Turn off and update"));
		assert.deepEqual(installs, [offer]); assert.equal(document.querySelector(confirm), null);
	} finally {
		await act(async () => { root.unmount(); });
		await new Promise(resolve => setTimeout(resolve, 5));
		restoreModalDom();
		for (const key of keys) {
			const descriptor = saved.get(key);
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});
