/** Run with `node --test scripts/smoke-selection-boundaries.mjs` (optional CHROME_PATH). */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import puppeteer from "puppeteer-core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Streamdown } from "streamdown";
import ts from "typescript";

// Run the actual projection code in Chrome with a small transcript fixture.
// Data URLs keep this Range regression independent of Next, ports and fonts.
async function browserModule(file, rewrite = code => code) {
	const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
	const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext } });
	return moduleUrl(rewrite(outputText));
}
const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;

test("Chromium Range boundaries use the same tutor chunks for text and Markdown", async t => {
	const citations = await browserModule("src/core/citations.ts");
	const selection = await browserModule("components/selection-text.ts", code => code.replace('"@/src/core"', JSON.stringify(citations)));
	const require = createRequire(import.meta.url);
	const turndown = moduleUrl(await readFile(require.resolve("turndown/lib/turndown.browser.es.js"), "utf8"));
	const markdown = await browserModule("components/selection-markdown.ts", code => code.replace('"./selection-text"', JSON.stringify(selection)).replace('"turndown"', JSON.stringify(turndown)));
	const home = await mkdtemp(path.join(tmpdir(), "lh-selection-range-"));
	let browser;
	try {
		browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			env: { PATH: process.env.PATH, HOME: home, TMPDIR: home }, userDataDir: home, headless: true, pipe: true, args: ["--disable-background-networking"] });
		const page = await browser.newPage();
		const table = "| Key |\n| --- |\n| **highlight** |";
		const fence = "```demo\n| literal |\n```";
		const results = await page.evaluate(async ({ selection, markdown, table, fence }) => {
			const { captureSelection } = await import(selection);
			const { selectionToMarkdown } = await import(markdown);
			document.head.innerHTML = "<style>.clipped { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }</style>";
			document.body.innerHTML = `<div id="viewport">
				<div data-source-message-id="lesson"><p>Opening paragraph</p><table><thead><tr><th>Key</th></tr></thead><tbody><tr><td><strong>highlight</strong></td></tr></tbody></table><p>Just after the table</p></div>
				<div data-source-message-id="lesson"><h2>Second part</h2><ol start="4"><li>Not selected</li><li><em>Fifth</em><ul><li><strong>Nested</strong></li></ul></li><li>Not selected either</li></ol></div>
				<p data-source-message-id="gapped" id="gap">Before <span style="user-select: none">not selectable</span> after</p>
				<div data-source-message-id="footnote"><p>This has a footnote<sup>1</sup>.</p><section><h2 class="clipped">Footnotes</h2><ol><li>Visible footnote paragraph.</li></ol></section></div>
				<p data-source-message-id="pipes">| Key |<br>| --- |<br>| Value |</p>
				<p data-source-message-id="emphasis"><em>three</em><span><em>four</em></span></p>
				<p data-source-message-id="math"><span class="katex" data-tex="x">x</span><span class="katex" data-tex="y">y</span></p>
				<p data-source-message-id="separated"><em>one</em> <em>two</em> <span class="katex" data-tex="x">x</span> <span class="katex" data-tex="y">y</span></p>
				<div data-source-message-id="fence"><span>rendered fence</span></div>
			</div>`;
			const viewport = document.querySelector("#viewport");
			viewport.querySelector("table").setAttribute("data-selection-markdown", table);
			viewport.querySelector('[data-source-message-id="fence"]').setAttribute("data-selection-markdown", fence);
			const [opening, after] = [...viewport.querySelectorAll("p")].map(p => p.firstChild);
			const first = viewport.querySelector("th").firstChild;
			const last = viewport.querySelector("strong").firstChild;
			const select = (start, from, end, to) => {
				const range = document.createRange();
				range.setStart(start, from);
				range.setEnd(end, to);
				const current = getSelection();
				current.removeAllRanges();
				current.addRange(range);
				return captureSelection(viewport, current);
			};
			const heading = viewport.querySelector("h2").firstChild;
			const fifth = viewport.querySelector("em").firstChild;
			const wholeSource = id => {
				const source = viewport.querySelector(`[data-source-message-id="${id}"]`);
				const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
				const start = walker.nextNode();
				let end = start;
				for (let node = walker.nextNode(); node; node = walker.nextNode()) end = node;
				return select(start, 0, end, end.length);
			};
			const nested = viewport.querySelector("ul strong").firstChild;
			const gap = viewport.querySelector("#gap");
			const pairs = [select(opening, 0, first, 0), select(last, last.length, after, 4),
				select(opening, 0, first, 1), select(last, last.length - 1, after, 4), select(last, 2, last, 4),
				select(heading, 7, heading, heading.length), select(fifth, 1, nested, 4),
				select(after, 0, heading, 6), select(gap.firstChild, 0, gap.lastChild, 6), wholeSource("fence"), wholeSource("separated")]
				.map(capture => [capture.selector.text, selectionToMarkdown(capture)]);
			const regressions = Object.fromEntries(["footnote", "pipes", "emphasis", "math"].map(id => {
				const capture = wholeSource(id);
				return [id, { selector: capture.selector, markdown: selectionToMarkdown(capture) }];
			}));
			return { pairs, regressions };
		}, { selection, markdown, table, fence });
		assert.deepEqual(results.pairs, [
			...(["Opening paragraph", "Just", `Opening paragraph\n\n${table}`, `${table}\n\nJust`, table].map(value => [value, value])),
			["part", "## part"],
			["ifth\nNest", "5.  *ifth*\n    -   **Nest**"],
			["Just after the table\nSecond", "Just after the table\n\n## Second"],
			["Before not selectable after", null],
			[fence, fence],
			["one two $x$ $y$", "*one* *two* $x$ $y$"],
		]);
		const { footnote, pipes, emphasis, math } = results.regressions;
		await t.test("a clipped footnote heading remains in the legacy quote only", () => {
			const text = "This has a footnote1.\nFootnotes\nVisible footnote paragraph.";
			assert.deepEqual(footnote.selector, { text, start: 0, end: text.length, prefix: "", suffix: "" });
			assert.equal(footnote.markdown, undefined);
		});
		await t.test("literal pipes round-trip as prose rather than GFM table syntax", () => {
			assert.equal(pipes.selector.text, "| Key |\n| --- |\n| Value |");
			const html = renderToStaticMarkup(createElement(Streamdown, { mode: "static" }, pipes.markdown));
			assert.doesNotMatch(html, /<table\b/);
			assert.match(html, /<p\b[^>]*>\| Key \|<br\s*\/?>\n?\| --- \|<br\s*\/?>\n?\| Value \|<\/p>/);
		});
		await t.test("adjacent emphasis falls back rather than merging or adding text", () => {
			assert.equal(emphasis.selector.text, "threefour");
			assert.equal(emphasis.markdown, undefined);
		});
		await t.test("adjacent math atoms fall back rather than merging or adding text", () => {
			assert.equal(math.selector.text, "$x$$y$");
			assert.equal(math.markdown, undefined);
		});
	} finally {
		await browser?.close();
		await rm(home, { recursive: true, force: true });
	}
});
