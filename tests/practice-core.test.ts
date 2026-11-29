import assert from "node:assert/strict";
import { test } from "node:test";
import {
	clampScore, defaultPracticeConfig, distributePoints, escapeTexText, formatClock, mathTextToTex, parsePracticeConfig,
	practiceSubtitle, practiceTex, scoreChoice, scoreTone, splitMathText, timeLeftMs, validateProblems,
	type PracticeConfig, type PracticeProblem,
} from "../src/core/practice.ts";

const problem = (over: Partial<PracticeProblem> = {}): PracticeProblem => ({
	n: 1, type: "short", title: "T", points: 10, statement: "Find $x$.", answer: { text: "2" }, solution: ["Solve."], claims: [], ...over,
});

test("points: quizzes one each, exams split with the remainder at the end", () => {
	assert.deepEqual(distributePoints(null, 3), [1, 1, 1]);
	assert.deepEqual(distributePoints(100, 6), [16, 16, 17, 17, 17, 17]);
	assert.equal(distributePoints(100, 6).reduce((a, b) => a + b), 100);
});

test("choice scoring: MC all or nothing; select-all is right minus wrong over right, floored at 0", () => {
	const mc = problem({ type: "mc", points: 4, choices: ["a", "b", "c"], answer: { choices: [1] } });
	assert.equal(scoreChoice(mc, [1]), 4);
	assert.equal(scoreChoice(mc, [0]), 0);
	assert.equal(scoreChoice(mc, [0, 1]), 0, "picking two on MC is wrong");
	const multi = problem({ type: "multi", points: 6, choices: ["a", "b", "c", "d"], answer: { choices: [0, 2] } });
	assert.equal(scoreChoice(multi, [0, 2]), 6);
	assert.equal(scoreChoice(multi, [0]), 3);
	assert.equal(scoreChoice(multi, [0, 1]), 0);
	assert.equal(scoreChoice(multi, [1, 3]), 0);
	assert.equal(clampScore(3.26, 5), 3.5);
	assert.equal(clampScore(-1, 5), 0);
	assert.equal(clampScore(9, 5), 5);
});

test("tones: green is full marks, red is zero, nothing else colored", () => {
	assert.equal(scoreTone(15, 15), "full");
	assert.equal(scoreTone(0, 15), "zero");
	assert.equal(scoreTone(8, 15), "partial");
});

test("math text splits prose, inline and display math; escaped dollars stay prose", () => {
	assert.deepEqual(splitMathText("Cost \\$5 for $x^2$ and $$\\int f$$ done"), [
		{ kind: "text", value: "Cost $5 for " }, { kind: "inline", value: "x^2" }, { kind: "text", value: " and " },
		{ kind: "display", value: "\\int f" }, { kind: "text", value: " done" },
	]);
	assert.deepEqual(splitMathText("an unmatched $ stays"), [{ kind: "text", value: "an unmatched $ stays" }]);
});

test("TeX: prose specials are escaped, math is kept, bold and italic survive", () => {
	assert.equal(escapeTexText("50% of A & B_1 #3"), "50\\% of A \\& B\\_1 \\#3");
	assert.equal(escapeTexText("a **bold** and *it* word"), "a \\textbf{bold} and \\emph{it} word");
	assert.equal(mathTextToTex("Let $a_1 = 50\\%$.\n\nThen $$a_1^2$$"), "Let $a_1 = 50\\%$.\n\n\\par\nThen \n\\[a_1^2\\]\n");
});

test("the document has the title line, points on exams, lettered choices and answer space", () => {
	const config: PracticeConfig = { ...defaultPracticeConfig("exam"), problems: 2, totalPoints: 20, timeLimitMin: 30 };
	const tex = practiceTex({
		title: "SGD & friends", kind: "exam", config,
		problems: [problem({ n: 1, type: "mc", choices: ["$1$", "two"], answer: { choices: [0] } }), problem({ n: 2, type: "free" })],
	});
	assert.match(tex, /SGD \\& friends/);
	assert.match(tex, /2 problems, 20 points, 30 minutes\. Show all work\./);
	assert.match(tex, /\\textbf\{1\.\} \(10 points\)/);
	assert.match(tex, /label=\(\\Alph\*\)/);
	assert.match(tex, /\\vspace\{16em\}/);
	assert.ok(tex.trim().endsWith("\\end{document}"));
	assert.equal(practiceSubtitle({ kind: "quiz", problems: [], config: defaultPracticeConfig("quiz") }), "5 problems. Show all work.");
});

test("validation names the first thing to fix", () => {
	const config: PracticeConfig = { ...defaultPracticeConfig("exam"), problems: 2, totalPoints: 20, types: ["mc", "short"] };
	const ok = [problem({ n: 1 }), problem({ n: 2, type: "mc", choices: ["a", "b", "c"], answer: { choices: [2] } })];
	assert.equal(validateProblems(ok, config, new Set()), null);
	assert.match(validateProblems([ok[0]!], config)!, /exactly 2/);
	assert.match(validateProblems([ok[0]!, problem({ n: 2, type: "free" })], config)!, /not asked for/);
	assert.match(validateProblems([ok[0]!, problem({ n: 2, points: 5 })], config)!, /add up to 20/);
	assert.match(validateProblems([ok[0]!, problem({ n: 2, type: "mc", choices: ["a", "b", "c"], answer: { choices: [0, 1] } })], config)!, /exactly one/);
	assert.match(validateProblems([ok[0]!, problem({ n: 2, claims: ["nope"] })], config, new Set(["c1"]))!, /unknown claim id nope/);
});

test("config parsing: types and a topic or notes are required; numbers are clamped; quizzes have no points or timer", () => {
	assert.equal(parsePracticeConfig({ kind: "quiz", topics: [{ label: "x", claimIds: [] }], types: [] }).ok, false);
	assert.equal(parsePracticeConfig({ kind: "quiz", topics: [], types: ["mc"] }).ok, false);
	const r = parsePracticeConfig({ kind: "exam", topics: [{ label: " SGD ", claimIds: ["a", 3] }], types: ["free", "bogus"], problems: 99, totalPoints: 5, timeLimitMin: "" });
	assert.ok(r.ok);
	assert.deepEqual(r.config.topics, [{ label: "SGD", claimIds: ["a"] }]);
	assert.deepEqual(r.config.types, ["free"]);
	assert.equal(r.config.problems, 30);
	assert.equal(r.config.totalPoints, 10);
	assert.equal(r.config.timeLimitMin, null);
	assert.equal(r.config.scopeOnly, false, "no notes, nothing to stay inside");
	const q = parsePracticeConfig({ kind: "quiz", topics: [{ label: "x", claimIds: [] }], types: ["mc"], totalPoints: 50, timeLimitMin: 10 });
	assert.ok(q.ok);
	assert.equal(q.config.totalPoints, null);
	assert.equal(q.config.timeLimitMin, null);
});

test("exam clock", () => {
	const set = { config: { ...defaultPracticeConfig("exam"), timeLimitMin: 75 }, startedAt: new Date(0).toISOString() };
	assert.equal(timeLeftMs(set, 60_000), 74 * 60_000);
	assert.equal(timeLeftMs({ ...set, startedAt: undefined }, 0), null);
	assert.equal(formatClock(52 * 60_000 + 14_000), "52:14");
	assert.equal(formatClock(3_725_000), "1:02:05");
	assert.equal(formatClock(-5), "0:00");
});
