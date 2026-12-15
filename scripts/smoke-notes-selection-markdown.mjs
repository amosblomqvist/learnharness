/** Real Chrome Ranges for Notes' optional Markdown projection. */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import puppeteer from "puppeteer-core";
import ts from "typescript";

async function browserModule(file, rewrite = code => code) {
	const code = await readFile(new URL("../" + file, import.meta.url), "utf8");
	const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext } });
	return "data:text/javascript;base64," + Buffer.from(rewrite(outputText)).toString("base64");
}

test("preserves selected tutor emphasis, ordinary code and existing Markdown blocks without copying unrelated content", async () => {
	const citations = await browserModule("src/core/citations.ts");
	const selection = await browserModule("components/selection-text.ts", code => code.replace('"@/src/core"', JSON.stringify(citations)));
	const formatting = await browserModule("components/selection-markdown.ts", code => code.replace('"./selection-text"', JSON.stringify(selection)));
	const home = await mkdtemp(path.join(tmpdir(), "lh-notes-selection-markdown-"));
	let browser;
	try {
		browser = await puppeteer.launch({
			executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			userDataDir: home, headless: true, pipe: true, args: ["--disable-background-networking"],
		});
		const page = await browser.newPage();
		const table = "| Key |\n| --- |\n| **value** |";
		const fence = "\x60".repeat(3);
		const diagram = fence + "mermaid\nflowchart LR\nA --> B\n" + fence;
		const plugin = fence + "sample\nstored source\n" + fence;
		const result = await page.evaluate(async ({ selection, formatting, table, diagram, plugin }) => {
			const { captureSelection } = await import(selection);
			const { formatSelectionMarkdown } = await import(formatting);
			document.body.innerHTML = '<div id="view"><div data-source-message-id="m1"><p id="prose">Wrap <strong>alpha <em>and beta</em></strong>, <code>one\x60two</code> and <a href="unhandled:never-read-me" title="PRIVATE">a label</a>.</p><p id="hidden">Only <strong>this</strong><span style="display:none">HIDDEN</span><button>CONTROL</button><span hidden>EXCLUDED</span> stays.</p><p id="formula">Then <b>solve</b> <span class="katex" data-tex="x^2">visual glyph</span>.</p><table><tr><th>Key</th></tr><tr><td>value</td></tr></table><div id="diagram"><svg><text>A</text></svg></div><div id="plugin"><span>plugin render</span></div><div data-streamdown="code-block-body" data-language="python"><pre><code><span><span>first</span><span> = 1</span></span><span>\n</span><span><span>    </span><span>second</span><span> = 2</span></span></code></pre></div><p id="after">Finish here.</p></div><div data-source-message-id="m2"><p id="adjacent">Other answer: never collect this.</p></div><div data-source-message-id="c_live"><p id="stream">Still streaming.</p></div></div>';
			const viewport = document.querySelector("#view");
			viewport.querySelector("table").setAttribute("data-selection-markdown", table);
			viewport.querySelector("#diagram").setAttribute("data-selection-markdown", diagram);
			viewport.querySelector("#plugin").setAttribute("data-selection-markdown", plugin);
			const pick = query => viewport.querySelector(query);
			const text = query => pick(query).firstChild;
			const select = (a, from, b, to) => {
				const range = document.createRange();
				range.setStart(a, from); range.setEnd(b, to);
				const live = getSelection(); live.removeAllRanges(); live.addRange(range);
				return captureSelection(viewport, live);
			};
			const contents = query => select(text(query), 0, pick(query).lastChild, pick(query).lastChild.length);
			const exact = contents("#prose");
			const mixed = [exact.selector, formatSelectionMarkdown(exact)];
			const hidden = formatSelectionMarkdown(contents("#hidden"));
			const short = formatSelectionMarkdown(select(text("#prose strong"), 1, text("#prose strong"), 3));
			const beforeTable = formatSelectionMarkdown(select(text("#formula"), 0, text("td"), 2));
			const atoms = formatSelectionMarkdown(select(text("#formula"), 0, text("#after"), 6));
			const code = select(text("pre code > span:first-child > span:first-child"), 1, text("pre code > span:last-child > span:last-child"), 4);
			const codeSnippet = formatSelectionMarkdown(code);
			const between = [beforeTable, atoms];
			const adjacent = select(text("#prose"), 0, text("#adjacent"), 8);
			const stale = formatSelectionMarkdown(exact);
			const streaming = select(text("#stream"), 0, text("#stream"), 5);
			const unformatted = formatSelectionMarkdown(contents("#after"));
			const tableOnly = formatSelectionMarkdown(select(text("td"), 0, text("td"), 1));
			return { mixed, short, hidden, between, codeSnippet, adjacent, stale, streaming,
				fallsBack: unformatted === undefined && tableOnly === undefined };
		}, { selection, formatting, table, diagram, plugin });
		assert.equal(result.mixed[0].text, "Wrap alpha and beta, one\x60two and a label.");
		assert.equal(result.mixed[1], "Wrap **alpha *and beta***, \x60\x60one\x60two\x60\x60 and a label.");
		assert.equal(result.short, "**lp**");
		assert.equal(result.hidden, "Only **this** stays.");
		assert.equal(result.between[0], "Then **solve** $x^2$.\n\n" + table);
		assert.equal(result.between[1], ["Then **solve** $x^2$.", table, diagram, plugin,
			fence + "python\nfirst = 1\n\n    second = 2\n" + fence + "\nFinish"].join("\n\n"));
		assert.equal(result.codeSnippet, fence + "python\nirst = 1\n\n    second = 2\n" + fence);
		assert.equal(result.adjacent, null);
		assert.equal(result.stale, null);
		assert.equal(result.streaming, null);
		assert.ok(result.fallsBack, "plain prose and already-complete Markdown blocks use the existing projection");
	} finally {
		await browser?.close();
		await rm(home, { recursive: true, force: true });
	}
});
