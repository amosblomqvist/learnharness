import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import {
	captureEditorSelection, captureSelection, chunkPoint, editorSelectionRegistration, registerSelectionSource, sameSelection, rawRangeFor, readSourceText, resolveCitationRange, selectorFromBoundaries, sourceElements,
} from "../components/selection-text.ts";
import { selectionToMarkdown } from "../components/selection-markdown.ts";
import { createTextSelector } from "../src/core/citations.ts";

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

const table = "| Key | Value |\n| --- | --- |\n| entry | **highlight** |";
const diagram = "```mermaid title=example\nflowchart LR\nAlpha --> Beta\n```";
const plugin = "```lesson title=example\noriginal code\n```";
const following = "Immediately after the table";
const lastLine = "End after the diagram";

function blockFixture() {
	const v = viewport(`<div data-source-message-id="m"><p id="before">Opening</p><div id="table"><table><thead><tr><th>Key</th><th>Value</th></tr></thead><tbody><tr><td>entry</td><td><strong>highlight</strong></td></tr></tbody></table></div><p id="after-table">${following}</p><div id="diagram"><svg><text>Alpha</text></svg></div><div id="plugin"><span>Plugin preview</span></div><p id="end">${lastLine}</p></div>`);
	const tableNode = v.querySelector("table")!;
	const diagramNode = v.querySelector("#diagram")!;
	const pluginNode = v.querySelector("#plugin")!;
	for (const [node, source] of [[tableNode, table], [diagramNode, diagram], [pluginNode, plugin]] as const) node.setAttribute("data-selection-markdown", source);
	// Linkedom supplies DOM nodes but not text offset ranges. Record the real
	// endpoints the resolver sets; capture gets an explicit intersecting-node set.
	const makeRange = (start?: Node, end?: Node, from = 0, to = 0, covered: readonly Node[] = []) => ({
		startContainer: start!, endContainer: end!, startOffset: from, endOffset: to,
		cloneRange() { return makeRange(this.startContainer, this.endContainer, this.startOffset, this.endOffset, covered); },
		intersectsNode(node: Node) { return covered.some(point => node === point || node.contains(point)); },
		setStart(node: Node, offset: number) { this.startContainer = node; this.startOffset = offset; },
		setEnd(node: Node, offset: number) { this.endContainer = node; this.endOffset = offset; },
		setStartBefore(node: Node) { this.setStart(node.parentNode!, Array.from(node.parentNode!.childNodes).indexOf(node as ChildNode)); },
		setEndAfter(node: Node) { this.setEnd(node.parentNode!, Array.from(node.parentNode!.childNodes).indexOf(node as ChildNode) + 1); },
	});
	Object.assign(v.ownerDocument, { createRange: () => makeRange() });
	Object.assign(v.ownerDocument.defaultView!, { getComputedStyle: () => ({ userSelect: "text" }) });
	const select = (start: Node, end: Node, from: number, to: number, ...between: Node[]) => captureSelection(v, {
		isCollapsed: false, rangeCount: 1, getRangeAt: () => makeRange(start, end, from, to, [start, ...between, end]),
	} as unknown as Selection);
	const quote = v.querySelector("strong")!.firstChild!;
	const before = v.querySelector("#before")!.firstChild!;
	const afterTable = v.querySelector("#after-table")!.firstChild!;
	const diagramLabel = diagramNode.querySelector("text")!.firstChild!;
	const preview = pluginNode.querySelector("span")!.firstChild!;
	const end = v.querySelector("#end")!.firstChild!;
	return { v, select, quote, before, afterTable, diagramLabel, preview, end, tableNode, pluginNode };
}

function endpoints(range: Range | null) {
	assert.ok(range);
	return [range.startContainer, range.startOffset, range.endContainer, range.endOffset];
}

it("selects and resolves complete Markdown blocks even when endpoints touch only part of them", () => {
	const { v, select, quote, before, afterTable, diagramLabel, preview, end, tableNode, pluginNode } = blockFixture();
	const all = select(before, end, 2, 3, quote, afterTable, diagramLabel, preview)!;
	assert.equal(all.selector.text, ["ening", table, following, diagram, plugin, "End"].join("\n\n"));
	assert.deepEqual(endpoints(resolveCitationRange(v, "m", all.selector)), [before, 2, end, 3]);
	const partial = select(quote, preview, 2, 4, afterTable, diagramLabel)!;
	assert.equal(partial.selector.text, [table, following, diagram, plugin].join("\n\n"));
	assert.deepEqual(endpoints(resolveCitationRange(v, "m", partial.selector)), endpoints(partial.range));
	assert.equal(partial.range.startContainer, tableNode.parentNode);
	assert.equal(partial.range.endContainer!.childNodes[partial.range.endOffset - 1], pluginNode);
	assert.equal(select(quote, quote, 1, 3)?.selector.text, table);
	assert.equal(select(diagramLabel, diagramLabel, 1, 3), null, "SVG-only selection remains ineligible");
});

it("resolves legacy text exactly inside and beside newly atomic blocks", () => {
	const { v, quote, afterTable, preview, end } = blockFixture();
	// Before the change this is the projection, including the table cell text
	// and plugin label, but no Mermaid text or blank lines.
	const legacy = ["Opening", "Key", "Value", "entry", "highlight", following, "Plugin preview", lastLine].join("\n");
	for (const [text, start, from, stop, to] of [
		["high", quote, 0, quote, 4], // also a substring of the GFM; never widen this legacy quote
		["light\nImmediately", quote, 4, afterTable, 11],
		["table\nPlugin", afterTable, following.length - 5, preview, 6],
		["End after", end, 0, end, 9],
	] as const) {
		const offset = legacy.indexOf(text);
		const selector = createTextSelector(legacy, offset, offset + text.length)!;
		assert.deepEqual(endpoints(resolveCitationRange(v, "m", selector)), [start, from, stop, to]);
	}
});

const label = "Preview complete";
const duplicatePreview = () => {
	const v = viewport(`<div data-source-message-id="m"><p>Before preview</p><div id="preview"><span>${label}</span></div><p>After preview</p><p id="prose">${label}</p></div>`);
	v.querySelector("#preview")!.setAttribute("data-selection-markdown", plugin);
	Object.assign(v.ownerDocument, { createRange: () => ({
		setStart(node: Node, offset: number) { Object.assign(this, { startContainer: node, startOffset: offset }); },
		setEnd(node: Node, offset: number) { Object.assign(this, { endContainer: node, endOffset: offset }); },
	}) });
	return v;
};

it("prefers a legacy label's exact context to a unique weak hit in prose", () => {
	const v = duplicatePreview();
	const legacy = ["Before preview", label, "After preview", label].join("\n");
	const start = legacy.indexOf(label);
	const selector = createTextSelector(legacy, start, start + label.length)!;
	const rendered = v.querySelector("#preview span")!.firstChild!;
	assert.deepEqual(endpoints(resolveCitationRange(v, "m", selector)), [rendered, 0, rendered, label.length]);
});

it("does not guess at a duplicate legacy label when the Markdown projection has only the prose hit", () => {
	const v = duplicatePreview();
	for (const [prefix, suffix] of [["Prior copy ", " moved"], ["", ""]] as const) {
		assert.equal(resolveCitationRange(v, "m", { text: label, start: 17, end: 17 + label.length, prefix, suffix }), null);
	}
});

it("keeps prose unchanged when a selection stops at the first header or starts after the last cell's text", () => {
	const { v, select, quote, before, afterTable } = blockFixture();
	assert.equal(select(before, v.querySelector("th")!.firstChild!, 0, 0)?.selector.text, "Opening");
	assert.equal(select(quote, afterTable, quote.textContent!.length, 11)?.selector.text, "Immediately");
});

it("does not choose between ambiguous quotes in either projection", () => {
	const v = viewport(`<div data-source-message-id="m"><p>Opening</p><div class="table"><p>old repeated</p></div><div class="table"><p>old repeated</p></div><p>End</p></div>`);
	for (const node of v.querySelectorAll(".table")) node.setAttribute("data-selection-markdown", table);
	for (const text of ["old repeated", table]) {
		assert.equal(resolveCitationRange(v, "m", { text, start: 0, end: text.length, prefix: "", suffix: "" }), null);
	}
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

it("scoped selection keeps rendered prose, excludes unseen or editable text, and never crosses roots", () => {
	const v = viewport('<div data-source-message-id="m"><p>Native tutor</p></div><div id="reply"><details><summary>Visible intro</summary><p>secret disclosure</p></details><p>Useful <strong>quote</strong><span style="display:none">secret CSS</span><span contenteditable>secret draft</span></p><button>Control</button></div><div id="question"><p>Other question</p></div>');
	const reply = v.querySelector<HTMLElement>("#reply")!;
	const question = v.querySelector<HTMLElement>("#question")!;
	const replySource = { kind: "side-message", messageId: "a1", threadId: "t", role: "assistant" } as const;
	const stop = registerSelectionSource(reply, replySource, "lesson");
	registerSelectionSource(question, { kind: "plugin-question", messageId: "m2", pluginId: "example", questionId: "q" }, "lesson");
	Object.assign(v.ownerDocument.defaultView!, { getComputedStyle: (element: HTMLElement) => ({ userSelect: "text", display: element.style?.display }) });
	const quote = reply.querySelector("strong")!.firstChild!;
	const q = question.querySelector("p")!.firstChild!;
	const makeRange = (start: Node, end: Node, from: number, to: number) => ({
		startContainer: start, endContainer: end, startOffset: from, endOffset: to,
		cloneRange() { return makeRange(start, end, from, to); },
		intersectsNode(node: Node) { return node === start || node === end || node.contains(start) || node.contains(end); },
		setStart() {}, setEnd() {},
	});
	const select = (start: Node, end: Node = start) => captureSelection(v, {
		isCollapsed: false, rangeCount: 1, getRangeAt: () => makeRange(start, end, 0, end.textContent!.length),
	} as unknown as Selection);
	const capture = select(quote)!;
	assert.deepEqual(capture.scope?.source, replySource);
	assert.equal(capture.selector.text, "quote");
	assert.equal(capture.selector.prefix, "Visible intro Useful ");
	assert.equal(capture.selector.suffix, "");
	assert.equal(selectionToMarkdown(capture), "**quote**");
	assert.equal(select(quote, q), null);
	assert.equal(select(reply.querySelector("details p")!.firstChild!), null);
	assert.equal(select(reply.querySelector("[contenteditable]")!.firstChild!), null);
	stop();
	reply.setAttribute("data-lh-selection-source", "");
	assert.equal(select(quote), null, "markup cannot opt itself into source authority");
	registerSelectionSource(reply, replySource, "lesson");
	assert.equal(sameSelection(capture, select(quote)!), false, "same text/id in a replacement does not retarget");
});

it("editor registration publishes only a validated exact fragment and retires it with its generation", () => {
	const v = viewport('<div id="mount"><div id="editor"><div contenteditable>visible code</div></div></div><div id="other">another field</div>');
	const container = v.querySelector<HTMLElement>("#mount")!, root = v.querySelector<HTMLElement>("#editor")!;
	const input = root.firstElementChild!;
	Object.defineProperty(v.ownerDocument, "activeElement", { configurable: true, value: input });
	const controller = new AbortController();
	const scope = { kind: "plugin-question", messageId: "m1", pluginId: "coding-questions", questionId: "cq1" } as const;
	let live = true;
	const register = editorSelectionRegistration({ container, scope, sessionId: "lesson", signal: controller.signal, current: () => live });
	const rect = { left: 3, right: 4, top: 5, bottom: 6 };
	const code = "  text \x60\x60\x60\n    indented";
	let selected = { text: code, from: 4, to: 4 + code.length, rect, language: "python" };
	register(v.querySelector<HTMLElement>("#other")!, () => assert.fail("foreign root"));
	assert.equal(captureEditorSelection(v, null), null);
	const handle = register(root, () => selected);
	const capture = captureEditorSelection(v, null)!;
	assert.deepEqual(capture.scope.source, scope);
	assert.deepEqual(capture.selector, { text: code, start: 4, end: 4 + code.length, prefix: "", suffix: "" });
	assert.equal(selectionToMarkdown(capture), "\x60\x60\x60\x60python\n" + code + "\n\x60\x60\x60\x60");
	handle.changed();
	assert.equal(sameSelection(capture, captureEditorSelection(v, null)!), false, "a changed logical selection cannot retarget");
	selected = { ...selected, to: selected.to + 1 };
	assert.equal(captureEditorSelection(v, null), null, "reject malformed offsets");
	selected = { ...selected, to: selected.to - 1 };
	live = false;
	assert.equal(captureEditorSelection(v, null), null);
	controller.abort(); handle.dispose();
	assert.equal(root.hasAttribute("data-lh-selection-editor"), false);
	assert.equal(captureEditorSelection(v, null), null);
});
