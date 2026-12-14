import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import type { Page } from "puppeteer-core";
import { type E2EContext, type PageWatch, openWatchedPage, startContext } from "./harness.ts";

const UI_TIMEOUT = 30_000;

describe("e2e smoke", { timeout: 600_000 }, () => {
	let ctx: E2EContext;

	before(async () => {
		ctx = await startContext();
	}, { timeout: 540_000 });

	after(async () => {
		await ctx?.stop();
	});

	async function withPage(fn: (page: Page, watch: PageWatch) => Promise<void>): Promise<void> {
		const watch = await openWatchedPage(ctx);
		try {
			await fn(watch.page, watch);
			watch.assertClean();
		} finally {
			await watch.page.close().catch(() => undefined);
		}
	}

	// concurrency 2 (networkidle2): the /api/events SSE stream (components/server-events.tsx) never closes, and after
	// page.reload() Puppeteer still counts the pre-reload stream as in flight. With 0 it waits ~25s for the streams to drop.
	async function settle(page: Page): Promise<void> {
		await page.waitForNetworkIdle({ idleTime: 500, concurrency: 2, timeout: UI_TIMEOUT });
	}

	it("chat: composer renders and accepts typed text", async () => {
		await withPage(async (page) => {
			await page.goto(`${ctx.baseUrl}/chat/new`);
			const composer = await page.waitForSelector('[role="textbox"][aria-label="What do you want to learn?"]', {
				timeout: UI_TIMEOUT,
			});
			assert.ok(composer, "composer textbox not found");
			await composer.click();
			await page.keyboard.type("smoke test text");
			await page.waitForFunction(
				() =>
					document
						.querySelector('[role="textbox"][aria-label="What do you want to learn?"]')
						?.textContent?.includes("smoke test text"),
				{ timeout: UI_TIMEOUT },
			);
			await settle(page);
		});
	});

	it("activities: renders its empty state", async () => {
		await withPage(async (page) => {
			await page.goto(`${ctx.baseUrl}/activities`);
			await page.waitForSelector("h1", { timeout: UI_TIMEOUT });
			const heading = await page.$eval("h1", (el) => el.textContent?.trim());
			assert.equal(heading, "Activities");
			await page.waitForFunction(() => document.body.innerText.includes("No Learning Modes Available"), {
				timeout: UI_TIMEOUT,
			});
			await settle(page);
		});
	});

	it("activities: legacy /study-hub redirects to /activities", async () => {
		await withPage(async (page) => {
			await page.goto(`${ctx.baseUrl}/study-hub`);
			await page.waitForSelector("h1", { timeout: UI_TIMEOUT });
			assert.equal(new URL(page.url()).pathname, "/activities");
			await settle(page);
		});
	});

	it("plugin pages: a created entry appears as a sidebar row", async () => {
		const title = "E2E Plugin Page";
		const res = await fetch(`${ctx.baseUrl}/api/plugin-pages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ pluginId: "e2e-missing-plugin", viewId: "main", title }),
		});
		assert.equal(res.status, 200, await res.clone().text());
		await withPage(async (page) => {
			await page.goto(`${ctx.baseUrl}/chat/new`);
			await page.waitForSelector(`[data-testid="plugin-page-row"][aria-label^="Plugin page: ${title}"]`, {
				timeout: UI_TIMEOUT,
			});
			await settle(page);
		});
	});

	it("settings: toggling Notes persists across reload and in settings.json", async () => {
		const openGeneral = async (page: Page) => {
			await page.waitForSelector('[role="textbox"]', { timeout: UI_TIMEOUT });
			await settle(page);
			const generalSelector = "::-p-xpath(.//button[normalize-space()='General'])";
			let general = null;
			for (let attempt = 0; attempt < 5 && !general; attempt++) {
				await page.keyboard.down("Control");
				await page.keyboard.press("Comma");
				await page.keyboard.up("Control");
				general = await page.waitForSelector(generalSelector, { timeout: 5000 }).catch(() => null);
			}
			assert.ok(general, "settings dialog (mod+,) with a General tab did not open");
			await general.click();
			return page.waitForSelector('button[role="switch"][aria-label="Notes"]', { timeout: UI_TIMEOUT });
		};
		const checked = (page: Page) =>
			page.$eval('button[role="switch"][aria-label="Notes"]', (el) => el.getAttribute("aria-checked"));

		await withPage(async (page) => {
			await page.goto(`${ctx.baseUrl}/chat/new`);
			const toggle = await openGeneral(page);
			assert.ok(toggle);
			assert.equal(await checked(page), "true", "Notes should default to on");
			await toggle.click();
			await page.waitForFunction(
				() => document.querySelector('button[role="switch"][aria-label="Notes"]')?.getAttribute("aria-checked") === "false",
				{ timeout: UI_TIMEOUT },
			);

			const settingsFile = path.join(ctx.dataDir, "settings.json");
			const deadline = Date.now() + UI_TIMEOUT;
			let persisted: { general?: { notes?: boolean } } = {};
			while (Date.now() < deadline) {
				if (fs.existsSync(settingsFile)) {
					persisted = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
					if (persisted.general?.notes === false) break;
				}
				await new Promise((r) => setTimeout(r, 250));
			}
			assert.equal(persisted.general?.notes, false, `settings.json did not record general.notes=false: ${JSON.stringify(persisted)}`);

			await page.reload();
			await openGeneral(page);
			assert.equal(await checked(page), "false", "Notes toggle did not survive reload");
			await settle(page);
		});
	});
});
