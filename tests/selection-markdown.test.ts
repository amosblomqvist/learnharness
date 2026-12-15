import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { fromMarkdown, type Options } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import { selectedHtmlToMarkdown } from "../components/selection-markdown.ts";

function convert(html: string): string {
	const { document } = parseHTML(`<html><body>${html}</body></html>`);
	return selectedHtmlToMarkdown(document.body);
}

function read(markdown: string) {
	return fromMarkdown(markdown, {
		// Core plugins can install another copy of micromark's types, with
		// different compile-time token augmentations but the same runtime API.
		extensions: [gfm(), math()] as unknown as NonNullable<Options["extensions"]>,
		mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
	}).children;
}

describe("selectedHtmlToMarkdown", () => {
	it("keeps emphasis and link labels, never hidden destinations or image metadata", () => {
		const markdown = convert('<p><strong><em>Teil</em></strong> <a href="https://example.com/quelle" title="private">Quelle</a><img src="local.png" alt="secret"> <del>alt</del></p>');
		assert.equal(markdown, "***Teil*** Quelle ~~alt~~");
	});

	it("keeps a selected ordered list's numbering and nested bullets", () => {
		const [list] = read(convert('<ol start="4"><li>Vierter<ul><li><em>Unterpunkt</em></li></ul></li><li>Fünfter</li></ol>'));
		assert.ok(list?.type === "list" && list.ordered);
		assert.equal(list.start, 4);
		assert.equal(list.children.length, 2);
		const nested = list.children[0]?.children[1];
		assert.ok(nested?.type === "list" && !nested.ordered);
		const paragraph = nested.children[0]?.children[0];
		assert.ok(paragraph?.type === "paragraph");
		assert.equal(paragraph.children[0]?.type, "emphasis");
	});

	it("keeps checked and unchecked task items alongside ordinary bullets", () => {
		const [list] = read(convert(`<ul class="contains-task-list">
			<li data-selection-task="checked">Erledigt</li>
			<li data-selection-task="unchecked">Offen</li>
			<li>Hinweis</li>
		</ul>`));
		assert.ok(list?.type === "list");
		assert.deepEqual(list.children.map(item => item.checked), [true, false, null]);
	});

	it("keeps formatting, alignment and pipes inside a table", () => {
		const [table] = read(convert(`<table>
			<thead><tr><th style="text-align: center">Ausdruck</th><th align="right">Ergebnis</th></tr></thead>
			<tbody><tr><td><code>a|b</code></td><td><strong>x | y</strong></td></tr></tbody>
		</table>`));
		assert.ok(table?.type === "table");
		assert.deepEqual(table.align, ["center", "right"]);
		const [expression, result] = table.children[1]?.children ?? [];
		const code = expression?.children[0];
		assert.ok(code?.type === "inlineCode");
		assert.equal(code.value, "a|b");
		const strong = result?.children[0];
		assert.ok(strong?.type === "strong" && strong.children[0]?.type === "text");
		assert.equal(strong.children[0].value, "x | y");
	});

	it("retains a body-only table with empty header and unselected cells", () => {
		const [table] = read(convert('<table><tbody><tr><td></td><td>Treffer</td></tr></tbody></table>'));
		assert.ok(table?.type === "table");
		assert.deepEqual(table.children[0]?.children.map(cell => cell.children.length), [0, 0]);
		assert.deepEqual(table.children[1]?.children.map(cell => cell.children.length), [0, 1]);
	});

	it("round-trips fenced code indentation, blank lines and backticks", () => {
		const source = '  vorher\n\n    console.log(`innen`);\n```\n  ````\nnachher';
		const blocks = read(convert(`<pre><code class="language-javascript">${source}\n</code></pre>`));
		assert.equal(blocks.length, 1);
		const [code] = blocks;
		assert.ok(code?.type === "code");
		assert.equal(code.lang, "javascript");
		assert.equal(code.value, source);
	});

	it("renders inline and display math while keeping literal dollar signs as text", () => {
		const [paragraph, display] = read(convert(String.raw`<p>Preise $3 und $5, Formel <span data-selection-tex="x^2 + \$7">Formel</span>.</p>
			<span data-selection-tex="\int_0^1 x\,dx" data-selection-display>Formel</span>`));
		assert.ok(paragraph?.type === "paragraph");
		const [text, inline] = paragraph.children;
		assert.ok(text?.type === "text" && inline?.type === "inlineMath");
		assert.equal(text.value, "Preise $3 und $5, Formel ");
		assert.equal(inline.value, String.raw`x^2 + \$7`);
		assert.ok(display?.type === "math");
		assert.equal(display.value, String.raw`\int_0^1 x\,dx`);
	});

	it("round-trips ordinary punctuation without inventing Markdown formatting", () => {
		const text = "[Text] *wörtlich*, ~~Text~~, a_b, 3 > 2 & 1 < 3.";
		const [paragraph] = read(convert("<p>[Text] *wörtlich*, ~~Text~~, a_b, 3 &gt; 2 &amp; 1 &lt; 3.</p>"));
		assert.ok(paragraph?.type === "paragraph");
		assert.equal(paragraph.children.length, 1);
		const [literal] = paragraph.children;
		assert.ok(literal?.type === "text");
		assert.equal(literal.value, text);
	});
});

// GFM's escaped pipe reaches math as \|, a norm delimiter. Re-escaping it
// must not turn it into a TeX row break followed by another pipe.
it("preserves a rendered norm formula inside a table", () => {
	const [table] = read(convert(String.raw`<table><tr><th>Norm</th></tr><tr><td><span data-selection-tex="\left\|x\right\|">formula</span></td></tr></table>`));
	assert.ok(table?.type === "table");
	const formula = table.children[1]?.children[0]?.children[0];
	assert.ok(formula?.type === "inlineMath");
	assert.equal(formula.value, String.raw`\left\Vert x\right\Vert `);
});
