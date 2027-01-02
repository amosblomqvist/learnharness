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
const renderMarkdown = markdown => renderToStaticMarkup(createElement(Streamdown, { mode: "static" }, markdown));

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
		const fence = "```demo\n| literal |\n7) literal code\n```";
		const details = renderMarkdown("Detail start.\n\n<details><summary>Visible summary</summary><p>Closed detail text</p></details>\n\nDetail end.");
		const orderedProse = renderMarkdown(String.raw`7\) literal prose`);
		const link = renderMarkdown("Link start [visible **bold** label](https://example.test/private) link end.");
		const results = await page.evaluate(async ({ citations, selection, markdown, table, fence, details, orderedProse, link }) => {
			const { captureSelection, readSourceText, resolveCitationRange, sourceElements } = await import(selection);
			const { createTextSelector } = await import(citations);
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
				<div data-source-message-id="code"><pre><code>7) literal code</code></pre></div>
				<div data-source-message-id="details">${details}</div>
				<div data-source-message-id="ordered-prose">${orderedProse}</div>
				<div data-source-message-id="link">${link}</div>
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
				select(after, 0, heading, 6), select(gap.firstChild, 0, gap.lastChild, 6), wholeSource("fence"), wholeSource("code"), wholeSource("separated")]
				.map(capture => [capture.selector.text, selectionToMarkdown(capture)]);
			const regressions = Object.fromEntries(["footnote", "pipes", "emphasis", "math"].map(id => {
				const capture = wholeSource(id);
				return [id, { selector: capture.selector, markdown: selectionToMarkdown(capture) }];
			}));
			const result = capture => ({ selector: capture.selector, markdown: selectionToMarkdown(capture) });
			const disclosure = viewport.querySelector("details");
			const [detailStart, , detailEnd] = viewport.querySelectorAll('[data-source-message-id="details"] p');
			const allDetails = () => result(select(detailStart.firstChild, 0, detailEnd.firstChild, detailEnd.textContent.length));
			const closedDetails = allDetails();
			const summary = disclosure.querySelector("summary").firstChild;
			const summaryOnly = result(select(summary, 0, summary, summary.length));
			disclosure.open = true;
			const openDetails = allDetails();
			const literal = viewport.querySelector('[data-source-message-id="ordered-prose"] p').firstChild;
			const ordered = result(select(literal, 0, literal, literal.length));
			const linkButton = viewport.querySelector('button[data-streamdown="link"]');
			const before = linkButton.previousSibling, afterLink = linkButton.nextSibling;
			const linkResults = {
				across: result(select(before, 0, afterLink, afterLink.length)),
				intoLabel: result(select(before, 0, linkButton.firstChild, 1)),
				upToLabel: result(select(before, 0, linkButton.firstChild, 0)),
			};
			const linkLabel = linkButton.querySelector("[data-streamdown=strong], strong").firstChild;
			linkResults.labelOnly = result(select(linkLabel, 0, linkLabel, linkLabel.length));
			const lessons = sourceElements(viewport, "lesson");
			const resolves = (id, selector, range) => {
				const hit = resolveCitationRange(viewport, id, selector);
				return !!hit && hit.startContainer === range.startContainer && hit.startOffset === range.startOffset &&
					hit.endContainer === range.endContainer && hit.endOffset === range.endOffset;
			};
			const around = node => {
				const range = document.createRange();
				range.selectNode(node);
				return range;
			};
			// Until links were part of the quote, the text on either side closed up.
			const beforeLinks = select(before, 5, afterLink, 5);
			linkResults.resolves = [beforeLinks.selector, createTextSelector("Link start  link end.", 5, 16)]
				.map(selector => resolves("link", selector, beforeLinks.range));
			const whole = select(first, 0, last, last.length);
			const oldAtomic = readSourceText(lessons).text;
			const atomicOffset = oldAtomic.indexOf(table);
			const legacy = "Opening paragraph\nKey\nhighlight\nJust after the table\nSecond part\nNot selected\nFifth\nNested\nNot selected either";
			const legacyOffset = legacy.indexOf("highlight");
			const word = select(last, 2, last, 4);
			const history = {
				whole: result(whole),
				legacy: resolves("lesson", createTextSelector(legacy, legacyOffset + 2, legacyOffset + 4), word.range),
				atomic: resolves("lesson", createTextSelector(oldAtomic, atomicOffset, atomicOffset + table.length), around(viewport.querySelector("table"))),
				current: resolves("lesson", word.selector, word.range),
			};

			const source = document.createElement("div");
			source.setAttribute("data-source-message-id", "cells");
			source.innerHTML = `<table id="cells"><tbody>
				<tr><td id="a"> a<br>two</td><td> </td><td><strong id="bold">bold</strong></td></tr>
				<tr><td id="dash">---</td><td>:--</td><td>---</td></tr>
				<tr><td><button data-streamdown="link"><em id="label">label</em></button></td><td><span class="katex" data-tex="x^2" id="tex">x2</span></td><td>end </td></tr>
				<tr><td id="blocks"><p>first</p><p>second</p></td><td id="other">other</td></tr>
			</tbody></table><table id="middle"><tr><td> Middle </td><td> </td></tr></table><table id="tail"><tr><td id="tail-text">Tail end</td></tr></table>`;
			viewport.append(source);
			const middle = "| Middle |\n| --- |";
			for (const [node, value] of [...source.querySelectorAll("table")].map((node, index) => [node, ["table source", middle, "tail source"][index]])) {
				node.setAttribute("data-selection-markdown", value);
			}
			const node = id => source.querySelector("#" + id).firstChild;
			const a = node("a"), two = a.parentNode.lastChild, dash = node("dash"), bold = node("bold"), label = node("label"), tex = node("tex");
			const cellCases = {
				break: result(select(a, 1, two, 3)),
				multi: result(select(a, 1, dash.parentNode.parentNode.lastElementChild.firstChild, 3)),
				bold: result(select(two, 0, bold, 3)),
				link: result(select(label, 1, label, 4)),
				formula: result(select(tex, 0, tex, 1)),
				blocks: result(select(node("blocks").firstChild, 0, node("other"), 4)),
			};
			const middleText = node("middle").querySelector("td").firstChild;
			cellCases.blankEdges = result(select(middleText, 1, middleText, 7));
			const acrossTables = select(node("other"), 2, node("tail-text"), 4);
			cellCases.tables = { ...result(acrossTables), resolves: resolves("cells", acrossTables.selector, acrossTables.range) };
			return { pairs, regressions, closedDetails, summaryOnly, openDetails, ordered, linkResults, history, cellCases };
		}, { citations, selection, markdown, table, fence, details, orderedProse, link });
		assert.deepEqual(results.pairs, [
			["Opening paragraph", "Opening paragraph"],
			["Just", "Just"],
			["Opening paragraph\n\nK", "Opening paragraph\n\nK"],
			["t\n\nJust", "**t**\n\nJust"],
			["gh", "**gh**"],
			["part", "## part"],
			["ifth\nNest", "5.  *ifth*\n    -   **Nest**"],
			["Just after the table\nSecond", "Just after the table\n\n## Second"],
			["Before not selectable after", null],
			[fence, fence],
			["7) literal code", "```\n7) literal code\n```"],
			["one two $x$ $y$", "*one* *two* $x$ $y$"],
		]);
		await t.test("whole tables and both older citation projections still resolve", () => {
			const { whole, ...matches } = results.history;
			assert.equal(whole.selector.text, table);
			assert.equal(whole.markdown, table);
			assert.deepEqual(matches, { legacy: true, atomic: true, current: true });
		});
		await t.test("partial cells retain formatting and use row breaks without creating a GFM table", () => {
			const cells = results.cellCases;
			for (const [key, text, markdown] of [
				["break", "a\ntwo", "a  \ntwo"],
				["multi", "a two |  | bold\n--- | :-- | ---", "a two |  | **bold**  \n&#45;-- | :&#45;&#45; | &#45;--"],
				["bold", "two |  | bol", "two |  | **bol**"],
				["link", "abe", "*abe*"],
				["formula", "$x^2$", "$x^2$"],
				["blocks", "first second | othe", undefined],
				["blankEdges", "| Middle |\n| --- |", "| Middle |\n| --- |"],
				["tables", "her\n\n| Middle |\n| --- |\n\nTail", "her\n\n| Middle |\n| --- |\n\nTail"],
			]) {
				assert.equal(cells[key].selector.text, text, key);
				assert.equal(cells[key].markdown, markdown, key);
			}
			assert.doesNotMatch(renderMarkdown(cells.multi.markdown), /<table\b/);
			assert.ok(cells.tables.resolves);
		});
		const { footnote, pipes, emphasis, math } = results.regressions;
		await t.test("a clipped footnote heading remains in the legacy quote only", () => {
			const text = "This has a footnote1.\nFootnotes\nVisible footnote paragraph.";
			assert.deepEqual(footnote.selector, { text, start: 0, end: text.length, prefix: "", suffix: "" });
			assert.equal(footnote.markdown, undefined);
		});
		await t.test("literal pipes round-trip as prose rather than GFM table syntax", () => {
			assert.equal(pipes.selector.text, "| Key |\n| --- |\n| Value |");
			const html = renderMarkdown(pipes.markdown);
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
		await t.test("closed details lose only rich reconstruction, not the legacy quote", () => {
			const { closedDetails, summaryOnly, openDetails } = results;
			assert.equal(closedDetails.selector.text, "Detail start.\nVisible summary\nClosed detail text\nDetail end.");
			assert.deepEqual(closedDetails.selector, openDetails.selector);
			assert.equal(closedDetails.markdown, undefined);
			assert.equal(openDetails.markdown, "Detail start.\n\nVisible summary\n\nClosed detail text\n\nDetail end.");
			assert.equal(summaryOnly.selector.text, "Visible summary");
			assert.equal(summaryOnly.markdown, "Visible summary");
		});
		await t.test("a literal parenthesized ordered marker round-trips as prose", () => {
			assert.equal(results.ordered.selector.text, "7) literal prose");
			const html = renderMarkdown(results.ordered.markdown);
			assert.doesNotMatch(html, /<ol\b/);
			assert.match(html, /<p\b[^>]*>7\) literal prose<\/p>/);
		});
		await t.test("link labels are part of the quote and older citations without them still resolve", () => {
			const { across, intoLabel, upToLabel, labelOnly, resolves } = results.linkResults;
			assert.equal(across.selector.text, "Link start visible bold label link end.");
			assert.equal(across.markdown, across.selector.text);
			assert.equal(intoLabel.selector.text, "Link start v");
			assert.equal(intoLabel.markdown, "Link start v");
			assert.equal(upToLabel.selector.text, "Link start ");
			assert.equal(labelOnly.selector.text, "bold");
			assert.equal(labelOnly.markdown, "bold");
			assert.deepEqual(resolves, [true, true]);
		});
	} finally {
		await browser?.close();
		await rm(home, { recursive: true, force: true });
	}
});
