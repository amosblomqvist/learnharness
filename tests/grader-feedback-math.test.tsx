import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AnswerAssistStrip, GraderFeedback } from "../components/answer-assist-strip.tsx";

const FEEDBACK = "你的 $U_{REF}=4/3\\,\\text{V}$ 和应有的值不一致；你填的 $60\\,\\text{k}\\Omega$ 看起来也把 $R_2$ 和 $R_1+R_2$ 弄混了。";

test("the grader's sentence renders its math like a hint, in the surrounding text's own size", () => {
	const html = renderToStaticMarkup(<GraderFeedback>{FEEDBACK}</GraderFeedback>);
	assert.equal((html.match(/class="katex"/g) ?? []).length, 4);
	assert(!html.includes("$U_{REF}"), "no raw TeX source left as text");
	assert.match(html, /\[font-size:inherit\]!/);
});

test("an earlier attempt's feedback goes through the same renderer", () => {
	const html = renderToStaticMarkup(<AnswerAssistStrip attempts={[{ answer: { text: "60k欧，4/3V" }, feedback: FEEDBACK, at: "2026-12-03T00:00:00Z" }]} />);
	const feedback = html.slice(html.indexOf('data-testid="challenge-attempt-feedback"'));
	assert.match(feedback, /class="katex"/);
	assert.match(feedback, /和应有的值不一致/);
});
