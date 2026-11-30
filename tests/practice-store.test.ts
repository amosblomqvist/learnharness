import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { claimFiles, deletePracticeSet, listPracticeSummaries, newPracticeId, practiceFilePath, readPracticeSet, sniffFileKind, stageUpload, sweepStagedUploads, writePracticeSet } from "../src/store/practice.ts";
import { compileTex, latexDeps, latexErrors } from "../src/server/latex.ts";
import { defaultPracticeConfig, type PracticeSet } from "../src/core/practice.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "jlt-practice-"));
const set = (id: string): PracticeSet => ({ version: 1, id, title: "Quiz", kind: "quiz", createdAt: new Date().toISOString(), updatedAt: "", config: defaultPracticeConfig(), status: "generating", problems: [], usage: {} });

test("sets round-trip, list newest first, and delete; bad ids never touch the disk", () => {
	const root = tmp();
	const a = newPracticeId(1), b = newPracticeId(2);
	writePracticeSet(set(a), root);
	writePracticeSet(set(b), root);
	assert.equal(readPracticeSet(a, root)?.title, "Quiz");
	assert.equal(listPracticeSummaries(root).length, 2);
	assert.equal(readPracticeSet("../etc", root), null);
	assert.throws(() => deletePracticeSet("../../x", root));
	assert.equal(deletePracticeSet(a, root), true);
	assert.equal(listPracticeSummaries(root).length, 1);
});

test("uploads: sniffed by content, staged, claimed into the set, swept when stale", () => {
	const root = tmp();
	assert.equal(sniffFileKind("x.pdf", Buffer.from("%PDF-1.7 ...")), "pdf");
	assert.equal(sniffFileKind("x.bin", Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2])), "image");
	assert.equal(sniffFileKind("x.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "image");
	assert.equal(sniffFileKind("notes.md", Buffer.from("# Notes $x$")), "text");
	assert.equal(sniffFileKind("evil.exe", Buffer.from("MZ...")), null);
	const file = stageUpload("../Lecture 7.pdf", Buffer.from("%PDF-1.7"), "pdf", 3, root);
	assert.equal(file.name, "Lecture 7.pdf");
	const id = newPracticeId();
	assert.ok(practiceFilePath(file, null, root));
	assert.deepEqual(claimFiles(id, [file, { ...file, id: "f_missing00" }], root).map((f) => f.id), [file.id]);
	assert.match(practiceFilePath(file, id, root)!, new RegExp(`${id}/files/`));
	stageUpload("old.md", Buffer.from("x"), "text", 1, root);
	assert.equal(sweepStagedUploads(0, root, Date.now() + 1000), 1);
});

test("latex errors are the ! lines with their line numbers", () => {
	assert.equal(latexErrors("ok\n! Undefined control sequence.\nl.12 $\\foo\nmore\n! Missing $ inserted."), "! Undefined control sequence.\nl.12 $\\foo\n! Missing $ inserted.");
});

test("no TeX installed (not Apple silicon): a message that says what to install", async () => {
	const original = { ...latexDeps };
	Object.assign(latexDeps, { supported: () => false, findLatexmk: () => null });
	try {
		const r = await compileTex(tmp());
		assert.equal(r.ok, false);
		assert.match((r as { error: string }).error, /Install MacTeX/);
	} finally { Object.assign(latexDeps, original); }
});

test("Apple silicon, TeX still being set up: says how far along it is", async () => {
	const original = { ...latexDeps };
	Object.assign(latexDeps, { supported: () => true, setup: () => ({ ready: false, percent: 42 }) });
	try {
		const r = await compileTex(tmp());
		assert.deepEqual(r, { ok: false, error: "LaTeX is still being set up (42%). Try again in a minute.", log: "" });
	} finally { Object.assign(latexDeps, original); }
});

test("Apple silicon, the runtime's latexmk missing: still setting up, never \"Install MacTeX\"", async () => {
	const original = { ...latexDeps };
	Object.assign(latexDeps, { supported: () => true, setup: () => ({ ready: true, percent: 100 }), findLatexmk: () => null });
	try {
		const r = await compileTex(tmp());
		assert.deepEqual(r, { ok: false, error: "LaTeX is still being set up (99%). Try again in a minute.", log: "" });
	} finally { Object.assign(latexDeps, original); }
});

test("compiles a document, and reports a broken one", { skip: latexDeps.findLatexmk() === null && "no latexmk here" }, async () => {
	// The runtime's TeX is installed (findLatexmk found it); don't wait for its status check.
	const original = latexDeps.setup;
	latexDeps.setup = () => ({ ready: true, percent: 100 });
	try {
		const dir = tmp();
		fs.writeFileSync(path.join(dir, "set.tex"), "\\documentclass{article}\\begin{document}Hi $x^2$\\end{document}\n");
		const good = await compileTex(dir);
		assert.equal(good.ok, true);
		fs.writeFileSync(path.join(dir, "set.tex"), "\\documentclass{article}\\begin{document}$\\notacommand$\\end{document}\n");
		const bad = await compileTex(dir);
		assert.equal(bad.ok, false);
		assert.match((bad as { error: string }).error, /Undefined control sequence/);
		assert.equal(fs.existsSync(path.join(dir, "set.pdf")), false, "the old PDF is gone");
	} finally { latexDeps.setup = original; }
});
