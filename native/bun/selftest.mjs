/**
 * `LH_NATIVE_ROLE=selftest lh-server`: checks, inside the compiled executable,
 * the parts a bundle can break and the app reaches only through model tool
 * calls: both image worker threads (with Photon's WASM), the N-API addons
 * (@resvg/resvg-js, @napi-rs/canvas), pdfjs (fake worker, standard fonts,
 * page rendering), the puppeteer-core import and, with LH_SELFTEST_BROWSER=1,
 * a demo run in the system Chrome. scripts/build-native-macos.mjs
 * runs it after every compile, with LH_SELFTEST_PDF set to a test PDF.
 * Prints one line per check; exits 1 when one fails.
 */
import { Worker } from "node:worker_threads";
import { imageWorkerPath } from "../../lib/bun-standalone.ts";
import { getHeadless } from "../../src/agent/subagents/headless.ts";
import { pdfInfo } from "../../src/agent/subagents/pdf-ops.ts";

// A dependency that re-runs process.execPath would start this test again.
if (process.env.LH_SELFTEST_ACTIVE) {
	console.log("FAIL selftest started itself again (something spawned process.execPath)");
	process.exit(3);
}
process.env.LH_SELFTEST_ACTIVE = "1";

const results = [];
async function check(name, fn) {
	const started = performance.now();
	try {
		const detail = await fn();
		results.push(true);
		console.log(`ok   ${name}: ${detail} (${Math.round(performance.now() - started)} ms)`);
	} catch (error) {
		results.push(false);
		console.log(`FAIL ${name}: ${error?.stack ?? error}`);
	}
}

function inWorker(name, message, transfer) {
	return new Promise((resolve, reject) => {
		const worker = new Worker(imageWorkerPath(name));
		const timer = setTimeout(() => {
			void worker.terminate();
			reject(new Error("timed out"));
		}, 20_000);
		worker.once("message", (reply) => {
			clearTimeout(timer);
			void worker.terminate();
			resolve(reply);
		});
		worker.once("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		worker.postMessage(message, transfer);
	});
}

const { createCanvas } = await import("@napi-rs/canvas");
const canvas = createCanvas(2400, 1600);
const ctx = canvas.getContext("2d");
ctx.fillStyle = "#3366cc";
ctx.fillRect(0, 0, 2400, 1600);
const png = new Uint8Array(canvas.toBuffer("image/png"));

await check("@napi-rs/canvas", () => `PNG ${png.length} bytes`);
await check("resize worker", async () => {
	const input = new Uint8Array(png);
	const reply = await inWorker(
		"resize-worker.mjs",
		{ inputBytes: input, mimeType: "image/png", options: { maxWidth: 800, maxHeight: 800 } },
		[input.buffer],
	);
	if (reply.error || !reply.result) throw new Error(reply.error ?? "no result");
	return `${reply.result.originalWidth}x${reply.result.originalHeight} -> ${reply.result.width}x${reply.result.height}`;
});
await check("learner-image worker", async () => {
	const reply = await inWorker("learner-image-worker.mjs", { bytes: new Uint8Array(png) });
	if (reply.error || !reply.result) throw new Error(reply.error ?? "no result");
	return `${reply.result.width}x${reply.result.height} ${reply.result.mimeType}`;
});
await check("@resvg/resvg-js", async () => {
	const out = await getHeadless().renderSvg(
		'<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><text x="10" y="50">Hi</text></svg>',
	);
	return `PNG ${out.length} bytes`;
});
const pdf = process.env.LH_SELFTEST_PDF;
if (pdf) {
	await check("pdfjs text", async () => {
		const info = await pdfInfo(pdf);
		return `${info.page_count} pages, mean text ${info.mean_text_length}`;
	});
	await check("pdfjs render", async () => {
		const [page] = await getHeadless().renderPdfPages(pdf, [1], { dpi: 72 });
		if (!page) throw new Error("no page");
		return `page 1 PNG ${page.png.length} bytes`;
	});
}
await check("puppeteer-core import", async () => {
	const puppeteer = (await import("puppeteer-core")).default;
	return typeof puppeteer.connect;
});

// Opt-in: starts the system Chrome headless (temporary profile) through puppeteer-core.
if (process.env.LH_SELFTEST_BROWSER === "1") {
	await check("headless browser (system Chrome via puppeteer-core)", async () => {
		const headless = getHeadless();
		if (!headless.available()) throw new Error(headless.unavailableReason() ?? "unavailable");
		const result = await headless.runDemo("<!doctype html><title>t</title><script>document.title = String(6 * 7)</script>", {
			probe: "document.title",
		});
		if (!result.ok || result.probeResult !== "42") throw new Error(JSON.stringify(result));
		return `demo ran, probe ${JSON.stringify(result.probeResult)}`;
	});
}

const failed = results.filter((ok) => !ok).length;
console.log(failed ? `selftest: ${failed} failed` : "selftest: all passed");
process.exit(failed ? 1 : 0);
