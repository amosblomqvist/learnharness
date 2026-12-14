import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PluginViewScreen } from "../components/plugin-view.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";

describe("plugin view host shell", () => {
	it("mounts view content, limits top-bar actions to own view and gear opens its settings page", async () => {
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
			assert.ok(f.document.querySelector('[data-plugin-action="fixture/own-top"]'));
			assert.equal(f.document.querySelector('[data-plugin-action="fixture/other-top"]'), null);
			assert.equal(settingsMounts, 0);
			await f.click(f.document.querySelector<HTMLButtonElement>('[aria-label="Plugin settings"]')!);
			assert.equal(settingsMounts, 1);
			assert.ok(f.document.body.textContent?.includes("Fixture settings content"));
			assert.equal(f.document.querySelector('[data-testid="settings-nav-plugins"]')?.getAttribute("aria-current"), "true");
		} finally { await f.close(); }
	});
});
