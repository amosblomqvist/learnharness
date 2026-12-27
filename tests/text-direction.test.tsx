/**
 * Bidirectional text: Persian/Arabic blocks get dir="rtl" by word vote, code
 * and math stay left-to-right islands, and English-only text renders exactly
 * as before. Markdown is marked while rendering (text-direction.ts); every
 * other surface by text-direction-observer.tsx, checked here on the real
 * components' markup, so a renamed hook fails a test.
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { AnsweredCard } from "../components/answered-card.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { parseHTML } from "linkedom";
import { PlanBlock } from "../components/plan-block.tsx";
import { PathText } from "../components/file-path-chip.tsx";
import { QuestionPreview } from "../components/question-preview.tsx";
import { rtlDir, textDirection } from "../components/text-direction.ts";
import { markTextDirection } from "../components/text-direction-observer.tsx";
import type { PlanBlockData } from "../src/core/contracts.ts";
import type { QuestionAnswerData } from "../src/core/question-core.ts";

const render = (md: string) => renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
/** The opening tag of the first <tag> whose text includes `text`. */
function openTag(html: string, tag: string, text: string): string {
	const at = html.indexOf(text);
	assert.ok(at >= 0, `missing ${text}`);
	const start = html.lastIndexOf(`<${tag}`, at);
	return html.slice(start, html.indexOf(">", start) + 1);
}

/** A page body holding `html`, marked the way the running app marks it. */
function page(html: string) {
	const { document } = parseHTML(`<html><body>${html}</body></html>`);
	markTextDirection([], [document.body]);
	return document;
}

describe("textDirection (word vote)", () => {
	it("reads Persian that opens with an English term as right-to-left", () => {
		// dir="auto" (first strong character) gets exactly this case wrong.
		assert.equal(textDirection("React یک کتابخانه است."), "rtl");
		assert.equal(textDirection("سلام React"), "rtl");
	});

	it("keeps English with a stray Persian word left-to-right", () => {
		assert.equal(textDirection("This is a sentence with one کلمه"), "ltr");
		assert.equal(textDirection("Hello world"), "ltr");
	});

	it("does not let digits or Arabic punctuation vote", () => {
		assert.equal(textDirection("۱۲۳"), undefined);
		assert.equal(textDirection("Hello، world"), "ltr");
		assert.equal(textDirection(""), undefined);
	});

	it("does not let single-letter variables and units outvote Persian", () => {
		assert.equal(textDirection("زیرمورد: 1 N = 1 kg·m/s²"), "rtl");
		assert.equal(textDirection("یعنی F = m a"), "rtl");
	});

	it("counts words with diacritics as one right-to-left word", () => {
		assert.equal(textDirection("کِتاب"), "rtl");
	});

	it("rtlDir marks only right-to-left labels", () => {
		assert.equal(rtlDir("آموزش React"), "rtl");
		assert.equal(rtlDir("Learning React"), undefined);
		assert.equal(rtlDir(undefined), undefined);
		assert.equal(rtlDir(17), undefined, "saved records can hold non-strings");
	});
});

describe("markdown blocks", () => {
	it("marks a mixed Persian paragraph rtl and leaves inline code and math out of the vote", () => {
		const html = render("`useState()` and `useEffect()` در React دو هوک مهم هستند و $a+b$ را حساب می‌کنند.");
		assert.match(openTag(html, "p", "در React"), /dir="rtl"/);
	});

	it("leaves English-only markdown without any dir attribute", () => {
		const html = render("Plain **English** paragraph.\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |");
		assert.doesNotMatch(html, /\sdir=/);
	});

	it("marks lists, items and headings by their own text", () => {
		const html = render("## عنوان فارسی\n\n- مورد اول\n- مورد دوم");
		assert.match(openTag(html, "h2", "عنوان"), /dir="rtl"/);
		assert.match(openTag(html, "ul", "مورد اول"), /dir="rtl"/);
		// Items inherit the list's direction instead of repeating it.
		assert.doesNotMatch(openTag(html, "li", "مورد اول"), /\sdir=/);
	});

	it("gives an English cell inside a Persian table its own ltr direction", () => {
		const html = render("| نام | توضیح |\n|---|---|\n| علی | یک دانشجو است |\n| Newton | English physicist |");
		// The selection metadata also contains the cell text, before the actual rows.
		const { document } = parseHTML(html);
		assert.equal(document.querySelector("table")?.getAttribute("dir"), "rtl");
		const cell = [...document.querySelectorAll("table td")].find((td) => td.textContent === "English physicist");
		assert.equal(cell?.getAttribute("dir"), "ltr");
	});

	it("marks the text inside a key-idea callout, which drops its blockquote", () => {
		const { document } = parseHTML(render("> [!IMPORTANT]\n> این نکته مهم است و باید یادت بماند"));
		assert.ok(document.querySelector('[data-testid="md-callout"] > [dir="rtl"]'));
	});

	it("never marks code blocks", () => {
		const html = render("متن فارسی قبل از کد\n\n```js\nconst پیام = \"سلام دنیا\";\n```");
		assert.doesNotMatch(openTag(html, "pre", "const"), /\sdir=/);
	});
});

describe("text outside markdown", () => {
	it("marks one-string labels, not interface copy with a name in it", () => {
		// renderToString keeps React's text-node boundaries, as in the live page.
		const document = page(renderToString(<>
			<span id="title">آموزش React</span>
			<span id="english">Learning React</span>
			<p id="copy">Delete {"سلام دنیا"}?</p>
			<pre id="code">سلام دنیا</pre>
		</>));
		const dir = (id: string) => document.getElementById(id)!.getAttribute("dir");
		assert.deepEqual(["title", "english", "copy", "code"].map(dir), ["rtl", null, null, null]);
	});

	it("follows a changed text or input, and leaves a component's own dir alone", () => {
		const document = page('<span id="a">سلام</span><span id="b" dir="ltr">سلام دنیا</span><input id="c" value="درس اول">');
		const [a, b, c] = ["a", "b", "c"].map((id) => document.getElementById(id)!);
		assert.deepEqual([a, b, c].map((el) => el!.getAttribute("dir")), ["rtl", "ltr", "rtl"]);
		a!.textContent = "Hello";
		c!.setAttribute("value", "First lesson");
		markTextDirection([a!, c!]);
		assert.deepEqual([a, c].map((el) => el!.getAttribute("dir")), [null, null]);
	});

	it("gives a learner's message with a file chip one direction", () => {
		const document = page(renderToStaticMarkup(<div className="lh-prose whitespace-pre-wrap"><PathText text="این فایل را ببین `/notes.pdf` لطفا" /></div>));
		assert.equal(document.querySelector(".lh-prose")!.getAttribute("dir"), "rtl");
		assert.equal(document.querySelectorAll("[dir]").length, 1);
	});

	it("sets the draft's direction explicitly either way, and none while empty", () => {
		const draft = (text: string) => page(`<div contenteditable="true" data-empty="false">${text}</div>`).querySelector("[data-empty]")!.getAttribute("dir");
		assert.equal(draft("React یک کتابخانه است"), "rtl");
		assert.equal(draft("Hello world"), "ltr");
		assert.equal(draft(""), null);
	});

	it("marks right-to-left plan node labels in the SVG, and only those", () => {
		const data: PlanBlockData = {
			kind: "full",
			at: "2026-10-31T12:00:00Z",
			current: null,
			nodes: [
				{ id: "a", title: "قانون دوم Newton", status: "visited" },
				{ id: "b", title: "Momentum", status: "upcoming" },
			],
			edges: [{ from: "a", to: "b" }],
		};
		const labels = [...page(renderToStaticMarkup(<PlanBlock data={data} onOpen={() => {}} />)).querySelectorAll("svg text")];
		assert.equal(labels.find((el) => el.textContent!.includes("قانون"))?.getAttribute("direction"), "rtl");
		assert.equal(labels.find((el) => el.textContent === "Momentum")?.getAttribute("direction"), null);
	});

	it("turns a pending Persian question's whole option list right-to-left, formulas included", () => {
		const options = [{ label: "$p = mv$" }, { label: "$F = ma$" }];
		for (const [question, dir] of [["کدام فرمول درست است؟", "rtl"], ["Which formula is correct?", null]] as const) {
			const document = page(renderToStaticMarkup(<QuestionDock toolName="ask_user_question" toolCallId="directions"
				input={{ question, options }} expanded onExpand={() => {}} onSubmit={() => {}} />));
			assert.equal(document.querySelector('[role="radiogroup"]')!.getAttribute("dir"), dir);
		}
	});

	it("does the same for answered and dismissed questions, and leaves English ones alone", () => {
		const answer = (questionText: string, labels: string[]): QuestionAnswerData => ({
			kind: "ask", questionText, options: labels.map((label, i) => ({ index: i + 1, label })), other: "نظر خودم",
			answers: [{ index: 1, label: labels[0]!, value: "a" }], dontKnow: false, answeredAt: "synthetic",
		});
		const list = (document: Document) => document.querySelector("[data-answered-option-label]")!.parentElement!.parentElement!;
		for (const dismissed of [false, true]) {
			const document = page(renderToStaticMarkup(<AnsweredCard answer={{ ...answer("کدام موضوع را می‌خواهی؟", ["چرا آسمان آبی است", "p = mv"]), dismissed }} />));
			assert.equal(list(document).getAttribute("dir"), "rtl");
		}
		const english = page(renderToStaticMarkup(<AnsweredCard answer={answer("Which topic?", ["Why the sky is blue", "Inflation"])} />));
		assert.equal(list(english).getAttribute("dir"), null);
		assert.equal(english.querySelector('[data-testid="answered-other"] > span')!.getAttribute("dir"), "rtl", "a Persian answer keeps its quotes");
	});

	it("keeps free-form answers and thinking RTL without reversing the English labels", () => {
		const answer: QuestionAnswerData = {
			kind: "ask", questionText: "Why?", text: "React یک کتابخانه است.", thinking: "دلیل من این است.",
			answers: [], dontKnow: false, answeredAt: "synthetic",
		};
		const document = page(renderToStaticMarkup(<AnsweredCard answer={answer} />));
		for (const id of ["your-answer", "your-thinking"]) {
			const row = document.querySelector(`[data-testid="${id}"]`);
			assert.equal(row?.getAttribute("dir"), null);
			assert.equal(row?.querySelector(".lh-prose")?.getAttribute("dir"), "rtl");
		}
	});

	it("marks a question teaser and a graph-context line as a whole", () => {
		const teaser = page(renderToStaticMarkup(<QuestionPreview>{"چرا **React** سریع است؟"}</QuestionPreview>));
		assert.equal(teaser.querySelector("[data-preview-line]")!.getAttribute("dir"), "rtl");
		// The card renders its lines only once opened, so its hook is checked in the source.
		assert.ok(readFileSync("components/graph-context-card.tsx", "utf8").includes("data-testid={`graph-context-prop-${p.id}`}"));
		const line = page('<div data-testid="graph-context-prop-p"><span>نیرو</span><span> — <!-- -->F برابر جرم در شتاب است</span></div>');
		assert.equal(line.querySelector("div")!.getAttribute("dir"), "rtl");
		assert.equal(line.querySelectorAll("[dir]").length, 1);
	});
});
