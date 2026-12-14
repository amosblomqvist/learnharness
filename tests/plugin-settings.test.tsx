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
import { CatalogOperationStatus } from "../components/settings/plugins/catalog.tsx";
import type { CommunityOffer, PluginFrontendModule, PluginInfo } from "../src/core/index.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";
import { chooseDropdown, dropdownMenu } from "./helpers/dropdown.ts";
import { waitForPluginIcon } from "./helpers/plugin-icon.ts";

function info(id: string, enabled = true): PluginInfo {
	return { id, origin: id === "schema" ? "core" : "community", enabled, status: enabled ? "active" : "disabled", revision: "one", manifest: {
		apiVersion: 1, id, name: `Plugin ${id}`, version: "1.0.0", minAppVersion: "0.3.7",
		...(id === "schema" ? { icon: "pencil-ruler" } : id === "managed" ? { icon: "book-open" } : {}),
		...(id === "backend" ? { backend: "backend.cjs" } : { main: "main.js" }),
	} };
}

it("catalog completion is reflected in plugin controls instead of a success banner", () => {
	assert.equal(renderToStaticMarkup(<CatalogOperationStatus operation={{ id: "fixture", phase: "success", message: "Installed" }} />), "");
	assert.match(renderToStaticMarkup(<CatalogOperationStatus operation={{ id: "fixture", phase: "pending", message: "Installing" }} />), /role="status"[^>]*>Installing/);
	assert.match(renderToStaticMarkup(<CatalogOperationStatus operation={{ id: "fixture", phase: "error", message: "Failed" }} />), /role="alert"[^>]*>Failed/);
});

it("dedicated plugin settings pages cover schema/custom/empty/loading/error, deep links, and removal", async t => {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const keys = ["window", "self", "document", "HTMLElement", "Element", "fetch", "IS_REACT_ACT_ENVIRONMENT"] as const;
	const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	const coreRequests: string[] = [];
	let rejectCore!: (error: Error) => void;
	const coreSettings = new Promise<Response>((_resolve, reject) => { rejectCore = reject; });
	const listing = { id: "synthetic", name: "Synthetic", author: "Fixture", description: "Test listing", repository: "fixture/synthetic", releases: [] };
	const offer: CommunityOffer = { listing: { ...listing, downloadCount: 1234 }, action: "Install", uninstallable: false, release: { version: "1.0.0", apiVersion: 1, minAppVersion: "0.7.0", publishedAt: "2026-10-01T00:00:00Z", tag: "v1.0.0", asset: "fixture.zip", sha256: "a".repeat(64), icon: "book-open", readme: { commit: "b".repeat(40), path: "docs/README.md" } } };
	const installedOffer: CommunityOffer = { listing: { ...listing, id: "backend", name: "ZZ Backend", downloadCount: 0 }, release: { ...offer.release!, icon: "unknown-next-pack-icon" }, action: null, uninstallable: false };
	const managedOffer: CommunityOffer = { listing: { ...listing, id: "managed", name: "ZZZ Managed" }, release: offer.release, action: null, uninstallable: true };
	const unavailable = (id: string, name: string, downloadCount?: number): CommunityOffer => ({ listing: { ...listing, id, name, downloadCount }, release: null, action: null, uninstallable: false });
	const popular = unavailable("popular", "Popular", 1234);
	popular.listing.releases = [{ ...offer.release!, version: "2.0.0", minAppVersion: "1.0.0", tag: "v2.0.0", icon: "telescope" }];
	const otherOffers = [unavailable("tie", "ZZ Backend", 0), unavailable("unknown", "Alpha unknown"), popular, unavailable("single", "One download", 1)];
	let communityEnabled = true, catalogReads = 0, managedInstalled = true, catalogUnavailable = false;
	let updateFailure = false, updateStaged = false, recoveryUnverified = false, automaticUpdates = false;
	const updatePosts: unknown[] = [], preferenceWrites: unknown[] = [];
	const pin = { version: "2.0.0", sha256: "c".repeat(64) };
	const readmeReads: string[] = [];
	let finishFirstReadme!: (response: Response) => void;
	const firstReadme = new Promise<Response>(resolve => { finishFirstReadme = resolve; });
	const readmeResponse = (markdown: string | null) => Response.json({ repository: listing.repository, commit: "b".repeat(40), path: markdown === null ? null : "docs/README.md", markdown, ...(markdown === null ? {} : { images: ["docs/screenshot.png"] }) });
	const repositoryEntry = { id: "repo-sample", name: "ZZZZ Repository Sample", version: "1.2.0", minAppVersion: "0.7.0", path: "plugins/repo-sample", readmePath: "plugins/repo-sample/README.md", description: "From a configured repository",
		sourceId: "default", sourceUrl: "https://github.com/example/plugins", sourceLabel: "Example Plugins", compatible: true, installable: true, isCoreConflict: false,
		installedVersion: null, installedEnabled: false, installedSourceUrl: null, updateAvailable: false, restartRequired: false };
	const repositoryReadmes: string[] = [], repositoryInstalls: unknown[] = [];
	let replyToInstall!: (response: Response) => void;
	const pendingInstall = new Promise<Response>(resolve => { replyToInstall = resolve; });
	Object.assign(globalThis, { window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
		fetch: async (url: string, init?: RequestInit) => {
			if (url.startsWith("/api/plugin-catalog/") && url.endsWith("/update")) {
				if (url.includes("/managed/")) {
					if (init?.method === "PUT") {
						const preference = JSON.parse(String(init.body));
						preferenceWrites.push(preference); automaticUpdates = preference.automaticUpdates;
						return Response.json({ automaticUpdates });
					}
					if (init?.method === "POST") {
						updatePosts.push(JSON.parse(String(init.body)));
						if (updateFailure) return Response.json({ error: "Fixture package did not verify" }, { status: 409 });
						updateStaged = true; return Response.json({ ok: true });
					}
					if (recoveryUnverified) return Response.json({ source: "unverified", version: null, failure: "Close all hosts before inspecting the retained staging folders and plugin build." });
					return Response.json({ source: "catalog", version: "1.0.0", repository: "attested/managed", offer: pin, automaticUpdates, pending: updateStaged ? pin : undefined, suppressedVersion: updateStaged ? undefined : pin.version });
				}
				return Response.json({ source: url.includes("/backend/") ? "modified" : "manual", version: "1.0.0" });
			}
			if (url === "/api/plugin-catalog") { catalogReads++; if (catalogUnavailable) return Response.json({ error: "Catalog unavailable" }, { status: 503 }); return Response.json({ offers: [offer, ...otherOffers, installedOffer, { ...managedOffer, action: managedInstalled ? null : "Install", uninstallable: managedInstalled }] }); }
			if (url.startsWith("/api/plugin-catalog/") && url.includes("?sha256=")) {
				readmeReads.push(url);
				if (readmeReads.length === 1) return firstReadme;
				return readmeResponse(url.includes("/synthetic?") ? "# Fixture README\n\n[Guide](guide.md)\n\n<p align=\"center\"><img src=\"screenshot.png\" alt=\"Preview\" /></p>\n\n![External image](https://example.org/image.png)" : null);
			}
			if (url === "/api/plugins/store") return Response.json({ repositories: [{ id: "default", url: repositoryEntry.sourceUrl, label: repositoryEntry.sourceLabel, plugins: [repositoryEntry] }], plugins: [repositoryEntry] });
			if (url.startsWith("/api/plugins/store?")) { repositoryReadmes.push(url); return Response.json({ readme: "# Repository README" }); }
			coreRequests.push(String(url)); return coreSettings;
		}, IS_REACT_ACT_ENVIRONMENT: true });
	const restoreModalDom = installModalDom(dom);
	const getSelection = Object.getOwnPropertyDescriptor(dom.window, "getSelection");
	Object.defineProperty(dom.window, "getSelection", { configurable: true, value: () => ({ anchorNode: null, focusNode: null, anchorOffset: 0, focusOffset: 0 }) });
	let repoInstalled = false;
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
			if (url === "/api/plugins/store/install") {
				if (init?.method === "DELETE") {
					assert.deepEqual(JSON.parse(String(init.body)), { pluginId: "repo-sample", revision: "one" });
					repoInstalled = false;
					return Response.json({ ok: true });
				}
				assert.equal(init?.method, "POST");
				repoInstalled = true;
				repositoryInstalls.push(JSON.parse(String(init?.body)));
				return Response.json({ ok: true, pluginId: "repo-sample", restartRequired: false });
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
			return Response.json({ plugins: [info("schema"), info("custom"), info("backend"), info("loading"), info("broken"), info("disabled", false), ...(managedInstalled ? [{ ...info("managed", false), repository: listing.repository }] : []), ...(repoInstalled ? [{ ...info("repo-sample", false), storeSource: repositoryEntry.sourceUrl }] : [])], directory: "/fixtures/plugins", communityEnabled, catalogUninstallableIds: [...(managedInstalled ? ["managed"] : []), ...(repoInstalled ? ["repo-sample"] : [])], catalogRemovableIds: [...(managedInstalled ? ["managed"] : []), ...(repoInstalled ? ["repo-sample"] : [])], conflicts: [{ id: "schema", error: "Community schema skipped: reserved Core plugin ID" }] });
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
		const removedKeys: string[] = [];
		Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {}, removeItem: (key: string) => { removedKeys.push(key); } } });
		await act(async () => { root.render(shell(<SettingsDialogBody initialSection="plugin:schema" onClose={() => {}} />)); });
		assert.ok(page()?.textContent?.includes("Feature enabled"), "deep link renders while core settings are pending");
		assert.ok(removedKeys.includes("learnharness.pluginTrustWarningDismissed"));
		const updateBlock = () => page()?.querySelector('[data-testid="plugin-update-settings"]');
		assert.equal(updateBlock()?.textContent, "Version 1.0.0", "Core only gets the installed version");
		assert.ok(page()?.textContent?.indexOf("Version 1.0.0")! < page()?.textContent?.indexOf("Feature enabled")!, "host details precede author settings");
		const nav = document.querySelector('[data-testid="settings-nav"]')!;
		assert.deepEqual([...nav.querySelectorAll("button")].map(button => button.textContent), ["Providers", "Agent", "Appearance", "Graph", "Study time", "Keyboard", "Sync", "Plugins", "General"], "one Plugins entry sits right before General");
		assert.equal(nav.querySelectorAll("svg").length, 9);
		assert.equal(document.querySelector('[data-testid="settings-nav-plugins"]')?.getAttribute("aria-current"), "true", "a plugin deep link lands on Plugins");
		assert.equal(nav.querySelectorAll("hr").length, 0, "no separator around Plugins");
		assert.equal(document.querySelector('[data-testid="plugins-breadcrumb"]')?.textContent, "Plugins/Plugin schema");
		await click('[data-testid="plugins-breadcrumb-root"]');
		assert.equal(document.querySelector('[data-testid="plugins-breadcrumb"]'), null);
		assert.ok(nav.className.includes("overflow-y-auto"));
		const list = () => page()!.querySelector('[data-testid="section-plugins"]')!;
		assert.equal(list().querySelector('[data-testid="plugins-filter"] [aria-checked="true"]')?.getAttribute("data-option-value"), "installed", "Installed is the default filter");
		const listText = list().textContent!;
		for (const present of ["Plugin schema", "Plugin custom", "reserved Core plugin ID", "1.0.0"]) assert.ok(listText.includes(present), present);
		for (const absent of ["trusted local code", "/fixtures/plugins"]) assert.ok(!listText.includes(absent), absent);
		assert.ok(list().querySelector('[data-testid="plugin-schema"]')!.textContent!.includes("Built-in"), "core rows have the Built-in badge");
		assert.ok(!list().querySelector('[data-testid="plugin-custom"]')!.textContent!.includes("Built-in"));
		assert.equal(list().querySelector('[data-testid="plugins-community-off"]'), null);
		const availableFilter = '[data-testid="plugins-filter"] [data-option-value="available"]';
		const detail = '[data-testid="plugin-catalog-detail"]';
		const synthetic = `[data-testid="section-plugins"] [data-testid="plugin-available-synthetic"]`;
		const install = `${detail} [aria-label="Install Synthetic"]`;
		const turnOn = () => [...document.querySelectorAll("button")].find(button => button.textContent === "Turn on")!;
		assert.equal(catalogReads, 0, "the catalog is not fetched for Installed");
		await click(availableFilter);
		assert.equal(catalogReads, 1);
		assert.equal(document.querySelector('[data-testid="plugin-available-backend"]'), null, "installed plugins are not Available");
		assert.doesNotMatch(document.querySelector(synthetic)!.textContent!, /1\.0\.0|Oct|Plugin bugs|Listing problem/);
		assert.equal(document.querySelector(install), null, "install actions are never on rows");
		assert.ok(document.querySelector('[data-testid="community-plugin-credit"]'));
		assert.deepEqual(readmeReads, [], "no snapshot requests in the list");
		await click(synthetic);
		assert.equal(document.querySelector('[data-testid="plugins-breadcrumb"]')?.textContent, "Plugins/Synthetic");
		assert.ok([...document.querySelectorAll(`${detail} a`)].some(a => a.textContent === "Report security issue"));
		assert.ok(document.querySelector(detail)?.textContent?.includes("v1.0.0"));
		assert.ok(document.querySelector(`${detail} time[datetime="2026-10-01T00:00:00Z"]`));
		await click('[data-testid="plugins-breadcrumb-root"]');
		assert.equal(document.querySelector('[data-testid="plugins-breadcrumb"]'), null);
		await click(availableFilter);
		await click(synthetic);
		assert.deepEqual(readmeReads, Array(2).fill(`/api/plugin-catalog/synthetic?sha256=${offer.release!.sha256}`));
		const readme = `${detail} [data-testid="community-plugin-readme"]`;
		assert.match(document.querySelector(readme)!.textContent!, /Fixture README/);
		assert.equal(document.querySelector(`${readme} a`)?.getAttribute("href"), `https://github.com/${listing.repository}/blob/${"b".repeat(40)}/docs/guide.md`);
		assert.equal(document.querySelector(`${readme} img`)?.getAttribute("src"), `/api/plugin-catalog/synthetic/image?${new URLSearchParams({ sha256: offer.release!.sha256, repository: listing.repository, commit: "b".repeat(40), readmePath: "docs/README.md", path: "docs/screenshot.png" })}`);
		assert.equal(document.querySelectorAll(`${readme} img`).length, 1);
		assert.ok(document.querySelector(readme)?.textContent?.includes("External image"));
		await act(async () => { finishFirstReadme(readmeResponse("Obsolete response")); });
		assert.doesNotMatch(document.querySelector(readme)!.textContent!, /Obsolete response/);
		await click(install);
		assert.match(document.querySelector(`${detail} [role="status"]`)!.textContent!, /Installing Synthetic/);
		await act(async () => { await owner.manager.setCommunityEnabled(false); });
		assert.equal(communityEnabled, false);
		assert.equal(document.querySelector(detail), null, "restricted mode leaves the catalog detail");
		assert.ok(list().querySelector('[data-testid="plugins-community-off"]'));
		assert.match(page()!.textContent!, /Installing Synthetic/);
		await act(async () => { replyToInstall(Response.json({ error: "Community plugins are off." }, { status: 409 })); });
		assert.match(page()!.textContent!, /Could not install Synthetic: Community plugins are off/);
		const readsBefore = catalogReads;
		await click(availableFilter);
		assert.ok(list().querySelector('[data-testid="plugins-community-off"]'), "the off line shows in Available too");
		assert.equal(document.querySelector('[data-testid="plugins-available-list"]'), null);
		assert.equal(catalogReads, readsBefore, "restricted mode never fetches the catalog");
		await act(async () => { turnOn().click(); });
		await click('[data-testid="community-plugins-confirm-ok"]');
		assert.equal(communityEnabled, true);
		await click(availableFilter);
		assert.ok(catalogReads > readsBefore, "leaving restricted mode loads the catalog");
		const repositoryRow = '[data-testid="plugin-available-repo-sample"]';
		assert.match(document.querySelector(repositoryRow)!.textContent!, /From Example Plugins/, "repository entries name their source");
		await click(repositoryRow);
		assert.match(document.querySelector(detail)!.textContent!, /v1\.2\.0/);
		assert.match(document.querySelector(`${detail} [data-testid="community-plugin-readme"]`)!.textContent!, /Repository README/);
		assert.deepEqual(repositoryReadmes, [`/api/plugins/store?${new URLSearchParams({ readme: "1", sourceUrl: repositoryEntry.sourceUrl, pluginId: "repo-sample" })}`]);
		await click(`${detail} [aria-label="Install ZZZZ Repository Sample"]`);
		assert.deepEqual(repositoryInstalls, [{ sourceUrl: repositoryEntry.sourceUrl, pluginId: "repo-sample" }], "repository installs use the configured source");
		assert.doesNotMatch(page()!.textContent!, /Could not install ZZZZ/);
		assert.ok(document.querySelector('[data-testid="section-plugin-repo-sample"]'), "installing from the catalog lands on the installed detail");
		assert.equal(document.querySelector(detail), null, "the catalog detail is left once installed");
		assert.equal(document.querySelector('[data-testid="plugins-breadcrumb"]')?.textContent, "Plugins/Plugin repo-sample");
		const detailUninstall = () => [...page()!.querySelectorAll("button")].find(button => button.textContent === "Uninstall")!;
		await act(async () => { detailUninstall().click(); });
		assert.ok(document.querySelector('[data-testid="uninstall-plugin-dialog"]'), "uninstall asks first");
		assert.equal(repoInstalled, true, "nothing is uninstalled before confirming");
		await click('[data-testid="uninstall-plugin-confirm"]');
		assert.equal(repoInstalled, false);
		assert.equal(document.querySelector('[data-testid="section-plugin-repo-sample"]'), null);
		managedInstalled = true; catalogUnavailable = true;
		await act(async () => { await owner.manager.reload(); });
		await act(async () => { root.render(shell(<SettingsDialogBody key="reopened" initialSection="plugins" onClose={() => {}} />)); });
		await click(availableFilter);
		assert.match(list().textContent!, /Catalog unavailable/);
		const openPlugin = async (id: string) => {
			await click('[data-testid="settings-nav-plugins"]');
			await click('[data-testid="plugins-filter"] [data-option-value="installed"]');
			await click(`[data-testid="plugin-${id}"] button`);
		};
		await openPlugin("schema");
		await click('[data-plugin-setting="feature"] [role="switch"]');
		assert.deepEqual(changes, [true]);
		await click('[data-plugin-setting="validated"] [role="switch"]');
		assert.ok(page()?.querySelector('[data-plugin-setting="validated"] [role="alert"]')?.textContent?.includes("Preference is invalid"));
		await click('[data-plugin-setting="failing"] [role="switch"]');
		assert.ok(page()?.querySelector('[data-plugin-setting="failing"] [role="alert"]')?.textContent?.includes("Plugin save failed"));
		assert.ok(coreRequests.length >= 1 && coreRequests.every(url => url === "/api/settings"), "schema changes do not write core settings");
		await act(async () => { rejectCore(new Error("Core settings unavailable")); });
		assert.ok(page()?.textContent?.includes("Feature enabled"), "core fetch error does not gate plugin page");
		await openPlugin("custom");
		assert.equal(customMounts, 1); assert.ok(page()?.textContent?.includes("Custom preferences"));
		await openPlugin("backend");
		assert.equal(customCleanups, 1, "switching settings page tears down custom mount");
		assert.ok(page()?.textContent?.includes("No settings available."));
		await openPlugin("loading");
		assert.ok(page()?.textContent?.includes("Loading plugin settings…"));
		await openPlugin("broken");
		assert.ok([...page()!.querySelectorAll('[role="alert"]')].some(alert => alert.textContent?.includes("Fixture activation failed")));
		await openPlugin("custom");
		await act(async () => { owner.manager.reconcile([info("schema"), info("backend")]); });
		assert.equal(customCleanups, 2);
		assert.ok(page()?.querySelector('[data-testid="section-plugins"]'), "uninstall active plugin returns to management");
		assert.equal(document.querySelector('[data-testid="plugins-breadcrumb"]'), null);
		await act(async () => { root.render(shell(<SettingsDialogBody initialSection="plugin:not-installed" onClose={() => {}} />)); });
		assert.ok(page()?.querySelector('[data-testid="section-plugins"]'), "missing deep link falls back to management");

		await act(async () => { root.render(shell(<SettingsDialogBody initialSection="plugin:schema" onClose={() => {}} />)); });
		await act(async () => { owner.manager.reconcile([info("schema", false), info("backend")]); });
		assert.ok(page()?.querySelector('[data-testid="section-plugin-schema"]'), "a disabled plugin keeps its detail page");
		assert.match(page()!.textContent!, /Turn on Plugin schema to change its settings\./);
		assert.equal(page()!.querySelector('[data-plugin-setting="feature"]'), null, "disabled plugins render no settings");
		await act(async () => { owner.manager.reconcile([info("schema"), info("backend")]); });
		assert.equal(page()!.querySelector('[data-plugin-setting="feature"]') !== null, true);

		const uninstalled: string[] = [];
		const realDisableAndUninstall = owner.manager.disableAndUninstall.bind(owner.manager);
		owner.manager.disableAndUninstall = async plugin => { uninstalled.push(plugin.id); };
		await act(async () => { owner.manager.reconcile([info("schema"), info("backend"), { ...info("managed"), repository: listing.repository }]); });
		await act(async () => { root.render(shell(<SettingsDialogBody initialSection="plugin:managed" onClose={() => {}} />)); });
		assert.equal(document.querySelector('[data-testid="plugins-breadcrumb"]')?.textContent, "Plugins/Plugin managed");
		assert.equal(document.querySelector('[data-testid="plugin-detail-meta"]')?.textContent, "v1.0.0");
		const uninstallButton = () => [...page()!.querySelectorAll("button")].find(button => button.textContent === "Uninstall")!;
		await act(async () => { uninstallButton().click(); });
		const confirm = document.querySelector('[data-testid="uninstall-plugin-dialog"]');
		assert.ok(confirm, "Uninstall asks first");
		assert.match(confirm!.textContent!, /Uninstall Plugin managed\?/);
		assert.match(confirm!.textContent!, /It will be turned off and removed\. Its saved data is kept\./);
		await click('[data-testid="uninstall-plugin-cancel"]');
		assert.equal(document.querySelector('[data-testid="uninstall-plugin-dialog"]'), null);
		assert.deepEqual(uninstalled, []);
		await act(async () => { uninstallButton().click(); });
		await click('[data-testid="uninstall-plugin-confirm"]');
		assert.deepEqual(uninstalled, ["managed"]);
		await act(async () => { owner.manager.reconcile([info("schema"), info("backend")]); });
		assert.ok(page()?.querySelector('[data-testid="section-plugins"]'), "an uninstalled plugin returns to the list");
		owner.manager.disableAndUninstall = realDisableAndUninstall;

		// Backend app.openSettings uses a browser event bridge into this provider.
		await act(async () => { root.render(shell(<SettingsDialogProvider><p>App</p></SettingsDialogProvider>)); });
		await act(async () => { window.dispatchEvent(new dom.window.CustomEvent("lh:open-plugin-settings", { detail: { id: "schema" } })); });
		assert.equal(document.querySelector('[role="dialog"]'), null, "non-string event details are ignored");
		await act(async () => { window.dispatchEvent(new dom.window.CustomEvent("lh:open-plugin-settings", { detail: "schema" })); });
		assert.ok(document.querySelector('[data-testid="section-plugin-schema"]'));
		await act(async () => { window.dispatchEvent(new dom.window.CustomEvent("lh:open-plugin-settings", { detail: "backend" })); });
		assert.ok(document.querySelector('[data-testid="section-plugin-backend"]'), "an open dialog follows the next plugin deep link");
		await click('[data-testid="settings-nav-plugins"]');
		assert.ok(page()?.querySelector('[data-testid="section-plugins"]'));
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
