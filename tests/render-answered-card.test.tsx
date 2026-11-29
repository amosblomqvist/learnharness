/**
 * The answered card (Just Learn Things): green marks the correct answer, red
 * marks a wrong pick, no "Your answer" label, Correct / Incorrect / You
 * didn't know, the confidence label, and the explanation always visible.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AnsweredCard } from "../components/answered-card.tsx";
import type { QuestionAnswerData } from "../src/core/index.ts";

const options = [
	{ index: 1, label: "Bias" },
	{ index: 2, label: "Variance" },
	{ index: 3, label: "Curvature" },
];
function quiz(over: Partial<QuestionAnswerData>): QuestionAnswerData {
	return {
		kind: "quiz",
		questionText: "Which shrinks with batch size?",
		options,
		dontKnow: false,
		answers: [],
		correctIndices: [2],
		explanation: "Averaging shrinks the variance.",
		answeredAt: "2026-11-29T00:00:00.000Z",
		...over,
	};
}
const render = (a: QuestionAnswerData) => renderToStaticMarkup(<AnsweredCard answer={a} />);

describe("AnsweredCard", () => {
	it("a wrong pick is red with ×, the correct answer green with ✓, no 'Your answer'", () => {
		const html = render(quiz({ answers: [{ index: 1, label: "Bias", value: "bias" }], correct: false, confidence: 90 }));
		assert.match(html, /Incorrect/);
		assert.match(html, /data-answer-state="wrong"[^>]*border-bad/);
		assert.match(html, /data-answer-state="correct"[^>]*border-ok/);
		assert.match(html, />×</);
		assert.match(html, />✓</);
		assert.doesNotMatch(html, /Your answer/);
		assert.match(html, /You said <span[^>]*>Certain<\/span>/);
	});

	it("a right answer says Correct", () => {
		const html = render(quiz({ answers: [{ index: 2, label: "Variance", value: "var" }], correct: true, confidence: 70 }));
		assert.match(html, /text-ok">Correct</);
		assert.doesNotMatch(html, /Incorrect/);
		assert.match(html, /You said <span[^>]*>Fairly sure<\/span>/);
	});

	it("'I don't know' is neither right nor wrong, and still shows the correct answer", () => {
		const html = render(quiz({ dontKnow: true, correct: false }));
		assert.match(html, /You didn(&#x27;|')t know/);
		assert.doesNotMatch(html, />Correct</);
		assert.doesNotMatch(html, />Incorrect</);
		assert.match(html, /data-answer-state="correct"/);
	});

	it("the explanation is visible without a toggle", () => {
		const html = render(quiz({ answers: [{ index: 2, label: "Variance", value: "var" }], correct: true }));
		assert.match(html, /data-testid="answered-explanation"/);
		assert.match(html, /Averaging shrinks the variance/);
		assert.doesNotMatch(html, />Why</);
	});

	it("written answers show Your answer and the Reference answer", () => {
		const html = render({ kind: "explain", questionText: "Variance of a mean?", dontKnow: false, answers: [], text: "sigma squared over B", committed: "It is σ²/B.", answeredAt: "2026-11-29T00:00:00.000Z" });
		assert.match(html, /Your answer/);
		assert.match(html, /Reference answer/);
		assert.doesNotMatch(html, /Incorrect|Correct/);
	});
});
