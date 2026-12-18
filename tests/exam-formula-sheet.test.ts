import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
	detectFormulaSheetPages,
	examFormulaSheetRule,
	isAutoPageSpec,
	isFormulaSheetId,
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

describe("detectFormulaSheetPages (automatic PDF formula-sheet detection)", () => {
	it("recognizes auto specs", () => {
		assert.equal(isAutoPageSpec(""), true);
		assert.equal(isAutoPageSpec("auto"), true);
		assert.equal(isAutoPageSpec("自动"), true);
		assert.equal(isAutoPageSpec("11-12"), false);
	});

	it("detects multi-page formula sheet at the back of an English exam", () => {
		const res = detectFormulaSheetPages([
			{ page: 1, text: "Final Exam\nAnswer all questions.\nQuestion 1 [10 marks]\nCalculate the derivative." },
			{ page: 2, text: "Question 2 [15 marks]\nProve that the series converges." },
			{ page: 3, text: "Formula Sheet\nLaplace Transform: F(s) = ∫ f(t) e^{-st} dt" },
			{ page: 4, text: "Common Integrals & Constants\n∫ e^{ax} dx = (1/a) e^{ax}\ne = 2.71828" },
		]);
		assert.equal(res.method, "heading");
		assert.deepEqual(res.pages, [3, 4]);
	});

	it("detects formula sheet placed at the front of a Chinese exam without pulling in questions", () => {
		const res = detectFormulaSheetPages([
			{ page: 1, text: "常用公式表\n傅里叶变换：X(ω) = ∫ x(t) e^{-jωt} dt\n卷积性质：x*h <-> X·H" },
			{ page: 2, text: "一、选择题（每题 3 分）\n1. 已知系统函数 H(s)..." },
			{ page: 3, text: "二、计算题（共 30 分）\n求系统零状态响应。" },
		]);
		assert.equal(res.method, "heading");
		assert.deepEqual(res.pages, [1]);
	});

	it("imports all pages for a standalone short formula-sheet PDF", () => {
		const res = detectFormulaSheetPages([
			{ page: 1, text: "Fourier pairs: rect(t) <-> sinc(f), cos(ω0 t) <-> π[δ(ω-ω0)+δ(ω+ω0)]" },
			{ page: 2, text: "Gaussian distribution: f(x) = 1/(σ√2π) exp(-(x-μ)^2/(2σ^2))" },
		]);
		assert.equal(res.method, "standalone");
		assert.deepEqual(res.pages, [1, 2]);
	});

	it("falls back to trailing 3 pages for scanned image-only exam PDFs", () => {
		const res = detectFormulaSheetPages(
			Array.from({ length: 10 }, (_, i) => ({ page: i + 1, text: "" })),
		);
		assert.equal(res.method, "scanned-fallback");
		assert.deepEqual(res.pages, [8, 9, 10]);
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
});
