import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
	createPractice, deletePractice, getPractice, listPractice, practiceDeps, practiceIdle, retakePractice, retryPractice,
	stagePracticeUpload, submitPracticeAnswers, submitPracticeWork, PracticeInputError, PracticeSetupError,
} from "../src/server/practice.ts";
import { defaultPracticeConfig, type PracticeConfig, type PracticeProblem } from "../src/core/practice.ts";
import { writePracticeSet, newPracticeId } from "../src/store/practice.ts";
import { forgetOwnChecks, ownToolsDeps } from "../src/server/own-tools.ts";

const original = { ...practiceDeps };
let root = "";
const usage = { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0]);

const problems: PracticeProblem[] = [
	{ n: 1, type: "mc", title: "Pick", points: 1, statement: "Which?", choices: ["a", "b", "c"], answer: { choices: [1] }, solution: ["b"], claims: ["c1"] },
	{ n: 2, type: "short", title: "Value", points: 1, statement: "Find $x$.", answer: { text: "2" }, solution: ["Solve.", "So $x=2$."], claims: [] },
];
const config = (over: Partial<PracticeConfig> = {}): PracticeConfig => ({ ...defaultPracticeConfig("quiz"), problems: 2, types: ["mc", "short"], topics: [{ label: "Algebra", claimIds: ["c1"] }], ...over });
const fakeEngine = (image = true) => ({ model: { input: image ? ["text", "image"] : ["text"] } }) as never;

let writes: { repair?: unknown; claims: unknown[] }[] = [];
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-practice-srv-"));
	writes = [];
	Object.assign(practiceDeps, {
		root: () => root,
		engine: () => fakeEngine(),
		claims: (ids: readonly string[]) => ids.map((id) => ({ id, name: id, statement: `${id} holds` })),
		write: async (input: { repair?: unknown; claims: unknown[]; onStep?: (u: typeof usage, m: string) => void }) => {
			writes.push({ repair: input.repair, claims: input.claims });
			input.onStep?.(usage, "anthropic:claude-opus-5-5");
			return { title: "Quiz: Algebra", problems };
		},
		compile: async (dir: string) => { fs.writeFileSync(path.join(dir, "set.pdf"), "%PDF-1.7"); return { ok: true, pdf: path.join(dir, "set.pdf") }; },
		pdfPageCount: async () => 2,
		renderPage: async () => PNG,
		setup: () => ({ stage: "ready", percent: 100, failure: null }),
	});
});
afterEach(() => { Object.assign(practiceDeps, original); });

test("create → ready: problems, the .tex, the PDF, the writer's usage, the linked claims", async () => {
	const set = createPractice(config());
	assert.equal(set.status, "generating");
	await practiceIdle(set.id);
	const done = getPractice(set.id)!;
	assert.equal(done.status, "ready");
	assert.equal(done.title, "Quiz: Algebra");
	assert.equal(done.problems.length, 2);
	assert.equal(done.usage.write?.steps, 1);
	assert.equal(done.models?.write, "anthropic:claude-opus-5-5");
	assert.ok(fs.existsSync(path.join(root, set.id, "set.tex")));
	assert.deepEqual(writes[0]!.claims, [{ id: "c1", name: "c1", statement: "c1 holds" }]);
	assert.equal(listPractice()[0]!.id, set.id);
});

test("while TeX isn't ready, creating a set is refused before any model is called", () => {
	practiceDeps.setup = () => ({ stage: "setting-up", percent: 40, failure: null });
	assert.throws(() => createPractice(config()), (e: Error) => e instanceof PracticeSetupError && e.message === "LaTeX is still being set up (40%). Try again in a minute.");
	practiceDeps.setup = () => ({ stage: "failed", percent: 0, failure: "No internet connection." });
	assert.throws(() => createPractice(config()), /No internet connection\./);
	assert.equal(writes.length, 0);
	assert.equal(listPractice().length, 0, "nothing is saved");
});

test("a compile failure gets one repair round; a second failure fails the set with the log line", async () => {
	let compiles = 0;
	practiceDeps.compile = async (dir) => (++compiles === 1 ? { ok: false, error: "! Undefined control sequence.\nl.9 $\\foo$", log: "x" } : { ok: true, pdf: path.join(dir, "set.pdf") });
	const a = createPractice(config());
	await practiceIdle(a.id);
	assert.equal(getPractice(a.id)!.status, "ready");
	assert.match(String((writes[1]!.repair as { error: string }).error), /Undefined control sequence/);

	practiceDeps.compile = async () => ({ ok: false, error: "! Missing $ inserted.", log: "x" });
	const b = createPractice(config());
	await practiceIdle(b.id);
	const failed = getPractice(b.id)!;
	assert.equal(failed.status, "failed");
	assert.match(failed.error!.message, /Couldn't typeset the PDF: ! Missing \$ inserted\./);
	assert.equal(failed.error!.during, "generating");
});

test("your own LaTeX that stopped working fails the set before any model is called", async () => {
	const saved = { ...ownToolsDeps };
	Object.assign(ownToolsDeps, { active: () => true, saved: () => ({ latex: path.join(root, "uninstalled-texbin") }) });
	forgetOwnChecks();
	try {
		const set = createPractice(config());
		await practiceIdle(set.id);
		const done = getPractice(set.id)!;
		assert.equal(done.status, "failed");
		assert.equal(done.error?.message, "Your LaTeX no longer works: not found");
		assert.deepEqual(writes, [], "the writer never ran");
	} finally {
		Object.assign(ownToolsDeps, saved);
	}
});

test("no Main model: the set fails with where to set one, and Try again regenerates", async () => {
	practiceDeps.engine = () => undefined;
	const set = createPractice(config());
	await practiceIdle(set.id);
	assert.match(getPractice(set.id)!.error!.message, /Set a Main model/);
	practiceDeps.engine = () => fakeEngine();
	assert.equal(retryPractice(set.id)!.status, "generating");
	await practiceIdle(set.id);
	assert.equal(getPractice(set.id)!.status, "ready");
});

test("a set left mid-run by a restart reads as interrupted", () => {
	const id = newPracticeId();
	writePracticeSet({ version: 1, id, title: "t", kind: "quiz", createdAt: "", updatedAt: "", config: config(), status: "grading", problems, usage: {} }, root);
	const set = getPractice(id)!;
	assert.equal(set.status, "failed");
	assert.deepEqual(set.error, { message: "Interrupted. Try again.", during: "grading" });
});

test("typed answers: choices are scored here, the rest by the grader; missing grades count as no work", async () => {
	const set = createPractice(config());
	await practiceIdle(set.id);
	let graded: { problem: PracticeProblem; work: string }[] = [];
	practiceDeps.grade = async ({ items }) => { graded = [...items]; return [{ problem: 2, score: 0.5, wrong: "You stopped at step 1.", missedStep: 2 }]; };
	submitPracticeAnswers(set.id, { 1: { choices: [0] }, 2: { text: "x = 3" }, 9: { text: "ignored" } });
	await practiceIdle(set.id);
	const done = getPractice(set.id)!;
	assert.equal(done.status, "graded");
	assert.deepEqual(graded.map((i) => [i.problem.n, i.work]), [[2, "x = 3"]]);
	assert.deepEqual(done.results!.questions.map((q) => [q.n, q.score, q.wrong, q.missedStep]), [[1, 0, "The right answer is B.", undefined], [2, 0.5, "You stopped at step 1.", 2]]);
	assert.equal(done.results!.score, 0.5);
	assert.equal(done.results!.total, 2);

	practiceDeps.grade = async () => [];
	submitPracticeAnswers(set.id, { 1: { choices: [1] } });
	await practiceIdle(set.id);
	const again = getPractice(set.id)!;
	assert.deepEqual(again.results!.questions.map((q) => [q.score, q.wrong ?? null]), [[1, null], [0, "No work found for this problem."]]);
});

test("uploaded work: every page is read in order, work is located, then graded", async () => {
	const set = createPractice(config());
	await practiceIdle(set.id);
	const pdf = await stagePracticeUpload("GoodNotes export.pdf", Buffer.from("%PDF-1.7 fake"));
	const photo = await stagePracticeUpload("photo.png", PNG);
	assert.equal(pdf.pages, 2);
	const seen: string[] = [];
	practiceDeps.readPage = async ({ label }) => {
		seen.push(label);
		return label === "page 1 of 3" ? [{ problem: 1, text: "B", box: { x: 0.1, y: 0.1, width: 0.5, height: 0.2 } }] : label === "page 3 of 3" ? [{ problem: 2, text: "$x = 2$", box: { x: 0, y: 0.5, width: 1, height: 0.3 } }] : [];
	};
	practiceDeps.grade = async ({ items }) => items.map((i) => ({ problem: i.problem.n, score: i.problem.points }));
	submitPracticeWork(set.id, [pdf, photo]);
	await practiceIdle(set.id);
	const done = getPractice(set.id)!;
	assert.deepEqual(seen, ["page 1 of 3", "page 2 of 3", "page 3 of 3"]);
	assert.equal(done.status, "graded");
	assert.deepEqual(done.results!.questions.map((q) => [q.n, q.score, q.where?.file, q.where?.page]), [[1, 1, 0, 1], [2, 1, 1, 1]]);
	assert.ok(fs.existsSync(path.join(root, set.id, "pages", "0-1.png")), "rendered pages are cached");
});

test("a Vision model that can't see images fails grading with what to change", async () => {
	const set = createPractice(config());
	await practiceIdle(set.id);
	practiceDeps.engine = (role) => (role === "pdfReader" ? fakeEngine(false) : fakeEngine());
	submitPracticeWork(set.id, [await stagePracticeUpload("p.png", PNG)]);
	await practiceIdle(set.id);
	assert.match(getPractice(set.id)!.error!.message, /can't read images/);
});

test("uploads are checked: kind, size, pages", async () => {
	await assert.rejects(stagePracticeUpload("x.exe", Buffer.from("MZ")), PracticeInputError);
	await assert.rejects(stagePracticeUpload("x.pdf", Buffer.alloc(0)), /empty/);
	const set = createPractice(config());
	await practiceIdle(set.id);
	practiceDeps.pdfPageCount = async () => 31;
	const big = await stagePracticeUpload("big.pdf", Buffer.from("%PDF-1.7"));
	assert.throws(() => submitPracticeWork(set.id, [big]), /most it reads is 30/);
});

test("retake: same settings with the old titles to avoid; deleting mid-run never brings a set back", async () => {
	const notes = await stagePracticeUpload("notes.md", Buffer.from("# Notes"));
	const set = createPractice(config({ scope: [notes] }));
	await practiceIdle(set.id);
	const next = retakePractice(set.id)!;
	assert.notEqual(next.id, set.id);
	assert.deepEqual(next.config.avoid, ["Pick", "Value"]);
	assert.equal(next.config.scope.length, 1, "the notes are copied for the new set");
	assert.equal(deletePractice(next.id), true);
	await practiceIdle(next.id);
	assert.equal(getPractice(next.id), null);
	assert.equal(fs.existsSync(path.join(root, next.id)), false);
});

test("work boxes get a small margin and stay on the page", async () => {
	const { paddedBox } = await import("../src/server/practice.ts");
	assert.deepEqual(paddedBox({ x: 0.5, y: 0.5, width: 0.2, height: 0.1 }, 0.01), { x: 0.49, y: 0.49, width: 0.22, height: 0.12000000000000001 });
	const edge = paddedBox({ x: 0, y: 0.95, width: 1, height: 0.05 });
	assert.equal(edge.x, 0);
	assert.ok(edge.y + edge.height <= 1 && edge.x + edge.width <= 1);
});
