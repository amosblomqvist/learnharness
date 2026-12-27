/**
 * pdf-ops (sources v0) — the pdfjs text layer against a committed fixture
 * (tests/fixtures/sample-3page.pdf: 3 pages, distinct subjects, "force" on
 * page 2 only). The render path (headless Chrome) is covered by the
 * pdf-reader loop tests via the headlessOverride fake.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
	extractOutline,
	openPdfReadSession,
	OUTLINE_MAX_DEPTH,
	OUTLINE_MAX_ENTRIES,
	parsePageSpec,
	pdfExtract,
	pdfInfo,
	pdfProbe,
	pdfSearch,
	renderDir,
	scanPageOperators,
	VECTOR_FIGURE_THRESHOLD,
	type PdfTaskLoader,
} from "../src/agent/subagents/pdf-ops.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const FIXTURE = path.join(import.meta.dirname, "fixtures", "sample-3page.pdf");

describe("pdf-ops — the pdfjs text layer", () => {
	it("pdfInfo triages every page (count, text lengths, image counts, math density)", async () => {
		const info = await pdfInfo(FIXTURE);
		assert.equal(info.page_count, 3);
		assert.equal(info.pages.length, 3);
		assert.equal(info.pages[0]!.page, 1);
		assert.ok(info.pages.every((p) => p.text_length > 0));
		assert.ok(info.mean_text_length > 0);
		// fixture has no images
		assert.ok(info.pages.every((p) => p.image_count === 0));
	});

	it("pdfExtract heads pages and honors the spec", async () => {
		const two = await pdfExtract(FIXTURE, "1-2");
		assert.match(two, /^--- Page 1 ---/);
		assert.match(two, /--- Page 2 ---/);
		assert.ok(!two.includes("--- Page 3 ---"), "page 3 not requested");
		assert.match(two, /Calculus/);
		const picks = await pdfExtract(FIXTURE, "1,3");
		assert.match(picks, /--- Page 1 ---/);
		assert.ok(!picks.includes("--- Page 2 ---"));
		assert.match(picks, /Chemistry/);
	});

	it("pdfSearch finds hits with page/line + context, literal and regex", async () => {
		const lit = await pdfSearch(FIXTURE, "force", { literal: true });
		assert.equal(lit.hits.length, 1);
		assert.equal(lit.hits[0]!.page, 2);
		assert.match(lit.hits[0]!.context, />>> /);
		// regex with case-insensitivity
		const re = await pdfSearch(FIXTURE, "H2O|water");
		assert.equal(re.hits.length, 1);
		assert.equal(re.hits[0]!.page, 3);
		// no-hit silence
		const none = await pdfSearch(FIXTURE, "zymurgy", { literal: true });
		assert.equal(none.hits.length, 0);
		// invalid regex throws the skill's error shape
		await assert.rejects(() => pdfSearch(FIXTURE, "([unclosed"), /Invalid regex/);
	});

	it("pdfExtract and pdfSearch see lines and separate words, not one glued string per page", async () => {
		const file = path.join(os.tmpdir(), `pdf-ops-lines-${process.pid}.pdf`);
		fs.writeFileSync(file, tinyPdf([{
			runs: [
				{ text: "Week 3 lecture", x: 72, y: 700, size: 20 },
				{ text: "Plants make sugar.", x: 72, y: 660 },
				{ text: "Animals eat plants.", x: 72, y: 600 },
			],
		}]));
		try {
			assert.equal(await pdfExtract(file, "1"), "--- Page 1 ---\n# Week 3 lecture\n\nPlants make sugar.\n\nAnimals eat plants.");
			const { hits } = await pdfSearch(file, "Animals", { literal: true, contextLines: 0 });
			assert.equal(hits.length, 1);
			assert.equal(hits[0]!.context, ">>> Animals eat plants.");
		} finally {
			fs.rmSync(file, { force: true });
		}
	});

	it("search retains repeated numeric margin statements and extraction preserves word breaks", async () => {
		const file = path.join(os.tmpdir(), `pdf-ops-preserved-${process.pid}.pdf`);
		fs.writeFileSync(file, tinyPdf([5, 10].map((dose) => ({ runs: [
			{ text: `Dose ${dose} mg`, x: 72, y: 730 },
			{ text: "A cognitive-", x: 72, y: 600 },
			{ text: "behavioral example", x: 72, y: 588 },
			{ text: "Dose 5 mg", x: 72, y: 500 },
		] }))));
		try {
			const text = await pdfExtract(file, "all");
			assert.match(text, /Dose 10 mg/);
			assert.match(text, /cognitive-\n\nbehavioral example/);
			const { hits } = await pdfSearch(file, "Dose 5 mg", { literal: true, contextLines: 0 });
			assert.deepEqual(hits.map((hit) => hit.page), [1, 1, 2]);
			assert.ok(hits.every((hit) => hit.context === ">>> Dose 5 mg"));
			assert.match(await pdfExtract(file, "1"), /Dose 5 mg/);
		} finally {
			fs.rmSync(file, { force: true });
		}
	});

	it("a heterogeneous-font page has identical search lines and selected/full extraction order", async () => {
		const file = path.join(os.tmpdir(), `pdf-ops-selection-${process.pid}.pdf`);
		fs.writeFileSync(file, tinyPdf([
			{ runs: Array.from({ length: 6 }, (_, i) => ({ text: `Ordinary prose line ${i} dominates the document's font statistics.`, x: 72, y: 700 - i * 12 })) },
			{ runs: [
				{ text: "Baseline", x: 72, y: 600, size: 24 },
				{ text: "Caveat", x: 72, y: 560, size: 24 },
				{ text: "Experimental conditions", x: 72, y: 720, size: 44 },
			] },
		]));
		try {
			const selected = await pdfExtract(file, "2");
			const full = await pdfExtract(file, "all");
			assert.equal(selected, `--- Page 2 ---\n${full.split("--- Page 2 ---\n")[1]}`);
			const { hits, pageTexts } = await pdfSearch(file, "Baseline", { literal: true, contextLines: 0 });
			assert.equal(hits.length, 1);
			assert.equal(hits[0]!.page, 2);
			assert.equal(hits[0]!.line, 3);
			assert.equal(selected.split("\n").slice(1)[hits[0]!.line - 1], "Baseline");
			assert.equal(selected, `--- Page 2 ---\n${pageTexts.get(2)}`);
		} finally {
			fs.rmSync(file, { force: true });
		}
	});

	it("pdfProbe accepts the fixture and rejects garbage", async () => {
		await pdfProbe(FIXTURE); // resolves
		const garbage = path.join(import.meta.dirname, "fixtures", "not-a-pdf.txt");
		await assert.rejects(() => pdfProbe(garbage));
	});

	it("parsePageSpec: all / ranges / lists / clamping", () => {
		assert.deepEqual(parsePageSpec("all", 3), [1, 2, 3]);
		assert.deepEqual(parsePageSpec("1-5", 3), [1, 2, 3]);
		assert.deepEqual(parsePageSpec("1,3,7", 3), [1, 3]);
		assert.deepEqual(parsePageSpec("3", 3), [3]);
		assert.deepEqual(parsePageSpec(" 2 , 1 ", 3), [1, 2]);
	});

	it("renderDir resolves a deterministic per-file directory under os.tmpdir()", () => {
		const dir = renderDir(FIXTURE);
		assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
		assert.match(path.basename(dir), /^lh-pdf-[0-9a-f]{8}$/);
		assert.equal(renderDir(path.relative(process.cwd(), FIXTURE)), dir, "same absolute path hashes identically");
		assert.notEqual(renderDir(path.join(path.dirname(FIXTURE), "other.pdf")), dir);

		const prev = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
		const customTmp = path.join(os.tmpdir(), "lh-custom-tmp-probe");
		try {
			process.env.TMPDIR = customTmp;
			process.env.TMP = customTmp;
			process.env.TEMP = customTmp;
			assert.equal(path.dirname(renderDir(FIXTURE)), path.resolve(customTmp));
		} finally {
			for (const [k, v] of Object.entries(prev)) {
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
			}
		}
	});
});

async function spyLoadTask(): Promise<{
	loadTask: PdfTaskLoader;
	getOpens: () => number;
	getDestroys: () => number;
	getPageCalls: () => number[];
}> {
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	let opens = 0;
	let destroys = 0;
	const pageCalls: number[] = [];
	const loadTask: PdfTaskLoader = (data) => {
		opens++;
		const real = pdfjs.getDocument({ data, verbosity: 0 });
		return {
			promise: real.promise.then((doc) => {
				const origGetPage = doc.getPage.bind(doc);
				doc.getPage = ((n: number) => {
					pageCalls.push(n);
					return origGetPage(n);
				}) as typeof doc.getPage;
				return doc;
			}),
			destroy: async () => {
				destroys++;
				await real.destroy();
			},
		};
	};
	return {
		loadTask,
		getOpens: () => opens,
		getDestroys: () => destroys,
		getPageCalls: () => pageCalls,
	};
}

describe("pdf-ops — task.destroy() leak fix & PdfReadSession caching", () => {
	it("pdfProbe, pdfInfo, pdfExtract, and pdfSearch (including invalid regex) each destroy their loading task exactly once", async () => {
		for (const [label, run] of [
			["pdfProbe", (loadTask: PdfTaskLoader) => pdfProbe(FIXTURE, { loadTask })],
			["pdfInfo", (loadTask: PdfTaskLoader) => pdfInfo(FIXTURE, { loadTask })],
			["pdfExtract", (loadTask: PdfTaskLoader) => pdfExtract(FIXTURE, "1-2", { loadTask })],
			["pdfSearch", (loadTask: PdfTaskLoader) => pdfSearch(FIXTURE, "force", { literal: true, loadTask })],
		] as const) {
			const spy = await spyLoadTask();
			await run(spy.loadTask);
			assert.equal(spy.getOpens(), 1, `${label}: opens once`);
			assert.equal(spy.getDestroys(), 1, `${label}: destroys once`);
		}

		// Invalid regex must still destroy the loading task
		const badSpy = await spyLoadTask();
		await assert.rejects(
			() => pdfSearch(FIXTURE, "([unclosed", { loadTask: badSpy.loadTask }),
			/Invalid regex/,
		);
		assert.equal(badSpy.getOpens(), 1, "pdfSearch invalid regex: opens once");
		assert.equal(badSpy.getDestroys(), 1, "pdfSearch invalid regex: destroys once");
	});

	it("openPdfReadSession opens once, caches info and page markdown across search -> extract, protects cache from mutation, and rejects after close", async () => {
		const spy = await spyLoadTask();
		const session = await openPdfReadSession(FIXTURE, { loadTask: spy.loadTask });
		try {
			const info1 = await session.info();
			const callsAfterInfo = spy.getPageCalls().length;
			const info2 = await session.info();
			assert.strictEqual(info1, info2, "info() returns cached PdfInfo");
			assert.equal(spy.getPageCalls().length, callsAfterInfo, "second info() does not re-walk pages");

			const searchRes = await session.search("force", { literal: true });
			assert.equal(searchRes.hits.length, 1);
			assert.equal(searchRes.hits[0]!.page, 2);

			// Mutating returned pageTexts Map must NOT corrupt session's internal pageMarkdownCache
			const origPage2 = searchRes.pageTexts.get(2);
			assert.ok(origPage2 && origPage2.length > 0);
			searchRes.pageTexts.set(2, "CORRUPTED");
			searchRes.pageTexts.clear();

			const callsAfterSearch = spy.getPageCalls().length;
			const extracted = await session.extract("2");
			assert.equal(spy.getPageCalls().length, callsAfterSearch, "extract() reuses cached markdown from search() without calling getPage");
			assert.equal(extracted, `--- Page 2 ---\n${origPage2}`);
			assert.ok(!extracted.includes("CORRUPTED"));

			assert.equal(spy.getOpens(), 1);
			assert.equal(spy.getDestroys(), 0);
		} finally {
			await session.close();
		}
		assert.equal(spy.getDestroys(), 1);
		// close() is idempotent
		await session.close();
		assert.equal(spy.getDestroys(), 1);

		await assert.rejects(() => session.info(), /PdfReadSession is closed/);
		await assert.rejects(() => session.extract("1"), /PdfReadSession is closed/);
		await assert.rejects(() => session.search("force"), /PdfReadSession is closed/);
	});
});

describe("pdf-ops — calibrated vector figures, inline/mask images, and TOC outline", () => {
	it("counts inline images, image masks, and standard XObject images", async () => {
		const file = path.join(os.tmpdir(), `pdf-ops-images-${process.pid}.pdf`);
		fs.writeFileSync(file, tinyPdf([
			{ image: "mask" },
			{ image: "inline" },
			{ image: true },
		]));
		try {
			const info = await pdfInfo(file);
			assert.equal(info.pages[0]!.image_count, 1, "image mask counted");
			assert.equal(info.pages[1]!.image_count, 1, "inline image counted");
			assert.equal(info.pages[2]!.image_count, 1, "XObject image counted");
		} finally {
			fs.rmSync(file, { force: true });
		}
	});

	it("table of 20+ axis-aligned lines, rects, fraction bars, and closePath does NOT trigger has_vector_figures; curves/diagonals >= threshold DO", async () => {
		const tableOps: string[] = [];
		// 10 rectangles + 12 horizontal/vertical rules + L-shape closed with `h` followed by vertical line from subpath start
		for (let i = 0; i < 10; i++) {
			tableOps.push(`50 ${700 - i * 20} 400 18 re S`);
		}
		for (let i = 0; i < 6; i++) {
			tableOps.push(`50 ${680 - i * 20} m 450 ${680 - i * 20} l S`);
			tableOps.push(`${100 + i * 50} 700 m ${100 + i * 50} 500 l S`);
		}
		// Subpath starts at (60, 400), goes right then down, closes to (60, 400), then draws straight vertical line to (60, 350).
		tableOps.push("60 400 m 160 400 l 160 380 l h 60 350 l S");

		// Compound path with 12 Bezier curves + 2 diagonal segments
		const curveParts = ["50 400 m"];
		for (let i = 0; i < VECTOR_FIGURE_THRESHOLD; i++) {
			const x = 60 + i * 20;
			curveParts.push(`${x} 420 ${x + 5} 440 ${x + 15} 400 c`);
		}
		curveParts.push("320 450 l 350 480 l S");

		// Clipping-only curves (W n -> OPS.endPath) must not count
		const clipParts = ["50 400 m"];
		for (let i = 0; i < 15; i++) {
			const x = 60 + i * 10;
			clipParts.push(`${x} 420 ${x + 5} 440 ${x + 10} 400 c`);
		}
		clipParts.push("W n");

		const file = path.join(os.tmpdir(), `pdf-ops-vectors-${process.pid}.pdf`);
		fs.writeFileSync(file, tinyPdf([
			{ runs: [{ text: "Table page", x: 72, y: 740 }], rawOps: tableOps },
			{ runs: [{ text: "Diagram page", x: 72, y: 740 }], rawOps: [curveParts.join(" ")] },
			{ runs: [{ text: "Clipped page", x: 72, y: 740 }], rawOps: [clipParts.join(" ")] },
		]));
		try {
			const info = await pdfInfo(file);
			assert.equal(info.pages[0]!.vector_ops, 0, "axis-aligned table + closePath has 0 vector_ops");
			assert.equal(info.pages[0]!.has_vector_figures, false);

			assert.ok(info.pages[1]!.vector_ops >= VECTOR_FIGURE_THRESHOLD, `expected >= ${VECTOR_FIGURE_THRESHOLD}, got ${info.pages[1]!.vector_ops}`);
			assert.equal(info.pages[1]!.has_vector_figures, true);

			assert.equal(info.pages[2]!.vector_ops, 0, "clipping path (endPath) ignored");
			assert.equal(info.pages[2]!.has_vector_figures, false);
		} finally {
			fs.rmSync(file, { force: true });
		}
	});

	it("scanPageOperators tracks cursor across curveTo, quadraticCurveTo, closePath, handles shadingFill, and breaks on unknown/truncated DrawOPS", async () => {
		const { OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
		// Move (10,10) -> curveTo ending at (100,10) -> horizontal lineTo (200,10) [NOT diagonal because curveTo updated cx,cy!]
		// -> quadraticCurveTo ending at (200,50) -> vertical lineTo (200,90) [NOT diagonal because quadraticCurveTo updated cx,cy!]
		// -> closePath [resets cx,cy to (10,10)] -> vertical lineTo (10,80) [NOT diagonal!]
		// -> unknown op 99 -> trailing curveTo (must be ignored after break)
		const buf = new Float32Array([
			0, 10, 10,
			2, 30, 40, 70, 40, 100, 10,
			1, 200, 10,
			3, 220, 30, 200, 50,
			1, 200, 90,
			4,
			1, 10, 80,
			99,
			2, 1, 2, 3, 4, 5, 6,
		]);
		const res = scanPageOperators(
			{ fnArray: [OPS.constructPath], argsArray: [[OPS.stroke, [buf], null]] },
			OPS,
		);
		assert.equal(res.vectorOps, 2, "only the 1 curveTo + 1 quadraticCurveTo before unknown op 99 count");
		assert.equal(res.hasVectorFigures, false);

		// Truncated curveTo buffer breaks cleanly without NaN or throwing
		const truncated = new Float32Array([0, 10, 10, 2, 20, 30]);
		const truncRes = scanPageOperators(
			{ fnArray: [OPS.constructPath], argsArray: [[OPS.stroke, [truncated], null]] },
			OPS,
		);
		assert.equal(truncRes.vectorOps, 0);

		// Shading weight = 6 (1 shading < 12; 2 shadings = 12 -> hasVectorFigures true)
		const oneShade = scanPageOperators({ fnArray: [OPS.shadingFill], argsArray: [[]] }, OPS);
		assert.equal(oneShade.vectorOps, 6);
		assert.equal(oneShade.hasVectorFigures, false);
		const twoShades = scanPageOperators({ fnArray: [OPS.shadingFill, OPS.shadingFill], argsArray: [[], []] }, OPS);
		assert.equal(twoShades.vectorOps, 12);
		assert.equal(twoShades.hasVectorFigures, true);
	});

	it("extracts multi-level PDF outline with RefProxy, named dest, numeric dest, out-of-range dest, and whitespace normalization", async () => {
		const file = path.join(os.tmpdir(), `pdf-ops-outline-${process.pid}.pdf`);
		fs.writeFileSync(file, tinyPdf(
			[
				{ runs: [{ text: "Page 1", x: 72, y: 700 }] },
				{ runs: [{ text: "Page 2", x: 72, y: 700 }] },
				{ runs: [{ text: "Page 3", x: 72, y: 700 }] },
			],
			{
				namedDests: { SecTwo: 2 },
				outline: [
					{
						title: "  Chapter 1:\n\t  Foundations  ",
						page: 1,
						items: [
							{ title: "1.1 Named Target", namedDest: "SecTwo" },
							{ title: "1.2 Numeric Dest", rawDest: "[2 /Fit]" },
							{ title: "1.3 Out Of Range", rawDest: "[99 /Fit]" },
							{ title: "1.4 No Dest" },
						],
					},
					{ title: "Chapter 2", page: 3 },
				],
			},
		));
		try {
			const info = await pdfInfo(file);
			assert.equal(info.outline_truncated, undefined);
			assert.deepEqual(info.outline, [
				{ title: "Chapter 1: Foundations", page: 1, level: 0 },
				{ title: "1.1 Named Target", page: 2, level: 1 },
				{ title: "1.2 Numeric Dest", page: 3, level: 1 },
				{ title: "1.3 Out Of Range", page: null, level: 1 },
				{ title: "1.4 No Dest", page: null, level: 1 },
				{ title: "Chapter 2", page: 3, level: 0 },
			]);
		} finally {
			fs.rmSync(file, { force: true });
		}
	});

	it("extractOutline guards cycles, caps entries at OUTLINE_MAX_ENTRIES (120) and depth at OUTLINE_MAX_DEPTH (6), and bounds-checks page indices", async () => {
		// Cycle + out-of-range RefProxy + negative numeric dest + broken getDestination
		const cyclicNode: { title: string; dest: unknown; items: unknown[] } = {
			title: "Root\nCycle",
			dest: [0, "Fit"],
			items: [],
		};
		cyclicNode.items.push(cyclicNode);
		const badRefNode = { title: "BadRef", dest: [{ num: 99, gen: 0 }], items: [] };
		const negNumNode = { title: "NegNum", dest: [-1], items: [] };
		const emptyLeaf = { title: "   \n\t ", dest: [0], items: [] };

		const fakeDoc = {
			numPages: 3,
			getOutline: async () => [cyclicNode, badRefNode, negNumNode, emptyLeaf],
			getDestination: async () => { throw new Error("broken"); },
			getPageIndex: async () => 5, // out of bounds (>= numPages)
		} as unknown as PDFDocumentProxy;

		const cyclicRes = await extractOutline(fakeDoc);
		assert.equal(cyclicRes.truncated, false);
		assert.deepEqual(cyclicRes.entries, [
			{ title: "Root Cycle", page: 1, level: 0 },
			{ title: "BadRef", page: null, level: 0 },
			{ title: "NegNum", page: null, level: 0 },
		]);

		// Cap at OUTLINE_MAX_ENTRIES (120)
		const manyItems = Array.from({ length: OUTLINE_MAX_ENTRIES + 5 }, (_, i) => ({
			title: `Item ${i + 1}`,
			dest: [0],
			items: [],
		}));
		const cappedRes = await extractOutline({
			numPages: 2,
			getOutline: async () => manyItems,
		} as unknown as PDFDocumentProxy);
		assert.equal(cappedRes.entries.length, OUTLINE_MAX_ENTRIES);
		assert.equal(cappedRes.truncated, true);

		// Cap at OUTLINE_MAX_DEPTH (6 -> levels 0..5)
		let deep: { title: string; dest: unknown; items: unknown[] } = { title: "L7", dest: [0], items: [] };
		for (let lv = OUTLINE_MAX_DEPTH; lv >= 0; lv--) {
			deep = { title: `L${lv}`, dest: [0], items: [deep] };
		}
		const deepRes = await extractOutline({
			numPages: 2,
			getOutline: async () => [deep],
		} as unknown as PDFDocumentProxy);
		assert.equal(deepRes.entries.length, OUTLINE_MAX_DEPTH);
		assert.equal(Math.max(...deepRes.entries.map((e) => e.level)), OUTLINE_MAX_DEPTH - 1);
		assert.equal(deepRes.truncated, true);
	});
});