import React, { act } from "react";
(globalThis as { React?: typeof React }).React = React;
import assert from "node:assert/strict";
import { katexMatrixRows } from "./katex-html-fixture.ts";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { QuestionDock } from "../components/question-dock.tsx";
import { AnsweredCard } from "../components/answered-card.tsx";
import { newAnswerResult, type QuestionAnswerData } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });

test("actual select → submit → saved result → historical Why uses source data and presentation-only recovery", async () => {
	const question = String.raw`Find $\\nabla f$ for $\begin{pmatrix}a&b\\c&d\end{pmatrix}$.`;
	const label = String.raw`$\\nabla f$`;
	const explanation = String.raw`First paragraph.\n\nThe matrix is $\begin{pmatrix}p&q\\r&s\end{pmatrix}$ and $\\nabla f$ is its gradient.`;
	const input = { question, options: [{ label }, { label: "no" }], correctAnswer: label, explanation };
	const before = structuredClone(input);
	let answer: QuestionAnswerData | undefined;
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	try {
		await act(async () => root.render(<QuestionDock toolName="probe" toolCallId="interactive_source" input={input} expanded
			dictationClaim={false} onExpand={() => {}} onSubmit={a => { answer = a; }} />));
		assert.equal(katexMatrixRows(host), 2, "the live matrix retains two rows");
		const choice = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(button => button.querySelector(".katex"))!;
		assert.ok(choice);
		await act(async () => choice.click());
		assert.equal(choice.getAttribute("aria-checked"), "true");
		const submit = [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes("Submit answer"))!;
		assert.equal(submit.disabled, false);
		// linkedom does not implement the browser's default button→form
		// action; dispatch its native submit event through React instead.
		await act(async () => submit.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		assert.ok(answer);
		assert.equal(answer.questionText, question);
		assert.equal(answer.explanation, explanation);
		assert.equal(answer.answers[0]!.value, label, "display recovery must not alter the submitted identity");
		assert.equal(answer.answers[0]!.label, label);
		assert.equal(answer.correct, true);
		const persisted = JSON.parse(JSON.stringify(newAnswerResult("interactive_source", "probe", answer)));
		assert.deepEqual(persisted.details, JSON.parse(JSON.stringify(answer)));
		assert.equal(persisted.details.explanation, explanation);
		const saved = structuredClone(persisted.details);
		await act(async () => root.render(<AnsweredCard answer={persisted.details} input={input} />));
		const why = [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Why")!;
		await act(async () => why.click());
		assert.equal(katexMatrixRows(host), 4, "question and revealed explanation retain their rows");
		const paragraphs = host.querySelectorAll('[data-testid="tucked-explanation"] p');
		assert.equal(paragraphs.length, 2, "recovered paragraphs remain distinct in Why");
		assert.ok(paragraphs[0]!.parentElement!.classList.contains("[&>p:first-child]:inline"));
		assert.ok(!paragraphs[0]!.parentElement!.classList.contains("[&_p]:inline"));
		const annotations = [...host.querySelectorAll('.katex[data-tex]')].map(n => n.getAttribute('data-tex'));
		assert.equal(annotations.filter(t => t === String.raw`\nabla f`).length, 3);
		assert.deepEqual(persisted.details, saved);
		assert.deepEqual(input, before);
	} finally { await act(async () => root.unmount()); host.remove(); }
});

test("half-open quiz option survives pending, selection, saving and the answered card (#398)", async () => {
	const label = "(-∞, -2) ∪ [3, ∞)";
	const input = { question: "Which interval is the solution?", options: [{ label, value: "right" }, { label: "None", value: "wrong" }], correctAnswer: "right", explanation: "The endpoints are excluded." };
	const before = structuredClone(input);
	let answer: QuestionAnswerData | undefined;
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	try {
		await act(async () => root.render(<QuestionDock toolName="quiz" toolCallId="interval_quiz" input={input} expanded
			dictationClaim={false} onExpand={() => {}} onSubmit={a => { answer = a; }} />));
		const choice = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(button => button.querySelector(".lh-prose")?.textContent === label);
		assert.ok(choice, "the original interval text is visible before submission");
		await act(async () => choice.click());
		const submit = [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes("Submit answer"))!;
		assert.equal(submit.disabled, false);
		await act(async () => submit.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		assert.ok(answer);
		assert.equal(answer.correct, true);
		assert.equal(answer.answers[0]!.value, "right");
		assert.equal(answer.answers[0]!.label, label);
		const persisted = JSON.parse(JSON.stringify(newAnswerResult("interval_quiz", "quiz", answer)));
		const saved = structuredClone(persisted.details);
		await act(async () => root.render(<AnsweredCard answer={persisted.details} input={input} />));
		assert.ok([...host.querySelectorAll('[data-answered-option-label]')].some(option => option.textContent === label));
		assert.deepEqual(persisted.details, saved);
		assert.deepEqual(input, before);
	} finally { await act(async () => root.unmount()); host.remove(); }
});

test("committed-answer reveals keep the first paragraph inline without flattening later paragraphs", async () => {
	const committed = String.raw`First paragraph.\n\nSecond paragraph with $\\nabla f$ and $\nu$.`;
	const answer: QuestionAnswerData = { kind: "explain", questionText: "Explain the gradient.", answers: [], text: "Synthetic answer", committed, dontKnow: false, answeredAt: "2026-10-26T00:00:00.000Z" };
	const input = { question: answer.questionText, correctAnswer: committed };
	const before = structuredClone(answer);
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	try {
		await act(async () => root.render(<AnsweredCard answer={answer} input={input} />));
		const disclosure = host.querySelector('[data-testid="tucked-answer"]')!;
		const trigger = disclosure.querySelector<HTMLButtonElement>("button")!;
		assert.equal(trigger.getAttribute("aria-expanded"), "false");
		await act(async () => trigger.click());
		const paragraphs = disclosure.querySelectorAll("p");
		assert.equal(paragraphs.length, 2, "both committed-answer paragraphs stay distinct");
		assert.ok(paragraphs[0]!.parentElement!.classList.contains("[&>p:first-child]:inline"));
		assert.ok(!paragraphs[0]!.parentElement!.classList.contains("[&_p]:inline"));
		assert.equal(disclosure.querySelectorAll(".katex").length, 2);
		assert.equal(disclosure.querySelectorAll(".katex-error").length, 0);
		assert.deepEqual(answer, before);
	} finally { await act(async () => root.unmount()); host.remove(); }
});
