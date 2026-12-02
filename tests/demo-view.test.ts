/**
 * run_demo's view (plan §5): the page is laid out like the card's iframe
 * (1062 px wide, 360 px first, then the document's height clamped to 2400),
 * the layout report and screenshot are taken there, a hung screenshot turns
 * screenshots off for the process (§5.9), and capture problems never touch
 * the run's verdict. A scripted fake page — no browser.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { captureDemoView, screenshotState, type DemoLayout } from "../src/agent/subagents/demo-view.ts";
import { runDemoOnPage } from "../src/agent/subagents/headless.ts";

const LAYOUT: DemoLayout = { controls: [], visualizations: [], rawMath: [] };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function fakePage(opts: { heights?: number[]; screenshot?: () => Promise<Uint8Array>; viewportError?: Error; layoutError?: Error } = {}) {
	const calls: string[] = [];
	const heights = [...(opts.heights ?? [500])];
	let url = "about:blank";
	const page = {
		url: () => url,
		goto: async (next: string) => {
			calls.push(`goto ${next}`);
			url = next;
			return null;
		},
		setContent: async () => {
			calls.push("setContent");
		},
		setRequestInterception: async () => {},
		on: () => page,
		off: () => page,
		setViewport: async (viewport: { width: number; height: number } | null) => {
			if (opts.viewportError && viewport) throw opts.viewportError;
			calls.push(viewport ? `viewport ${viewport.width}x${viewport.height}` : "viewport reset");
		},
		evaluate: async (source: string) => {
			if (source.includes("document.fonts")) return true;
			if (source.includes("getComputedStyle(b)")) return heights.length > 1 ? heights.shift() : heights[0];
			if (source.includes("rawMath")) {
				if (opts.layoutError) throw opts.layoutError;
				return LAYOUT;
			}
			return `probe:${source}`;
		},
		screenshot: async () => {
			calls.push("screenshot");
			return (opts.screenshot ?? (async () => PNG))();
		},
	};
	return { page, calls };
}

afterEach(() => {
	screenshotState.hung = false;
	screenshotState.timeoutMs = 4_000;
});

describe("captureDemoView", () => {
	it("grows the viewport to the document, clamped like the card, then reports and captures", async () => {
		const { page, calls } = fakePage({ heights: [3000, 3000] });
		const view = await captureDemoView(page as never, { screenshot: true, startedAt: Date.now() });
		assert.deepEqual(calls, ["viewport 1062x2400", "screenshot"]);
		assert.equal(view.width, 1062);
		assert.equal(view.documentHeight, 3000);
		assert.deepEqual(view.layout, LAYOUT);
		assert.deepEqual([...view.screenshot!], [...PNG]);
	});

	it("re-measures once after the relayout", async () => {
		const { page, calls } = fakePage({ heights: [500, 640, 640] });
		const view = await captureDemoView(page as never, { screenshot: false, startedAt: Date.now() });
		assert.deepEqual(calls, ["viewport 1062x500", "viewport 1062x640"]);
		assert.equal(view.documentHeight, 640);
		assert.equal(view.screenshot, undefined);
		assert.equal(view.screenshotError, undefined, "no screenshot was asked for");
	});

	it("a hung screenshot times out, keeps the layout report, and turns screenshots off for the process (§5.9)", async () => {
		screenshotState.timeoutMs = 20;
		const hanging = fakePage({ screenshot: () => new Promise<Uint8Array>(() => {}) });
		const first = await captureDemoView(hanging.page as never, { screenshot: true, startedAt: Date.now() });
		assert.equal(first.screenshotError, "timed out after 0.02 s");
		assert.deepEqual(first.layout, LAYOUT);
		assert.equal(screenshotState.hung, true);
		const next = fakePage();
		const second = await captureDemoView(next.page as never, { screenshot: true, startedAt: Date.now() });
		assert.ok(!next.calls.includes("screenshot"), "no more attempts");
		assert.match(second.screenshotError ?? "", /an earlier screenshot hung/);
		assert.deepEqual(second.layout, LAYOUT);
	});

	it("skips the screenshot late in a slow run (the 30 s tool guard)", async () => {
		const { page, calls } = fakePage();
		const view = await captureDemoView(page as never, { screenshot: true, startedAt: Date.now() - 25_000 });
		assert.ok(!calls.includes("screenshot"));
		assert.match(view.screenshotError ?? "", /^skipped: the run already took 2\d s$/);
		assert.equal(screenshotState.hung, false);
	});

	it("reports a failed layout probe or viewport on the view only", async () => {
		const broken = await captureDemoView(fakePage({ layoutError: new Error("probe threw") }).page as never, { screenshot: true, startedAt: Date.now() });
		assert.equal(broken.layoutError, "probe threw");
		assert.ok(broken.screenshot);
		const noViewport = await captureDemoView(fakePage().page as never, { screenshot: true, startedAt: Date.now(), viewportError: "could not set the lesson's width (x)" });
		assert.equal(noViewport.layoutError, "could not set the lesson's width (x)");
		assert.equal(noViewport.screenshotError, "could not set the lesson's width (x)");
	});
});

describe("runDemoOnPage with a view", () => {
	it("lays out at the lesson's width before loading and gives the page its window back afterwards", async () => {
		const { page, calls } = fakePage({ heights: [700] });
		const result = await runDemoOnPage(page as never, "<p>x</p>", { settleMs: 0, probe: "1", view: { screenshot: true } });
		assert.equal(result.ok, true);
		assert.equal(result.probeResult, "probe:1");
		assert.equal(calls[0], "viewport 1062x360", "the card's first height, before the document loads");
		assert.ok(calls.indexOf("setContent") > 0);
		assert.ok(calls.indexOf("screenshot") < calls.lastIndexOf("goto about:blank"), "captured before the page is retired");
		assert.equal(calls[calls.length - 1], "viewport reset");
		assert.equal(result.view?.documentHeight, 700);
		assert.ok(result.view?.screenshot);
	});

	it("a viewport failure never fails the run", async () => {
		const { page } = fakePage({ viewportError: new Error("Emulation unsupported") });
		const result = await runDemoOnPage(page as never, "<p>x</p>", { settleMs: 0, view: { screenshot: true } });
		assert.equal(result.ok, true);
		assert.deepEqual(result.pageErrors, []);
		assert.match(result.view?.layoutError ?? "", /Emulation unsupported/);
		assert.match(result.view?.screenshotError ?? "", /Emulation unsupported/);
	});

	it("without a view: no viewport changes and the old result shape", async () => {
		const { page, calls } = fakePage();
		const result = await runDemoOnPage(page as never, "<p>x</p>", { settleMs: 0 });
		assert.ok(!calls.some((call) => call.startsWith("viewport")));
		assert.deepEqual(result, { consoleErrors: [], pageErrors: [], failedRequests: [], ok: true });
	});
});
