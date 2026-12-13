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

it("dedicated plugin settings pages cover schema/custom/empty/loading/error, deep links, and removal", async () => {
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
		const updateBlock = () => page()?.querySelector('[data-testid="plugin-update-settings"]');
		assert.equal(updateBlock()?.textContent, "Version 1.0.0", "Core only gets the installed version");
		assert.ok(page()?.textContent?.indexOf("Version 1.0.0")! < page()?.textContent?.indexOf("Feature enabled")!, "host details precede author settings");
		const nav = document.querySelector('[data-testid="settings-nav"]')!;
		assert.deepEqual([...nav.querySelectorAll("button")].map(button => button.textContent), ["Providers", "Agent", "Appearance", "Graph", "Keyboard", "General", "Core plugins", "Community plugins", "Plugin schema", "Plugin custom", "Plugin backend", "Plugin loading", "Plugin broken"]);
		assert.equal(nav.querySelectorAll("svg").length, 13, "one decorative icon per navigation entry");
		assert.ok(nav.querySelector('[data-testid="settings-nav-core-plugins"] .lucide-plug'));
		assert.ok(nav.querySelector('[data-testid="settings-nav-plugins"] .lucide-puzzle'));
		assert.ok(nav.querySelector('[data-testid="settings-nav-plugin:custom"] .lucide-puzzle'), "a plugin without an icon uses Puzzle");
		const coreNav = nav.querySelector('[data-testid="settings-nav-plugin:schema"]')!;
		const icon = await waitForPluginIcon(() => coreNav.querySelector(".lucide-pencil-ruler"));
		assert.equal(icon?.getAttribute("aria-hidden"), "true");
		assert.equal(icon?.getAttribute("focusable"), "false");
		assert.ok(icon?.classList.contains("size-3.5"));
		assert.equal(coreNav.getAttribute("aria-current"), "true", "plugin deep link still selects its own navigation entry");
		assert.equal(nav.querySelectorAll("hr").length, 2);
		assert.ok(nav.className.includes("overflow-y-auto"));
		await click('[data-testid="settings-nav-core-plugins"]');
		const corePage = page()!.textContent!;
		assert.ok(corePage.includes("Plugin schema"));
		assert.ok(await waitForPluginIcon(() => page()?.querySelector('[data-testid="plugin-schema"] .lucide-pencil-ruler')), "Core identity uses its manifest icon");
		for (const absent of ["Plugin custom", "trusted local code", "Refresh plugins", "/fixtures/plugins", "1.0.0", "reserved Core plugin ID"]) assert.ok(!corePage.includes(absent), absent);
		await click('[data-testid="settings-nav-plugins"]');
		assert.ok(page()!.textContent!.includes("Plugin custom")); assert.ok(!page()!.querySelector('[data-testid="plugin-schema"]'));
		assert.ok(page()?.querySelector('[data-testid="plugin-custom"] .lucide-puzzle'));
		assert.ok(await waitForPluginIcon(() => page()?.querySelector('[data-testid="plugin-managed"] .lucide-book-open')), "managed rows use the installed manifest, not catalog metadata");
		assert.ok(page()!.textContent!.includes("reserved Core plugin ID")); assert.ok(page()!.textContent!.includes("1.0.0"));
		const browse = '[data-testid="section-plugins"] button[aria-haspopup="dialog"]';
		const dialog = '[data-testid="community-plugin-browser"]';
		const search = `${dialog} input[type="search"]`;
		const sort = `${dialog} select[aria-label="Sort plugins"]`;
		const cards = `${dialog} button[aria-label^="Open "]`;
		const cardOrder = () => [...document.querySelectorAll(cards)].map(button => button.getAttribute("aria-label")!.slice(5));
		const setSort = async (value: string) => {
			const select = document.querySelector<HTMLSelectElement>(sort)!;
			await act(async () => {
				select.querySelector<HTMLOptionElement>(`option[value="${value}"]`)!.selected = true;
				select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
			});
		};
		const setSearch = async (value: string) => {
			const input = document.querySelector<HTMLInputElement>(search)!;
			await act(async () => {
				input.focus();
				Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
				// React was imported before linkedom, so use its legacy change-event path.
				input.dispatchEvent(new dom.window.Event("keyup", { bubbles: true }));
			});
		};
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
		const listHeader = `${dialog} [data-testid="community-plugin-list-header"]`;
		const detailHeader = `${dialog} [data-testid="community-plugin-detail-header"]`;
		const detailScroll = `${dialog} [data-testid="community-plugin-detail-scroll"]`;
		const credit = `${dialog} [data-testid="community-plugin-credit"]`;
		assert.ok(document.querySelector(`${listHeader} [aria-label="Close Browse"]`));
		assert.ok(document.querySelector(credit)?.classList.contains("mt-auto"));
		const byDownload = ["Popular", "Synthetic", "One download", "ZZ Backend", "ZZ Backend", "Alpha unknown", "ZZZ Managed"];
		assert.equal(document.querySelector<HTMLSelectElement>(sort)?.value, "downloads");
		assert.deepEqual(cardOrder(), byDownload);
		assert.equal(document.querySelector(`${dialog} [aria-label="Open Alpha unknown"]`)?.hasAttribute("aria-describedby"), false);
		const countLabel = (label: string) => document.getElementById(document.querySelector(`${dialog} [aria-label="Open ${label}"]`)!.getAttribute("aria-describedby")!)?.textContent;
		assert.equal(countLabel("Synthetic"), `${(1234).toLocaleString()} ZIP downloads`);
		assert.equal(countLabel("One download"), "1 ZIP download");
		assert.equal(countLabel("ZZ Backend"), "0 ZIP downloads");
		await key("Tab"); assert.equal(document.activeElement, document.querySelector(sort));
		await setSort("name");
		assert.deepEqual(cardOrder(), ["Alpha unknown", "One download", "Popular", "Synthetic", "ZZ Backend", "ZZ Backend", "ZZZ Managed"]);
		await setSort("downloads");
		assert.equal(document.activeElement, document.querySelector(sort));
		assert.deepEqual(cardOrder(), byDownload);
		assert.deepEqual([...document.querySelectorAll(`${dialog} [aria-label="Open ZZ Backend"]`)].map(button => button.getAttribute("aria-describedby")?.split("-downloads-").at(-1)), ["backend", "tie"], "identical names and counts sort by ID, not feed order");
		await setSearch("backend"); assert.deepEqual(cardOrder(), ["ZZ Backend", "ZZ Backend"]);
		await setSearch(""); assert.deepEqual(cardOrder(), byDownload);
		assert.equal(catalogReads, 1, "search and sort reuse the fetched offers");
		await key("Tab"); assert.equal(document.activeElement, document.querySelector(sort));
		await key("Tab"); assert.equal(document.activeElement, document.querySelector(`${listHeader} [aria-label="Close Browse"]`));
		await key("Tab"); assert.equal(document.activeElement?.getAttribute("aria-label"), "Open Popular");
		const popularCard = `${dialog} [aria-label="Open Popular"]`;
		await click(popularCard);
		assert.ok(document.querySelector(`${popularCard} svg.lucide-puzzle[aria-hidden="true"]`));
		assert.ok(document.querySelector(`${detailHeader} h3 svg.lucide-puzzle[aria-hidden="true"]`), "no compatible release uses Puzzle in both slots");
		assert.match(document.querySelector(detail)!.textContent!, /No compatible packaged release/);
		assert.deepEqual(readmeReads, []);
		await click(`${dialog} [aria-label="Back to catalog"]`);
		await click(card);
		const cardIcon = `${card} svg.lucide-book-open[aria-hidden="true"]`;
		const detailIcon = `${detailHeader} h3 svg.lucide-book-open[aria-hidden="true"]`;
		assert.ok(await waitForPluginIcon(() => document.querySelector(cardIcon)), "the compatible release supplies the card icon");
		assert.ok(await waitForPluginIcon(() => document.querySelector(detailIcon)), "the compatible release supplies the detail icon");
		assert.equal(document.querySelector(listHeader)?.lastElementChild?.getAttribute("aria-label"), "Back to catalog", "Back sits at the pane divider after Search");
		assert.ok(document.querySelector(`${detailHeader} [aria-label="Close Browse"]`));
		assert.equal(document.querySelector(`${detailHeader} h3`)?.textContent, "Synthetic");
		assert.ok(document.querySelector(`${detailHeader} h3`)?.classList.contains("text-2xl"), "title matches Settings");
		assert.equal(document.querySelector(`${detailScroll} [aria-label="Close Browse"]`), null, "close is outside the scrollable details");
		assert.ok([...document.querySelectorAll(`${detailScroll} a`)].some(a => a.textContent === "Report security issue"));
		assert.ok(document.querySelector(detail)?.textContent?.includes("v1.0.0"));
		assert.ok(document.querySelector(`${detail} time[datetime="2026-10-01T00:00:00Z"]`));
		assert.equal(document.querySelector(card)?.getAttribute("aria-current"), "true");
		assert.ok(document.querySelector(search), "search remains available with details open");
		assert.ok(document.querySelector(detail)!.textContent?.includes(`${(1234).toLocaleString()} ZIP downloads`));
		(document.querySelector(search) as HTMLElement).focus();
		await key("Tab"); assert.equal(document.activeElement, document.querySelector(sort));
		await setSort("name");
		assert.equal(document.querySelector(card)?.getAttribute("aria-current"), "true");
		assert.equal(document.querySelector(`${detailHeader} h3`)?.textContent, "Synthetic");
		assert.equal(readmeReads.length, 1, "sorting in split Browse does not remount selected details");
		assert.equal(catalogReads, 1);
		await key("Tab"); assert.equal(document.activeElement, document.querySelector(`${listHeader} [aria-label="Back to catalog"]`));
		await key("Tab", true); assert.equal(document.activeElement, document.querySelector(sort));
		await click(`${dialog} [aria-label="Back to catalog"]`);
		assert.equal(document.querySelector(detail), null);
		assert.equal(document.activeElement, document.querySelector(card));
		await click(card);
		assert.deepEqual(readmeReads, Array(2).fill(`/api/plugin-catalog/synthetic?sha256=${offer.release!.sha256}`));
		const readme = `${detail} [data-testid="community-plugin-readme"]`;
		assert.match(document.querySelector(readme)!.textContent!, /Fixture README/);
		assert.equal(document.querySelector(`${readme} a`)?.getAttribute("href"), `https://github.com/${listing.repository}/blob/${"b".repeat(40)}/docs/guide.md`);
		assert.equal(document.querySelector(`${readme} img`)?.getAttribute("src"), `/api/plugin-catalog/synthetic/image?${new URLSearchParams({ sha256: offer.release!.sha256, repository: listing.repository, commit: "b".repeat(40), readmePath: "docs/README.md", path: "docs/screenshot.png" })}`);
		assert.equal(document.querySelectorAll(`${readme} img`).length, 1);
		assert.ok(document.querySelector(readme)?.textContent?.includes("External image"));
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
		assert.equal(document.querySelector<HTMLSelectElement>(sort)?.value, "downloads", "sort resets when Browse reopens");
		assert.deepEqual(cardOrder(), byDownload);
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
		assert.ok(document.querySelector(`${detailHeader} h3 svg.lucide-puzzle[aria-hidden="true"]`), "a name absent from this Lucide pack falls back");
		assert.equal(document.querySelector(`${detail} [role="switch"]`)?.getAttribute("aria-checked"), "true");
		assert.match(document.querySelector(detail)!.textContent!, /Installed v1\.0\.0 \(not from this catalog source\)/);
		await click(`${detail} [aria-label="Settings for Plugin backend"]`);
		assert.equal(document.querySelector(dialog), null);
		assert.ok(page()?.querySelector('[data-testid="section-plugin-backend"]'), "catalog gear opens existing plugin settings");
		assert.match(updateBlock()!.textContent!, /Version 1\.0\.0.*Modified locally/);
		assert.equal(updateBlock()?.querySelector("button, a"), null);
		managedInstalled = true; catalogUnavailable = true;
		await act(async () => { await owner.manager.reload(); });
		await click('[data-testid="settings-nav-plugins"]');
		await click(browse);
		assert.match(document.querySelector(dialog)!.textContent!, /Catalog unavailable/);
		await click(`${dialog} [aria-label="Close Browse"]`);
		await click('[data-testid="plugin-managed"] [aria-label="Settings for Plugin managed"]');
		assert.equal(document.querySelector('[data-testid="settings-nav-plugin:managed"]'), null, "disabled author pages are not added to navigation");
		assert.equal(updateBlock()?.querySelector("a")?.getAttribute("href"), "https://github.com/attested/managed", "repository comes from the host, not PluginInfo");
		assert.match(updateBlock()!.textContent!, /Version 1\.0\.0.*Version 2\.0\.0 available.*Update now/);
		assert.match(updateBlock()!.textContent!, /Version 2\.0\.0 couldn’t be updated.*Choose Update now to try again/);
		const preference = '[data-testid="plugin-update-settings"] [role="switch"][aria-label="Automatic updates"]';
		const manualUpdate = '[data-testid="plugin-update-settings"] button:not([role="switch"])';
		assert.equal(document.querySelector(preference)?.getAttribute("aria-checked"), "false");
		await click(preference);
		assert.equal(document.querySelector(preference)?.getAttribute("aria-checked"), "true");
		assert.deepEqual(updatePosts, [], "opting in neither sends Update now nor stages immediately");
		updateFailure = true;
		await click(manualUpdate);
		assert.equal(updateBlock()?.querySelector('[role="alert"]')?.textContent, "Fixture package did not verify");
		updateFailure = false;
		await click(manualUpdate);
		assert.deepEqual(updatePosts, [{ sha256: pin.sha256 }, { sha256: pin.sha256 }]);
		assert.match(updateBlock()!.textContent!, /Ready — restart to finish/);
		assert.equal(document.querySelector(manualUpdate)?.hasAttribute("disabled"), true);
		assert.match(updateBlock()!.textContent!, /Turning this off stops future automatic updates.*ready still finishes at the next permitted start/);
		await click(preference);
		assert.deepEqual(preferenceWrites, [{ automaticUpdates: true }, { automaticUpdates: false }]);
		assert.equal(document.querySelector(preference)?.getAttribute("aria-checked"), "false");
		assert.match(updateBlock()!.textContent!, /Ready — restart to finish/, "opting out does not withdraw a published update");
		await click('[data-testid="settings-nav-plugins"]');
		recoveryUnverified = true;
		await click('[data-testid="plugin-managed"] [aria-label="Settings for Plugin managed"]');
		assert.match(updateBlock()!.textContent!, /Update recovery needs attention/);
		assert.match(updateBlock()!.querySelector('[role="alert"]')!.textContent!, /Close all hosts before inspecting/);
		assert.equal(updateBlock()?.querySelector("button, a"), null);
		await click('[data-testid="settings-nav-plugins"]');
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
		assert.match(updateBlock()!.textContent!, /Version 1\.0\.0.*Installed manually/);
		assert.equal(updateBlock()?.querySelector("button, a"), null);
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
		assert.ok(page()?.querySelector('[data-testid="section-plugin-schema"]'), "the disabled Core page still shows host version");
		assert.equal(updateBlock()?.textContent, "Version 1.0.0");
		assert.equal(page()?.querySelector('[role="switch"]'), null, "disabled author settings never render");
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
