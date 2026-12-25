import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { VisualDisclosure, visualizationBlock } from "../components/selection-visualizations.tsx";
import { readSourceText, sourceElements } from "../components/selection-text.ts";
import { createTextSelector } from "../src/core/citations.ts";
import type { SelectionVisualSummary } from "../src/core/selection-visuals.ts";

const visual: SelectionVisualSummary = { version: 1, id: "vis_1", chatId: "chat_1", messageId: "m", selector: { text: "target", start: 0, end: 6, prefix: "", suffix: "" }, createdAt: "now", status: "complete", open: true, activity: "Ready", format: "html", renderer: "html" };
test("visualizations are collapsible and interactive widgets have an opaque-origin sandbox", () => {
	const html = renderToStaticMarkup(<VisualDisclosure visual={visual} onAction={() => {}} />);
	const { document } = parseHTML(html);
	assert.equal(document.querySelector("summary")?.textContent, "visualization");
	assert.equal(document.querySelector("details")?.hasAttribute("open"), true);
	assert.equal(document.querySelector("iframe")?.getAttribute("sandbox"), "allow-scripts");
	assert.equal(document.querySelectorAll("a[download]").length, 2);
	const closed = parseHTML(renderToStaticMarkup(<VisualDisclosure visual={{ ...visual, open: false }} onAction={() => {}} />)).document;
	assert.equal(closed.querySelector("details")?.hasAttribute("open"), false);
});
test("animations have playback controls without autoplay", () => {
	const { document } = parseHTML(renderToStaticMarkup(<VisualDisclosure visual={{ ...visual, format: "mp4", renderer: "manim" }} onAction={() => {}} />));
	assert.equal(document.querySelector("video")?.hasAttribute("controls"), true);
	assert.equal(document.querySelector("video")?.hasAttribute("autoplay"), false);
});
test("inserted visuals never become part of source text or move citation offsets", () => {
	const { document } = parseHTML('<div id="v"><div data-source-message-id="m"><p>first</p><div data-selection-visual><details open><summary>visualization</summary>unrelated text</details></div><p>target</p></div></div>');
	assert.equal(readSourceText(sourceElements(document.getElementById("v")!, "m")).text, "first\ntarget");
});
test("the annotation anchor is the selected paragraph, including a repeated quote disambiguated by context", () => {
	const { document } = parseHTML('<div id="v"><div data-source-message-id="m"><div class="lh-prose"><p id="first">target first</p><p id="second">target second</p></div></div></div>');
	Object.assign(document, { createRange: () => ({ setStart(node: Node) { Object.assign(this, { startContainer: node }); }, setEnd(node: Node, offset: number) { Object.assign(this, { endContainer: node, endOffset: offset }); } }) });
	const viewport = document.getElementById("v")!;
	const text = readSourceText(sourceElements(viewport, "m")).text;
	const selector = createTextSelector(text, text.lastIndexOf("target"), text.lastIndexOf("target") + 6)!;
	assert.equal(visualizationBlock(viewport, { messageId: "m", selector })?.id, "second");
	assert.equal(visualizationBlock(viewport, { messageId: "m", selector: { ...selector, text: "missing" } }), null);
});

test("atomic display formulas anchor to their block rather than their parent container", () => {
	const { document } = parseHTML('<div id="v"><div data-source-message-id="m"><div class="lh-prose"><p>Before</p><span class="katex-display" id="formula"><span class="katex"><annotation encoding="application/x-tex">x^2</annotation></span></span><p>After</p></div></div></div>');
	Object.assign(document, { createRange: () => ({ setStart() {}, setEnd(node: Node, offset: number) { Object.assign(this, { endContainer: node, endOffset: offset }); } }) });
	const viewport = document.getElementById("v")!;
	const text = readSourceText(sourceElements(viewport, "m")).text;
	const start = text.indexOf("x^2");
	assert.notEqual(start, -1);
	const selector = createTextSelector(text, start, start + 3)!;
	assert.equal(visualizationBlock(viewport, { messageId: "m", selector })?.id, "formula");
});
