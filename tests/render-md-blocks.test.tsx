/**
 * Render tests for the chrome-melt wave (2026-09-19): the md-blocks
 * component overrides (Streamdown `components` prop) + the session-scoped
 * overlays. Idiom shared with render-markdown.test.tsx: static HTML via
 * react-dom/server (no DOM, effects never run — mermaid stays at its
 * skeleton, the overlays render their shells). tsx note: classic JSX
 * transform — the React global shim below provides React.
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
const renderToStaticMarkup = (node: React.ReactNode) => renderMarkup(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
import { parseHTML } from "linkedom";
import { MessageResponse, ToolContentResponse } from "../components/ai-elements/message.tsx";
import { chartSize } from "../components/session-overlay.tsx";
import { renderMermaid, resolvedChartFont } from "../components/mermaid-render.ts";
import { PlanPopup } from "../components/plan-block.tsx";
import { MarkdownCode, codeSource, mdComponents, tableNodeToMarkdown } from "../components/md-blocks.tsx";

function render(md: string): string {
	return renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
}

describe("md-blocks — mermaid", () => {
	it("renders synchronously as an app-owned SVG block, never a code block, source never leaks", () => {
		const html = render("```mermaid\ngraph TD\nA --> B\n```");
		assert.ok(html.includes('data-testid="md-mermaid"'), "the app-owned mermaid block mounts");
		assert.ok(html.includes("pele-flowchart"), "renders SVG synchronously via Pele");
		assert.ok(
			!html.includes('data-streamdown="code-block"'),
			"mermaid fences must not render as code blocks",
		);
		assert.ok(!html.includes("graph TD"), "chart source is not leaked as text");
		// No chat page mounted → no overlay context → no expand button.
		assert.ok(!html.includes('data-testid="md-mermaid-expand"'), "expand hidden without a session context");
	});

	it("typesets $$...$$ TeX labels, enforces trust:false/maxSize/idPrefix, caps holder in em, and cleans up DOM probe", () => {
		const mathBox = (chart: string, font?: string, idPrefix?: string) => {
			const result = renderMermaid(chart, font, idPrefix);
			assert.equal(result.error, null);
			const match = /<foreignObject class="pele-math"[^>]*\bwidth="([\d.]+)"[^>]*\bheight="([\d.]+)"/.exec(result.svg ?? "");
			assert.ok(match, "expected pele-math foreignObject with width & height");
			return { w: Number(match[1]), h: Number(match[2]), svg: result.svg! };
		};

		const ok = renderMermaid('flowchart LR\nA["$$\\frac{1}{2}$$"] --> B["$$\\vec{v}$$"]');
		assert.equal(ok.error, null);
		assert.ok(ok.svg?.includes('class="pele-math"'));
		assert.match(ok.svg ?? "", /<mfrac[\s>]/);

		// Inline block emits an `em` max-width cap in SSR so Reading sizes > 16px scale cleanly.
		const blockHtml = render("```mermaid\ngraph TD\nA --> B\n```");
		assert.match(blockHtml, /max-width:[\d.]+em/, "holder uses em max-width cap");

		// Real Temml trust: false gates reject \includegraphics and \style (both pass under trust: true).
		const blockedImg = renderMermaid('flowchart LR\nA["$$\\includegraphics{https://example.invalid/x.png}$$"]');
		assert.equal(blockedImg.error, null);
		assert.ok(!blockedImg.svg?.includes('class="pele-math"'));
		assert.ok(!blockedImg.svg?.includes("<img"));
		const blockedStyle = renderMermaid('flowchart LR\nA["$$\\style{color:red}{x}$$"]');
		assert.equal(blockedStyle.error, null);
		assert.ok(!blockedStyle.svg?.includes('class="pele-math"'));

		// maxSize caps giant \rule dimensions so a single expression cannot shrink the whole diagram.
		const cappedRule = mathBox('flowchart LR\nA["$$\\rule{9999em}{9999em}$$"]');
		assert.ok(cappedRule.svg.includes("25em"), "Temml maxSize clamps huge \\rule width");

		// Distinct idPrefix prevents accTitle ID collisions across charts.
		const titled1 = renderMermaid("flowchart LR\naccTitle: One\nA --> B", undefined, "c1");
		const titled2 = renderMermaid("flowchart LR\naccTitle: Two\nA --> B", undefined, "c2");
		assert.ok(titled1.svg?.includes("c1-title") && titled2.svg?.includes("c2-title"));

		const simpleH = mathBox('flowchart LR\nA["$$x$$"]').h;
		const fracH = mathBox('flowchart LR\nA["$$\\frac{a}{b}$$"]').h;
		const matrixH = mathBox('flowchart LR\nA["$$\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}$$"]').h;
		assert.ok(fracH > simpleH, `fraction (${fracH}) should be taller than variable (${simpleH})`);
		assert.ok(matrixH > fracH, `matrix (${matrixH}) should be taller than fraction (${fracH})`);

		// Exercise the real post-mount DOM probe path (getComputedStyle + getBoundingClientRect)
		// plus probe cleanup and throw-safe fallback to estimateMathSize.
		const prevDoc = globalThis.document;
		const prevGetCS = globalThis.getComputedStyle;
		const { document: domDoc } = parseHTML('<!doctype html><html><body><div class="lh-prose" id="holder"></div></body></html>');
		const holder = domDoc.getElementById("holder")!;
		let shouldThrow = false;
		const elemProto = Object.getPrototypeOf(Object.getPrototypeOf(holder)) as { getBoundingClientRect?: () => DOMRect };
		const prevRect = elemProto.getBoundingClientRect;
		elemProto.getBoundingClientRect = () => {
			if (shouldThrow) throw new Error("layout unavailable");
			return { width: 73.2, height: 29.4, top: 0, left: 0, bottom: 29.4, right: 73.2, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
		};
		try {
			globalThis.document = domDoc as unknown as Document;
			globalThis.getComputedStyle = ((el: Element) => ({ fontFamily: el === holder ? "Georgia, serif" : "monospace" })) as typeof getComputedStyle;
			const font = resolvedChartFont(holder);
			assert.equal(font, "Georgia, serif", "resolvedChartFont reads the passed holder, not another element");
			const measured = mathBox('flowchart LR\nA["$$x^2$$"]', font);
			assert.equal(measured.w, 76, "measured width (ceil 73.2 + 2px pad) reaches foreignObject");
			assert.equal(measured.h, 32, "measured height (ceil 29.4 + 2px pad) reaches foreignObject");
			assert.equal(domDoc.body.querySelector(".pele-math"), null, "DOM probe is removed after render");

			shouldThrow = true;
			const fallback = mathBox('flowchart LR\nA["$$x^2$$"]', font);
			assert.ok(fallback.w > 0 && fallback.h > 0, "probe error falls back to estimateMathSize instead of failing chart");
			assert.equal(domDoc.body.querySelector(".pele-math"), null, "DOM probe is removed even when measurement throws");
		} finally {
			elemProto.getBoundingClientRect = prevRect;
			globalThis.document = prevDoc;
			globalThis.getComputedStyle = prevGetCS;
		}
	});
});

describe("md-blocks — tables", () => {
	type TableNode = Parameters<typeof tableNodeToMarkdown>[0];
	const text = (value: string): TableNode["children"][number] => ({ type: "text", value });
	const element = (tagName: string, children: TableNode["children"], properties: TableNode["properties"] = {}): TableNode => ({
		type: "element", tagName, properties, children,
	});
	const cellTable = (children: TableNode["children"]) => element("table", [
		element("thead", [element("tr", [element("th", [text("Value")])])]),
		element("tbody", [element("tr", [element("td", children)])]),
	]);
	/** The hast node the table override receives when `md` goes through the
	 *  real message pipeline — how a pasted copy is read back. */
	const parseTable = (md: string): TableNode => {
		const original = mdComponents.table as (props: React.ComponentProps<"table"> & { node?: TableNode }) => React.ReactNode;
		let captured: TableNode | undefined;
		mdComponents.table = ((props: React.ComponentProps<"table"> & { node?: TableNode }) => {
			captured = props.node;
			return original(props);
		}) as typeof mdComponents.table;
		try {
			render(md);
		} finally {
			mdComponents.table = original as typeof mdComponents.table;
		}
		assert.ok(captured, "the table override receives the hast node");
		return captured;
	};
	const firstCell = (table: TableNode): TableNode => {
		const cells: TableNode[] = [];
		const walk = (node: TableNode) => node.children.forEach(child => {
			if (child.type !== "element") return;
			if (child.tagName === "td") cells.push(child);
			else walk(child);
		});
		walk(table);
		assert.ok(cells[0], "the table has a body cell");
		return cells[0];
	};
	const textOf = (node: TableNode): string => node.children.map(child => child.type === "text" ? child.value : child.type === "element" ? textOf(child) : "").join("");
	const find = (node: TableNode, tagName: string): TableNode[] => node.children.flatMap(child =>
		child.type !== "element" ? [] : child.tagName === tagName ? [child, ...find(child, tagName)] : find(child, tagName));

	it("copies the issue example as markdown that renders with its inline formatting intact", () => {
		const node = element("table", [
			element("thead", [element("tr", [
				element("th", [text("Expression")]),
				element("th", [text("New objects")]),
				element("th", [text("Shared with the original")]),
			])]),
			element("tbody", [element("tr", [
				element("td", [
					element("code", [text("a.copy()")]), text(", "),
					element("code", [text("a[:]")]), text(", "),
					element("code", [text("list(a)")]),
				]),
				element("td", [text("the "), element("strong", [text("outer list")])]),
				element("td", [element("em", [text("every")]), text(" element")]),
			])]),
		]);
		const copied = tableNodeToMarkdown(node);
		assert.equal(copied, [
			"| Expression | New objects | Shared with the original |",
			"| --- | --- | --- |",
			"| `a.copy()`, `a[:]`, `list(a)` | the **outer list** | *every* element |",
		].join("\n"));
		const { document } = parseHTML(render(copied));
		assert.deepEqual(Array.from(document.querySelectorAll("td code"), code => code.textContent), ["a.copy()", "a[:]", "list(a)"]);
		assert.equal(document.querySelector("td strong")?.textContent, "outer list");
		assert.equal(document.querySelector("td em")?.textContent, "every");
	});

	it("copies a table rendered by the real message pipeline back to its markdown source", () => {
		const source = [
			"| Expression | New objects | Shared with the original |",
			"| :--- | :---: | ---: |",
			"| `a.copy()`, `a[:]`, `list(a)` | the **outer list** | *every* ~~old~~ element |",
			"| $x^2$ | [Guide](https://example.invalid/guide) | a\\|b |",
		].join("\n");
		assert.equal(tableNodeToMarkdown(parseTable(source)), source);
	});

	it("round-trips HTML-only KaTeX source in headers and formatted cells (#1131)", () => {
		const source = [
			"| $x^2$ | Meaning |",
			"| --- | --- |",
			String.raw`| **$\frac{1}{2}$** and $x\|y$ | $$\text{\$5}$$, a\|b |`,
		].join("\n");
		const copied = tableNodeToMarkdown(parseTable(source));
		assert.equal(copied, source);
		const { document } = parseHTML(render(copied));
		assert.equal(document.querySelectorAll("tbody td").length, 2);
		assert.deepEqual([...document.querySelectorAll("table .katex[data-tex]")].map(formula => formula.getAttribute("data-tex")), [
			"x^2", String.raw`\frac{1}{2}`, String.raw`x\|y`, String.raw`\text{\$5}`,
		]);
		assert.equal(document.querySelector("td strong .katex")?.getAttribute("data-tex"), String.raw`\frac{1}{2}`);
	});

	it("keeps link destinations, nested formatting, deletion and breaks while escaping cell pipes", () => {
		const node = cellTable([
			element("a", [element("strong", [text("Guide")])], { href: "https://example.invalid/guide" }),
			text(" "), element("a", [text("no href")]),
			text(" "), element("del", [text("old")]),
			element("br", []), element("span", [text("a|b\nnext")]),
		]);
		assert.equal(tableNodeToMarkdown(node), [
			"| Value |",
			"| --- |",
			"| [**Guide**](https://example.invalid/guide) no href ~~old~~<br>a\\|b next |",
		].join("\n"));
	});

	it("uses safe code fences and padding, including pipes and newlines in code", () => {
		const cases: [source: string, expected: string][] = [
			["a|b", "`a\\|b`"],
			["`x`", "`` `x` ``"],
			["a``b", "```a``b```"],
			[" x ", "`  x  `"],
			["  ", "`  `"],
			["a\nb", "`a b`"],
		];
		for (const [source, expected] of cases) {
			const copied = tableNodeToMarkdown(cellTable([element("code", [text(source)])]));
			assert.equal(copied, `| Value |\n| --- |\n| ${expected} |`);
			// Read back, the span holds the original code (a newline in a
			// cell can only come back as the space it was copied as).
			const [code, ...rest] = find(firstCell(parseTable(copied)), "code");
			assert.ok(code && rest.length === 0, `one code span for ${JSON.stringify(source)}`);
			assert.equal(textOf(code), source.replace(/\n/g, " "));
		}
	});

	it("escapes literal cell text so markdown punctuation and HTML-looking text paste back as text", () => {
		const source = "| A |\n| --- |\n| **a \\*b\\* c** and \\<span> x\\_y \\$5 snake_case \\&amp; Q&A \\[x](y) [y] \\~~z~~ a\\\\b |";
		const original = parseTable(source);
		const copied = tableNodeToMarkdown(original);
		assert.ok(!copied.includes("\\]"), "no `\\[…\\]`, which would read back as display math");
		const reread = parseTable(copied);
		const [before, after] = [firstCell(original), firstCell(reread)];
		assert.equal(textOf(after), textOf(before), "the pasted copy reads back as the same text");
		assert.equal(textOf(before), "a *b* c and <span> x_y $5 snake_case &amp; Q&A [x](y) [y] ~~z~~ a\\b");
		assert.deepEqual(find(after, "strong").map(textOf), ["a *b* c"], "only the real bold is bold");
		for (const tag of ["em", "a", "del", "span", "code"]) assert.equal(find(after, tag).length, 0, `no ${tag} made out of literal text`);
		assert.equal(tableNodeToMarkdown(reread), copied, "copying the pasted copy is stable");
	});

	it("writes link destinations that survive parentheses, spaces and titles when read back", () => {
		const source = '| A |\n| --- |\n| [Guide](<https://example.invalid/a)b>) [Two](<https://example.invalid/a b>) [T](https://example.invalid/x "Ti\\"tle") |';
		const copied = tableNodeToMarkdown(parseTable(source));
		assert.ok(copied.includes("[Guide](<https://example.invalid/a)b>)"), copied);
		const links = find(firstCell(parseTable(copied)), "a");
		assert.deepEqual(links.map(link => [link.properties.href, textOf(link)]), [
			["https://example.invalid/a)b", "Guide"],
			["https://example.invalid/a%20b", "Two"],
			["https://example.invalid/x", "T"],
		]);
		assert.equal(links[2]?.properties.title, 'Ti"tle');
	});

	it("round-trips closing brackets in labels and literal entities in link destinations and titles", () => {
		const source = '| A |\n| --- |\n| [Array \\] index](https://example.invalid/a?x=&amp;amp; "A &amp;amp; B") |';
		const copied = tableNodeToMarkdown(parseTable(source));
		const links = find(firstCell(parseTable(copied)), "a");
		assert.deepEqual(links.map(link => [textOf(link), link.properties.href, link.properties.title]), [
			["Array ] index", "https://example.invalid/a?x=&amp;", "A &amp; B"],
		]);
	});

	it("copies footnote references, images and inline HTML, and drops empty marks instead of leaving stray delimiters", () => {
		const footnote = tableNodeToMarkdown(parseTable("| A |\n| --- |\n| note[^n1] <kbd>K</kbd> |\n\n[^n1]: The note."));
		assert.equal(footnote, "| A |\n| --- |\n| note[^n1] K |", "a footnote reference keeps its label; HTML without a Markdown form keeps its text");
		assert.equal(tableNodeToMarkdown(cellTable([
			element("a", [text("1")], { href: "#user-content-fn-%", dataFootnoteRef: true }),
		])), "| Value |\n| --- |\n| 1 |", "a malformed reference retains its label without aborting copy");
		assert.equal(
			tableNodeToMarkdown(cellTable([element("img", [], { src: "https://example.invalid/a b.png", alt: "a *chart* ]", title: "T" })])),
			"| Value |\n| --- |\n| ![a \\*chart\\* &#93;](<https://example.invalid/a b.png> \"T\") |",
		);
		assert.equal(tableNodeToMarkdown(cellTable([element("img", [], { alt: "no source" })])), "| Value |\n| --- |\n| no source |");
		assert.equal(
			tableNodeToMarkdown(cellTable([text("a"), element("strong", []), element("em", []), element("del", []), text("b")])),
			"| Value |\n| --- |\n| ab |",
		);
	});

	it("copies KaTeX annotations once, including display wrappers and TeX pipes", () => {
		const katex = element("span", [
			element("span", [element("math", [element("semantics", [
				element("mi", [text("visual mathml")]),
				element("annotation", [text("x|y")], { encoding: "application/x-tex" }),
			])])], { className: ["katex-mathml"] }),
			element("span", [text("visual duplicate")], { className: ["katex-html"] }),
		], { className: ["katex"] });
		const node = cellTable([katex, text(" "), element("span", [katex], { className: ["katex-display"] })]);
		assert.equal(tableNodeToMarkdown(node), "| Value |\n| --- |\n| $x\\|y$ $x\\|y$ |");
	});

	it("keeps visual text once for formulas without usable source", () => {
		const visual = element("span", [text("2")], { className: ["katex-html"] });
		const mathml = element("span", [text("2")], { className: ["katex-mathml"] });
		const node = cellTable([
			element("span", [mathml, visual], { className: ["katex"] }), text(" "),
			element("span", [visual], { className: ["katex"], dataTex: "" }),
		]);
		assert.equal(tableNodeToMarkdown(node), "| Value |\n| --- |\n| 2 2 |");
	});

	it("preserves alignment from header properties and header or body styles", () => {
		const node = element("table", [
			element("thead", [element("tr", [
				element("th", [text("L")], { align: "left" }),
				element("th", [text("C")], { style: "color: red; text-align: center;" }),
				element("th", [text("R")]),
				element("th", [text("N")]),
			])]),
			element("tbody", [element("tr", [
				element("td", [text("1")]),
				element("td", [text("2")]),
				element("td", [text("3")], { style: "text-align: right" }),
				element("td", [text("4")]),
			])]),
		]);
		assert.equal(tableNodeToMarkdown(node), [
			"| L | C | R | N |",
			"| :--- | :---: | ---: | --- |",
			"| 1 | 2 | 3 | 4 |",
		].join("\n"));
	});

	it("handles empty tables and rows without section wrappers", () => {
		assert.equal(tableNodeToMarkdown(element("table", [])), "");
		assert.equal(tableNodeToMarkdown(element("table", [element("tr", [element("th", [text("A")])])])), "| A |\n| --- |");
	});

	it("sizes tables to fit the column or their minimum content, rather than always taking max-content width", () => {
		const css = readFileSync("app/globals.css", "utf8");
		const rule = css.match(/\[data-streamdown="table"\]\s*\{([^}]+)\}/)?.[1]?.replace(/\/\*[\s\S]*?\*\//g, "");
		assert.ok(rule);
		assert.match(rule, /\bwidth:\s*fit-content\s*;/);
		assert.doesNotMatch(rule, /\b(?:max-width|table-layout|word-break|overflow-wrap|max-height):/,
			"no new caps, forced layout or word-breaking policy; non-fitting tables keep their scroller");
		// Actual hugging/wrapping/scroll geometry needs the compiled-CSS browser
		// check; static rendering alone cannot prove CSS table sizing.
	});

	it("keeps the real table, scroller and rich cell contents on both message and tool-content paths", () => {
		const md = "| Topic | Details |\n| --- | --- |\n| `foo_bar` | **Bold** prose that can wrap. |\n| $x^2$ | [Guide](https://example.invalid/guide) |";
		for (const html of [render(md), renderToStaticMarkup(<ToolContentResponse mode="static">{md}</ToolContentResponse>)]) {
			const { document } = parseHTML(html);
			const wrapper = document.querySelector('[data-testid="md-table"]')!;
			const table = wrapper.querySelector('table[data-streamdown="table"]')!;
			assert.equal(table.parentElement?.className, "overflow-x-auto");
			assert.ok(table.classList.contains("w-full"), "the unlayered sizing rule, not a renderer rewrite, controls width");
			assert.equal(table.querySelectorAll("tr").length, 3);
			assert.equal(table.querySelectorAll("th").length, 2);
			assert.equal(table.querySelectorAll("td").length, 4);
			assert.equal(table.querySelector("code")?.textContent, "foo_bar");
			assert.equal(table.querySelector("strong")?.textContent, "Bold");
			assert.equal(table.querySelector(".katex[data-tex]")?.getAttribute("data-tex"), "x^2");
			assert.ok(table.textContent.includes("Guide"), "link text survives the normal link-safety renderer");
			assert.equal(wrapper.querySelectorAll('button[aria-label="Copy table"]').length, 1);
		}
	});

});

describe("md-blocks — codeSource (pure)", () => {
	it("extracts the fence source from string children and element-wrapped children", () => {
		assert.equal(codeSource("const x = 1;"), "const x = 1;");
		assert.equal(codeSource(<span>const x = 1;</span>), "const x = 1;");
	});
});

describe("session-scoped overlays (chrome-melt wave, 2026-09-19)", () => {
	it("chartSize reads the viewBox from a rendered svg (fallback for degenerate ones)", () => {
		assert.deepEqual(
			chartSize('<svg viewBox="0 0 900 700" xmlns="..."></svg>'),
			{ w: 900, h: 700 },
		);
		assert.deepEqual(chartSize("<svg></svg>"), { w: 600, h: 400 });
	});
});

describe("md-blocks — key-idea callouts (GitHub alerts, owner round 2026-10-07)", () => {
	it("all five GitHub markers box identically — one device, one meaning", () => {
		for (const kind of ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"]) {
			const html = render(`> [!${kind}]\n> Load-bearing words.`);
			assert.ok(html.includes('data-testid="md-callout"'), `${kind} boxes`);
			assert.ok(html.includes(`data-alert-kind="${kind.toLowerCase()}"`), `${kind} kind recorded`);
			assert.ok(!html.includes(`[!${kind}]`), `${kind} marker never leaks`);
		}
	});

	it("a standalone-marker callout (blank quote line) drops the empty paragraph", () => {
		const html = render("> [!IMPORTANT]\n>\n> The payoff lands here.");
		assert.ok(html.includes('data-testid="md-callout"'));
		assert.match(html, /The payoff lands here\./);
		assert.ok(!html.includes("[!IMPORTANT]"));
	});

	it("multi-paragraph callouts keep their structure", () => {
		const html = render("> [!IMPORTANT]\n> First the truth.\n>\n> Then the payoff.");
		assert.match(html, /First the truth\./);
		assert.match(html, /Then the payoff\./);
		assert.ok((html.match(/<p>/g) ?? []).length >= 2, "both paragraphs render inside the box");
	});

	it("plain blockquotes pass through untouched — no box for ordinary quotes", () => {
		const html = render("> Just an ordinary quote.");
		assert.ok(!html.includes('data-testid="md-callout"'), "no callout box");
		assert.match(html, /Just an ordinary quote\./);
	});
});

describe("parseAlertMarker (pure)", () => {
	it("non-paragraph openers and marker-less text return null", async () => {
		const { parseAlertMarker } = await import("../components/md-blocks.tsx");
		assert.equal(parseAlertMarker("just text"), null);
		assert.equal(parseAlertMarker(null), null);
		// a leading <em> node, not a paragraph: no crash, no alert
		const em = { type: "em", props: { children: "x" } } as never;
		assert.equal(parseAlertMarker(em), null);
	});
});

