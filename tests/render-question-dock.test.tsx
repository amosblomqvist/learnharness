import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { QuestionDock } from "../components/question-dock.tsx";
import type { QuestionAnswerData, QuizToolInput } from "../src/core/question-core.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
	KeyboardEvent: dom.window.KeyboardEvent ?? dom.window.Event,
	IS_REACT_ACT_ENVIRONMENT: true,
});
// linkedom has no layout: scrolling a walked row into view is a no-op here.
(dom.window.HTMLElement.prototype as unknown as { scrollIntoView(): void }).scrollIntoView = () => {};

const quiz = (multi = false): QuizToolInput => ({
	question: "Which shrinks with batch size?",
	options: [{ label: "Bias", value: "bias" }, { label: "Variance", value: "var" }, { label: "Curvature", value: "curv" }],
	correctAnswer: multi ? ["var", "curv"] : "var",
	explanation: "Averaging shrinks the variance.",
	...(multi ? { multiSelect: true } : {}),
} as QuizToolInput);

async function mount(input: QuizToolInput, onSubmit: (a: QuestionAnswerData) => void) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(
		<QuestionDock toolName="quiz" toolCallId="q1" input={input} expanded onExpand={() => {}} onSubmit={onSubmit} dictationClaim={false} />,
	));
	const press = async (key: string, target: EventTarget = document.body) => {
		await act(async () => {
			const e = new (globalThis as unknown as { KeyboardEvent: typeof Event }).KeyboardEvent("keydown", { bubbles: true, cancelable: true }) as KeyboardEvent;
			Object.defineProperty(e, "key", { value: key });
			target.dispatchEvent(e);
		});
	};
	const rows = () => [...host.querySelectorAll<HTMLElement>("[data-option-number]")].map((b) => b.closest("button")!);
	const checked = () => rows().map((r) => r.getAttribute("aria-checked") === "true");
	const cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
	return { host, press, rows, checked, cleanup };
}

test("answers are numbered and the number keys pick them", async () => {
	const ui = await mount(quiz(), () => {});
	try {
		assert.deepEqual(ui.rows().map((r) => r.querySelector("[data-option-number]")!.textContent), ["1", "2", "3"]);
		await ui.press("2");
		const picked = ui.checked();
		assert.equal(picked.filter(Boolean).length, 1);
		assert.equal(picked.indexOf(true), ui.rows().findIndex((r) => r.querySelector("[data-option-number]")!.textContent === "2"));
	} finally { await ui.cleanup(); }
});

test("digits typed in the Why field never pick an answer", async () => {
	const ui = await mount(quiz(), () => {});
	try {
		const field = ui.host.querySelector<HTMLElement>('[data-testid="thinking-field"] [role="textbox"]')!;
		assert.ok(field, "the Why field exists");
		Object.defineProperty(field, "isContentEditable", { value: true });
		await ui.press("2", field);
		assert.deepEqual(ui.checked(), [false, false, false]);
	} finally { await ui.cleanup(); }
});

test("three-way confidence: Guess on a 3-option quiz sends 44, above chance", async () => {
	let answer: QuestionAnswerData | undefined;
	const ui = await mount(quiz(), (a) => { answer = a; });
	try {
		const labels = [...ui.host.querySelectorAll('[data-testid="confidence-choice"] button')].map((b) => b.textContent);
		assert.deepEqual(labels, ["Guess", "Fairly sure", "Certain"]);
		await ui.press("1");
		await act(async () => { ui.host.querySelector<HTMLButtonElement>('[data-testid="confidence-guess"]')!.click(); });
		await ui.press("Enter");
		assert.ok(answer, "submitted");
		assert.equal((answer as { confidence?: number }).confidence, 44);
	} finally { await ui.cleanup(); }
});

test("select-all-that-apply keeps several answers and says so", async () => {
	const ui = await mount(quiz(true), () => {});
	try {
		assert.match(ui.host.textContent!, /Select all that apply/);
		await ui.press("1");
		await ui.press("3");
		assert.equal(ui.checked().filter(Boolean).length, 2);
	} finally { await ui.cleanup(); }
});

test("no PREDICT-style label sits above the question", async () => {
	const ui = await mount(quiz(), () => {});
	try {
		assert.doesNotMatch(ui.host.textContent!, /PREDICT|PREDICTION|CHECK YOUR|YOUR THINKING/);
		assert.match(ui.host.textContent!, /Submit ↵/);
	} finally { await ui.cleanup(); }
});
