/**
 * Punctuation glue (components/md-nobreak.ts): inline code/math and the
 * punctuation touching them render inside one span.lh-nobreak, which the
 * session page moves as one unit. Static render through MessageResponse.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { Element, Root } from "hast";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { setActiveInlineDecoratorSource, type InlineDecoratorEntry } from "../components/md-inline-decorators.ts";
import { rehypeGluePunctuation } from "../components/md-nobreak.ts";

function groups(md: string) {
	const html = renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
	const { document } = parseHTML(`<div id="r">${html}</div>`);
	const root = document.getElementById("r")!;
	return {
		root,
		glued: [...root.querySelectorAll(".lh-nobreak")].map((g) => ({
			text: g.textContent,
			math: g.querySelectorAll(".katex").length,
			code: g.querySelectorAll("code").length,
		})),
	};
}

describe("punctuation glue", () => {
	it("glues trailing punctuation to inline math (rendered by KaTeX inside the group)", () => {
		const { glued, root } = groups("for a function $f$, the slope.");
		assert.equal(glued.length, 1);
		assert.equal(glued[0]!.math, 1);
		assert.ok(glued[0]!.text!.endsWith(","));
		assert.ok(root.textContent!.includes(" the slope."), "the rest of the sentence stays outside");
	});

	it("glues leading and trailing punctuation to inline code", () => {
		const { glued } = groups("call it (`foo()`). Next");
		assert.deepEqual(glued, [{ text: "(foo())." , math: 0, code: 1 }]);
	});

	it("joins spans separated only by punctuation into one group", () => {
		const { glued } = groups("pairs $a$,$b$; done");
		assert.equal(glued.length, 1);
		assert.equal(glued[0]!.math, 2);
		assert.ok(glued[0]!.text!.endsWith(";"));
	});

	it("leaves spans with no touching punctuation, letters and code blocks alone", () => {
		assert.equal(groups("a $x$ b and `y` c").glued.length, 0);
		assert.equal(groups("中文`代码`中文").glued.length, 0, "letters (CJK) never glue: the text keeps wrapping");
		assert.equal(groups("```js\nf(x),\n```").glued.length, 0);
		assert.equal(groups("$$\nx,\n$$").glued.length, 0, "display math is not inline");
	});

	it("a link holding only code glues WHOLE: no text moves into or out of the link", () => {
		const { glued, root } = groups("see [`foo()`](https://example.com/x), then");
		assert.equal(glued.length, 1);
		const group = root.querySelector(".lh-nobreak")!;
		// (Streamdown renders links as its link-safety button.)
		const link = group.querySelector('[data-streamdown="link"]')!;
		assert.ok(link, "the link itself is inside the group");
		assert.equal(link.textContent, "foo()", "the link's text is exactly its code");
		assert.ok(group.textContent!.endsWith(","), "the comma rides beside the link, outside it");
		// A link with more than the span is not a unit: nothing is pulled in.
		const mixed = groups("see [the `foo()` call](https://example.com/x), then").root;
		assert.equal(mixed.querySelector('[data-streamdown="link"]')!.textContent, "the foo() call");
		assert.equal(mixed.querySelector('.lh-nobreak [data-streamdown="link"]'), null);
	});

	it("only a single KaTeX base, or its sole-formula punctuation group, is eligible for the session fallback", () => {
		const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
		const selector = css.match(/\/\* Amos, 2026-12-11: a single KaTeX base[^]*?\*\/\s*([^{}]+)\{\s*overflow-x: auto;/)?.[1]?.trim();
		assert.ok(selector);
		const matched = (md: string, preview = false) => {
			const { root } = groups(md);
			root.setAttribute("data-session-surface", "");
			if (preview) root.firstElementChild!.setAttribute("data-question-preview", "");
			return [...root.querySelectorAll(selector)].map((el) => el.className);
		};
		assert.deepEqual(matched("Use $x$ here"), ["katex"]);
		assert.deepEqual(matched("Use ($x$), here"), ["lh-nobreak"]);
		assert.deepEqual(matched("Use (**$x$**), here"), ["lh-nobreak"]);
		assert.deepEqual(matched("Use $x + y = z$ here"), []);
		assert.deepEqual(matched("Use ($x + y = z$), here"), []);
		assert.deepEqual(matched("Use $x$,$y$ here"), []);
		assert.deepEqual(matched("Use $x$,`y` here"), []);
		assert.deepEqual(matched("$$\nx\n$$"), []);
		assert.deepEqual(matched("Use $x$ here", true), []);
	});

	it("CJK punctuation glues like Latin", () => {
		const { glued } = groups("用`map`，然后");
		assert.equal(glued.length, 1);
		assert.ok(glued[0]!.text!.endsWith("，"));
	});

	function withDecoratorTerms<T>(terms: readonly string[], run: () => T): T {
		const dec: InlineDecoratorEntry = {
			qualifiedId: "glossary/terms",
			pluginId: "glossary",
			scopes: ["teaching:settled"],
			decorator: {
				id: "terms",
				match(text) {
					const out: Array<{ start: number; end: number; key: string }> = [];
					for (const term of terms) {
						let from = 0;
						while (true) {
							const idx = text.indexOf(term, from);
							if (idx < 0) break;
							out.push({ start: idx, end: idx + term.length, key: term });
							from = idx + term.length;
						}
					}
					return out;
				},
			},
			reportError: () => {},
		};
		const release = setActiveInlineDecoratorSource({
			getDecorators: (scope) => (scope === "teaching:settled" ? [dec] : []),
		});
		try {
			return run();
		} finally {
			release();
		}
	}

	function decoratedGroups(md: string) {
		const html = renderToStaticMarkup(
			<MessageResponse mode="static" decorationScope="teaching:settled">
				{md}
			</MessageResponse>,
		);
		const { document } = parseHTML(`<div id="r">${html}</div>`);
		const root = document.getElementById("r")!;
		return {
			root,
			glued: [...root.querySelectorAll(".lh-nobreak")].map((g) => ({
				text: g.textContent ?? "",
				math: g.querySelectorAll(".katex").length,
				code: g.querySelectorAll("code").length,
				decorators: g.querySelectorAll(".lh-plugin-inline-decorator").length,
				nestedNobreak: g.querySelectorAll(".lh-nobreak").length,
			})),
			decorators: [...root.querySelectorAll(".lh-plugin-inline-decorator")].map((d) => ({
				key: d.getAttribute("data-decorator-key"),
				insideNobreak: d.closest(".lh-nobreak") !== null,
				innerNobreaks: d.querySelectorAll(".lh-nobreak").length,
			})),
		};
	}

	it("glues undecorated inline KaTeX, single-formula decorators, and compact hybrid decorators with touching punctuation", () => {
		// Undecorated inline KaTeX
		const undec = groups("The $CO_2$, next.");
		assert.equal(undec.glued.length, 1);
		assert.equal(undec.glued[0]!.math, 1);
		assert.equal(undec.glued[0]!.text!.endsWith(","), true);

		withDecoratorTerms(["CO2", "H+-pump"], () => {
			// Single-formula decorator: "$CO_2$"
			const single = decoratedGroups('Read "$CO_2$".');
			assert.equal(single.glued.length, 1);
			assert.equal(single.glued[0]!.decorators, 1);
			assert.equal(single.glued[0]!.math, 1);
			assert.equal(single.glued[0]!.nestedNobreak, 0);
			assert.equal(single.glued[0]!.text.startsWith('"'), true);
			assert.equal(single.glued[0]!.text.endsWith('".'), true);

			// Compact whitespace-free hybrid decorator with surrounding punctuation: ($H^+$-pump).
			const hybridParens = decoratedGroups("The ($H^+$-pump).");
			assert.equal(hybridParens.glued.length, 1);
			assert.equal(hybridParens.glued[0]!.decorators, 1);
			assert.equal(hybridParens.glued[0]!.math, 1);
			assert.equal(hybridParens.glued[0]!.nestedNobreak, 0);
			assert.equal(hybridParens.glued[0]!.text, "(H+-pump).");

			// Compact whitespace-free hybrid decorator with trailing comma: The $H^+$-pump, which...
			const hybridComma = decoratedGroups("The $H^+$-pump, which works.");
			assert.equal(hybridComma.glued.length, 1);
			assert.equal(hybridComma.glued[0]!.decorators, 1);
			assert.equal(hybridComma.glued[0]!.nestedNobreak, 0);
			assert.equal(hybridComma.glued[0]!.text, "H+-pump,");

			// Outer-punctuation-free hybrid decorator: glues inner formula+hyphen only, no double .lh-nobreak
			const hybridPlain = decoratedGroups("The $H^+$-pump is active.");
			assert.equal(hybridPlain.decorators.length, 1);
			assert.equal(hybridPlain.decorators[0]!.key, "H+-pump");
			assert.equal(hybridPlain.decorators[0]!.insideNobreak, false);
			assert.equal(hybridPlain.decorators[0]!.innerNobreaks, 1);
			assert.equal(hybridPlain.glued.length, 1);
			assert.equal(hybridPlain.glued[0]!.text, "H+-");
			assert.equal(hybridPlain.glued[0]!.nestedNobreak, 0);
		});
	});

	it("does not glue multi-word math decorators, pure-prose decorators, display math, or string className='katex-display'", () => {
		withDecoratorTerms(["active H+ transport", "ATP", "CO2"], () => {
			// Multi-word math decorator must NOT become an outer nowrap .lh-nobreak box
			const multiWord = decoratedGroups("See (active $H^+$ transport).");
			assert.equal(multiWord.decorators.length, 1);
			assert.equal(multiWord.decorators[0]!.key, "active H+ transport");
			assert.equal(multiWord.decorators[0]!.insideNobreak, false);
			assert.equal(multiWord.glued.length, 0);

			// Pure-prose decorator must NOT glue
			const pureProse = decoratedGroups("See (ATP).");
			assert.equal(pureProse.decorators.length, 1);
			assert.equal(pureProse.decorators[0]!.insideNobreak, false);
			assert.equal(pureProse.glued.length, 0);

			// Display math must NOT glue or decorate
			const display = decoratedGroups("$$\nCO_2,\n$$");
			assert.equal(display.glued.length, 0);
			assert.equal(display.decorators.length, 0);
		});

		const hasNobreak = (node: Root | Element): boolean => {
			if (
				node.type === "element" &&
				Array.isArray(node.properties?.className) &&
				node.properties.className.includes("lh-nobreak")
			) {
				return true;
			}
			return node.children.some((c) => c.type === "element" && hasNobreak(c));
		};

		// Regression: string className="katex-display" or "katex-html" must NOT false-positive on "katex" via substring includes,
		// combined ["katex", "katex-display"] / "katex katex-display" must NOT glue, and walk() must not descend into .katex-display
		const ungluedCases: Array<{ label: string; tree: Root }> = [
			{
				label: 'string className="katex-display"',
				tree: {
					type: "root",
					children: [
						{
							type: "element",
							tagName: "p",
							properties: {},
							children: [
								{
									type: "element",
									tagName: "span",
									properties: { className: "katex-display" as unknown as string[] },
									children: [{ type: "text", value: "x" }],
								},
								{ type: "text", value: "," },
							],
						},
					],
				},
			},
			{
				label: 'string className="katex-html"',
				tree: {
					type: "root",
					children: [
						{
							type: "element",
							tagName: "p",
							properties: {},
							children: [
								{
									type: "element",
									tagName: "span",
									properties: { className: "katex-html" as unknown as string[] },
									children: [{ type: "text", value: "x" }],
								},
								{ type: "text", value: "," },
							],
						},
					],
				},
			},
			{
				label: 'array className=["katex", "katex-display"]',
				tree: {
					type: "root",
					children: [
						{
							type: "element",
							tagName: "p",
							properties: {},
							children: [
								{
									type: "element",
									tagName: "span",
									properties: { className: ["katex", "katex-display"] },
									children: [{ type: "text", value: "x" }],
								},
								{ type: "text", value: "," },
							],
						},
					],
				},
			},
			{
				label: 'string className="katex katex-display"',
				tree: {
					type: "root",
					children: [
						{
							type: "element",
							tagName: "p",
							properties: {},
							children: [
								{
									type: "element",
									tagName: "span",
									properties: { className: "katex katex-display" as unknown as string[] },
									children: [{ type: "text", value: "x" }],
								},
								{ type: "text", value: "," },
							],
						},
					],
				},
			},
			{
				label: "nested .katex + comma inside .katex-display",
				tree: {
					type: "root",
					children: [
						{
							type: "element",
							tagName: "p",
							properties: {},
							children: [
								{
									type: "element",
									tagName: "span",
									properties: { className: ["katex-display"] },
									children: [
										{
											type: "element",
											tagName: "span",
											properties: { className: ["katex"] },
											children: [{ type: "text", value: "x" }],
										},
										{ type: "text", value: "," },
									],
								},
							],
						},
					],
				},
			},
		];
		for (const { label, tree } of ungluedCases) {
			rehypeGluePunctuation()(tree);
			assert.equal(hasNobreak(tree), false, `expected no .lh-nobreak for ${label}`);
		}

		// String className="katex extra" (distinct token "katex") MUST glue with trailing comma
		const inlineStringClassTree: Root = {
			type: "root",
			children: [
				{
					type: "element",
					tagName: "p",
					properties: {},
					children: [
						{
							type: "element",
							tagName: "span",
							properties: { className: "katex extra" as unknown as string[] },
							children: [{ type: "text", value: "x" }],
						},
						{ type: "text", value: "," },
					],
				},
			],
		};
		rehypeGluePunctuation()(inlineStringClassTree);
		assert.equal(hasNobreak(inlineStringClassTree), true);
	});
});
