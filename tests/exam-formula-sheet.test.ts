import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
	concatenateSheetMarkdown,
	examFormulaSheetRule,
	groupFormulaSheetsByCourse,
	isAutoPageSpec,
	isFormulaSheetId,
	parseAiLocatedPages,
	parsePdfPageSpec,
	sideChatExamFormulaRule,
} from "../src/core/contracts/formula-sheets.ts";
import { parseSettingsBody } from "../src/server/settings-body.ts";

describe("parsePdfPageSpec", () => {
	it("defaults empty spec to last 2 pages (or 1 for single-page PDF)", () => {
		assert.deepEqual(parsePdfPageSpec("", 10), { ok: true, pages: [9, 10] });
		assert.deepEqual(parsePdfPageSpec("  ", 1), { ok: true, pages: [1] });
	});

	it("parses trailing page specs in English, Chinese, and shorthand", () => {
		assert.deepEqual(parsePdfPageSpec("last 3", 12), { ok: true, pages: [10, 11, 12] });
		assert.deepEqual(parsePdfPageSpec("最后2页", 12), { ok: true, pages: [11, 12] });
		assert.deepEqual(parsePdfPageSpec("-2", 8), { ok: true, pages: [7, 8] });
	});

	it("parses explicit page lists and ranges sorted and deduplicated", () => {
		assert.deepEqual(parsePdfPageSpec("12-14, 10, 13", 15), { ok: true, pages: [10, 12, 13, 14] });
	});

	it("rejects out-of-bounds and oversized selections", () => {
		assert.equal(parsePdfPageSpec("15-16", 12).ok, false);
		assert.equal(parsePdfPageSpec("all", 20).ok, false);
		assert.equal(parsePdfPageSpec("abc", 10).ok, false);
	});
});

describe("parseAiLocatedPages (AI visual PDF page locator)", () => {
	it("recognizes auto specs", () => {
		assert.equal(isAutoPageSpec(""), true);
		assert.equal(isAutoPageSpec("auto"), true);
		assert.equal(isAutoPageSpec("ai"), true);
		assert.equal(isAutoPageSpec("自动"), true);
		assert.equal(isAutoPageSpec("11-12"), false);
	});

	it("parses clean JSON, fenced JSON, and prose-wrapped JSON while filtering bounds", () => {
		assert.deepEqual(
			parseAiLocatedPages('{"formulaPages": [12, 11, 11, 99, 0], "summary": "Appendix formula sheet"}', 14),
			{ pages: [11, 12], summary: "Appendix formula sheet" },
		);
		assert.deepEqual(
			parseAiLocatedPages("```json\n{\"formulaPages\": [1, 2]}\n```", 10),
			{ pages: [1, 2] },
		);
		assert.deepEqual(
			parseAiLocatedPages("Here are the pages:\n{\"pages\": [\"7\", 8], \"summary\": \"Laplace table\"}", 10),
			{ pages: [7, 8], summary: "Laplace table" },
		);
	});

	it("accepts empty formulaPages when a PDF has no formula sheet", () => {
		assert.deepEqual(
			parseAiLocatedPages('{"formulaPages": [], "summary": "Questions only"}', 8),
			{ pages: [], summary: "Questions only" },
		);
	});

	it("falls back to bare integer array and throws on garbage", () => {
		assert.deepEqual(parseAiLocatedPages("[3, 4]", 6), { pages: [3, 4] });
		assert.throws(() => parseAiLocatedPages("no numbers or json here", 6));
	});
});

describe("examFormulaSheetRule & sideChatExamFormulaRule", () => {
	const sampleSheet = {
		title: "Probability Final Formula Sheet",
		course: "Probability & Statistics",
		markdown: "### Discrete Distributions\n$$P(X=k) = \\frac{\\lambda^k}{k!} e^{-\\lambda}$$",
	};

	it("includes strict exam rules and verbatim sheet body for main agents", () => {
		const rule = examFormulaSheetRule(sampleSheet);
		assert.match(rule, /Official Exam Formula Sheet Mode/);
		assert.match(rule, /No Narrowed Formula Hints/);
		assert.match(rule, /Strict Anti-Leakage Before Submission/);
		assert.match(rule, /In-sheet/);
		assert.match(rule, /Out-of-sheet/);
		assert.match(rule, /\\lambda\^k/);
	});

	it("builds anti-leakage side-chat guardrail with sheet body", () => {
		const rule = sideChatExamFormulaRule(sampleSheet);
		assert.match(rule, /Side Questions/);
		assert.match(rule, /NEVER.*leak out-of-sheet formulas/i);
		assert.match(rule, /Probability Final Formula Sheet/);
	});
});

describe("parseSettingsBody with formulaSheetId", () => {
	it("accepts valid formulaSheetId and rejects path traversal", () => {
		const ok = parseSettingsBody({ formulaSheetId: "prob-final-a1b2c3d4" });
		assert.equal(ok.ok, true);
		if (ok.ok) assert.equal(ok.settings.formulaSheetId, "prob-final-a1b2c3d4");

		const bad = parseSettingsBody({ formulaSheetId: "../secrets" });
		assert.equal(bad.ok, false);
		assert.equal(isFormulaSheetId("../secrets"), false);
		assert.equal(isFormulaSheetId("valid_sheet-1"), true);
	});

	it("clears formulaSheetId when empty string is sent", () => {
		const cleared = parseSettingsBody({ formulaSheetId: "" });
		assert.equal(cleared.ok, true);
		if (cleared.ok) assert.equal(cleared.settings.formulaSheetId, undefined);
	});
});

describe("formulaSheetStore disk persistence", async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-formula-sheets-test-"));
	process.env.LH_DATA_DIR = tmpDir;
	const { formulaSheetStore } = await import("../src/store/formula-sheets.ts");

	after(() => {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it("creates, updates, attaches pages, records must-memorize items, and deletes", () => {
		const created = formulaSheetStore.createSheet({
			title: "Signals & Systems Final Sheet",
			course: "Signals & Systems",
			markdown: "$$X(s) = \\int_0^\\infty x(t) e^{-st}\\,dt$$",
		});
		assert.ok(isFormulaSheetId(created.id));
		assert.equal(formulaSheetStore.listSummaries().length, 1);

		const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const addedPage = formulaSheetStore.addPageImage(created.id, {
			bytes: pngBytes,
			mimeType: "image/png",
			label: "exam.pdf · P.12",
			sourcePage: 12,
		});
		assert.ok(addedPage);
		assert.equal(addedPage.sheet.pages.length, 1);
		const imgInfo = formulaSheetStore.getPageImage(created.id, addedPage.page.id);
		assert.ok(imgInfo && fs.existsSync(imgInfo.filePath));

		const addedMem = formulaSheetStore.addMustMemorize(created.id, {
			title: "Laplace Initial Value Theorem",
			formula: "$$f(0^+) = \\lim_{s\\to\\infty} sF(s)$$",
			note: "Only the transform definition is printed on the sheet.",
		});
		assert.ok(addedMem);
		assert.equal(addedMem.sheet.mustMemorize.length, 1);

		const reloaded = formulaSheetStore.getSheet(created.id);
		assert.ok(reloaded);
		assert.equal(reloaded.pages.length, 1);
		assert.equal(reloaded.mustMemorize.length, 1);

		const afterDelMem = formulaSheetStore.deleteMustMemorize(created.id, addedMem.item.id);
		assert.equal(afterDelMem?.mustMemorize.length, 0);

		const afterDelPage = formulaSheetStore.deletePageImage(created.id, addedPage.page.id);
		assert.equal(afterDelPage?.pages.length, 0);

		assert.equal(formulaSheetStore.deleteSheet(created.id), true);
		assert.equal(formulaSheetStore.getSheet(created.id), null);
	});

	it("groups sheets by course and merges multiple sheets with SHA-256 page & must-memorize dedup", () => {
		const s1 = formulaSheetStore.createSheet({
			title: "2023 Signals Final",
			course: "Signals & Systems",
			markdown: "$$X(\\omega) = \\int x(t)e^{-j\\omega t}dt$$",
		});
		const s2 = formulaSheetStore.createSheet({
			title: "2024 Signals Final",
			course: "Signals & Systems",
			markdown: "$$H(s) = Y(s)/X(s)$$",
		});
		const s3 = formulaSheetStore.createSheet({
			title: "Probability Standalone",
			markdown: "$$E[X]=\\mu$$",
		});

		const grouped = groupFormulaSheetsByCourse(formulaSheetStore.listSummaries());
		assert.equal(grouped.length, 2);
		assert.equal(grouped[0]!.course, "Signals & Systems");
		assert.equal(grouped[0]!.sheets.length, 2);
		assert.equal(grouped[1]!.uncategorized, true);
		assert.equal(grouped[1]!.sheets.length, 1);

		const sameImg = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
		const diffImg = Buffer.from([0x89, 0x50, 0x4e, 0x47, 5, 6, 7, 8]);
		formulaSheetStore.addPageImage(s1.id, { bytes: sameImg, mimeType: "image/png", label: "P.11" });
		formulaSheetStore.addPageImage(s2.id, { bytes: sameImg, mimeType: "image/png", label: "P.11 dup" });
		formulaSheetStore.addPageImage(s2.id, { bytes: diffImg, mimeType: "image/png", label: "P.12" });

		formulaSheetStore.addMustMemorize(s1.id, { formula: "$$f(0^+)=\\lim_{s\\to\\infty} sF(s)$$" });
		formulaSheetStore.addMustMemorize(s2.id, { formula: "$$f(0^+)=\\lim_{s\\to\\infty} sF(s)$$" });
		formulaSheetStore.addMustMemorize(s2.id, { formula: "$$f(\\infty)=\\lim_{s\\to 0} sF(s)$$" });

		const concat = concatenateSheetMarkdown([
			{ title: s1.title, markdown: s1.markdown },
			{ title: s2.title, markdown: s2.markdown },
		]);
		assert.match(concat, /## 2023 Signals Final/);
		assert.match(concat, /## 2024 Signals Final/);

		const { sheet: merged, mergedCount } = formulaSheetStore.mergeSheets({
			sourceIds: [s1.id, s2.id],
			title: "Signals & Systems · Merged Formula Sheet",
			course: "Signals & Systems",
			markdown: concat,
			deleteSources: true,
		});
		assert.equal(mergedCount, 2);
		assert.equal(merged.course, "Signals & Systems");
		assert.equal(merged.pages.length, 2);
		assert.equal(merged.mustMemorize.length, 2);
		assert.equal(formulaSheetStore.getSheet(s1.id), null);
		assert.equal(formulaSheetStore.getSheet(s2.id), null);

		formulaSheetStore.deleteSheet(merged.id);
		formulaSheetStore.deleteSheet(s3.id);
	});

	it("batch-updates course and batch-deletes sheets cleanly", () => {
		const a = formulaSheetStore.createSheet({ title: "ED 2021", markdown: "A" });
		const b = formulaSheetStore.createSheet({ title: "ED 2022", markdown: "B" });
		const c = formulaSheetStore.createSheet({ title: "ED 2023", markdown: "C" });

		const recategorized = formulaSheetStore.updateSheetsCourse([a.id, b.id, "invalid/../id"], "Electronic Devices");
		assert.equal(recategorized.length, 2);
		assert.equal(formulaSheetStore.getSheet(a.id)?.course, "Electronic Devices");
		assert.equal(formulaSheetStore.getSheet(b.id)?.course, "Electronic Devices");
		assert.equal(formulaSheetStore.getSheet(c.id)?.course, undefined);

		const deleted = formulaSheetStore.deleteSheets([a.id, b.id, a.id, "nonexistent-sheet"]);
		assert.deepEqual(deleted, [a.id, b.id]);
		assert.equal(formulaSheetStore.getSheet(a.id), null);
		assert.equal(formulaSheetStore.getSheet(b.id), null);
		assert.ok(formulaSheetStore.getSheet(c.id));

		formulaSheetStore.deleteSheet(c.id);
	});
});
