import assert from "node:assert/strict";
import * as photon from "@silvia-odwyer/photon-node";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it, type TestContext } from "node:test";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch as unstable_doesProxyMatch } from "next/experimental/testing/server";
import { config as proxyConfig, proxy } from "../proxy.ts";
import { PluginFrontendManager } from "../components/plugin-manager.ts";
import type { PluginFrontendContext } from "../src/core/plugins.ts";
import { createPluginHost } from "../src/server/plugin-host.ts";
import {
	createPluginDocumentRoute,
	createPluginPdfInfoRoute,
	createPluginPdfPageRoute,
	createPluginTransport,
} from "../src/server/plugin-transport.ts";
import {
	createPluginDocumentConverter,
	MAX_DOCUMENT_FILE_BYTES,
} from "../src/server/plugin-documents.ts";
import { MAX_PDF_CANVAS_PIXELS } from "../src/agent/subagents/headless.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const origin = "http://localhost";
const tick = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ONE_BY_ONE_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
	"base64",
);
const SCANNED_CCITT_FIXTURE = path.join(import.meta.dirname, "fixtures", "scanned-ccitt.pdf");

function redAt(png: Buffer, x: number, y: number): number {
	const image = photon.PhotonImage.new_from_byteslice(png);
	try {
		return image.get_raw_pixels()[(y * image.get_width() + x) * 4]!;
	} finally {
		image.free();
	}
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
	return { promise, resolve, reject };
}

function proxyMatches(pathname: string): boolean {
	const url = new URL(pathname, origin);
	const matches = (value: URL) => unstable_doesProxyMatch({ config: proxyConfig, nextConfig: {}, url: value.href });
	if (matches(url)) return true;
	try { url.pathname = decodeURIComponent(url.pathname); } catch { /* ignore */ }
	return matches(url);
}

async function integrationFixture(t: TestContext, converterDeps?: Parameters<typeof createPluginDocumentConverter>[0]) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pdf-raster-"));
	const directory = path.join(root, "plugins");
	fs.writeFileSync(path.join(root, "plugins-state.json"), JSON.stringify({ version: 1, enabled: {}, communityEnabled: true }));
	for (const id of ["pdf-one", "pdf-two"]) {
		const dist = path.join(directory, id, "dist");
		fs.mkdirSync(dist, { recursive: true });
		fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({
			apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.4.1", main: "main.js",
		}));
		fs.writeFileSync(path.join(dist, "main.js"), "export function activate() {}");
	}
	const converter = createPluginDocumentConverter(converterDeps);
	const host = createPluginHost({
		directory,
		appVersion: "0.7.0",
		convertDocument: converter.convert,
		pdfInfo: converter.pdfInfo,
		renderPdfPage: converter.renderPdfPage,
		createServices() { throw new Error("Pure PDF API must not construct backend services"); },
	});
	await host.initialize();
	await host.setEnabled("pdf-one", true);
	await host.setEnabled("pdf-two", true);

	const transport = createPluginTransport({ getHost: async () => host, directory });
	const markdownRoute = createPluginDocumentRoute(transport);
	const pdfInfoRoute = createPluginPdfInfoRoute(transport);
	const pdfPageRoute = createPluginPdfPageRoute(transport);

	const contexts = new Map<string, PluginFrontendContext>();
	const statuses: number[] = [];
	const manager = new PluginFrontendManager({
		fetch: async (url, init) => {
			const s = String(url);
			const match = /^\/api\/plugins\/([^/]+)\/documents\/(markdown|pdf-info|pdf-page)$/.exec(s);
			assert.ok(match, `Unexpected URL: ${s}`);
			const id = decodeURIComponent(match[1]!);
			const route = match[2] === "markdown" ? markdownRoute : match[2] === "pdf-info" ? pdfInfoRoute : pdfPageRoute;
			const response = await route.POST(new Request(`${origin}${s}`, init), { params: Promise.resolve({ id }) });
			statuses.push(response.status);
			return response;
		},
		importModule: async () => ({ activate(context) { contexts.set(context.manifest.id, context); } }),
		pathname: () => "/",
		navigate() {},
	});
	t.after(async () => {
		await manager.dispose();
		await host.dispose();
		fs.rmSync(root, { recursive: true, force: true });
	});
	manager.reconcile(host.list());
	await tick();
	assert.equal(contexts.size, 2);
	return { host, manager, contexts, statuses, transport, pdfInfoRoute, pdfPageRoute };
}

describe("host PDF rasterization plugin API", () => {
	it("inspects and renders a real multi-page PDF end-to-end (File and Blob, scale variants)", async t => {
		const f = await integrationFixture(t);
		const ctx = f.contexts.get("pdf-one")!;
		const pdfBytes = tinyPdf([
			{ runs: [{ text: "Page One Diagram", x: 72, y: 700 }], rects: [{ x: 50, y: 500, width: 200, height: 100, rgb: [0.1, 0.4, 0.8] }] },
			{ runs: [{ text: "Page Two Formula", x: 72, y: 700 }], rects: [{ x: 80, y: 400, width: 150, height: 80, rgb: [0.8, 0.2, 0.2] }] },
		]);

		const info = await ctx.documents.pdfInfo(new File([pdfBytes], "slides.pdf", { type: "application/pdf" }));
		assert.equal(info.pageCount, 2);
		assert.equal(info.maxRenderPixels, MAX_PDF_CANVAS_PIXELS);
		assert.equal(info.maxBytes, MAX_DOCUMENT_FILE_BYTES);

		// Also accepts a plain Blob
		const infoBlob = await ctx.documents.pdfInfo(new Blob([pdfBytes], { type: "application/pdf" }));
		assert.equal(infoBlob.pageCount, 2);

		const small = await ctx.documents.renderPdfPage(new Blob([pdfBytes], { type: "application/pdf" }), { page: 1, scale: 0.5 });
		assert.equal(small.page, 1);
		assert.equal(small.pageCount, 2);
		assert.equal(small.mimeType, "image/png");
		assert.ok(small.width > 0 && small.height > 0);
		const smallPng = Buffer.from(small.dataBase64, "base64");
		assert.ok(smallPng.subarray(0, 8).equals(PNG_MAGIC), "rendered output must be a valid PNG");
		assert.equal(smallPng.readUInt32BE(16), small.width);
		assert.equal(smallPng.readUInt32BE(20), small.height);

		const large = await ctx.documents.renderPdfPage(new File([pdfBytes], "slides.pdf", { type: "application/pdf" }), { page: 2, scale: 2.0 });
		assert.equal(large.page, 2);
		assert.equal(large.pageCount, 2);
		assert.ok(large.width > small.width * 2, "2.0x scale should produce larger canvas than 0.5x");
		assert.ok(large.height > small.height * 2);
		assert.deepEqual(f.statuses, [200, 200, 200, 200]);
	});

	it("renders scanned CCITT PDF fixture via WASM decoders without blank output", async t => {
		const f = await integrationFixture(t);
		const ctx = f.contexts.get("pdf-one")!;
		const scannedBytes = fs.readFileSync(SCANNED_CCITT_FIXTURE);
		const file = new File([scannedBytes], "scanned-ccitt.pdf", { type: "application/pdf" });

		const info = await ctx.documents.pdfInfo(file);
		assert.equal(info.pageCount, 1);

		const rendered = await ctx.documents.renderPdfPage(file, { page: 1, scale: 1 });
		assert.equal(rendered.page, 1);
		assert.equal(rendered.pageCount, 1);
		assert.equal(rendered.mimeType, "image/png");
		assert.equal(rendered.width, 64);
		assert.equal(rendered.height, 64);

		const png = Buffer.from(rendered.dataBase64, "base64");
		assert.ok(png.subarray(0, 8).equals(PNG_MAGIC), "rendered output must be a valid PNG");
		assert.ok(redAt(png, 32, 32) < 20, "scanned CCITT black square must be decoded, not blank");
		assert.ok(redAt(png, 2, 2) > 240, "page margin must remain white");
	});

	it("rejects non-PDF, corrupt PDF, out-of-range page, bad scale, and oversized uploads", async t => {
		const f = await integrationFixture(t);
		const ctx = f.contexts.get("pdf-one")!;
		const pdfBytes = tinyPdf([{ runs: [{ text: "Single", x: 72, y: 700 }] }]);

		await assert.rejects(ctx.documents.pdfInfo(new File(["plain text"], "a.pdf", { type: "application/pdf" })), /PDF/);
		await assert.rejects(ctx.documents.pdfInfo(new File(["%PDF-1.4\ncorrupt"], "bad.pdf", { type: "application/pdf" })), /Could not open/);
		await assert.rejects(ctx.documents.pdfInfo(new File([pdfBytes], "bad.png", { type: "image/png" })), /PDF/);

		// Out-of-range page on server
		await assert.rejects(ctx.documents.renderPdfPage(new File([pdfBytes], "one.pdf"), { page: 2 }), /out of range/i);
		// Invalid client params caught before upload
		await assert.rejects(ctx.documents.renderPdfPage(new File([pdfBytes], "one.pdf"), { page: 0 }), /page/i);
		await assert.rejects(ctx.documents.renderPdfPage(new File([pdfBytes], "one.pdf"), { page: 1, scale: 4.0 }), /scale/i);
		await assert.rejects(ctx.documents.renderPdfPage(new File([pdfBytes], "one.pdf"), { page: 1, scale: 0.1 }), /scale/i);
		// Non-Blob rejected
		await assert.rejects(ctx.documents.pdfInfo("/tmp/x.pdf" as unknown as File), /File|Blob/);

		// Server-side validation directly (bypassing client checks)
		const badScaleForm = new FormData();
		badScaleForm.append("file", new File([pdfBytes], "one.pdf", { type: "application/pdf" }));
		badScaleForm.append("page", "1");
		badScaleForm.append("scale", "9.9");
		const badScaleRes = await f.pdfPageRoute.POST(
			new Request(`${origin}/api/plugins/pdf-one/documents/pdf-page`, { method: "POST", body: badScaleForm }),
			{ params: Promise.resolve({ id: "pdf-one" }) },
		);
		assert.equal(badScaleRes.status, 400);

		const overForm = new FormData();
		overForm.append("file", new File([new Uint8Array(MAX_DOCUMENT_FILE_BYTES + 1)], "huge.pdf", { type: "application/pdf" }));
		const overRes = await f.pdfInfoRoute.POST(
			new Request(`${origin}/api/plugins/pdf-one/documents/pdf-info`, { method: "POST", body: overForm }),
			{ params: Promise.resolve({ id: "pdf-one" }) },
		);
		assert.equal(overRes.status, 413);
	});

	it("shares the 1-slot concurrency gate across endpoints, releases slot on pre-open abort, and blocks disabled plugins", async t => {
		const entered = deferred<void>();
		const gate = deferred<void>();
		let destroyCalls = 0;
		const f = await integrationFixture(t, {
			openPdf: async (_bytes, signal) => {
				entered.resolve();
				await gate.promise;
				signal?.throwIfAborted();
				return {
					doc: {
						numPages: 1,
						getMetadata: async () => ({ info: { Title: "Test Deck" } }),
						getPage: async () => ({ cleanup() {} }),
					} as never,
					task: {
						destroy: async () => { destroyCalls++; },
					},
				};
			},
		});
		const one = f.contexts.get("pdf-one")!;
		const two = f.contexts.get("pdf-two")!;
		const pdfBytes = tinyPdf([{ runs: [{ text: "Busy", x: 72, y: 700 }] }]);

		const abort = new AbortController();
		const inflight = one.documents.pdfInfo(new File([pdfBytes], "a.pdf"), { signal: abort.signal });
		const aborted = assert.rejects(inflight, { name: "AbortError" });
		await entered.promise;

		// Second plugin gets 409 busy while slot is held
		await assert.rejects(two.documents.pdfInfo(new File([pdfBytes], "b.pdf")), /busy/i);
		await assert.rejects(two.documents.toMarkdown(new File(["hello"], "b.txt")), /busy/i);

		abort.abort();
		gate.resolve();
		await aborted;
		assert.equal(destroyCalls, 0, "openPdf threw before returning handle; slot must still be freed");

		// Next call succeeds cleanly and destroys its loading task
		const ok = await two.documents.pdfInfo(new File([pdfBytes], "b.pdf"));
		assert.equal(ok.pageCount, 1);
		assert.equal(ok.title, "Test Deck");
		assert.equal(destroyCalls, 1, "loadingTask.destroy() must be called in finally");

		// Disabled plugin rejected with 409
		await f.host.setEnabled("pdf-two", false);
		const form = new FormData();
		form.append("file", new File([pdfBytes], "b.pdf", { type: "application/pdf" }));
		const disabledRes = await f.pdfInfoRoute.POST(
			new Request(`${origin}/api/plugins/pdf-two/documents/pdf-info`, { method: "POST", body: form }),
			{ params: Promise.resolve({ id: "pdf-two" }) },
		);
		assert.equal(disabledRes.status, 409);
	});

	it("destroys loadingTask, runs page.cleanup(), and frees the slot on post-open abort", async t => {
		const metaEntered = deferred<void>();
		const metaGate = deferred<void>();
		const renderEntered = deferred<void>();
		const renderGate = deferred<void>();
		let blockMetadata = true;
		let blockRender = true;
		let destroyCalls = 0;
		let cleanupCalls = 0;

		const f = await integrationFixture(t, {
			openPdf: async () => ({
				doc: {
					numPages: 1,
					getMetadata: async () => {
						if (blockMetadata) {
							blockMetadata = false;
							metaEntered.resolve();
							await metaGate.promise;
						}
						return { info: { Title: "Post-Open Deck" } };
					},
					getPage: async () => ({
						cleanup() { cleanupCalls++; },
					}),
				} as never,
				task: {
					destroy: async () => { destroyCalls++; },
				},
			}),
			renderPage: async (_page, _opts, signal) => {
				if (blockRender) {
					blockRender = false;
					renderEntered.resolve();
					await renderGate.promise;
					signal?.throwIfAborted();
				}
				return ONE_BY_ONE_PNG;
			},
		});
		const one = f.contexts.get("pdf-one")!;
		const two = f.contexts.get("pdf-two")!;
		const pdfBytes = tinyPdf([{ runs: [{ text: "Abort", x: 72, y: 700 }] }]);

		// 1. Post-open abort while pdfInfo is awaiting doc.getMetadata()
		const metaAbort = new AbortController();
		const metaInflight = one.documents.pdfInfo(new File([pdfBytes], "meta.pdf"), { signal: metaAbort.signal });
		const metaRejected = assert.rejects(metaInflight, { name: "AbortError" });
		await metaEntered.promise;

		await assert.rejects(two.documents.pdfInfo(new File([pdfBytes], "busy.pdf")), /busy/i);
		metaAbort.abort();
		metaGate.resolve();
		await metaRejected;
		assert.equal(destroyCalls, 1, "withOpenPdf must destroy loadingTask on post-open pdfInfo abort");

		// Slot is cleanly released after post-open pdfInfo abort
		const afterMeta = await two.documents.pdfInfo(new File([pdfBytes], "ok.pdf"));
		assert.equal(afterMeta.title, "Post-Open Deck");
		assert.equal(destroyCalls, 2);

		// 2. Post-open abort while renderPdfPage is awaiting renderPage()
		const renderAbort = new AbortController();
		const renderInflight = one.documents.renderPdfPage(new File([pdfBytes], "render.pdf"), { page: 1, signal: renderAbort.signal });
		const renderRejected = assert.rejects(renderInflight, { name: "AbortError" });
		await renderEntered.promise;

		await assert.rejects(two.documents.renderPdfPage(new File([pdfBytes], "busy.pdf"), { page: 1 }), /busy/i);
		renderAbort.abort();
		renderGate.resolve();
		await renderRejected;
		assert.equal(cleanupCalls, 1, "renderPdfPage must call page.cleanup() on abort");
		assert.equal(destroyCalls, 3, "withOpenPdf must destroy loadingTask on post-open render abort");

		// Slot is cleanly released after post-open render abort
		const afterRender = await two.documents.renderPdfPage(new File([pdfBytes], "ok.pdf"), { page: 1 });
		assert.equal(afterRender.width, 1);
		assert.equal(afterRender.height, 1);
		assert.equal(cleanupCalls, 2);
		assert.equal(destroyCalls, 4);
	});

	it("strips control characters from PDF Title metadata and omits control-only titles", async t => {
		const titles = ["  Lecture\x00 1\x1b[31m\x7f  ", "\x00\x07\x1f   "];
		let idx = 0;
		const f = await integrationFixture(t, {
			openPdf: async () => ({
				doc: {
					numPages: 1,
					getMetadata: async () => ({ info: { Title: titles[idx++] } }),
					getPage: async () => ({ cleanup() {} }),
				} as never,
				task: { destroy: async () => {} },
			}),
		});
		const ctx = f.contexts.get("pdf-one")!;
		const pdfBytes = tinyPdf([{ runs: [{ text: "Title test", x: 72, y: 700 }] }]);

		const sanitized = await ctx.documents.pdfInfo(new File([pdfBytes], "deck.pdf", { type: "application/pdf" }));
		assert.equal(sanitized.title, "Lecture 1[31m");

		const emptyAfterStrip = await ctx.documents.pdfInfo(new File([pdfBytes], "blank-title.pdf", { type: "application/pdf" }));
		assert.equal(emptyAfterStrip.title, undefined);
		assert.equal("title" in emptyAfterStrip, false);
	});

	it("Proxy matcher exempts exact pdf-info/pdf-page routes and routes enforce all-method desktop-access policy", async t => {
		for (const p of [
			"/api/plugins/io/documents/pdf-info",
			"/api/plugins/io/documents/pdf-info/",
			"/api/plugins/io/documents/pdf-info?x=1",
			"/api/plugins/io/documents/pdf-page",
			"/api/plugins/io/documents/pdf-page/",
			"/api/plugins/io/documents/pdf-page?x=1",
		]) {
			assert.equal(proxyMatches(p), false, `Expected proxy exempt: ${p}`);
		}
		for (const p of [
			"/api/plugins/io/documents/pdf-info/extra",
			"/api/plugins/io/documents/pdf-page/extra",
			"/api/plugins/io/documents/pdf-info.json",
			"/api/plugins/io/documents/pdf-pageish",
			"/api/plugins/io/documents/other",
			"/api/plugins/io/documents",
		]) {
			assert.equal(proxyMatches(p), true, `Expected proxy covered: ${p}`);
		}

		const prevMarker = process.env.LH_DESKTOP_SERVER;
		const prevSecret = process.env.LH_DESKTOP_API_SECRET;
		process.env.LH_DESKTOP_SERVER = "1";
		process.env.LH_DESKTOP_API_SECRET = "b".repeat(64);
		try {
			const getHost = t.mock.fn(async () => { throw new Error("must not compose host before auth"); });
			const transport = createPluginTransport({ getHost, directory: "/unused" });
			const routes = [createPluginPdfInfoRoute(transport), createPluginPdfPageRoute(transport)];
			const methods = ["POST", "GET", "HEAD", "OPTIONS", "PUT", "PATCH", "DELETE"] as const;
			for (const route of routes) {
				for (const method of methods) {
					const req = new Request(`${origin}/api/plugins/io/documents/pdf-info`, { method });
					let paramsTouched = false;
					const ctx = { get params(): Promise<{ id: string }> { paramsTouched = true; throw new Error("params before auth"); } };
					const res = method === "POST" ? await route.POST(req, ctx) : await route[method](req);
					const proxyRes = proxy(new NextRequest(`${origin}/api/settings`, { method }));
					assert.equal(res.status, 403);
					assert.equal(res.status, proxyRes.status);
					assert.equal(paramsTouched, false);
				}
			}
			assert.equal(getHost.mock.callCount(), 0);

			// Authorized non-POST methods return 405 / OPTIONS 204
			const authHeaders = { "x-learnharness-desktop": "b".repeat(64) };
			for (const route of routes) {
				const opt = await route.OPTIONS(new Request(`${origin}/api/plugins/io/documents/pdf-info`, { method: "OPTIONS", headers: authHeaders }));
				assert.equal(opt.status, 204);
				assert.equal(opt.headers.get("Allow"), "OPTIONS, POST");
				for (const method of ["GET", "HEAD", "PUT", "PATCH", "DELETE"] as const) {
					const res = await route[method](new Request(`${origin}/api/plugins/io/documents/pdf-info`, { method, headers: authHeaders }));
					assert.equal(res.status, 405);
				}
			}
		} finally {
			if (prevMarker === undefined) delete process.env.LH_DESKTOP_SERVER;
			else process.env.LH_DESKTOP_SERVER = prevMarker;
			if (prevSecret === undefined) delete process.env.LH_DESKTOP_API_SECRET;
			else process.env.LH_DESKTOP_API_SECRET = prevSecret;
		}
	});
});
