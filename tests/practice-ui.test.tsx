import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { mathTextHtml } from "../components/practice/math-text.tsx";
import { PaperView } from "../components/practice/paper-view.tsx";
import { matchSuggestions, topicSuggestions } from "../components/practice/topic-suggestions.ts";
import { generateBlocker } from "../components/practice/create-form.tsx";
import { practiceRowMeta } from "../components/practice/sidebar-practice.tsx";
import { practiceContinueMeta } from "../components/continue-meta.ts";
import { askOpening } from "../components/practice/results-view.tsx";
import { withPracticeUsage } from "../components/settings/usage-page.tsx";
import { costLabel } from "../components/practice/practice-screen.tsx";
import { filterPalette, paletteItems } from "../components/palette-items.ts";
import { buildGraphModel } from "../components/graph/graph-model.ts";
import { defaultPracticeConfig, type PracticeProblem } from "../src/core/index.ts";

(globalThis as Record<string, unknown>).React = React;

test("math text: paragraphs, inline and display math, bold; HTML is escaped", () => {
	const html = mathTextHtml("Let $x<1$ be **small**.\n\n$$\\int_0^1 x\\,dx$$ <script>");
	assert.equal((html.match(/<p>/g) ?? []).length, 2);
	assert.match(html, /<strong>small<\/strong>/);
	assert.match(html, /katex-display/);
	assert.match(html, /&lt;script&gt;/);
	assert.doesNotMatch(html, /<script>/);
});

test("the paper shows points on exams only, lettered options, and the select-all note", () => {
	const problems: PracticeProblem[] = [
		{ n: 1, type: "multi", title: "a", points: 15, statement: "Which hold for $f$?", choices: ["one", "two", "three"], answer: { choices: [0] }, solution: ["s"], claims: [] },
	];
	const render = (kind: "quiz" | "exam") => parseHTML(`<div>${renderToStaticMarkup(<PaperView set={{ title: "T", kind, problems, config: defaultPracticeConfig(kind) }} />)}</div>`).document.querySelector("[data-testid=practice-paper]")!.textContent!;
	const exam = render("exam");
	assert.match(exam, /15 pts/);
	assert.match(exam, /\(A\)one/);
	assert.match(exam, /Select all that apply\./);
	assert.doesNotMatch(render("quiz"), /pts/);
});

test("topic suggestions: fields, subfields, lessons and claims from the graph; matching skips chosen ones", () => {
	const model = buildGraphModel({
		propositions: [{ id: "a", name: "Chain rule", statement: "s", aliases: [], createdAt: "", provenance: [] }, { id: "b", name: "Bayes", statement: "s", aliases: [], createdAt: "", provenance: [] }],
		chains: [], sessions: { s1: "Calculus basics" }, fileSources: {}, nodeSessions: { a: ["s1"], b: ["s1"] },
	} as never, (c) => (c.id === "a" ? ["Mathematics", "Calculus"] : ["Mathematics", "Statistics"]));
	const all = topicSuggestions(model);
	assert.ok(all.some((s) => s.label === "Mathematics" && s.meta === "Field, 2 claims" && s.claimIds.length === 2));
	assert.ok(all.some((s) => s.label === "Calculus" && s.meta === "Subfield, 1 claim"));
	assert.ok(all.some((s) => s.label === "Calculus basics" && s.meta === "Lesson, 2 claims"));
	assert.ok(all.some((s) => s.label === "Chain rule" && s.meta === "Claim in Calculus" && s.claimIds[0] === "a"));
	assert.deepEqual(matchSuggestions(all, "calc", []).map((s) => s.label), ["Calculus", "Calculus basics"]);
	assert.deepEqual(matchSuggestions(all, "calc", ["calculus"]).map((s) => s.label), ["Calculus basics"]);
	assert.deepEqual(matchSuggestions(all, " ", []), []);
});

test("Generate needs a question type and a topic or notes", () => {
	assert.equal(generateBlocker({ types: [], topics: [{ label: "x", claimIds: [] }], scope: [] }), "Pick at least one");
	assert.equal(generateBlocker({ types: ["mc"], topics: [], scope: [] }), "Add a topic or notes");
	assert.equal(generateBlocker({ types: ["mc"], topics: [], scope: [{ id: "f_123456", name: "n.pdf", kind: "pdf", pages: 1, bytes: 1 }] }), null);
});

test("sidebar and Continue lines for sets", () => {
	assert.equal(practiceRowMeta({ status: "graded", score: 72.5, total: 100 }), "72.5/100");
	assert.equal(practiceRowMeta({ status: "generating", score: null, total: 5 }), "writing");
	assert.equal(practiceRowMeta({ status: "ready", score: null, total: 5 }), "to do");
	assert.equal(practiceContinueMeta({ status: "ready", kind: "exam" }), "Exam to hand in");
	assert.equal(practiceContinueMeta({ status: "graded", kind: "quiz" }), null, "graded sets are done");
});

test("Ask about this question carries the problem, the work and the feedback", () => {
	const p: PracticeProblem = { n: 2, type: "mc", title: "t", points: 1, statement: "Which is $c^2$?", choices: ["a", "b"], answer: { choices: [1] }, solution: ["s"], claims: [] };
	const text = askOpening("quiz", p, { n: 2, score: 0, points: 1, work: "Chose A", wrong: "The right answer is B." });
	assert.match(text, /^I got this wrong on a practice quiz/);
	assert.match(text, /Options: \(A\) a \(B\) b/);
	assert.match(text, /What I wrote: Chose A/);
	assert.match(text, /Feedback: The right answer is B\./);
});

test("Usage folds priced practice into the week and month; unpriced stays unpriced", () => {
	const now = new Date("2026-11-29T12:00:00Z");
	const base = { week: 1, month: 2, sessions: [] };
	const out = withPracticeUsage(base, [{ at: "2026-11-28T00:00:00Z", cost: 0.5, tokens: 100 }, { at: "2026-10-01T00:00:00Z", cost: 2, tokens: 10 }, { at: "2026-11-29T00:00:00Z", cost: null, tokens: 5 }], now);
	assert.equal(out.summary.week, 1.5);
	assert.equal(out.summary.month, 2.5);
	assert.deepEqual(out.row, { tokens: 115, cost: 2.5 });
	assert.deepEqual(withPracticeUsage(base, [], now).row, null);
	assert.equal(costLabel(null), null);
	assert.equal(costLabel(0.004), "<$0.01");
	assert.equal(costLabel(0.42), "$0.42");
});

test("the palette lists quizzes and exams with scores, and New quiz or exam", () => {
	const items = paletteItems({ chats: [], pathname: "/", practice: [{ id: "pr_1", title: "Quiz: Bayes", kind: "quiz", status: "graded", problems: 5, score: 4, total: 5, createdAt: "", updatedAt: "" }] });
	const practice = items.find((i) => i.id === "practice-pr_1")!;
	assert.equal(practice.group, "Practice");
	assert.equal(practice.meta, "4 / 5");
	assert.deepEqual(practice.effect, { kind: "navigate", href: "/practice/pr_1" });
	assert.ok(filterPalette(items, "quiz").some((i) => i.id === "new-practice"));
});
