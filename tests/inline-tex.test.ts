import assert from "node:assert/strict";
import { test } from "node:test";
import { texHtml, texPlain } from "../components/graph/inline-tex.ts";

test("text is escaped and math renders with KaTeX", () => {
	const html = texHtml("If <a> then $x^2$ & more");
	assert.ok(html.startsWith("If &lt;a&gt; then "));
	assert.ok(html.includes('class="katex"'));
	assert.ok(html.endsWith(" &amp; more"));
});

test("unmatched and escaped dollars stay literal", () => {
	assert.equal(texHtml("costs \\$5"), "costs $5");
	assert.equal(texHtml("one $ only"), "one $ only");
});

test("bad TeX does not throw", () => {
	assert.ok(texHtml("$\\frac{$").length > 0);
});

test("plain text drops markers", () => {
	assert.equal(texPlain("The gradient $\\nabla f$ costs \\$5"), "The gradient \\nabla f costs $5");
});
