/**
 * The demo math runtime and run_demo's view in real Chromium (plan §5):
 * formulas render, a readout the demo's JS rewrites re-renders, an
 * unparseable formula fails the run, a demo that fights the renderer cannot
 * loop it, and the run lays out at the lesson's width with a layout report
 * and a screenshot. Uses system Chrome headless directly (never the
 * Electron helper); skipped when no Chrome is installed.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { Browser, Page } from "puppeteer-core";
import { composeDemoDocument, DEMO_VIEW_WIDTH, loadDemoMathRuntime } from "../lib/demo-document.ts";
import { resolveChromeExecutablePath, runDemoOnPage } from "../src/agent/subagents/headless.ts";

const chrome = resolveChromeExecutablePath();

describe("demo math in Chromium", { skip: chrome ? false : "no Chrome/Chromium installed" }, () => {
	let browser: Browser;
	let page: Page;
	let runtime: string;

	before(async () => {
		const puppeteer = (await import("puppeteer-core")).default;
		browser = await puppeteer.launch({ headless: true, executablePath: chrome!, args: ["--disable-gpu", "--no-sandbox"] });
		page = await browser.newPage();
		runtime = (await loadDemoMathRuntime())!;
		assert.ok(runtime);
	});

	after(async () => {
		await browser?.close();
	});

	const READOUT_DEMO = String.raw`<!doctype html><html><head><meta charset="utf-8"></head><body>
<label for="f">Frequency $f$</label><input id="f" type="range" min="1" max="10" value="3">
<p id="readout">$f = 3\,\mathrm{Hz}$</p>
<canvas id="plot" width="600" height="200"></canvas>
<script>
const f = document.getElementById("f");
f.addEventListener("input", () => {
	document.getElementById("readout").textContent = "$f = " + f.value + "\\,\\mathrm{Hz}$";
});
</script>
</body></html>`;

	it("renders formulas, re-renders a readout the demo rewrites, and reports the layout with a screenshot", async () => {
		const result = await runDemoOnPage(page, composeDemoDocument(READOUT_DEMO, runtime), {
			settleMs: 200,
			probe: `(async () => {
				const f = document.getElementById("f");
				f.value = "7";
				f.dispatchEvent(new Event("input"));
				await new Promise((resolve) => setTimeout(resolve, 50));
				const math = document.querySelector("#readout .lh-math");
				return { tex: math && math.getAttribute("data-tex"), rendered: document.querySelectorAll(".lh-math .katex").length };
			})()`,
			view: { screenshot: true },
		});
		assert.deepEqual(result.consoleErrors, []);
		assert.equal(result.ok, true);
		assert.deepEqual(result.probeResult, { tex: "f = 7\\,\\mathrm{Hz}", rendered: 2 });
		const view = result.view!;
		assert.equal(view.width, DEMO_VIEW_WIDTH);
		assert.ok(view.documentHeight! > 200, `height ${view.documentHeight}`);
		const slider = view.layout!.controls.find((control) => control.kind === "slider");
		assert.equal(slider?.label, "Frequency $f$", "labels read rendered math back as TeX");
		assert.equal(view.layout!.visualizations.find((v) => v.id === "plot")?.box.width, 600);
		assert.deepEqual(view.layout!.rawMath, []);
		assert.ok(view.screenshot, view.screenshotError);
		assert.equal(view.screenshot!.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
		assert.equal(view.screenshot!.readUInt32BE(16), DEMO_VIEW_WIDTH, "the PNG is the lesson's width");
		assert.equal(page.viewport(), null, "the page gets its plain window back");
	});

	it("fails the run on a formula KaTeX cannot parse and lists raw delimiters it left", async () => {
		const html = String.raw`<!doctype html><html><body><p>$\frac{1$</p><p>$ x$ stays text</p><svg width="200" height="80"><text x="5" y="20">$y$</text></svg></body></html>`;
		const result = await runDemoOnPage(page, composeDemoDocument(html, runtime), { settleMs: 100, view: { screenshot: false } });
		assert.equal(result.ok, false);
		assert.ok(result.consoleErrors.some((error) => error.includes("[math] KaTeX could not parse $\\frac{1$")), result.consoleErrors.join("\n"));
		assert.equal(result.view!.screenshot, undefined, "no screenshot unless asked");
		assert.deepEqual(result.view!.layout!.rawMath, ["$y$"]);
	});

	it("bounds a demo that rewrites its own text whenever the renderer touches it", async () => {
		const html = String.raw`<!doctype html><html><body><p id="pp">$x_0$</p><script>
let n = 0;
const el = document.getElementById("pp");
new MutationObserver(() => { if (el.querySelector(".lh-math")) { n++; el.textContent = "$x_{" + n + "}$"; } })
	.observe(el, { childList: true, subtree: true, characterData: true });
window.count = () => n;
</script></body></html>`;
		const started = Date.now();
		const result = await runDemoOnPage(page, composeDemoDocument(html, runtime), { settleMs: 1200, probe: "window.count()" });
		assert.ok(Date.now() - started < 10_000, "the page stayed responsive");
		assert.equal(result.pageErrors.length, 0, result.pageErrors.join("\n"));
		const count = result.probeResult as number;
		assert.ok(count > 0 && count < 1500, `renders were bounded: ${count}`);
	});

	it("keeps the old result shape without a view", async () => {
		const result = await runDemoOnPage(page, composeDemoDocument("<p>$x$</p>", runtime), { settleMs: 50 });
		assert.deepEqual(result, { consoleErrors: [], pageErrors: [], failedRequests: [], ok: true });
	});
});
