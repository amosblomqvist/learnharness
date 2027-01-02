/**
 * The pdf-reader sub-agent (sources v0) — the hand-rolled loop on a faux
 * engine: triage→extract→brief flow, the unread-finish doctrine gate, the
 * render path via the headless fake, and the unreadable-source failure.
 * The pdfjs layer itself is covered by pdf-ops.test.ts against the fixture.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { runPdfReaderAgent } from "../src/agent/subagents/pdf-reader.ts";
import type { HeadlessApi, RenderPdfOptions } from "../src/agent/subagents/headless.ts";
import type { ModelImageResizeOptions } from "../src/agent/image-processing/index.ts";
import { VECTOR_FIGURE_THRESHOLD, type PdfTaskLoader } from "../src/agent/subagents/pdf-ops.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const FIXTURE = path.join(import.meta.dirname, "fixtures", "sample-3page.pdf");

function fauxEngine(steps: FauxResponseStep[]): PiEngine {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

const PNG_1PX = Buffer.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
	0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
	0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
	0x42, 0x60, 0x82,
]);

function fakeHeadless(rendered: { pages: number[] } = { pages: [] }): HeadlessApi & { calls: string[]; paths: string[] } {
	const calls: string[] = [];
	const paths: string[] = [];
	return {
		calls,
		paths,
		available: () => true,
		unavailableReason: () => null,
		runDemo: async () => {
			throw new Error("unused");
		},
		renderSvg: async () => {
			throw new Error("unused");
		},
		renderPdfPages: async (pdfPath, pages) => {
			paths.push(pdfPath);
			calls.push(`render:${pages.join(",")}`);
			rendered.pages.push(...pages);
			return pages.map((page) => ({ page, png: PNG_1PX }));
		},
	};
}

describe("pdf-reader source paths", () => {
	let home: string;
	const relativePath = path.join("Course notes", "sample document.pdf");
	const originalHome = process.env.HOME;
	const originalUserProfile = process.env.USERPROFILE;

	before(() => {
		home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lh-pdf-home-")));
		const target = path.join(home, relativePath);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.copyFileSync(FIXTURE, target);
		process.env.HOME = home;
		process.env.USERPROFILE = home;
	});

	after(() => {
		if (originalHome === undefined) delete process.env.HOME;
		else process.env.HOME = originalHome;
		if (originalUserProfile === undefined) delete process.env.USERPROFILE;
		else process.env.USERPROFILE = originalUserProfile;
		fs.rmSync(home, { recursive: true, force: true });
	});

	for (const kind of ["absolute", "home-relative", "tilde"] as const) {
		it(`${kind} path reaches text tools and rendering as the same absolute path`, async () => {
			const absolutePath = path.join(home, relativePath);
			const inputPath = { absolute: absolutePath, "home-relative": relativePath, tilde: `~/${relativePath}` }[kind];
			assert.equal(os.homedir(), home);
			assert.notEqual(path.resolve(relativePath), absolutePath, "cwd is not the learner's home");
			const headless = fakeHeadless();
			const engine = fauxEngine([
				fauxAssistantMessage([fauxToolCall("pdf_info", {}, { id: "i1" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxToolCall("pdf_search", { query: "integral", literal: true }, { id: "s1" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "2" }, { id: "e1" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxToolCall("pdf_render", { pages: "3" }, { id: "r1" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("Read the requested document (p. 1, p. 2, p. 3).")]),
			]);
			let lastContext = "";
			const stream = engine.streamFn;
			engine.streamFn = (...args) => {
				lastContext = JSON.stringify(args[1]);
				return stream(...args);
			};
			const result = await runPdfReaderAgent(
				{ path: inputPath, question: "Read the document" },
				{ engine, headless },
			);
			assert.equal(result.path, absolutePath);
			assert.match(result.brief, /^Read the requested document/);
			assert.match(lastContext, /Pages: 3/, "metadata opened the home-anchored PDF");
			assert.deepEqual(result.pagesRead, [2, 3]);
			assert.deepEqual(result.pagesConsulted, [1, 2, 3], "search and extraction opened the home-anchored PDF");
			assert.deepEqual(headless.paths, [absolutePath]);
		});
	}

	it("a missing home-relative source fails before any model call", async () => {
		let modelCalls = 0;
		const engine = fauxEngine([]);
		engine.streamFn = () => {
			modelCalls++;
			throw new Error("the model must not be called");
		};
		const missing = path.join("Course notes", "missing.pdf");
		const result = await runPdfReaderAgent({ path: missing, question: "anything" }, { engine });
		assert.equal(result.path, path.join(home, missing));
		assert.match(result.brief, /^PDF failed:.*ENOENT/);
		assert.equal(modelCalls, 0);
		assert.deepEqual(result.pagesRead, []);
		assert.deepEqual(result.pagesConsulted, []);
	});
});

describe("pdf-reader loop (faux engine)", () => {
	it("continues past fourteen tool turns to the natural final brief", async () => {
		const engine = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "1" }, { id: "read" })], { stopReason: "toolUse" }),
			...Array.from({ length: 14 }, (_, index) => fauxAssistantMessage([
				fauxText(`Progress ${index}, not the final brief.`),
				fauxToolCall("pdf_info", {}, { id: `info_${index}` }),
			], { stopReason: "toolUse" })),
			fauxAssistantMessage("Final brief from page 1 (p. 1)."),
		]);
		let calls = 0;
		const result = await runPdfReaderAgent({ path: FIXTURE, question: "Read page one" }, { engine, onUsage: () => calls++ });
		assert.equal(result.brief, "Final brief from page 1 (p. 1).");
		assert.equal(calls, 16);
		assert.deepEqual(result.pagesRead, [1]);
		assert.deepEqual(result.pagesConsulted, [1]);
	});

	it("triage → extract → final brief: pagesConsulted tracks the extract", async () => {
		const engine = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_info", {}, { id: "i1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage(
				[fauxToolCall("pdf_extract", { pages: "1-2" }, { id: "e1" })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("The integral rule appears on page 1 (p. 1). Pages consulted: 1, 2")]),
		]);
		const result = await runPdfReaderAgent(
			{ path: FIXTURE, question: "what is the integral of x?" },
			{ engine },
		);
		assert.equal(result.path, FIXTURE);
		assert.match(result.brief, /integral rule/);
		assert.deepEqual(result.pagesRead, [1, 2], "extracted pages are read pages");
		assert.deepEqual(result.pagesConsulted, [1, 2]);
	});

	it("the unread-finish gate: a brief with zero consultation is bounced, not delivered", async () => {
		let nudged = false;
		const engine = fauxEngine([
			// first finish attempt with NOTHING read — the loop must inject the
			// nudge and keep going rather than deliver invention
			fauxAssistantMessage([fauxText("The answer is 42, trust me.")]),
			// after the nudge: consult, then brief honestly
			fauxAssistantMessage(
				[fauxToolCall("pdf_search", { query: "integral", literal: false }, { id: "s1" })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Found it on page 1 (p. 1): the integral of x dx.")]),
		]);
		const result = await runPdfReaderAgent(
			{ path: FIXTURE, question: "integral of x?" },
			{ engine, onActivity: (line) => void (line && (nudged ||= line.startsWith("pdf_search"))) },
		);
		assert.match(result.brief, /Found it on page 1/);
		assert.deepEqual(result.pagesRead, [], "search hits consult but do not read (the split)");
		assert.deepEqual(result.pagesConsulted, [1]);
		// and the gate lets it through: search hits ARE genuine consultation
		// the first (invention) answer must NOT be the delivered brief
		assert.notEqual(result.brief, "The answer is 42, trust me.");
	});

	it("the render path: images ride a user message after tool results; pages counted", async () => {
		const headless = fakeHeadless();
		const engine = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_render", { pages: "2-3", dpi: 150 }, { id: "r1" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxText("The physics formula is visible on page 2 (p. 2).")]),
		]);
		const result = await runPdfReaderAgent(
			{ path: FIXTURE, question: "what is the force formula?" },
			{ engine, headless },
		);
		assert.deepEqual(result.pagesRead, [2, 3], "rendered pages are read pages");
		assert.deepEqual(result.pagesConsulted, [2, 3]);
		assert.deepEqual(headless.calls, ["render:2,3"]);
	});

	for (const { name, resize, expectedFit } of [
		{ name: "without model resize limits", resize: undefined, expectedFit: 2000 },
		{ name: "with smaller model resize limits", resize: { maxWidth: 1568, maxHeight: 1200 }, expectedFit: 1568 },
		{ name: "with larger model resize limits", resize: { maxWidth: 4096, maxHeight: 3000 }, expectedFit: 2048 },
	] satisfies { name: string; resize?: ModelImageResizeOptions; expectedFit: number }[]) {
		it(`caps the PDF render before image processing ${name}`, async () => {
			const headless = fakeHeadless();
			const options: (RenderPdfOptions | undefined)[] = [];
			const render = headless.renderPdfPages;
			headless.renderPdfPages = (file, pages, opts) => {
				options.push(opts);
				return render(file, pages, opts);
			};
			const engine = fauxEngine([
				fauxAssistantMessage([fauxToolCall("pdf_render", { pages: "1", dpi: 200 }, { id: "r1" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("Page 1 read visually (p. 1).")]),
			]);
			engine.model = { ...engine.model, inputLimits: resize ? { images: { resize } } : undefined };
			const result = await runPdfReaderAgent({ path: FIXTURE, question: "Read page 1" }, { engine, headless });
			assert.deepEqual(result.pagesRead, [1]);
			assert.deepEqual(headless.calls, ["render:1"]);
			assert.deepEqual(options, [{ dpi: 200, fitLongSide: expectedFit }]);
		});
	}

	it("no Chrome: render calls degrade to an error note, text tools still work", async () => {
		const engine = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_render", { pages: "1", dpi: 150 }, { id: "r1" })], {
				stopReason: "toolUse",
			}),
			// the reader adapts after the error: extract instead, then brief
			fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "1" }, { id: "e1" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxText("Extracted instead: the calculus line (p. 1).")]),
		]);
		const result = await runPdfReaderAgent(
			{ path: FIXTURE, question: "page 1 content?" },
			{
				engine,
				headless: {
					available: () => false,
					unavailableReason: () => "No Chrome found",
					runDemo: async () => {
						throw new Error("unused");
					},
					renderSvg: async () => {
						throw new Error("unused");
					},
					renderPdfPages: async () => {
						throw new Error("should not render");
					},
				},
			},
		);
		assert.match(result.brief, /Extracted instead/);
		assert.deepEqual(result.pagesRead, [1]);
		assert.deepEqual(result.pagesConsulted, [1]);
	});

	it("an unreadable source fails deterministically before any model call", async () => {
		const engine = fauxEngine([fauxAssistantMessage([fauxText("never reached")])]);
		const result = await runPdfReaderAgent(
			{ path: path.join(import.meta.dirname, "fixtures", "not-a-pdf.txt"), question: "anything" },
			{ engine },
		);
		// had the model been consulted, the brief would be its text instead
		assert.match(result.brief, /^PDF failed:/);
		assert.ok(!result.brief.includes("never reached"));
		assert.deepEqual(result.pagesRead, []);
		assert.deepEqual(result.pagesConsulted, []);
	});

	it("run-scoped session opens the PDF once across info -> search -> extract and destroys it once", async () => {
		const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
		let opens = 0;
		let destroys = 0;
		const loadTask: PdfTaskLoader = (data) => {
			opens++;
			const real = pdfjs.getDocument({ data, verbosity: 0 });
			return {
				promise: real.promise,
				destroy: async () => {
					destroys++;
					await real.destroy();
				},
			};
		};
		const engine = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_info", {}, { id: "i1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("pdf_search", { query: "force", literal: true }, { id: "s1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "2" }, { id: "e1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Force appears on page 2 (p. 2).")]),
		]);
		const result = await runPdfReaderAgent(
			{ path: FIXTURE, question: "Where is force mentioned?" },
			{ engine, loadTask },
		);
		assert.match(result.brief, /Force appears on page 2/);
		assert.equal(opens, 1, "PDF opened exactly once across probe + info + search + extract");
		assert.equal(destroys, 1, "loading task destroyed exactly once");
	});

	it("closes the session if initialization throws immediately after openPdfReadSession or if the loop crashes", async () => {
		const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
		const makeSpy = () => {
			let opens = 0;
			let destroys = 0;
			const loadTask: PdfTaskLoader = (data) => {
				opens++;
				const real = pdfjs.getDocument({ data, verbosity: 0 });
				return {
					promise: real.promise,
					destroy: async () => {
						destroys++;
						await real.destroy();
					},
				};
			};
			return { loadTask, getOpens: () => opens, getDestroys: () => destroys };
		};

		// 1) Failure right after openPdfReadSession (before the loop starts)
		const initSpy = makeSpy();
		const throwingOpts: Parameters<typeof runPdfReaderAgent>[1] = { loadTask: initSpy.loadTask };
		Object.defineProperty(throwingOpts, "headless", {
			enumerable: true,
			get() {
				throw new Error("simulated setup init crash");
			},
		});
		await assert.rejects(
			() => runPdfReaderAgent({ path: FIXTURE, question: "init failure" }, throwingOpts),
			/simulated setup init crash/,
		);
		assert.equal(initSpy.getOpens(), 1);
		assert.equal(initSpy.getDestroys(), 1, "session closed even when setup after openPdfReadSession throws");

		// 2) Failure inside the tool loop
		const loopSpy = makeSpy();
		const crashEngine = fauxEngine([]);
		crashEngine.streamFn = () => {
			throw new Error("simulated stream crash");
		};
		const crashResult = await runPdfReaderAgent(
			{ path: FIXTURE, question: "loop crash" },
			{ engine: crashEngine, loadTask: loopSpy.loadTask },
		);
		assert.match(crashResult.brief, /PDF failed: the reader crashed — simulated stream crash/);
		assert.equal(loopSpy.getOpens(), 1);
		assert.equal(loopSpy.getDestroys(), 1, "session closed when the loop throws");
	});

	it("pdf_info emits Outline (TOC) and [vector-fig] signals into the model context", async () => {
		const curveParts = ["50 400 m"];
		for (let i = 0; i < VECTOR_FIGURE_THRESHOLD; i++) {
			const x = 60 + i * 20;
			curveParts.push(`${x} 420 ${x + 5} 440 ${x + 15} 400 c`);
		}
		curveParts.push("S");

		const file = path.join(os.tmpdir(), `pdf-reader-toc-vec-${process.pid}.pdf`);
		fs.writeFileSync(file, tinyPdf(
			[
				{ runs: [{ text: "Table only page", x: 72, y: 700 }], rawOps: ["50 600 200 20 re S"] },
				{ runs: [{ text: "Vector diagram page", x: 72, y: 700 }], rawOps: [curveParts.join(" ")] },
			],
			{
				outline: [
					{ title: "Chapter 1", page: 1, items: [{ title: "1.1 Diagram", page: 2 }] },
				],
			},
		));
		try {
			const engine = fauxEngine([
				fauxAssistantMessage([fauxToolCall("pdf_info", {}, { id: "i1" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "1-2" }, { id: "e1" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("See Chapter 1 (p. 1) and diagram (p. 2).")]),
			]);
			let seenContext = "";
			const origStream = engine.streamFn;
			engine.streamFn = (...args) => {
				seenContext = JSON.stringify(args[1]);
				return origStream(...args);
			};
			const result = await runPdfReaderAgent({ path: file, question: "Summarize" }, { engine });
			assert.match(result.brief, /See Chapter 1/);
			assert.match(seenContext, /Outline \(TOC\):/);
			assert.match(seenContext, /- Chapter 1 \(p\. 1\)/);
			assert.match(seenContext, /  - 1\.1 Diagram \(p\. 2\)/);
			assert.match(seenContext, /p1:.*vec=0/);
			assert.ok(!/p1:[^\n\\]*\[vector-fig\]/.test(seenContext), "table-only p1 must not be flagged [vector-fig]");
			assert.match(seenContext, /p2:.*vec=\d+.*\[vector-fig\]/);
		} finally {
			fs.rmSync(file, { force: true });
		}
	});

	it('pdf_extract("all") records all document pages as read without triggering the unread-finish nudge', async () => {
		const engine = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "all" }, { id: "e1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("All three pages summarized (p. 1, p. 2, p. 3).")]),
			fauxAssistantMessage([fauxText("Unexpected post-nudge response.")]),
		]);
		let calls = 0;
		const contexts: string[] = [];
		const origStream = engine.streamFn;
		engine.streamFn = (...args) => {
			calls++;
			contexts.push(JSON.stringify(args[1]));
			return origStream(...args);
		};
		const result = await runPdfReaderAgent({ path: FIXTURE, question: "Summarize all pages" }, { engine });
		assert.equal(calls, 2, "must finish after extract without an unread-finish nudge");
		assert.ok(!contexts.some((c) => c.includes("without consulting any page")), "must not emit unread-finish nudge");
		assert.equal(result.brief, "All three pages summarized (p. 1, p. 2, p. 3).");
		assert.deepEqual(result.pagesRead, [1, 2, 3]);
		assert.deepEqual(result.pagesConsulted, [1, 2, 3]);
	});

	it('pdf_render("all") renders all pages on a 3-page PDF and caps at 6 pages on a 10-page PDF', async () => {
		// 3-page fixture: [1, 2, 3]
		const headless3 = fakeHeadless();
		const engine3 = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_render", { pages: "all", dpi: 100 }, { id: "r1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Rendered all 3 pages (p. 1, p. 2, p. 3).")]),
		]);
		const res3 = await runPdfReaderAgent({ path: FIXTURE, question: "Inspect all pages" }, { engine: engine3, headless: headless3 });
		assert.deepEqual(headless3.calls, ["render:1,2,3"]);
		assert.deepEqual(res3.pagesRead, [1, 2, 3]);
		assert.deepEqual(res3.pagesConsulted, [1, 2, 3]);

		// 10-page synthetic PDF: capped to RENDER_BATCH_CAP (6) -> [1..6]
		const file10 = path.join(os.tmpdir(), `pdf-reader-10page-${process.pid}.pdf`);
		fs.writeFileSync(
			file10,
			tinyPdf(Array.from({ length: 10 }, (_, idx) => ({ runs: [{ text: `Page ${idx + 1} content`, x: 72, y: 700 }] }))),
		);
		try {
			const headless10 = fakeHeadless();
			const engine10 = fauxEngine([
				fauxAssistantMessage([fauxToolCall("pdf_render", { pages: "all", dpi: 100 }, { id: "r1" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("Rendered first batch of 6 pages (p. 1-6).")]),
			]);
			const res10 = await runPdfReaderAgent({ path: file10, question: "Inspect pages" }, { engine: engine10, headless: headless10 });
			assert.deepEqual(headless10.calls, ["render:1,2,3,4,5,6"]);
			assert.deepEqual(res10.pagesRead, [1, 2, 3, 4, 5, 6]);
			assert.deepEqual(res10.pagesConsulted, [1, 2, 3, 4, 5, 6]);
		} finally {
			fs.rmSync(file10, { force: true });
		}
	});

	it('pdf_render short-circuits without calling renderPdfPages when page spec matches nothing ("abc-def", "99")', async () => {
		const headless = fakeHeadless();
		const engine = fauxEngine([
			fauxAssistantMessage([fauxToolCall("pdf_render", { pages: "abc-def", dpi: 100 }, { id: "r1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("pdf_render", { pages: "99", dpi: 100 }, { id: "r2" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("pdf_extract", { pages: "1" }, { id: "e1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Recovered with page 1 extraction (p. 1).")]),
		]);
		let lastContext = "";
		const origStream = engine.streamFn;
		engine.streamFn = (...args) => {
			lastContext = JSON.stringify(args[1]);
			return origStream(...args);
		};
		const result = await runPdfReaderAgent({ path: FIXTURE, question: "Read valid pages" }, { engine, headless });
		assert.deepEqual(headless.calls, [], "renderPdfPages must not be called when page spec resolves to empty");
		assert.match(lastContext, /ERROR: no pages rendered \(spec matched nothing\?\)/);
		assert.deepEqual(result.pagesRead, [1]);
		assert.deepEqual(result.pagesConsulted, [1]);
	});

	it("honors #1745 assertDispatch revocation before and during openPdfReadSession without leaking the session", async () => {
		const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");

		// 1) Revoked before openPdfReadSession: rejects immediately without opening or parsing
		let preOpens = 0;
		const preEngine = fauxEngine([fauxAssistantMessage([fauxText("never reached")])]);
		preEngine.assertDispatch = () => {
			throw new DOMException("Session revoked", "AbortError");
		};
		await assert.rejects(
			() => runPdfReaderAgent(
				{ path: FIXTURE, question: "revoked before open" },
				{
					engine: preEngine,
					loadTask: (data) => {
						preOpens++;
						return pdfjs.getDocument({ data, verbosity: 0 });
					},
				},
			),
			{ name: "AbortError" },
		);
		assert.equal(preOpens, 0, "revoked session must not open or parse the PDF");

		// 2) Revoked while openPdfReadSession is in flight: closes the opened session cleanly and throws AbortError
		let duringOpens = 0;
		let duringDestroys = 0;
		let revoked = false;
		const duringEngine = fauxEngine([fauxAssistantMessage([fauxText("never reached")])]);
		duringEngine.assertDispatch = () => {
			if (revoked) throw new DOMException("Session revoked", "AbortError");
		};
		await assert.rejects(
			() => runPdfReaderAgent(
				{ path: FIXTURE, question: "revoked during open" },
				{
					engine: duringEngine,
					loadTask: (data) => {
						duringOpens++;
						const real = pdfjs.getDocument({ data, verbosity: 0 });
						return {
							promise: real.promise.then((doc) => {
								revoked = true;
								return doc;
							}),
							destroy: async () => {
								duringDestroys++;
								await real.destroy();
							},
						};
					},
				},
			),
			{ name: "AbortError" },
		);
		assert.equal(duringOpens, 1);
		assert.equal(duringDestroys, 1, "opened PDF session must be closed when authority is revoked during open");
	});
});