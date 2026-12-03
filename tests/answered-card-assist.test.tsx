/**
 * The answered card for the question helper's answers: a numeric answer's
 * verdict, the grader's sentence and the committed value (the worked answer
 * behind Why), an ungraded one's note, a challenge's attempts and hints and
 * its "showed answer" / "correct · N hints" badge, and a plain free-response
 * answer that still carries no verdict (7.13). Static render, no DOM.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AnsweredCard } from "../components/answered-card.tsx";
import { applyAssist, buildAnswer, dismissedAnswer, questionDisplayOptions, resolveCorrect, type QuestionAnswerData, type QuestionData } from "../src/core/index.ts";

const NUMERIC = { type: "check", nodeId: "n1", format: "numeric", question: "What is the divider output?", correctAnswer: "WORKED: V = 5 * 1/3", finalAnswer: "1.67 V" };
const FREE = { type: "check", nodeId: "n1", question: "Why does it settle?", correctAnswer: "Damping removes energy each cycle." };
const MC = {
	type: "challenge", nodeId: "n1", question: "Which is continuous?",
	options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }, { label: "Gamma", value: "c" }],
	correctAnswer: "b", explanation: "Because.",
};

const explainData = (input: Record<string, unknown>): QuestionData => ({
	id: "q1", kind: "explain", questionType: input.type as never, ...(input.format ? { format: "numeric" as const } : {}),
	question: String(input.question), mode: "text", options: [], committedAnswer: String(input.correctAnswer), createdAt: "x",
});
const quizData = (): QuestionData => {
	const { options, optionOrder } = questionDisplayOptions(MC.options, "quiz", false, "q1");
	return { id: "q1", kind: "quiz", questionType: "challenge", question: MC.question, mode: "single-select", options, optionOrder,
		correctIndices: resolveCorrect("b", options).indices, explanation: MC.explanation, createdAt: "x" };
};
const card = (answer: QuestionAnswerData, input: unknown) => renderToStaticMarkup(<AnsweredCard answer={answer} input={input} toolCallId="q1" />);
const badge = (html: string) => /correct|incorrect|showed answer|didn&#x27;t know/.exec(html.slice(0, html.indexOf("Which") > 0 ? html.indexOf("Which") : html.indexOf("What") > 0 ? html.indexOf("What") : html.indexOf("Why")))?.[0];

describe("a numeric answer", () => {
	it("shows the verdict, his value, the grader's sentence and the committed value; the worked answer waits behind Why", () => {
		const answer = applyAssist(buildAnswer(explainData(NUMERIC), { text: "1.7 V" }, "explain"), { grade: { correct: true, feedback: "Within 1% of the value." } });
		const html = card(answer, NUMERIC);
		assert.match(html, /Numeric/);
		assert.equal(badge(html), "correct");
		assert.match(html, /1\.7 V/);
		// The sentence goes through the markdown/math renderer, like a hint.
		assert.match(html, /data-testid="grader-feedback"[^>]*><div[^>]*><p>Within 1% of the value\.<\/p>/);
		assert.match(html, /data-testid="numeric-reveal"/);
		assert.match(html, /The answer: <\/span>.*1\.67 V/s);
		assert.match(html, />Why</);
		assert.equal(html.includes("WORKED"), false, "the worked answer is tucked");
	});
	it("an ungraded one says so and shows no verdict", () => {
		const answer = applyAssist(buildAnswer(explainData(NUMERIC), { text: "1.7 V" }, "explain"), { grade: { error: "down" } });
		const html = card(answer, NUMERIC);
		assert.match(html, /data-testid="not-graded"[^>]*>Not graded automatically/);
		assert.equal(badge(html), undefined);
	});
});

describe("a free response", () => {
	it("an ordinary one keeps no verdict and reveals the committed answer", () => {
		const html = card(buildAnswer(explainData(FREE), { text: "Friction." }, "explain"), FREE);
		assert.equal(badge(html), undefined);
		assert.match(html, /The answer: <\/span>.*Damping removes energy each cycle\./s);
		assert.equal(html.includes("grader-feedback"), false);
	});
	it("a graded challenge shows its verdict, attempts and hints", () => {
		const input = { ...FREE, type: "challenge" };
		const answer = applyAssist(buildAnswer(explainData(input), { text: "It loses energy every swing." }, "explain"), {
			attempts: [{ answer: { text: "Friction." }, feedback: "Name what friction does.", hint: "Where does the energy go?", at: "t" }],
			grade: { correct: true, feedback: "Right." },
		});
		const html = card(answer, input);
		assert.match(html, /Challenge/);
		assert.equal(badge(html), "correct");
		assert.match(html, /correct · 1 hint/);
		assert.match(html, /data-testid="challenge-attempt"/);
		assert.match(html, /Friction\./);
		assert.match(html, /Name what friction does\./);
		assert.match(html, /Where does the energy go\?/);
	});
});

describe("a multiple-choice challenge", () => {
	const attempts = [
		{ answer: { answers: [{ index: 1, label: "Alpha", value: "a" }] }, hint: "Look at the point.", at: "t1" },
		{ answer: { dontKnow: true as const }, hint: "Compare both sides.", at: "t2" },
	];
	it("a give-up reads showed answer, lists the attempts and still marks the key", () => {
		const answer = applyAssist(buildAnswer(quizData(), { thinking: "lost" }, "quiz"), { attempts, gaveUp: true });
		const html = card(answer, MC);
		assert.equal(badge(html), "showed answer");
		assert.equal((html.match(/data-testid="challenge-attempt"/g) ?? []).length, 2);
		assert.match(html, /I don&#x27;t know/);
		assert.match(html, /data-mark="check"/, "the key is marked");
		assert.equal(/data-mark="x"/.test(html), false, "nothing was chosen");
	});
	it("a solve after two hints reads correct · 2 hints", () => {
		const answer = applyAssist(buildAnswer(quizData(), { values: ["b"], confidence: 70 }, "quiz"), { attempts });
		assert.match(card(answer, MC), /correct · 2 hints/);
	});
	it("a skipped challenge still lists its attempts", () => {
		const skipped = applyAssist(dismissedAnswer("quiz", MC.question), { attempts });
		const html = card(skipped, MC);
		assert.match(html, /skipped/);
		assert.equal((html.match(/data-testid="challenge-attempt"/g) ?? []).length, 2);
	});
});

describe("the teacher's text on the card is citable (the transcript's Cite / Ask toolbar)", () => {
	const input = { ...FREE, type: "challenge" };
	const answer = applyAssist(buildAnswer(explainData(input), { text: "It loses energy every swing." }, "explain"), {
		attempts: [{ answer: { text: "Friction." }, feedback: "Name what friction does.", hint: "Where does the energy go?", at: "t" }],
		grade: { correct: true, feedback: "Right." },
	});
	it("marks the question, the grader's sentences, the hint and the answer with the asking message's id; his own words carry no mark", () => {
		const html = renderToStaticMarkup(<AnsweredCard answer={answer} input={input} toolCallId="q1" sourceMessageId="msg_1" />);
		const { document } = parseHTML(`<main>${html}</main>`);
		const marked = [...document.querySelectorAll("[data-source-message-id]")];
		assert.ok(marked.every((el) => el.getAttribute("data-source-message-id") === "msg_1"));
		assert.equal(marked.some((el) => el.querySelector("[data-source-message-id]")), false, "no mark inside another: the message text would repeat");
		const text = marked.map((el) => el.textContent).join(" | ");
		for (const teacher of ["Why does it settle?", "Right.", "Name what friction does.", "Where does the energy go?", "Damping removes energy each cycle."]) {
			assert.ok(text.includes(teacher), teacher);
		}
		for (const his of ["Friction.", "It loses energy every swing."]) {
			assert.equal(text.includes(his), false, his);
			assert.ok(html.includes(his), "still shown on the card");
		}
	});
	it("a quiz marks its options and the tucked explanation is unmarked until opened; no id, no marks", () => {
		const quiz = buildAnswer(quizData(), { values: ["b"], confidence: 70 }, "quiz");
		const html = renderToStaticMarkup(<AnsweredCard answer={quiz} input={MC} toolCallId="q1" sourceMessageId="msg_2" />);
		const { document } = parseHTML(`<main>${html}</main>`);
		const text = [...document.querySelectorAll("[data-source-message-id]")].map((el) => el.textContent).join(" | ");
		for (const teacher of ["Which is continuous?", "Alpha", "Beta", "Gamma"]) assert.ok(text.includes(teacher), teacher);
		assert.equal(card(quiz, MC).includes("data-source-message-id"), false);
	});
});
