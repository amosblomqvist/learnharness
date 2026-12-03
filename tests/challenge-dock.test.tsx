/**
 * The dock's half of numeric questions and challenges, against a fake
 * question helper: the numeric card (one-line answer + thinking, no
 * confidence, dictation into thinking, check-then-submit, ungraded on
 * failure), the challenge ladder (an attempt clears the selection, the
 * attempts strip, the third miss and Show answer submit, an unchanged typed
 * answer is blocked, a failed hint waits for Retry), the labels and the
 * reveal bar, and the frozen request on the plugin submission path.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { QuestionDock, QuestionDockBar, questionCardLabel } from "../components/question-dock.tsx";
import { CHALLENGE_HINT_UNAVAILABLE, type AnswerCheck, type DockAnswerAssist } from "../components/use-answer-assist.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { appendToPrimaryInput } from "../components/dictation.tsx";
import type { BuiltinSubmissionCapture } from "../components/plugin-submission-adapters.ts";
import { questionDisplayOptions, type GradeAnswer, type GradeOutcome, type QuestionAnswerData, type QuestionAssistEntry } from "../src/core/index.ts";

const MC = {
	type: "challenge", nodeId: "n1", question: "Which is continuous?",
	options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }, { label: "Gamma", value: "c" }],
	correctAnswer: "b", explanation: "Because.",
};
const FREE = { type: "challenge", nodeId: "n1", question: "Why does it settle?", correctAnswer: "Damping removes energy each cycle." };
const NUMERIC = { type: "check", nodeId: "n1", format: "numeric", question: "What is the divider output?", correctAnswer: "V = 5/3 V", finalAnswer: "1.67 V" };

let root: Root | undefined;
let cleanup: (() => void) | undefined;
function fixture() {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	Object.assign(dom.window, { getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, rangeCount: 0, removeAllRanges() {} }) });
	const globals = {
		React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
		MutationObserver: dom.window.MutationObserver, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	root = createRoot(dom.document.getElementById("root")!);
	cleanup = () => {
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	};
	return dom;
}
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; cleanup?.(); cleanup = undefined; });

const q = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T & HTMLElement>(selector);
const submitForm = () => act(async () => { q("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
const submitButton = () => q<HTMLButtonElement>('button[type="submit"]')!;
const type = (selector: string, text: string) => act(async () => {
	const editor = q(`${selector} [data-file-path-input]`)!;
	editor.textContent = text;
	editor.dispatchEvent(new window.Event("input", { bubbles: true }));
});
const pickValue = (input: typeof MC, value: string) => act(async () => {
	const index = questionDisplayOptions(input.options, "quiz", false, "q1").options.findIndex((o) => o.value === value);
	document.querySelectorAll<HTMLButtonElement>('[role="radio"]')[index]!.click();
});
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

/** A fake helper: answers checks from a queue, records what it was asked, keeps entries. */
function helper(responses: Array<AnswerCheck | ((req: { answer: GradeAnswer; thinking?: string }) => AnswerCheck)>, entries: QuestionAssistEntry[] = []) {
	const asked: Array<{ answer: GradeAnswer; thinking?: string }> = [];
	const state = { entries, ready: true, busy: false };
	const assist = (): DockAnswerAssist => ({
		entries: state.entries, ready: state.ready, busy: state.busy,
		check: async (req) => {
			asked.push(req);
			const next = responses.shift();
			const result = typeof next === "function" ? next(req) : next ?? { ok: false, error: "no response queued" };
			if (result.ok && result.outcome.entry) state.entries = [...state.entries, result.outcome.entry];
			return result;
		},
	});
	return { asked, state, assist };
}
let seq = 0;
const attemptEntry = (fields: Partial<QuestionAssistEntry>): QuestionAssistEntry => ({
	id: `e${seq}`, requestId: `r${seq}`, toolCallId: "q1", messageId: "a1", tool: "quiz", op: "grade", at: `2026-01-01T00:00:${String(seq++).padStart(2, "0")}Z`,
	grade: { correct: false, feedback: "" }, attempt: true, ...fields,
});
const ok = (outcome: GradeOutcome): AnswerCheck => ({ ok: true, outcome });

function Dock({ tool = "quiz", input, assist, onSubmit, onPrepare, expanded = true, reveal = false }: {
	tool?: "quiz" | "explain"; input: object; assist?: DockAnswerAssist; onSubmit?: (a: QuestionAnswerData) => void;
	onPrepare?: (capture: BuiltinSubmissionCapture) => void; expanded?: boolean; reveal?: boolean;
}) {
	return (
		<InteractionLayersProvider>
			<QuestionDock toolName={tool} toolCallId="q1" input={input as never} expanded={expanded} reveal={reveal} onExpand={() => {}} phase="teach"
				onSubmit={onSubmit ?? (() => {})} onPrepareSubmission={onPrepare} answerAssist={assist} />
		</InteractionLayersProvider>
	);
}
const render = (node: React.ReactNode) => act(async () => root!.render(node));

describe("labels", () => {
	it("Challenge and Numeric on the card; Explain and Check stay", () => {
		assert.equal(questionCardLabel("quiz", "quiz", "challenge"), "Challenge");
		assert.equal(questionCardLabel("explain", "explain", "challenge", "numeric"), "Challenge");
		assert.equal(questionCardLabel("explain", "explain", "check", "numeric"), "Numeric");
		assert.equal(questionCardLabel("explain", "explain", "check"), "Explain");
		assert.equal(questionCardLabel("quiz", "quiz", "check"), "Check");
		assert.equal(questionCardLabel("recall", "explain", undefined), "Recall");
	});
	it("a challenge's reveal bar reads Challenge problem; its collapsed strip reads Challenge", async () => {
		fixture();
		await render(<Dock input={MC} expanded={false} reveal />);
		assert.match(q("[data-testid='teach-check-reveal']")!.textContent!, /Challenge problem/);
		await render(<Dock input={MC} expanded={false} />);
		assert.match(q("[data-testid='question-dock-bar']")!.textContent!, /^Challenge/);
		await render(<Dock tool="explain" input={NUMERIC} expanded={false} />);
		assert.match(q("[data-testid='question-dock-bar']")!.textContent!, /^Numeric/);
		await render(<QuestionDockBar toolName="quiz" question="x" onExpand={() => {}} variant="reveal" />);
		assert.match(q("[data-testid='teach-check-reveal']")!.textContent!, /Check your understanding/);
	});
});

describe("a numeric question", () => {
	it("one-line answer and thinking, no confidence; Submit needs typed text", async () => {
		fixture();
		const h = helper([]);
		await render(<Dock tool="explain" input={NUMERIC} assist={h.assist()} />);
		assert.match(q("[data-question-part]")!.textContent!, /^Numeric/);
		assert.ok(q("[data-testid='numeric-answer-field'] [aria-multiline='false']"), "the answer is one line");
		assert.ok(q("[data-testid='thinking-field']"));
		assert.equal(q("[data-testid='confidence-slider']"), null);
		assert.equal(q("[data-testid='show-answer']"), null, "Show answer is a challenge's");
		assert.equal(submitButton().hasAttribute("disabled"), true);
		await type("[data-testid='thinking-field']", "only reasoning");
		assert.equal(submitButton().hasAttribute("disabled"), true, "thinking alone is not an answer");
		await type("[data-testid='numeric-answer-field']", "1.7 V");
		assert.equal(submitButton().hasAttribute("disabled"), false);
	});

	it("dictation goes into the thinking field, not the one-line answer", async () => {
		fixture();
		await render(<Dock tool="explain" input={NUMERIC} assist={helper([]).assist()} />);
		await act(async () => { appendToPrimaryInput("because five over three"); });
		assert.equal(q("[data-testid='thinking-field'] [data-file-path-input]")!.textContent, "because five over three");
		assert.equal(q("[data-testid='numeric-answer-field'] [data-file-path-input]")!.textContent, "");
	});

	it("checks first, then submits with the verdict and the grader's sentence; thinking rides along", async () => {
		fixture();
		const h = helper([ok({ correct: true, final: true, feedback: "Within 1%.", model: "m" })]);
		const submitted: QuestionAnswerData[] = [];
		await render(<Dock tool="explain" input={NUMERIC} assist={h.assist()} onSubmit={(a) => submitted.push(a)} />);
		await type("[data-testid='numeric-answer-field']", "1.7 V");
		await type("[data-testid='thinking-field']", "5 over 3");
		await submitForm();
		await flush();
		assert.deepEqual(h.asked, [{ answer: { text: "1.7 V" }, thinking: "5 over 3" }]);
		assert.equal(submitted.length, 1);
		assert.equal(submitted[0]!.correct, true);
		assert.deepEqual(submitted[0]!.assist, { grade: { correct: true, feedback: "Within 1%.", model: "m" } });
		assert.equal(submitted[0]!.text, "1.7 V");
		assert.equal(submitted[0]!.thinking, "5 over 3");
		assert.equal(submitted[0]!.format, "numeric");
	});

	it("a failed check submits anyway, ungraded", async () => {
		fixture();
		const h = helper([{ ok: false, error: "Couldn't check your answer — try again or show the answer." }]);
		const submitted: QuestionAnswerData[] = [];
		await render(<Dock tool="explain" input={NUMERIC} assist={h.assist()} onSubmit={(a) => submitted.push(a)} />);
		await type("[data-testid='numeric-answer-field']", "1.7 V");
		await submitForm();
		await flush();
		assert.equal(submitted.length, 1);
		assert.equal(submitted[0]!.correct, undefined);
		assert.ok(submitted[0]!.assist?.grade && "error" in submitted[0]!.assist.grade);
	});

	it("reads Checking… and holds the fields while the check runs", async () => {
		fixture();
		let release!: (value: AnswerCheck) => void;
		const pending = new Promise<AnswerCheck>((resolve) => { release = resolve; });
		const assist: DockAnswerAssist = { entries: [], ready: true, busy: false, check: () => pending };
		await render(<Dock tool="explain" input={NUMERIC} assist={assist} />);
		await type("[data-testid='numeric-answer-field']", "1.7 V");
		await submitForm();
		assert.equal(submitButton().textContent, "Checking…");
		assert.equal(submitButton().hasAttribute("disabled"), true);
		assert.equal(q("[data-testid='numeric-answer-field'] [data-file-path-input]")!.getAttribute("aria-readonly"), "true");
		await act(async () => { release({ ok: true, outcome: { correct: true, final: true, feedback: "ok" } }); });
		await flush();
	});

	it("Submit waits until the posing turn is saved", async () => {
		fixture();
		const h = helper([]);
		h.state.ready = false;
		await render(<Dock tool="explain" input={NUMERIC} assist={h.assist()} />);
		await type("[data-testid='numeric-answer-field']", "1.7 V");
		assert.equal(submitButton().hasAttribute("disabled"), true);
	});
});

describe("a multiple-choice challenge", () => {
	it("a wrong answer is not submitted: it is an attempt, the selection clears and the strip lists it", async () => {
		fixture();
		const wrong = attemptEntry({ answer: { answers: [{ index: 1, label: "x", value: "a" }] }, hint: "Test each option at the point." });
		const h = helper([ok({ correct: false, final: false, entry: wrong })]);
		const submitted: QuestionAnswerData[] = [];
		await render(<Dock input={MC} assist={h.assist()} onSubmit={(a) => submitted.push(a)} />);
		assert.match(q("[data-question-part]")!.textContent!, /^Challenge/);
		await pickValue(MC, "a");
		await submitForm();
		await flush();
		assert.equal(submitted.length, 0);
		assert.deepEqual(h.asked[0]!.answer, { values: ["a"], confidence: 50 });
		assert.equal(q('[role="radio"][aria-checked="true"]'), null, "the selection cleared");
		await render(<Dock input={MC} assist={h.assist()} onSubmit={(a) => submitted.push(a)} />);
		assert.equal(document.querySelectorAll("[data-testid='challenge-attempt']").length, 1);
		const strip = q("[data-testid='challenge-attempts']")!;
		assert.equal(strip.closest("[data-dock-scroll-area], [data-question-part], [data-question-options]"), null, "outside the adaptive layout's measured parts");
		assert.ok(strip.compareDocumentPosition(q("form")!) & 4, "between the question area and the form");
		assert.match(q("[data-testid='challenge-attempt']")!.textContent!, /Attempt 1.*not correct/);
		assert.match(q("[data-testid='challenge-attempt-hint']")!.textContent!, /Test each option at the point\./);
		// The wrong option stays selectable.
		await pickValue(MC, "a");
		assert.ok(q('[role="radio"][aria-checked="true"]'));
	});

	it("\"I don't know\" is checked like an answer; a final verdict submits with the client's grading and the saved attempts", async () => {
		fixture();
		const h = helper([ok({ correct: false, final: true })], [
			attemptEntry({ answer: { answers: [{ index: 1, label: "x", value: "a" }] }, hint: "One." }),
			attemptEntry({ answer: { answers: [{ index: 2, label: "y", value: "c" }] }, hint: "Two." }),
		]);
		const submitted: QuestionAnswerData[] = [];
		await render(<Dock input={MC} assist={h.assist()} onSubmit={(a) => submitted.push(a)} />);
		const idk = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "I don't know")!;
		await act(async () => { idk.click(); });
		await submitForm();
		await flush();
		assert.deepEqual(h.asked[0]!.answer, { dontKnow: true });
		assert.equal(submitted.length, 1);
		assert.equal(submitted[0]!.dontKnow, true);
		assert.equal(submitted[0]!.correct, false);
		assert.deepEqual(submitted[0]!.assist?.attempts?.map((a) => a.hint), ["One.", "Two."], "the card shows them at once");
	});

	it("Show answer submits a give-up at once, keeping the thinking", async () => {
		fixture();
		const h = helper([]);
		const submitted: QuestionAnswerData[] = [];
		await render(<Dock input={MC} assist={h.assist()} onSubmit={(a) => submitted.push(a)} onPrepare={() => assert.fail("a give-up bypasses the plugin path")} />);
		await pickValue(MC, "c");
		await type("[data-testid='thinking-field']", "no idea really");
		await act(async () => { q<HTMLButtonElement>("[data-testid='show-answer']")!.click(); });
		await flush();
		assert.equal(h.asked.length, 0);
		assert.equal(submitted.length, 1);
		assert.deepEqual(submitted[0]!.assist, { gaveUp: true });
		assert.equal(submitted[0]!.correct, false);
		assert.deepEqual(submitted[0]!.answers, []);
		assert.equal(submitted[0]!.thinking, "no idea really");
	});

	it("a failed hint waits with Not correct, the notice and Retry; Retry sends the same answer", async () => {
		fixture();
		const wrong = attemptEntry({ answer: { answers: [{ index: 1, label: "x", value: "a" }] }, hint: "Second try worked." });
		const h = helper([ok({ correct: false, final: false, hintError: "No hint could be produced." }), ok({ correct: false, final: false, entry: wrong })]);
		await render(<Dock input={MC} assist={h.assist()} />);
		await pickValue(MC, "a");
		await submitForm();
		await flush();
		assert.ok(q("[data-testid='answer-not-correct']"));
		assert.equal(q("[data-testid='answer-check-error']")!.textContent, CHALLENGE_HINT_UNAVAILABLE);
		assert.ok(q('[role="radio"][aria-checked="true"]'), "nothing counted: the selection stays");
		await act(async () => { q<HTMLButtonElement>("[data-testid='answer-check-retry']")!.click(); });
		await flush();
		assert.deepEqual(h.asked.map((a) => a.answer.values), [["a"], ["a"]]);
		assert.equal(q("[data-testid='answer-check-error']"), null);
	});

	it("a mount over saved attempts lists them (a reload or session switch keeps the ladder)", async () => {
		fixture();
		const h = helper([], [
			attemptEntry({ answer: { answers: [{ index: 1, label: "x", value: "a" }] }, hint: "One." }),
			attemptEntry({ answer: { answers: [{ index: 2, label: "y", value: "c" }] }, hint: "Two." }),
		]);
		await render(<Dock input={MC} assist={h.assist()} />);
		assert.equal(document.querySelectorAll("[data-testid='challenge-attempt']").length, 2);
	});

	it("a record sync that re-copies the question mid-check does not leave the dock checking", async () => {
		fixture();
		let release!: (check: AnswerCheck) => void;
		const pending = new Promise<AnswerCheck>((resolve) => { release = resolve; });
		const submitted: QuestionAnswerData[] = [];
		const assist: DockAnswerAssist = { entries: [], ready: true, busy: false, check: () => pending };
		await render(<Dock input={MC} assist={assist} onSubmit={(a) => submitted.push(a)} />);
		await pickValue(MC, "b");
		await submitForm();
		// The same question, a new object (what a sync from the record gives).
		await render(<Dock input={{ ...MC }} assist={assist} onSubmit={(a) => submitted.push(a)} />);
		await act(async () => { release(ok({ correct: true, final: true })); await pending; });
		await flush();
		assert.equal(submitted.length, 1, "the answer checked for the same question still goes");
	});

	it("the final answer goes through the plugin path with the frozen request and the helper's part", async () => {
		fixture();
		const h = helper([ok({ correct: true, final: true })]);
		const captured: BuiltinSubmissionCapture[] = [];
		await render(<Dock input={MC} assist={h.assist()} onPrepare={(capture) => captured.push(capture)} />);
		await pickValue(MC, "b");
		await submitForm();
		await flush();
		assert.equal(captured.length, 1);
		assert.deepEqual(captured[0]!.assist, {});
		await pickValue(MC, "a");
		assert.deepEqual(captured[0]!.capture().values, ["b"], "the checked answer, not the fields now");
	});
});

describe("a typed challenge", () => {
	it("after a wrong attempt the text stays, and the same text cannot be sent again", async () => {
		fixture();
		const wrong = attemptEntry({ tool: "explain", answer: { text: "Friction." }, grade: { correct: false, feedback: "Name the mechanism." }, hint: "Where does the energy go?" });
		const h = helper([ok({ correct: false, final: false, feedback: "Name the mechanism.", entry: wrong })]);
		await render(<Dock tool="explain" input={FREE} assist={h.assist()} />);
		assert.ok(q("[data-testid='show-answer']"));
		await type("[data-testid='answer-field']", "Friction.");
		await submitForm();
		await flush();
		await render(<Dock tool="explain" input={FREE} assist={h.assist()} />);
		assert.equal(q("[data-testid='answer-field'] [data-file-path-input]")!.textContent, "Friction.");
		assert.match(q("[data-testid='challenge-attempt-feedback']")!.textContent!, /Name the mechanism\./);
		assert.equal(submitButton().hasAttribute("disabled"), true, "unchanged since the attempt");
		await submitForm();
		assert.equal(h.asked.length, 1, "Enter on the same text is not another attempt");
		await act(async () => { appendToPrimaryInput("It loses energy."); });
		assert.equal(submitButton().hasAttribute("disabled"), false);
	});

	it("a failed check offers Retry and does not submit", async () => {
		fixture();
		const h = helper([{ ok: false, error: "Couldn't check your answer — try again or show the answer." }]);
		const submitted: QuestionAnswerData[] = [];
		await render(<Dock tool="explain" input={FREE} assist={h.assist()} onSubmit={(a) => submitted.push(a)} />);
		await type("[data-testid='answer-field']", "Friction.");
		await submitForm();
		await flush();
		assert.equal(submitted.length, 0);
		assert.match(q("[data-testid='answer-check-error']")!.textContent!, /Couldn't check your answer/);
		assert.ok(q("[data-testid='answer-check-retry']"));
	});

	it("without a helper a challenge is submitted as it stands", async () => {
		fixture();
		const submitted: QuestionAnswerData[] = [];
		await render(<Dock tool="explain" input={FREE} onSubmit={(a) => submitted.push(a)} />);
		assert.equal(q("[data-testid='show-answer']"), null);
		await type("[data-testid='answer-field']", "Friction.");
		await submitForm();
		assert.equal(submitted.length, 1);
		assert.equal(submitted[0]!.questionType, "challenge");
		assert.equal(submitted[0]!.assist, undefined);
	});
});
