import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AnsweredCard } from "../components/answered-card.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { buildAnswer, normalizeOptions, resolveCorrect, type QuizToolInput, type QuestionData } from "../src/core/question-core.ts";

const longCode = "resources | where type =~ 'microsoft.storage/storageaccounts' | where properties.allowSharedKeyAccess != false";
const input: QuizToolInput = {
	question: "Which query?", type: "check", nodeId: "query",
	options: [{ label: `\`${longCode}\``, value: "query" }, { label: "no", value: "no" }],
	correctAnswer: "query", explanation: "The first query.",
};

// A structural check, not a browser layout test: the flex item containing
// markdown must be allowed to shrink, so the existing inline-code scroller
// (rather than its enclosing card) can handle a too-wide span.
for (const toolName of ["quiz", "ask_user_question"] as const) {
	test(`${toolName}: the option containing long inline code can shrink`, () => {
		const html = renderToStaticMarkup(<QuestionDock toolName={toolName} toolCallId="q" input={input} expanded onExpand={() => {}} onSubmit={() => {}} />);
		const { document } = parseHTML(html);
		const row = [...document.querySelectorAll("button[data-kbdrow]")].find((el) => el.textContent?.includes(longCode));
		assert.ok(row);
		const label = row.lastElementChild!;
		assert.ok(label.classList.contains("min-w-0"));
		assert.equal(label.querySelector('[data-streamdown="inline-code"]')?.textContent, longCode);
	});
}

test("answered quiz: the same long code label can shrink after submission", () => {
	const options = normalizeOptions(input.options);
	const question: QuestionData = {
		id: "q", kind: "quiz", mode: "single-select", question: input.question, options,
		correctIndices: resolveCorrect(input.correctAnswer, options).indices,
		explanation: input.explanation, createdAt: new Date().toISOString(),
	};
	const answer = buildAnswer(question, { values: ["query"] });
	const { document } = parseHTML(renderToStaticMarkup(<AnsweredCard answer={answer} input={input} />));
	const label = [...document.querySelectorAll("[data-answered-option-label]")].find((el) => el.textContent?.includes(longCode));
	assert.ok(label);
	assert.ok(label.classList.contains("min-w-0"));
	assert.equal(label.querySelector('[data-streamdown="inline-code"]')?.textContent, longCode);
});
