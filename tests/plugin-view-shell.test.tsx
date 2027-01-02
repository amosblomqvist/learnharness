import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";
import { PluginViewScreen } from "../components/plugin-view.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";
import { parseHTML } from "linkedom";

describe("plugin view host shell", () => {
	it("uses the shared session-sized title, drag/WCO header and sidebar reopen even while loading", () => {
		const html = renderToStaticMarkup(<PluginViewScreen pluginId="fixture" viewId="overview" />);
		assert.ok(html.includes("lh-wco-gutter"));
		assert.ok(html.includes("lh-drag"));
		assert.ok(html.includes('aria-label="Open sidebar"'));
		assert.ok(html.includes("max-w-[28rem] shrink truncate font-title text-2xl tracking-tight"));
		assert.ok(html.includes('aria-label="Plugin settings"'));
		assert.ok(html.includes("Loading plugin…"));
		assert.ok(!html.includes("text-3xl"));
	});

	it("bounds scrolling below the top bar and keeps surface overlays outside that viewport", () => {
		const { document } = parseHTML(renderToStaticMarkup(<PluginViewScreen pluginId="fixture" viewId="overview" />));
		const viewport = document.querySelector("[data-plugin-view-scroll]"); assert.ok(viewport);
		assert.equal(viewport.className, "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto");
		assert.ok(viewport.querySelector('[role="status"]'));
		assert.equal(viewport.querySelector("header"), null);
		const region = document.querySelector("[data-session-surface-region]"); assert.ok(region);
		assert.equal(region.parentElement, viewport.parentElement);
		assert.equal(viewport.contains(region), false);
		const main = document.querySelector("header")?.parentElement; assert.ok(main);
		const shell = main.parentElement; assert.ok(shell); assert.ok(shell.hasAttribute("data-page-frame"));
		assert.ok(shell.classList.contains("h-dvh"));
		assert.equal(document.querySelector("[data-right-panel]")?.parentElement, shell);
		assert.ok(!main.classList.contains("overflow-y-auto") && !shell.classList.contains("overflow-y-auto"), "the full page is not the scroll owner");
	});

	for (const available of [true, false]) it(`mounts view content, limits top-bar actions to own view and gear opens its settings page (${available ? "update status available" : "update status request fails"})`, async () => {
		let settingsMounts = 0;
		const updateStatus = Promise.withResolvers<Response>();
		const updateRequests: { url: string; method: string }[] = [];
		const f = await mountPluginChrome({ activate(ctx) {
			ctx.registerView({ id: "overview", name: "Fixture overview", mount(container) { container.textContent = "View content"; } });
			ctx.registerAction({ id: "own", name: "Own view action", run() {} });
			ctx.registerAction({ id: "other", name: "Other view action", run() {} });
			ctx.placeAction({ id: "own-top", actionId: "own", location: "top-bar", views: ["overview"] });
			ctx.placeAction({ id: "other-top", actionId: "other", location: "top-bar", views: ["elsewhere"] });
			ctx.registerSettings(container => { settingsMounts++; container.textContent = "Fixture settings content"; });
		} }, <SettingsDialogProvider><PluginViewScreen pluginId="fixture" viewId="overview" /></SettingsDialogProvider>, {
			// An active Community build requires Community On in the host snapshot.
			catalogFetch: async () => Response.json({ plugins: [pluginInfo()], directory: "/in-memory-plugins", communityEnabled: true }),
			fetch: async (input, init) => {
				const url = String(input);
				if (url !== "/api/plugin-catalog/fixture/update") throw new Error("No other requests in the plugin view fixture");
				updateRequests.push({ url, method: init?.method ?? "GET" });
				return updateStatus.promise;
			},
		});
		try {
			assert.equal(f.document.querySelector("h1")?.textContent, "Fixture overview");
			assert.ok(f.document.body.textContent?.includes("View content"));
			// The focus rule knows a view's controls by this mark (components/focus-origin.ts).
			assert.ok([...f.document.querySelectorAll("[data-plugin-mount]")].some(mount => mount.textContent === "View content"));
			assert.ok(f.document.querySelector('[data-plugin-action="fixture/own-top"]'));
			assert.equal(f.document.querySelector('[data-plugin-action="fixture/other-top"]'), null);
			assert.equal(settingsMounts, 0);
			await f.click(f.document.querySelector<HTMLButtonElement>('[aria-label="Plugin settings"]')!);
			assert.equal(settingsMounts, 1);
			const page = f.document.querySelector('[data-testid="section-plugin-fixture"]');
			assert.ok(page);
			const text = () => page.textContent ?? "";
			assert.ok(text().includes("Fixture settings content"));
			assert.equal(f.document.querySelector('[data-testid="settings-nav-plugin:fixture"]')?.getAttribute("aria-current"), "true");
			assert.deepEqual(updateRequests, [{ url: "/api/plugin-catalog/fixture/update", method: "GET" }]);
			assert.match(text(), /Checking plugin update status/);
			await act(async () => {
				if (available) updateStatus.resolve(Response.json({ source: "manual", version: "1.0.0" }));
				else updateStatus.reject(new TypeError("Fixture update status unavailable"));
			});
			assert.ok(page.isConnected && text().includes("Fixture settings content"), "update status is independent of author settings");
			assert.equal(settingsMounts, 1);
			if (available) assert.match(text(), /Installed manually/);
			else assert.equal(page.querySelector('[role="alert"]')?.textContent, "Could not check plugin update status.");
		} finally { await f.close(); }
	});

	it("unavailable views retain the host shell and home escape", async () => {
		const f = await mountPluginChrome({ activate() {} }, <PluginViewScreen pluginId="fixture" viewId="missing" />);
		try {
			assert.ok(f.document.body.textContent?.includes("This plugin view is not available."));
			assert.equal(f.document.querySelector('a[href="/"]')?.textContent, "Back to home");
			assert.ok(f.document.querySelector('header.lh-wco-gutter [aria-label="Plugin settings"]'));
		} finally { await f.close(); }
	});
});
