import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import {
	captureSelection, chunkPoint, QUESTION_SOURCE_ATTRIBUTE, rawRangeFor, readSourceText, selectorFromBoundaries, sourceElements,
} from "../components/selection-text.ts";

function viewport(html: string) {
	const { document } = parseHTML(`<html><body><div id="v">${html}</div></body></html>`);
	return document.getElementById("v")!;
}

const transcript = `
<div data-source-message-id="m1"><p>alpha <b>beta</b></p><p>gamma</p></div>
<button>Copy</button>
<div data-source-message-id="m2"><p>other</p></div>
<div data-source-message-id="m1"><p>delta<span aria-hidden="true">x</span></p><ul><li>one</li><li>two</li></ul></div>`;

describe("readSourceText", () => {
	it("joins one message's text parts in DOM order with single line breaks", () => {
		const v = viewport(transcript);
		const { text } = readSourceText(sourceElements(v, "m1"));
		assert.equal(text, "alpha beta\ngamma\ndelta\none\ntwo");
	});

	it("reads KaTeX as its TeX source, display math with double dollars", () => {
		const v = viewport(`<div data-source-message-id="m"><p>so <span class="katex"><span class="katex-mathml"><math><semantics><mrow/><annotation encoding="application/x-tex">x^2</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">x2</span></span> grows</p><span class="katex-display"><span class="katex"><annotation encoding="application/x-tex">\\int f</annotation></span></span></div>`);
		const { text, chunks } = readSourceText(sourceElements(v, "m"));
		assert.equal(text, "so $x^2$ grows\n$$\\int f$$");
		assert.equal(chunks.filter((c) => c.atomic).length, 2);
	});

	it("ignores whitespace-only text between block elements", () => {
		const v = viewport(`<div data-source-message-id="m"><ol>\n<li>one</li>\n<li>two</li>\n</ol>\n<p>three</p></div>`);
		assert.equal(readSourceText(sourceElements(v, "m")).text, "one\ntwo\nthree");
	});

	it("skips formulas without a TeX annotation", () => {
		const v = viewport(`<div data-source-message-id="m"><p>a <span class="katex"><span>?</span></span> b</p></div>`);
		assert.equal(readSourceText(sourceElements(v, "m")).text, "a  b");
	});
});

describe("selectorFromBoundaries", () => {
	it("builds a selector from text-node boundaries", () => {
		const v = viewport(transcript);
		const { text, chunks } = readSourceText(sourceElements(v, "m1"));
		const beta = chunks.find((c) => c.node.textContent === "beta")!;
		const gamma = chunks.find((c) => c.node.textContent === "gamma")!;
		const s = selectorFromBoundaries(text, chunks, { node: beta.node, offset: 1 }, { node: gamma.node, offset: 3 })!;
		assert.equal(s.text, "eta\ngam");
		assert.equal(s.prefix, "alpha b");
	});

	it("widens a boundary inside a formula to the whole formula", () => {
		const v = viewport(`<div data-source-message-id="m"><p>so <span class="katex" data-tex="x^2"><span class="katex-html" aria-hidden="true">x2</span></span> grows</p></div>`);
		const { text, chunks } = readSourceText(sourceElements(v, "m"));
		const so = chunks[0]!;
		const inner = v.querySelector(".katex-html")!.firstChild!;
		assert.equal(selectorFromBoundaries(text, chunks, { node: so.node, offset: 0 }, { node: inner, offset: 1 })!.text, "so $x^2$");
	});

	it("returns null for whitespace-only selections and foreign nodes", () => {
		const v = viewport(transcript);
		const { text, chunks } = readSourceText(sourceElements(v, "m1"));
		const alpha = chunks[0]!;
		assert.equal(selectorFromBoundaries(text, chunks, { node: alpha.node, offset: 5 }, { node: alpha.node, offset: 6 }), null);
		const other = v.querySelector('[data-source-message-id="m2"] p')!.firstChild!;
		assert.equal(selectorFromBoundaries(text, chunks, { node: alpha.node, offset: 0 }, { node: other, offset: 2 }), null);
	});
});

describe("rawRangeFor / chunkPoint", () => {
	it("maps a selector back to raw offsets and DOM points, across whitespace changes", () => {
		const v = viewport(`<div data-source-message-id="m"><p>alpha   beta</p><p>gamma</p></div>`);
		const { text, chunks } = readSourceText(sourceElements(v, "m"));
		const range = rawRangeFor(text, { text: "beta gamma", start: 6, end: 16, prefix: "alpha ", suffix: "" })!;
		assert.equal(text.slice(range.start, range.end), "beta\ngamma");
		const start = chunkPoint(chunks, range.start, "start")!;
		assert.equal(start.node.textContent, "alpha   beta");
		assert.equal(start.offset, 8);
		const end = chunkPoint(chunks, range.end, "end")!;
		assert.equal(end.node.textContent, "gamma");
		assert.equal(end.offset, 5);
	});

	it("returns null when the quote is gone", () => {
		assert.equal(rawRangeFor("nothing here", { text: "beta", start: 0, end: 4, prefix: "", suffix: "" }), null);
	});
});

// ─── the question card's own sources (data-question-source) ─────────────────

/** A selection over text nodes, with the Range members captureSelection reads. */
function fakeSelection(startNode: Node, startOffset: number, endNode: Node, endOffset: number, covered: readonly Node[]) {
	const make = (): Range => {
		const range = {
			startContainer: startNode, startOffset, endContainer: endNode, endOffset,
			cloneRange: () => make(),
			intersectsNode: (node: Node) => covered.includes(node),
			setStart(node: Node, offset: number) { range.startContainer = node; range.startOffset = offset; },
			setEnd(node: Node, offset: number) { range.endContainer = node; range.endOffset = offset; },
			setStartBefore(node: Node) { range.startContainer = node; range.startOffset = 0; },
			setEndAfter(node: Node) { range.endContainer = node; range.endOffset = 0; },
		};
		return range as unknown as Range;
	};
	return { isCollapsed: false, rangeCount: 1, getRangeAt: () => make() } as unknown as Selection;
}

const questionCard = `
<div data-testid="card">
	<div data-question-source="question" data-question-source-part="question"><p>Which <span class="katex" data-tex="x^2"><span class="katex-html" aria-hidden="true">x2</span></span> grows fastest?</p></div>
	<div data-question-source="context" data-question-source-part="context"><p>Assume a long wire.</p></div>
	<button><span data-question-source="option:a" data-question-source-part="option">Alpha option</span></button>
	<button><span data-question-source="option:b" data-question-source-part="option">Beta option</span></button>
</div>`;

describe("captureSelection on the question card's own sources", () => {
	const dom = () => {
		const parsed = parseHTML(`<html><body><div id="v">${questionCard}</div></body></html>`);
		Object.assign(parsed.window, { getComputedStyle: () => ({ userSelect: "text" }) });
		return parsed.document.getElementById("v")!;
	};
	const text = (v: Element, selector: string) => v.querySelector(selector)!.firstChild!;

	it("reads the question, with its part, from the attribute", () => {
		const v = dom();
		const node = text(v, '[data-question-source="question"] p');
		const capture = captureSelection(v, fakeSelection(node, 0, node, 5, [node]), { attribute: QUESTION_SOURCE_ATTRIBUTE })!;
		assert.equal(capture.messageId, "question");
		assert.equal(capture.part, "question");
		assert.equal(capture.selector.text, "Which");
	});

	it("is TeX-aware: a formula in the stem reads as its source", () => {
		const v = dom();
		const first = text(v, '[data-question-source="question"] p');
		const formula = v.querySelector(".katex-html")!.firstChild!;
		const last = v.querySelector('[data-question-source="question"] p')!.lastChild!;
		const capture = captureSelection(v, fakeSelection(first, 0, last, last.textContent!.length, [first, formula, last]), { attribute: QUESTION_SOURCE_ATTRIBUTE })!;
		assert.equal(capture.selector.text, "Which $x^2$ grows fastest?");
	});

	it("an option label is a source of its own: its text and part", () => {
		const v = dom();
		const node = text(v, '[data-question-source="option:b"]');
		const capture = captureSelection(v, fakeSelection(node, 0, node, 4, [node]), { attribute: QUESTION_SOURCE_ATTRIBUTE })!;
		assert.equal(capture.messageId, "option:b");
		assert.equal(capture.part, "option");
		assert.equal(capture.selector.text, "Beta");
	});

	it("a drag from one option into the next is not one source", () => {
		const v = dom();
		const a = text(v, '[data-question-source="option:a"]');
		const b = text(v, '[data-question-source="option:b"]');
		assert.equal(captureSelection(v, fakeSelection(a, 0, b, 4, [a, b]), { attribute: QUESTION_SOURCE_ATTRIBUTE }), null);
	});

	it("a selection starting outside every marked source is refused (no fallback to the first one)", () => {
		const v = dom();
		const node = text(v, '[data-question-source="context"] p');
		const outside = v.querySelector('[data-testid="card"]')!;
		assert.equal(captureSelection(v, fakeSelection(outside, 0, node, 4, [node]), { attribute: QUESTION_SOURCE_ATTRIBUTE }), null);
	});

	it("a triple-click's range, ending at the start of the next marked block, is the stem alone", () => {
		const v = dom();
		const stem = v.querySelector('[data-question-source="question"] p')!;
		const first = stem.firstChild!;
		const formula = v.querySelector(".katex-html")!.firstChild!;
		const last = stem.lastChild!;
		// Chrome: start at the stem's first character, end at (details <p>, 0).
		const details = v.querySelector('[data-question-source="context"] p')!;
		const capture = captureSelection(v, fakeSelection(first, 0, details, 0, [first, formula, last]), { attribute: QUESTION_SOURCE_ATTRIBUTE })!;
		assert.equal(capture.part, "question");
		assert.equal(capture.selector.text, "Which $x^2$ grows fastest?");
		// The same shape into an unmarked block (a question without details).
		const button = v.querySelector("button")!;
		const context = text(v, '[data-question-source="context"] p');
		assert.equal(captureSelection(v, fakeSelection(context, 0, button, 0, [context]), { attribute: QUESTION_SOURCE_ATTRIBUTE })!.selector.text, "Assume a long wire.");
	});

	it("a selection that runs on over text outside its source is refused, marked or not", () => {
		const parsed = parseHTML(`<html><body><div id="v">${questionCard}<div data-testid="thinking"><span>Your thinking</span></div></div><p id="out">outside</p></body></html>`);
		Object.assign(parsed.window, { getComputedStyle: () => ({ userSelect: "text" }) });
		const v = parsed.document.getElementById("v")!;
		const context = text(v, '[data-question-source="context"] p');
		const thinking = text(v, '[data-testid="thinking"] span');
		const labels = [...v.querySelectorAll("[data-question-source^='option:']")].map((label) => label.firstChild!);
		assert.equal(captureSelection(v, fakeSelection(context, 7, thinking, 4, [context, ...labels, thinking]), { attribute: QUESTION_SOURCE_ATTRIBUTE }), null, "into Your thinking");
		const outside = parsed.document.getElementById("out")!.firstChild!;
		assert.equal(captureSelection(v, fakeSelection(context, 7, outside, 0, [context]), { attribute: QUESTION_SOURCE_ATTRIBUTE }), null, "past the card");
		assert.equal(captureSelection(v, fakeSelection(context, 9, context, 13, [context]), { attribute: QUESTION_SOURCE_ATTRIBUTE })!.selector.text, "long", "the control: inside its source");
	});

	it("the tutor-text default is unchanged: no part, and still ignores the card's attribute", () => {
		const v = dom();
		const node = text(v, '[data-question-source="question"] p');
		assert.equal(captureSelection(v, fakeSelection(node, 0, node, 5, [node])), null);
	});
});
