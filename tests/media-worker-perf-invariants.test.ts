/**
 * Permanent Stage 5 media/worker/build performance & correctness invariants.
 * 100% synthetic offline fixtures; zero private user data.
 */
import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { performance } from "node:perf_hooks";
import { after, describe, it } from "node:test";
import * as zlib from "node:zlib";
import { createCanvas } from "@napi-rs/canvas";
import * as photon from "@silvia-odwyer/photon-node";
import resvg from "@resvg/resvg-js";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { HeadlessApi } from "../src/agent/subagents/headless.ts";
import { buildCorePlugins } from "../scripts/build-core-plugins.mjs";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-stage5-invariants-"));
const dataDir = path.join(scratch, "data");
const chatsDir = path.join(dataDir, "chats");
fs.mkdirSync(chatsDir, { recursive: true });
process.env.LH_DATA_DIR = dataDir;

// Dynamically import app modules after setting LH_DATA_DIR so config.ts binds PATHS.chats to scratch.
const {
	convertPdf,
	expireIdlePdfWorkerForTest,
	getPdfWorkerOpenCount,
	openPdfBytes,
	pdfExtract,
	pdfInfo,
	pdfSearch,
} = await import("../src/agent/subagents/pdf-ops.ts");
const { runPdfReaderAgent } = await import("../src/agent/subagents/pdf-reader.ts");
const { checkPdfPage } = await import("../src/agent/tools/pdf-figure.ts");
const {
	headlessOverride,
	providerSafePng,
	realHeadless,
	runDemoOnPage,
} = await import("../src/agent/subagents/headless.ts");
const { resizeImageInProcess } = await import("../src/agent/image-processing/resize-core.mjs");
const { getWarmPhotonWorkerSpawnCount, resizeImage } = await import("../src/agent/image-processing/resize.ts");
const { learnerImageFromBytes, loadLearnerImage } = await import("../src/agent/tools/learner-image.ts");
const { runVisualMaker } = await import("../src/agent/subagents/visual-maker.ts");
const { getSessionQueryWorkerSpawnCount, runSessionGrep, runSessionSql } = await import("../src/server/session-query/runtime.ts");
const { querySavedSessions, grepSavedSessions } = await import("../src/server/session-query/evidence.ts");

after(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

// ─── Synthetic fixture builders ──────────────────────────────────────────────

function buildSyntheticPdf(pageCount: number, padBytes = 0): Uint8Array {
	const objects: string[] = [];
	const pageIds = Array.from({ length: pageCount }, (_, i) => 3 + i * 2);
	const fontId = 3 + pageCount * 2;
	objects[1] = "<</Type/Catalog/Pages 2 0 R>>";
	objects[2] = `<</Type/Pages/Kids[${pageIds.map((id) => `${id} 0 R`).join(" ")}]/Count ${pageCount}>>`;
	for (let i = 0; i < pageCount; i++) {
		const pageId = pageIds[i]!;
		const contentId = pageId + 1;
		const lines = [
			`Synthetic Chapter ${i + 1}: Wave Mechanics`,
			`Page ${i + 1} sentinel: eigenvalue lambda_${i + 1}`,
			i === 1 ? "Special target phrase: resonant frequency omega" : `Body text on page ${i + 1}.`,
		];
		const textOps = lines
			.map((line, ln) => `BT /F1 ${ln === 0 ? 18 : 11} Tf 54 ${740 - ln * 24} Td (${line.replace(/([()\\])/g, "\\$1")}) Tj ET`)
			.join("\n");
		const pad = i === 0 && padBytes > 0 ? `\n%${"x".repeat(padBytes)}` : "";
		const stream = `${textOps}${pad}`;
		objects[pageId] =
			`<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${contentId} 0 R` +
			`/Resources<</Font<</F1 ${fontId} 0 R>>>>>>`;
		objects[contentId] = `<</Length ${Buffer.byteLength(stream)}>>\nstream\n${stream}\nendstream`;
	}
	objects[fontId] = "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>";
	let pdf = "%PDF-1.4\n";
	const offsets: number[] = [];
	for (let id = 1; id < objects.length; id++) {
		offsets[id] = Buffer.byteLength(pdf);
		pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
	}
	const xrefStart = Buffer.byteLength(pdf);
	pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
	for (let id = 1; id < objects.length; id++) {
		pdf += `${String(offsets[id]!).padStart(10, "0")} 00000 n \n`;
	}
	pdf += `trailer\n<</Size ${objects.length}/Root 1 0 R>>\nstartxref\n${xrefStart}\n%%EOF\n`;
	return new TextEncoder().encode(pdf);
}

function makeNoisyPng(width: number, height: number): Buffer {
	const canvas = createCanvas(width, height);
	const ctx = canvas.getContext("2d");
	const img = ctx.createImageData(width, height);
	let s = 0x13579bdf;
	for (let i = 0; i < img.data.length; i += 4) {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		const v = s >>> 24;
		img.data[i] = v;
		img.data[i + 1] = (v ^ 0x3c) & 0xff;
		img.data[i + 2] = (v + (i >> 6)) & 0xff;
		img.data[i + 3] = 255;
	}
	ctx.putImageData(img, 0, 0);
	return canvas.toBuffer("image/png");
}

function makeExifJpegWithGps(width: number, height: number, orientation: number): { bytes: Buffer; marker: Buffer } {
	const base = makeNoisyPng(width, height);
	const img = photon.PhotonImage.new_from_byteslice(base);
	let jpeg: Buffer;
	try {
		jpeg = Buffer.from(img.get_bytes_jpeg(88));
	} finally {
		img.free();
	}
	const marker = Buffer.from("synthetic-gps-secret-marker-42", "binary");
	const tiff = Buffer.alloc(26 + marker.length);
	tiff.write("Exif\0\0", 0, "binary");
	tiff.write("II", 6);
	tiff.writeUInt16LE(42, 8);
	tiff.writeUInt32LE(8, 10);
	tiff.writeUInt16LE(1, 14);
	tiff.writeUInt16LE(0x0112, 16);
	tiff.writeUInt16LE(3, 18);
	tiff.writeUInt32LE(1, 20);
	tiff.writeUInt16LE(orientation, 24);
	marker.copy(tiff, 26);
	const seg = Buffer.alloc(4 + tiff.length);
	seg.set([0xff, 0xe1]);
	seg.writeUInt16BE(2 + tiff.length, 2);
	tiff.copy(seg, 4);
	return { bytes: Buffer.concat([jpeg.subarray(0, 2), seg, jpeg.subarray(2)]), marker };
}

function makePngChunk(type: string, data: Buffer): Buffer {
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0);
	out.write(type, 4, "ascii");
	data.copy(out, 8);
	out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
	return out;
}

function makeSplitIdatPng(width = 64, height = 64): Buffer {
	const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
	const stride = 1 + width * 3;
	const raw = Buffer.alloc(stride * height);
	for (let y = 0; y < height; y++) {
		raw[y * stride] = 0;
		for (let x = 1; x < stride; x++) raw[y * stride + x] = (x + y) & 0xff;
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	const deflated = zlib.deflateSync(raw);
	const mid = Math.floor(deflated.length / 2);
	return Buffer.concat([
		sig,
		makePngChunk("IHDR", ihdr),
		makePngChunk("IDAT", deflated.subarray(0, mid)),
		makePngChunk("IDAT", deflated.subarray(mid)),
		makePngChunk("IEND", Buffer.alloc(0)),
	]);
}

function writeChatJson(id: string, title: string, text: string): string {
	const now = new Date().toISOString();
	const record = {
		id,
		title,
		version: 2,
		createdAt: now,
		updatedAt: now,
		messages: [{ id: `${id}_m0`, role: "user", timestamp: Date.now(), content: text }],
	};
	const filePath = path.join(chatsDir, `${id}.json`);
	fs.writeFileSync(filePath, JSON.stringify(record));
	return filePath;
}

// ─── 5.1 PDF invariants ──────────────────────────────────────────────────────

describe("Task 5.1 — PDF worker offload, job session reuse, and 1 MiB chunk reads", () => {
	it("offloads PDF conversion to the worker thread without stalling the event loop", async () => {
		const bytes = buildSyntheticPdf(16);
		let ticks = 0;
		const timer = setInterval(() => { ticks++; }, 2);
		try {
			const res = await convertPdf(bytes.slice(), 1000);
			assert.equal(res.kind, "converted");
			assert.equal(res.pages.length, 16);
			assert.ok(ticks > 0, "main-thread interval must tick during off-thread PDF conversion");
		} finally {
			clearInterval(timer);
		}
	});

	it("pre-aborted openPdfBytes / convertPdf does not transfer caller bytes or open the worker", async () => {
		const bytes = buildSyntheticPdf(2);
		const origLen = bytes.byteLength;
		const beforeOpens = getPdfWorkerOpenCount();
		const controller = new AbortController();
		const reason = new Error("pre-aborted");
		controller.abort(reason);
		await assert.rejects(openPdfBytes(bytes, controller.signal), (err) => err === reason);
		await assert.rejects(convertPdf(bytes, 100, { signal: controller.signal }), (err) => err === reason);
		assert.equal(bytes.byteLength, origLen, "caller buffer must not be detached on pre-abort");
		assert.equal(getPdfWorkerOpenCount(), beforeOpens, "pre-aborted call must not open a PDF");
		assert.equal(getEventListeners(controller.signal, "abort").length, 0);
	});

	it("cooperative abort during worker open tears down and cleans up listeners", async () => {
		const bytes = buildSyntheticPdf(6);
		const controller = new AbortController();
		const reason = new Error("mid-open abort");
		const opening = openPdfBytes(bytes, controller.signal);
		controller.abort(reason);
		await assert.rejects(opening, (err) => err === reason);
		assert.equal(getEventListeners(controller.signal, "abort").length, 0);
		// Worker remains healthy for subsequent calls.
		const next = await openPdfBytes(buildSyntheticPdf(1));
		try {
			assert.equal(next.doc.numPages, 1);
		} finally {
			await next.task.destroy();
		}
	});

	it("pdfInfo, pdfExtract, and pdfSearch clean up worker documents and reuse a single open in runPdfReaderAgent", async () => {
		const pdfPath = path.join(scratch, "reader-session.pdf");
		fs.writeFileSync(pdfPath, buildSyntheticPdf(4));
		assert.equal((await pdfInfo(pdfPath)).page_count, 4);
		assert.match(await pdfExtract(pdfPath, "2"), /resonant frequency omega/);
		assert.equal((await pdfSearch(pdfPath, "omega", { literal: true })).hits.length, 1);

		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("pdf_info", {}, { id: "i1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("pdf_search", { query: "omega", literal: true }, { id: "s1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "2-3" }, { id: "e1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("pdf_render", { pages: "2", dpi: 100 }, { id: "r1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Resonant frequency omega is on page 2 (p. 2).")]),
		]);
		const engine: PiEngine = { model: { ...faux.getModel(), input: ["text", "image"] }, streamFn: faux.streamSimple };
		const opensBefore = getPdfWorkerOpenCount();
		const res = await runPdfReaderAgent({ path: pdfPath, question: "Find omega" }, { engine });
		const opensAfter = getPdfWorkerOpenCount();
		assert.match(res.brief, /p\. 2/);
		assert.deepEqual(res.pagesRead, [2, 3]);
		assert.equal(opensAfter - opensBefore, 1, "runPdfReaderAgent must open the PDF exactly once across info/search/extract/render");
	});

	it("runPdfReaderAgent still dispatches pdf_render to injected headlessOverride", async () => {
		const pdfPath = path.join(scratch, "override-test.pdf");
		fs.writeFileSync(pdfPath, buildSyntheticPdf(2));
		const rendered: number[] = [];
		const png1px = makeNoisyPng(4, 4);
		const stub: HeadlessApi = {
			available: () => true,
			unavailableReason: () => null,
			runDemo: async () => { throw new Error("unused"); },
			renderSvg: async () => { throw new Error("unused"); },
			renderPdfPages: async (_p, pages) => {
				rendered.push(...pages);
				return pages.map((page) => ({ page, png: png1px }));
			},
		};
		headlessOverride.current = stub;
		try {
			const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
			faux.setResponses([
				fauxAssistantMessage([fauxToolCall("pdf_render", { pages: "1", dpi: 100 }, { id: "r1" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("Looked at page 1 (p. 1).")]),
			]);
			const engine: PiEngine = { model: { ...faux.getModel(), input: ["text", "image"] }, streamFn: faux.streamSimple };
			await runPdfReaderAgent({ path: pdfPath, question: "Read page 1" }, { engine });
			assert.deepEqual(rendered, [1]);
		} finally {
			headlessOverride.current = undefined;
		}
	});

	it("pdf-figure reads >64 KiB PDFs using 1 MiB chunks and closes handles on mid-read growth", async (t) => {
		const bigPath = path.join(scratch, "chunk-200k.pdf");
		fs.writeFileSync(bigPath, buildSyntheticPdf(1, 200 * 1024));
		const probe = await fs.promises.open(bigPath, "r");
		const proto = Object.getPrototypeOf(probe) as typeof probe;
		await probe.close();

		const origRead = proto.read;
		const requestedSizes: number[] = [];
		t.mock.method(proto, "read", function (this: typeof probe, ...args: Parameters<typeof origRead>) {
			const lenArg = (args as unknown[])[2];
			if (typeof lenArg === "number") requestedSizes.push(lenArg);
			return Reflect.apply(origRead, this, args);
		});
		await checkPdfPage(bigPath, 1);
		// First read requests full ~200 KiB (< 1 MiB) in one chunk; second read is the 1-byte growth probe.
		assert.ok(requestedSizes[0]! > 150 * 1024, `expected >150 KiB single chunk read, got ${requestedSizes[0]}`);
		assert.equal(requestedSizes.length, 2, "expected 1 bulk read + 1 growth-check byte");
		t.mock.restoreAll();

		// Growth refusal + deterministic close.
		const growPath = path.join(scratch, "grow-cap.pdf");
		fs.writeFileSync(growPath, buildSyntheticPdf(1));
		let captured: typeof probe | undefined;
		t.mock.method(proto, "read", function (this: typeof probe, ...args: Parameters<typeof origRead>) {
			if (!captured) {
				captured = this;
				fs.truncateSync(growPath, 64 * 1024 * 1024 + 1);
			}
			return Reflect.apply(origRead, this, args);
		});
		await assert.rejects(checkPdfPage(growPath, 1), /64 MiB/);
		assert.equal(captured?.fd, -1, "file handle must be closed on growth refusal");
	});

	it("regression: idle PDF worker termination race never fails requests on replacement worker", async () => {
		const bytes = buildSyntheticPdf(3);
		// Prime warm PDF worker so it becomes idle after conversion finishes.
		const primed = await convertPdf(bytes.slice(), 100);
		assert.equal(primed.kind, "converted");

		// Trigger async idle termination and immediately dispatch concurrent calls
		// on the replacement worker before the retiring worker emits 'exit'.
		for (let round = 0; round < 2; round++) {
			assert.equal(expireIdlePdfWorkerForTest(), true, "expected an active idle PDF worker to expire");
			const results = await Promise.all([
				convertPdf(bytes.slice(), 100),
				convertPdf(bytes.slice(), 100),
				convertPdf(bytes.slice(), 100),
			]);
			for (const res of results) {
				assert.equal(res.kind, "converted");
				assert.equal(res.pages.length, 3);
			}
		}

		// Pre-aborted runPdfReaderAgent must not open a worker document.
		const pdfPath = path.join(scratch, "pre-aborted-reader.pdf");
		fs.writeFileSync(pdfPath, bytes);
		const opensBefore = getPdfWorkerOpenCount();
		const controller = new AbortController();
		controller.abort(new Error("aborted before reader start"));
		const faux = createFauxCore({});
		const res = await runPdfReaderAgent(
			{ path: pdfPath, question: "anything" },
			{ engine: { model: faux.getModel(), streamFn: faux.streamSimple }, abortSignal: controller.signal },
		);
		assert.match(res.brief, /crashed — aborted/);
		assert.equal(getPdfWorkerOpenCount(), opensBefore, "pre-aborted runPdfReaderAgent must not open a PDF");
	});
});

// ─── 5.2 Image invariants ────────────────────────────────────────────────────

describe("Task 5.2 — Lazy first-fit encoding, single-decode EXIF, warm worker & visual-maker fast path", () => {
	it("lazy first-fit encoding matches exact [PNG, opts.jpegQuality, 85, 70, 55, 40] oracle and skips same-size resize", async () => {
		const bytes = makeNoisyPng(96, 96);
		const img = photon.PhotonImage.new_from_byteslice(bytes);
		const resized = photon.resize(img, 96, 96, photon.SamplingFilter.Lanczos3);
		let oracle: Array<{ mimeType: string; data: string }>;
		try {
			oracle = [
				{ mimeType: "image/png", data: Buffer.from(resized.get_bytes()).toString("base64") },
				...[80, 85, 70, 55, 40].map((q) => ({
					mimeType: "image/jpeg",
					data: Buffer.from(resized.get_bytes_jpeg(q)).toString("base64"),
				})),
			];
		} finally {
			resized.free();
			img.free();
		}
		// Exact parity when JPEG 80 wins (skipping 85, 70, 55, 40).
		const res80 = await resizeImageInProcess(bytes, "image/png", { maxBytes: oracle[1]!.data.length + 1 });
		assert.ok(res80);
		assert.equal(res80.mimeType, "image/jpeg");
		assert.equal(res80.data, oracle[1]!.data);
		// Exact parity when JPEG 70 wins (strictly below 80 and 85).
		const res70 = await resizeImageInProcess(bytes, "image/png", { maxBytes: oracle[1]!.data.length });
		assert.ok(res70);
		assert.equal(res70.mimeType, "image/jpeg");
		assert.equal(res70.data, oracle[3]!.data);
	});

	it("forceReencode bakes EXIF orientation and strips GPS metadata in a single decode", async () => {
		const { bytes, marker } = makeExifJpegWithGps(120, 80, 6);
		// PNG fits under cap -> wasResized: false, orientation 6 rotated (80x120), GPS stripped.
		const pngRes = await resizeImageInProcess(bytes, "image/jpeg", {
			maxWidth: 1600,
			maxHeight: 1600,
			maxBytes: 1024 * 1024,
			forceReencode: true,
		});
		assert.ok(pngRes);
		assert.equal(pngRes.mimeType, "image/png");
		assert.equal(pngRes.wasResized, false);
		assert.equal(pngRes.width, 80);
		assert.equal(pngRes.height, 120);
		assert.equal(Buffer.from(pngRes.data, "base64").includes(marker), false, "GPS must be stripped");

		// Tight cap forces fallback from PNG straight into JPEG on the same decoded image.
		const jpegRes = await resizeImageInProcess(bytes, "image/jpeg", {
			maxWidth: 1600,
			maxHeight: 1600,
			maxBytes: Math.floor(pngRes.data.length / 2),
			forceReencode: true,
		});
		assert.ok(jpegRes);
		assert.equal(jpegRes.mimeType, "image/jpeg");
		assert.equal(jpegRes.width, 80);
		assert.equal(jpegRes.height, 120);
		assert.equal(Buffer.from(jpegRes.data, "base64").includes(marker), false, "GPS must be stripped in JPEG path");
	});

	it("reuses one warm Photon worker across calls, kills on AbortSignal, and respawns cleanly", async () => {
		const p1 = path.join(scratch, "warm-1.png");
		const p2 = path.join(scratch, "warm-2.png");
		fs.writeFileSync(p1, makeNoisyPng(64, 64));
		fs.writeFileSync(p2, makeNoisyPng(80, 60));
		const bigBytes = makeNoisyPng(2400, 1800);

		// Prime worker.
		await resizeImage(makeNoisyPng(32, 32), "image/png", { maxWidth: 16, maxHeight: 16 });
		const spawnsWarm = getWarmPhotonWorkerSpawnCount();
		await resizeImage(makeNoisyPng(48, 48), "image/png", { maxWidth: 24, maxHeight: 24 });
		await loadLearnerImage(p1);
		await loadLearnerImage(p2);
		assert.equal(getWarmPhotonWorkerSpawnCount(), spawnsWarm, "subsequent image calls must reuse the single warm Photon worker");

		// Abort in flight inside the worker -> terminates worker -> next call respawns cleanly.
		const controller = new AbortController();
		const pending = learnerImageFromBytes(bigBytes, "warm-abort.png", controller.signal);
		const timer = setTimeout(() => controller.abort(), 15);
		try {
			await assert.rejects(pending, { name: "AbortError" });
		} finally {
			clearTimeout(timer);
		}
		const afterAbort = await loadLearnerImage(p1);
		assert.equal(afterAbort.width, 64);
		assert.equal(getWarmPhotonWorkerSpawnCount(), spawnsWarm + 1, "worker must respawn cleanly after abort termination");
	});

	it("regression: queued learner-image request aborts immediately without disturbing active or subsequent jobs", async () => {
		const smallBytes = makeNoisyPng(64, 48);
		const heavyBytes = makeNoisyPng(2400, 1800);
		// Prime warm worker so active job A enters Photon immediately.
		await learnerImageFromBytes(smallBytes, "prime.png");
		const spawnsBefore = getWarmPhotonWorkerSpawnCount();

		// Start heavy active job A, then queue B (to be aborted) and C behind A.
		const activeJob = learnerImageFromBytes(heavyBytes, "active-heavy.png");
		const controllerB = new AbortController();
		const queuedB = learnerImageFromBytes(smallBytes, "queued-b.png", controllerB.signal);
		const queuedC = learnerImageFromBytes(smallBytes, "queued-c.png");

		await new Promise((r) => setTimeout(r, 10));
		const abortStart = performance.now();
		controllerB.abort();
		await assert.rejects(queuedB, { name: "AbortError" });
		const abortElapsed = performance.now() - abortStart;
		assert.ok(abortElapsed < 100, `queued abort must reject immediately, not wait for active job (took ${abortElapsed.toFixed(1)}ms)`);
		assert.equal(getEventListeners(controllerB.signal, "abort").length, 0);

		// Active job A and queued job C must both finish cleanly on the same warm worker.
		const [resA, resC] = await Promise.all([activeJob, queuedC]);
		assert.ok(resA.width > 0 && resA.height > 0);
		assert.equal(resC.width, 64);
		assert.equal(resC.height, 48);
		assert.equal(getWarmPhotonWorkerSpawnCount(), spawnsBefore, "aborting a queued job must not kill the warm worker");
	});

	it("visual-maker fast-paths already-normalized LearnerImage without invoking Photon", async () => {
		const p = path.join(scratch, "maker-fast.png");
		fs.writeFileSync(p, makeNoisyPng(60, 40));
		const learnerImg = await loadLearnerImage(p);
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40" viewBox="0 0 60 40"><image href="learner-image" x="0" y="0" width="60" height="40"/><circle cx="10" cy="10" r="4" stroke="red" fill="none"/></svg>`;
		const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write_svg", { svg }, { id: "w1" }), fauxToolCall("render_svg", {}, { id: "r1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Done.")]),
		]);
		let firstUserImageData: string | undefined;
		const origStream = faux.streamSimple;
		const engine: PiEngine = {
			model: { ...faux.getModel(), input: ["text", "image"] },
			streamFn: (model, context, opts) => {
				if (!firstUserImageData) {
					for (const msg of context.messages) {
						if (msg.role === "user" && Array.isArray(msg.content)) {
							const imgPart = msg.content.find((c) => c.type === "image");
							if (imgPart && imgPart.type === "image") firstUserImageData = imgPart.data;
						}
					}
				}
				return origStream(model, context, opts);
			},
		};
		const stubHeadless: HeadlessApi = {
			available: () => true,
			unavailableReason: () => null,
			runDemo: async () => { throw new Error("unused"); },
			renderSvg: async () => makeNoisyPng(60, 40),
			renderPdfPages: async () => { throw new Error("unused"); },
		};
		const res = await runVisualMaker({ brief: "Mark corner", image: learnerImg }, { engine, headless: stubHeadless });
		assert.ok(res.svg.includes("learner-image"));
		assert.equal(firstUserImageData, learnerImg.data, "fast path must pass already-normalized base64 verbatim");
	});
});

// ─── 5.3 SVG / CRC32 / Demo fail-fast invariants ─────────────────────────────

describe("Task 5.3 — zlib.crc32 PNG merge, resvg.renderAsync, and runDemoOnPage fail-fast", () => {
	it("providerSafePng merges split IDAT chunks with exact zlib.crc32 checksums", () => {
		const split = makeSplitIdatPng(48, 32);
		const merged = providerSafePng(split);
		let off = 8;
		let idats = 0;
		while (off + 12 <= merged.length) {
			const len = merged.readUInt32BE(off);
			const type = merged.subarray(off + 4, off + 8).toString("ascii");
			const crc = merged.readUInt32BE(off + 8 + len);
			assert.equal(crc, zlib.crc32(merged.subarray(off + 4, off + 8 + len)), `valid CRC for ${type}`);
			if (type === "IDAT") idats++;
			off += 12 + len;
		}
		assert.equal(idats, 1);
	});

	it("renderSvg uses resvg.renderAsync and propagates native failures without browser fallback", async (t) => {
		let asyncCalls = 0;
		const orig = resvg.renderAsync;
		t.mock.method(resvg, "renderAsync", (...args: Parameters<typeof orig>) => {
			asyncCalls++;
			return orig(...args);
		});
		const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#2266aa"/></svg>';
		const png = await realHeadless.renderSvg(svg);
		assert.equal(asyncCalls, 1);
		assert.equal(png.readUInt32BE(16), 80);
		t.mock.restoreAll();

		const boom = new Error("native renderAsync error");
		t.mock.method(resvg, "renderAsync", async () => { throw boom; });
		await assert.rejects(realHeadless.renderSvg(svg), (err) => err === boom);
	});

	for (const kind of ["console", "pageerror", "requestfailed"] as const) {
		it(`runDemoOnPage fails fast on ${kind}, still runs probe, cleans up, and detaches listeners`, async () => {
			const emitter = new EventEmitter();
			let currentUrl = "about:blank";
			let retired = false;
			let probed = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const page = {
				url: () => currentUrl,
				goto: async (u: string) => {
					if (timer) { clearTimeout(timer); timer = undefined; }
					currentUrl = u;
					retired = true;
				},
				setRequestInterception: async () => {},
				setContent: async () => {
					retired = false;
					timer = setTimeout(() => {
						if (kind === "console") emitter.emit("console", { type: () => "error", text: () => "boom console" });
						else if (kind === "pageerror") emitter.emit("pageerror", new Error("boom page"));
						else emitter.emit("requestfailed", { url: () => "https://cdn.invalid/x.js", failure: () => ({ errorText: "ERR_FAILED" }) });
					}, 15);
				},
				evaluate: async () => { probed = true; return "probe-ran"; },
				on: (e: string, l: (...a: unknown[]) => void) => emitter.on(e, l),
				off: (e: string, l: (...a: unknown[]) => void) => emitter.off(e, l),
			};
			const t0 = performance.now();
			const res = await runDemoOnPage(page as never, "<script>bad()</script>", { settleMs: 4000, probe: "'ok'" });
			const elapsed = performance.now() - t0;
			assert.equal(res.ok, false);
			assert.equal(probed, true, "probe must still execute after fail-fast");
			assert.equal(res.probeResult, "probe-ran");
			assert.equal(retired, true, "cleanup must still retire page");
			assert.equal(emitter.listenerCount("console"), 0);
			assert.equal(emitter.listenerCount("pageerror"), 0);
			assert.equal(emitter.listenerCount("requestfailed"), 0);
			assert.ok(elapsed < 1000, `fail-fast on ${kind} should beat 4000ms settleMs (took ${elapsed.toFixed(1)}ms)`);
		});
	}

	it("runDemoOnPage honors settleMs for clean demos", async () => {
		const emitter = new EventEmitter();
		const page = {
			url: () => "about:blank",
			goto: async () => {},
			setRequestInterception: async () => {},
			setContent: async () => {},
			evaluate: async () => "clean-probe",
			on: (e: string, l: (...a: unknown[]) => void) => emitter.on(e, l),
			off: (e: string, l: (...a: unknown[]) => void) => emitter.off(e, l),
		};
		const t0 = performance.now();
		const res = await runDemoOnPage(page as never, "<p>clean</p>", { settleMs: 120, probe: "'ok'" });
		const elapsed = performance.now() - t0;
		assert.equal(res.ok, true);
		assert.equal(res.probeResult, "clean-probe");
		assert.ok(elapsed >= 100, `clean demo must honor settleMs=120 (took ${elapsed.toFixed(1)}ms)`);
	});
});

// ─── 5.4 Session-query invariants ────────────────────────────────────────────

describe("Task 5.4 — Warm standby session-query child, fresh-save guard, grep skipped & authorizer", () => {
	it("reuses the warm standby child across SQL, grep, and generic calls, and kills/respawns on timeout & abort", async () => {
		writeChatJson("chat_s1", "First Session", "conservation of energy");
		writeChatJson("chat_s2", "Second Session", "conservation of momentum");
		await querySavedSessions("SELECT count(*) FROM sessions");
		const spawnsWarm = getSessionQueryWorkerSpawnCount();

		const sqlRes = await querySavedSessions("SELECT count(*) FROM sessions");
		assert.deepEqual(sqlRes.rows, [[2]]);
		const grepRes = await grepSavedSessions({ pattern: "momentum", literal: true });
		assert.equal(grepRes.hits.length, 1);
		const generic = await runSessionSql(
			{ schema: "CREATE TABLE t (x INT)", inserts: { t: "INSERT INTO t VALUES (?)" } },
			async function* () { yield { t: [[99]] }; },
			"SELECT x FROM t",
		);
		assert.deepEqual(generic.rows, [[99]]);
		assert.equal(getSessionQueryWorkerSpawnCount(), spawnsWarm, "clean queries must reuse the single warm standby child");

		// Timeout kills + reaps + respawns.
		await assert.rejects(
			runSessionSql(
				{ schema: "CREATE TABLE t (x INT)", inserts: { t: "INSERT INTO t VALUES (?)" } },
				async function* () { yield { t: [[1]] }; },
				"WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<200000000) SELECT sum(i) FROM n",
				undefined,
				200,
			),
			/timed out/,
		);
		assert.deepEqual((await querySavedSessions("SELECT count(*) FROM sessions")).rows, [[2]]);
		assert.equal(getSessionQueryWorkerSpawnCount(), spawnsWarm + 1, "timeout must SIGKILL and respawn on next call");

		// Abort kills + reaps + respawns.
		const controller = new AbortController();
		const loaded = Promise.withResolvers<void>();
		const running = runSessionGrep(
			async function* () {
				loaded.resolve();
				yield {
					id: "c_re", title: "re", kind: "teach", createdAt: "", updatedAt: "",
					events: [{ messageId: "m0", messageIndex: 0, partIndex: 0, atMs: null, kind: "learner_text", text: "a".repeat(120) + "!" }],
					sideMessages: [],
				};
			},
			{ pattern: "^(a+)+b$" },
			controller.signal,
		);
		await loaded.promise;
		await new Promise((r) => setTimeout(r, 40));
		controller.abort();
		await assert.rejects(running, /cancelled/);
		assert.deepEqual((await querySavedSessions("SELECT count(*) FROM sessions")).rows, [[2]]);
		assert.equal(getSessionQueryWorkerSpawnCount(), spawnsWarm + 2, "abort must SIGKILL and respawn on next call");
	});

	it("sees immediate in-place overwrites within <15 ms (Windows NTFS coarse-tick guard) and re-arms SQLite authorizer", async () => {
		writeChatJson("chat_fresh", "Initial Title", "initial body");
		assert.deepEqual((await querySavedSessions("SELECT title FROM sessions WHERE session_id='chat_fresh'")).rows, [["Initial Title"]]);

		// Overwrite immediately (same NTFS 15 ms tick possible!) and re-query.
		writeChatJson("chat_fresh", "Updated Title", "updated body");
		assert.deepEqual((await querySavedSessions("SELECT title FROM sessions WHERE session_id='chat_fresh'")).rows, [["Updated Title"]]);

		// Authorizer must remain strictly armed after incremental upsert AND keep warm child alive on clean rejections.
		const spawnsBeforeRejects = getSessionQueryWorkerSpawnCount();
		for (const forbidden of [
			"UPDATE sessions SET title='hacked'",
			"DELETE FROM sessions",
			"PRAGMA query_only = OFF",
			"SELECT name FROM sqlite_schema",
		]) {
			await assert.rejects(querySavedSessions(forbidden), /read-only|not authorized|prohibited|SQL statement/);
		}
		assert.deepEqual((await querySavedSessions("SELECT title FROM sessions WHERE session_id='chat_fresh'")).rows, [["Updated Title"]]);
		assert.equal(getSessionQueryWorkerSpawnCount(), spawnsBeforeRejects, "expected SQL rejections must keep the warm standby child alive");
	});

	it("regression: unconfirmed recent-write cache entry is re-read past 50 ms even when mtime/size stamp is unchanged", async () => {
		const id = "chat_sandwich";
		const fixedTime = "2026-06-01T12:00:00.000Z";
		const makePayload = (title: string, content: string) => JSON.stringify({
			id,
			title,
			version: 2,
			createdAt: fixedTime,
			updatedAt: fixedTime,
			messages: [{ id: `${id}_m0`, role: "user", timestamp: 1700000000000, content }],
		});
		const filePath = path.join(chatsDir, `${id}.json`);
		const payloadA = makePayload("Title_AAA_111", "body alpha one");
		const payloadB = makePayload("Title_BBB_222", "body bravo two");
		assert.equal(Buffer.byteLength(payloadA), Buffer.byteLength(payloadB), "same-size payloads for same-tick stamp simulation");

		// Write A and query immediately while inside the <50 ms recent-write window (cached as unconfirmed).
		fs.writeFileSync(filePath, payloadA);
		const statA = fs.statSync(filePath);
		assert.deepEqual(
			(await querySavedSessions(`SELECT title FROM sessions WHERE session_id='${id}'`)).rows,
			[["Title_AAA_111"]],
		);

		// Overwrite in-place with same-size B and preserve mtime to simulate a write inside the same Windows coarse tick.
		const fd = fs.openSync(filePath, "r+");
		try {
			fs.writeSync(fd, Buffer.from(payloadB, "utf8"), 0, Buffer.byteLength(payloadB), 0);
		} finally {
			fs.closeSync(fd);
		}
		fs.utimesSync(filePath, statA.atime, statA.mtime);

		// Wait strictly past the 50 ms recent-write guard window, then query again: must re-read B, not serve stale A.
		await new Promise((r) => setTimeout(r, 70));
		assert.deepEqual(
			(await querySavedSessions(`SELECT title FROM sessions WHERE session_id='${id}'`)).rows,
			[["Title_BBB_222"]],
		);
	});

	it("preserves lexicographical early-stop skipped accuracy in grepSavedSessions", async () => {
		// Clean dir for deterministic lexicographical ordering.
		for (const f of fs.readdirSync(chatsDir)) fs.rmSync(path.join(chatsDir, f), { force: true });
		writeChatJson("aa_1", "First", "needle match");
		writeChatJson("aa_2", "Second", "needle match");
		writeChatJson("aa_3", "Third", "needle match");
		fs.writeFileSync(path.join(chatsDir, "zz_bad.json"), "{not json");

		// Hits limit=2 when encountering the 3rd match in aa_3, before reaching zz_bad.json.
		const stopped = await grepSavedSessions({ pattern: "needle match", literal: true, limit: 2 });
		assert.equal(stopped.hits.length, 2);
		assert.deepEqual(stopped.coverage, { sessions: 3, skipped: 0, complete: false, scanFinished: false });

		const full = await grepSavedSessions({ pattern: "needle match", literal: true, limit: 10 });
		assert.equal(full.hits.length, 3);
		assert.deepEqual(full.coverage, { sessions: 3, skipped: 1, complete: false, scanFinished: true });
	});
});

// ─── 5.5 Parallel Core Plugin Build invariants ───────────────────────────────

describe("Task 5.5 — Parallel core plugin build, direct script fast path, and atomic swap", () => {
	function makeBuildFixture(ids: string[]) {
		const root = fs.mkdtempSync(path.join(scratch, "core-build-"));
		fs.writeFileSync(path.join(root, "core-plugins.json"), JSON.stringify(ids));
		fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.9.3" }));
		for (const id of ids) {
			const project = path.join(root, "plugins", id);
			const code = path.join(project, "dist");
			fs.mkdirSync(code, { recursive: true });
			fs.writeFileSync(path.join(code, "manifest.json"), JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.9.0", main: "main.js" }));
			fs.writeFileSync(path.join(code, "main.js"), `export const id = "${id}";`);
		}
		return root;
	}

	it("runs independent plugin builds concurrently and waits for all to settle on failure without harming prior output", async () => {
		const root = makeBuildFixture(["alpha", "beta", "gamma"]);
		let inFlight = 0;
		let maxInFlight = 0;
		await buildCorePlugins(root, {
			run: async () => {
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				await new Promise((r) => setTimeout(r, 40));
				inFlight--;
			},
		});
		assert.ok(maxInFlight >= 2, `expected concurrent builds (maxInFlight=${maxInFlight})`);
		const out = path.join(root, "core-plugins");
		assert.deepEqual(fs.readdirSync(out).sort(), ["alpha", "beta", "gamma"]);

		// Failure while siblings are still running waits for siblings to settle and preserves prior core-plugins/.
		fs.writeFileSync(path.join(out, "sentinel.txt"), "keep-me");
		let settledCount = 0;
		await assert.rejects(
			() => buildCorePlugins(root, {
				run: async (_args: string[], cwd: string) => {
					const name = path.basename(cwd);
					await new Promise((r) => setTimeout(r, name === "alpha" ? 10 : 50));
					settledCount++;
					if (name === "alpha") throw new Error("alpha failed");
				},
			}),
			/alpha failed/,
		);
		assert.equal(settledCount, 3, "all spawned builds must settle before buildCorePlugins rejects");
		assert.equal(fs.readFileSync(path.join(out, "sentinel.txt"), "utf8"), "keep-me");
	});

	it("uses the direct node scripts/build.mjs fast path without requiring npm_execpath", async () => {
		const root = makeBuildFixture(["fast-a", "fast-b"]);
		for (const id of ["fast-a", "fast-b"]) {
			const project = path.join(root, "plugins", id);
			fs.mkdirSync(path.join(project, "scripts"), { recursive: true });
			fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: id, scripts: { build: "node scripts/build.mjs" } }));
			fs.writeFileSync(
				path.join(project, "scripts", "build.mjs"),
				`import fs from "node:fs"; fs.writeFileSync("dist/main.js", "export const builtDirectly = '${id}';\\n");`,
			);
		}
		const prevNpm = process.env.npm_execpath;
		delete process.env.npm_execpath;
		try {
			await buildCorePlugins(root);
			assert.match(fs.readFileSync(path.join(root, "core-plugins", "fast-a", "main.js"), "utf8"), /builtDirectly = 'fast-a'/);
			assert.match(fs.readFileSync(path.join(root, "core-plugins", "fast-b", "main.js"), "utf8"), /builtDirectly = 'fast-b'/);
		} finally {
			if (prevNpm !== undefined) process.env.npm_execpath = prevNpm;
		}
	});
});
