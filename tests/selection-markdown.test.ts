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

	it("escapes a prose run split across nested transparent wrappers and link labels", () => {
		const markdown = convert('<p>Split: &amp;<span><a href="https://example.test">#41;</a></span></p><p><span>7</span><span>)</span> literal prose.</p>');
		assert.equal(markdown, "Split: &#38;#41;\n\n7&#41; literal prose.");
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
		const [list] = read(convert(`<ol start="4">
			<li><span data-selection-task="checked">task</span>Erledigt</li>
			<li><p><span data-selection-task="unchecked">task</span>Offen</p><ul><li>Unterpunkt</li></ul></li>
			<li>Hinweis</li>
		</ol>`));
		assert.ok(list?.type === "list" && list.ordered && list.start === 4);
		assert.deepEqual(list.children.map(item => item.checked), [true, false, null]);
		assert.equal(list.children[1]?.children[1]?.type, "list");
	});

	it("keeps table slice separators between adjacent emphasis runs and escapes literal cell pipes", () => {
		const markdown = convert('<div><strong>a|b</strong><span data-selection-cell-gap=" | ">separator</span><strong>c</strong><span data-selection-cell-gap="&#10;">separator</span><em>d</em></div>');
		assert.equal(markdown, "**a&#124;b** | **c**  \n*d*");
		const [paragraph] = read(markdown);
		assert.ok(paragraph?.type === "paragraph");
		assert.deepEqual(paragraph.children.map(part => part.type), ["strong", "text", "strong", "break", "emphasis"]);
	});

	it("passes through a table's original atomic Markdown, including pipes and math", () => {
		const table = "| Norm   | Ausdruck |\n| :---: | -------: |\n" + String.raw`| $\left\|x\right\|$ | **stark** |`;
		const { document } = parseHTML("<html><body><div>table placeholder</div></body></html>");
		document.body.firstElementChild!.setAttribute("data-selection-markdown", table);
		assert.equal(selectedHtmlToMarkdown(document.body), table);
	});

	it("round-trips fenced code indentation, blank lines and backticks", () => {
		const source = '  vorher\n\n    console.log(`innen`);\n```\n  ````\nnachher \\[literal\\] |';
		const blocks = read(convert(`<pre><code class="language-javascript">${source}\n</code></pre>`));
		assert.equal(blocks.length, 1);
		const [code] = blocks;
		assert.ok(code?.type === "code");
		assert.equal(code.lang, "javascript");
		assert.equal(code.value, source);
	});

	it("retains Streamdown code-line wrappers instead of joining their text", () => {
		const markdown = convert('<pre><code data-selection-lines=""><span><span>&amp;</span><span>#41;</span></span><span>\n</span><span>7) literal code</span></code></pre>');
		assert.equal(markdown, "```\n&#41;\n\n7) literal code\n```");
	});

	it("does not escape inline code as prose", () => {
		const code = String.raw`\[x\] | $ &copy;`;
		assert.equal(convert(String.raw`<p><code>\[x\] | $ &amp;copy;</code></p>`), "`" + code + "`");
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
		const text = String.raw`[Text] *wörtlich*, ~~Text~~, a_b, 3 > 2 & 1 < 3 &copy; &#42; &#x2a; \[x\] \(y\).`;
		const markdown = convert(String.raw`<p>[Text] *wörtlich*, ~~Text~~, a_b, 3 &gt; 2 &amp; 1 &lt; 3 &amp;copy; &amp;#42; &amp;#x2a; \[x\] \(y\).</p>`);
		assert.doesNotMatch(markdown, /\\/);
		const [paragraph] = read(markdown);
		assert.ok(paragraph?.type === "paragraph");
		assert.equal(paragraph.children.length, 1);
		const [literal] = paragraph.children;
		assert.ok(literal?.type === "text");
		assert.equal(literal.value, text);
	});
});
