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
import { PluginSidebarActions } from "../components/plugin-chrome.tsx";
import flashcardsManifest from "../plugins/flashcards/manifest.json";
import { activate as activateFlashcards } from "../plugins/flashcards/src/main.js";
import type { CommunityOffer, PluginFrontendModule, PluginInfo } from "../src/core/index.ts";
import { parsePluginManifestStructure } from "../src/core/plugins.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";
import { chooseDropdown, dropdownMenu } from "./helpers/dropdown.ts";
import { waitForPluginIcon } from "./helpers/plugin-icon.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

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

it("Flashcards uses its sidebar glyph in both Core Settings identity slots", async () => {
	const flashcards: PluginInfo = { ...info("flashcards"), origin: "core", manifest: parsePluginManifestStructure(flashcardsManifest, "flashcards") };
	const f = await mountPluginChrome({ activate: activateFlashcards }, <>
		<PluginSidebarActions><button>Teaching</button><button>Practice</button></PluginSidebarActions>
		<SettingsDialogBody initialSection="core-plugins" onClose={() => {}} />
	</>, {
		pathname: "/",
		fetch: async () => Response.json({ settings: null }),
		catalogFetch: async () => Response.json({ plugins: [flashcards], directory: "/in-memory-plugins" }),
	});
	try {
		const sidebar = f.document.querySelector('[data-plugin-action="flashcards/open-sidebar"]')!;
		assert.equal(sidebar.getAttribute("aria-label"), "Flashcards");
		const glyph = sidebar.querySelector("svg")!;
		assert.equal(glyph.getAttribute("aria-hidden"), "true");
		assert.equal(glyph.querySelector("rect")?.getAttribute("rx"), "2", "the existing stacked-card glyph is still in the sidebar");
		for (const [selector, size] of [["plugin-flashcards", "size-4"], ["settings-nav-plugin:flashcards", "size-3.5"]] as const) {
			const entry = f.document.querySelector(`[data-testid="${selector}"]`)!;
			assert.ok(entry.textContent?.includes("Flashcards"));
			const identity = entry.querySelector("svg")!;
			assert.equal(identity.outerHTML, glyph.outerHTML, selector);
			assert.ok(identity.parentElement?.classList.contains(size), selector);
		}
	} finally { await f.close(); }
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
		const sort = `${dialog} button[aria-label="Sort plugins"]`;
		const cards = `${dialog} button[aria-label^="Open "]`;
		const cardOrder = () => [...document.querySelectorAll(cards)].map(button => button.getAttribute("aria-label")!.slice(5));
		const sortTrigger = () => {
			const trigger = document.querySelector<HTMLButtonElement>(sort);
			assert.ok(trigger, "Browse sort uses the app menu button instead of an OS select");
			return trigger;
		};
		const setSort = (value: string) => chooseDropdown(sortTrigger(), value);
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
		await t.test("Browse header moves Close or Back beside Search in compact layout and cycles in visual order", async () => {
			const header = document.querySelector(listHeader)!;
			const input = document.querySelector<HTMLInputElement>(search)!;
			const trigger = sortTrigger();
			assert.ok(!input.parentElement?.classList.contains("col-span-2"), "Search leaves room for the action on the first compact row");
			for (const rule of ["order-last", "col-span-2", "@xs/catalog-list:order-none", "@xs/catalog-list:col-span-1"]) {
				assert.ok(trigger.classList.contains(rule), `sort placement owns its responsive rule: ${rule}`);
			}
			const popular = `${dialog} [aria-label="Open Popular"]`;
			const originalStyle = globalThis.getComputedStyle;
			let compact = false;
			// The DOM harness has no layout engine. Model the computed grid order
			// at the two sizes above; the browser check covers their real geometry.
			globalThis.getComputedStyle = (element, pseudo) => {
				const style = originalStyle(element, pseudo);
				return element === trigger ? Object.assign(style, { order: compact ? "9999" : "0" }) : style;
			};
			try {
				for (const label of ["Close Browse", "Back to catalog"]) {
					if (label === "Back to catalog") await click(popular);
					const action = header.querySelector(`[aria-label="${label}"]`);
					assert.ok(action && header.lastElementChild === action, "the wide grid keeps its trailing action");
					for (compact of [false, true]) {
						const [second, third]: [Element, Element] = compact ? [action, trigger] : [trigger, action];
						input.focus();
						await key("Tab"); assert.equal(document.activeElement, second);
						await key("Tab"); assert.equal(document.activeElement, third);
						await key("Tab", true); assert.equal(document.activeElement, second);
						await key("Tab", true); assert.equal(document.activeElement, input);
					}
					trigger.focus();
					await key("ArrowDown");
					assert.ok(dropdownMenu(trigger));
					await key("Tab"); assert.equal(document.activeElement, document.querySelector(popular), "menu Tab continues from the full-width sort row to the first card");
					trigger.focus();
					await key("ArrowDown");
					await key("Tab", true); assert.equal(document.activeElement, action, "menu Shift+Tab returns to the preceding visual action");
				}
				await click(`${listHeader} [aria-label="Back to catalog"]`);
				assert.equal(document.activeElement, document.querySelector(popular));
			} finally {
				globalThis.getComputedStyle = originalStyle;
				input.focus();
			}
		});
		assert.ok(document.querySelector(credit)?.classList.contains("mt-auto"));
		const byDownload = ["Popular", "Synthetic", "One download", "ZZ Backend", "ZZ Backend", "Alpha unknown", "ZZZ Managed"];
		assert.equal(sortTrigger().firstElementChild?.textContent, "Most downloaded");
		assert.deepEqual(cardOrder(), byDownload);
		const unknownCard = `${dialog} [aria-label="Open Alpha unknown"]`;
		assert.equal(document.querySelector(unknownCard)?.hasAttribute("aria-describedby"), false);
		assert.equal(document.querySelector(`${unknownCard} svg.lucide-download`), null);
		const assertDownloadCount = (container: Element, count: number) => {
			const number = count.toLocaleString();
			const label = `${number} ${count === 1 ? "download" : "downloads"}`;
			const icon = container.querySelector("svg.lucide-download");
			assert.ok(icon, "the download tray marks each measured count");
			assert.equal(icon.getAttribute("aria-hidden"), "true");
			const tooltip = icon.parentElement!;
			assert.equal(tooltip.getAttribute("title"), label);
			assert.equal(tooltip.getAttribute("aria-hidden"), "true", "the tooltip does not expose a second accessible label");
			assert.equal(icon.nextElementSibling?.textContent, number, "the tooltip covers the tray and localized number");
			assert.equal(tooltip.textContent, number, "only the localized number is visible next to the icon");
			const row = tooltip.parentElement!;
			assert.equal(row.hasAttribute("title"), false);
			assert.equal(row.hasAttribute("aria-hidden"), false);
			const labelNode = tooltip.nextElementSibling;
			assert.ok(labelNode && labelNode.matches(".sr-only:not([title])"));
			assert.equal(labelNode.textContent, label);
			assert.deepEqual([...row.children], [tooltip, labelNode]);
			return { row, labelNode };
		};
		for (const [name, count] of [["Synthetic", 1234], ["One download", 1], ["ZZ Backend", 0]] as const) {
			const offerCard = document.querySelector(`${dialog} [aria-label="Open ${name}"]`)!;
			const { row, labelNode } = assertDownloadCount(offerCard, count);
			assert.equal(document.getElementById(offerCard.getAttribute("aria-describedby")!), labelNode);
			assert.equal(labelNode.getAttribute("aria-hidden"), "true", "the card label is exposed only through aria-describedby");
			assert.ok(row.previousElementSibling?.textContent?.includes(name), "count is below the name and author");
			assert.equal(row.nextElementSibling?.textContent, listing.description, "count is above the description");
		}
		await key("Tab"); assert.equal(document.activeElement, sortTrigger());
		await key("ArrowDown");
		const sortMenu = dropdownMenu(sortTrigger());
		assert.equal(sortMenu.closest('[role="dialog"]'), sortTrigger().closest('[role="dialog"]'));
		assert(!document.querySelector(dialog)!.contains(sortMenu), "menu is portaled out of the clipped frame");
		assert.equal(sortMenu.querySelector('[aria-checked="true"]')?.getAttribute("value"), "downloads");
		await key("ArrowDown"); assert.equal(document.activeElement?.getAttribute("value"), "name");
		await key("ArrowUp"); assert.equal(document.activeElement?.getAttribute("value"), "downloads");
		await key("Escape"); assert.equal(sortMenu.isConnected, false);
		assert.equal(document.activeElement, sortTrigger());
		assert(document.querySelector(dialog), "Escape closes the menu, not Browse");
		for (const backwards of [false, true]) {
			await key("ArrowDown");
			const openMenu = dropdownMenu(sortTrigger());
			await key("End"); assert.equal(document.activeElement?.getAttribute("role"), "menuitemradio");
			await key("Tab", backwards); assert.equal(openMenu.isConnected, false);
			assert.equal(document.activeElement, document.querySelector(backwards ? search : `${listHeader} [aria-label="Close Browse"]`));
			await key("Tab", !backwards); assert.equal(document.activeElement, sortTrigger());
		}
		assert.equal(sortTrigger().getAttribute("aria-label"), "Sort plugins");
		assert.equal(sortTrigger().getAttribute("aria-description"), null, "the visible choice is not also an accessible description");
		assert.equal(sortTrigger().getAttribute("aria-describedby"), null);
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
		const fallbackIcon = document.querySelector(`${popularCard} svg.lucide-puzzle[aria-hidden="true"]`);
		assert.ok(fallbackIcon, "no compatible release uses Puzzle on the card");
		const fallbackHeading = document.querySelector(`${detailHeader} h3`)!;
		assert.match(document.querySelector(detail)!.textContent!, /No compatible packaged release/);
		assert.deepEqual(readmeReads, []);
		await click(`${dialog} [aria-label="Back to catalog"]`);
		await click(unknownCard);
		assert.equal(document.querySelector(`${detail} svg.lucide-download`), null, "unknown count stays absent in details");
		await click(`${dialog} [aria-label="Back to catalog"]`);
		await click(card);
		const cardIcon = await waitForPluginIcon(() => document.querySelector(`${card} svg.lucide-book-open[aria-hidden="true"]`));
		assert.ok(cardIcon, "the compatible release supplies the card icon");
		await t.test("Browse icon aligns with the first name line and the author starts below the row", () => {
			const installedIcon = page()!.querySelector('[data-testid="plugin-managed"] svg.lucide-book-open')!;
			assert.ok(installedIcon.classList.contains("size-4"));
			for (const [icon, name] of [[cardIcon, "Synthetic"], [fallbackIcon, "Popular"]] as const) {
				assert.ok(icon.classList.contains("size-4"), `${name} uses the Installed icon size`);
				assert.equal(icon.getAttribute("focusable"), "false");
				const nameRow = icon.parentElement!;
				const nameText = icon.nextElementSibling;
				assert.ok(nameRow.matches(".flex.items-start"), "the icon must stay at the start of a wrapped name");
				assert.ok(icon.classList.contains("mt-0.5"), "16px icon is centered on the first 20px line");
				assert.ok(nameText?.matches(".min-w-0.break-words.leading-5"), "the name wraps beside the icon");
				assert.equal(nameText!.textContent, name, "only the name belongs in the icon row");
				const author = nameRow.nextElementSibling;
				assert.ok(author?.matches(".block"));
				assert.equal(author!.textContent, listing.author);
				const identity = nameRow.parentElement!;
				assert.ok(identity.parentElement?.matches("button") && identity.firstElementChild === nameRow && identity.children.length === 2,
					"the name row and the flush author form the identity block directly inside the card");
			}
		});
		await t.test("Browse details headings show only the full, truncatable plugin name", () => {
			for (const [heading, name] of [[document.querySelector(`${detailHeader} h3`)!, "Synthetic"], [fallbackHeading, "Popular"]] as const) {
				assert.equal(heading.textContent, name);
				assert.equal(heading.getAttribute("title"), name);
				assert.ok(!heading.querySelector("svg"), "even a decorative icon must stay out of the heading");
				assert.ok(heading.matches(".truncate") || heading.querySelector(".truncate"));
			}
		});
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
		const reported = assertDownloadCount(document.querySelector(detail)!, 1234);
		assert.equal(reported.labelNode.hasAttribute("id"), false, "the details label is standalone, unlike the card description");
		assert.equal(reported.labelNode.hasAttribute("aria-hidden"), false, "the standalone details label is exposed directly");
		assert.ok(reported.row.parentElement?.querySelector("time"), "the download count is release-adjacent metadata, not heading text");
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
		assert.equal(sortTrigger().firstElementChild?.textContent, "Most downloaded", "sort resets when Browse reopens");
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
		assert.ok(document.querySelector(`${dialog} [aria-label="Open ZZ Backend"][aria-current="true"] svg.lucide-puzzle[aria-hidden="true"]`), "a name absent from this Lucide pack falls back on the card");
		assertDownloadCount(document.querySelector(detail)!, 0);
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
		assert.match(updateBlock()!.textContent!, /Ready\. Restart to finish\./);
		assert.equal(document.querySelector(manualUpdate)?.hasAttribute("disabled"), true);
		assert.match(updateBlock()!.textContent!, /Turning this on checks for updates at startup and at most daily\. Verified updates finish the next time LearnHarness starts\./);
		await click(preference);
		assert.deepEqual(preferenceWrites, [{ automaticUpdates: true }, { automaticUpdates: false }]);
		assert.equal(document.querySelector(preference)?.getAttribute("aria-checked"), "false");
		assert.match(updateBlock()!.textContent!, /Ready\. Restart to finish\./, "opting out does not withdraw a published update");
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
