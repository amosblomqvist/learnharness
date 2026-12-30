import React from "react";
(globalThis as { React?: typeof React }).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { fromMarkdown } from "mdast-util-from-markdown";
import { mathFromMarkdown } from "mdast-util-math";
import { MessageResponse, ToolContentResponse } from "../components/ai-elements/message.tsx";
import { Reasoning, ReasoningContent } from "../components/ai-elements/reasoning.tsx";
import { HostMarkdown } from "../components/host-markdown.tsx";
import { readContentSpans } from "../src/core/content-reader.ts";
import { repairMathForDisplay, transformMathDelimiters } from "../src/core/math-delims.ts";
import { mathSyntax } from "../src/core/math-syntax.ts";

const renderDoc = (element: React.ReactElement) =>
	parseHTML(`<html><body>${renderToStaticMarkup(element)}</body></html>`).document;
const render = (md: string, streaming = false) =>
	renderDoc(<MessageResponse streaming={streaming}>{md}</MessageResponse>);
const texOf = (doc: Document) =>
	[...doc.querySelectorAll(".katex[data-tex]")].map(node => node.getAttribute("data-tex"));
const directInlineMath = (md: string): string[] => {
	const values: string[] = [];
	const walk = (node: { type: string; value?: string; children?: Array<{ type: string; value?: string; children?: unknown[] }> }) => {
		if (node.type === "inlineMath" && node.value !== undefined) values.push(node.value);
		if (node.children) for (const child of node.children) walk(child as typeof node);
	};
	walk(fromMarkdown(md, { extensions: [mathSyntax()], mdastExtensions: [mathFromMarkdown()] }) as never);
	return values;
};

describe("single-dollar inline math boundaries (#1396)", () => {
	it("keeps shell variables in Russian prose literal across render surfaces without KaTeX warnings", () => {
		const source = "Переменная $? хранит код возврата, а $! — PID фонового процесса.";
		const warnings: string[] = [];
		const originalWarn = console.warn;
		console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
		try {
			const elements = [
				<MessageResponse>{source}</MessageResponse>,
				<MessageResponse streaming>{source}</MessageResponse>,
				<ToolContentResponse>{source}</ToolContentResponse>,
				<HostMarkdown text={source} />,
				<Reasoning open><ReasoningContent>{source}</ReasoningContent></Reasoning>,
			];
			for (const element of elements) {
				const doc = renderDoc(element);
				assert.deepEqual(texOf(doc), []);
				assert.equal(doc.querySelectorAll(".katex, .katex-error").length, 0);
				assert.ok(doc.body.textContent.includes(source), doc.body.textContent);
			}
			// Incremental streaming prefixes must never flicker into math mode either.
			for (const prefix of [
				"Переменная $",
				"Переменная $?",
				"Переменная $? хранит код возврата, а $",
				"Переменная $? хранит код возврата, а $!",
			]) {
				const doc = render(prefix, true);
				assert.equal(doc.querySelectorAll(".katex, .katex-error").length, 0, prefix);
				assert.ok(doc.body.textContent.includes(prefix), prefix);
			}
		} finally {
			console.warn = originalWarn;
		}
		assert.deepEqual(warnings, []);
	});

	it("leaves shell variables, currency ranges, and whitespace-bounded dollars as plain text", () => {
		const cases = [
			"Shell variables in lesson text ($?, $1, $!) are rendered as LaTeX math",
			"Use $1 and $2 for positional arguments.",
			"Check $HOME and $PATH in your shell.",
			"Prices range from $5 to $10.",
			"Range $5-$10 or $5/$10, args $1/$2 and $1,$2.",
			"Spaced $ x $, trailing $x $, and leading $ x$ stay literal.",
			"Tabbed $\tx$ and $x\t$ stay literal.",
			"NBSP $\u00A0x$ and $x\u00A0$ stay literal.",
			"Line break $?\n$! stays literal.",
		];
		for (const source of cases) {
			const doc = render(source);
			assert.deepEqual(texOf(doc), [], source);
			assert.equal(doc.querySelectorAll(".katex, .katex-error").length, 0, source);
		}
		const withEscaped = render("Переменная $? хранит код, а \\$! — PID.");
		assert.deepEqual(texOf(withEscaped), []);
		assert.ok(withEscaped.body.textContent.includes("Переменная $? хранит код, а $! — PID."));
	});

	it("renders real math, legacy delimiters, display math, and code alongside literal shell variables", () => {
		const mixedRussian = render("Переменная $? равна $0$, а $! — PID.");
		assert.deepEqual(texOf(mixedRussian), ["0"]);
		assert.ok(mixedRussian.body.textContent.includes("$?"));
		assert.ok(mixedRussian.body.textContent.includes("$!"));

		const mixedCurrency = render("From $5 to $10, the slope is $m = 2$.");
		assert.deepEqual(texOf(mixedCurrency), ["m = 2"]);
		assert.ok(mixedCurrency.body.textContent.includes("$5 to $10"));

		const rangeAndMath = render("Price $5-$10 and $x = 1$.");
		assert.deepEqual(texOf(rangeAndMath), ["x = 1"]);
		assert.ok(rangeAndMath.body.textContent.includes("$5-$10"));

		const escapedInMath = render("Use $1 and $x = \\$5$ and $2.");
		assert.deepEqual(texOf(escapedInMath), ["x = \\text{\\textdollar}5"]);
		assert.equal(escapedInMath.querySelectorAll(".katex-error").length, 0);
		assert.ok(escapedInMath.body.textContent.includes("$1"));
		assert.ok(escapedInMath.body.textContent.includes("$2"));

		// An escaped dollar between literal shell variables must not be rewritten as TeX.
		const escapedInProse = "Use $1 and \\$foo and $2.";
		assert.equal(transformMathDelimiters(escapedInProse), escapedInProse);
		const escapedInProseDoc = render(escapedInProse);
		assert.deepEqual(texOf(escapedInProseDoc), []);
		assert.ok(escapedInProseDoc.body.textContent.includes("Use $1 and $foo and $2."));

		const withLegacy = render("Переменная $? и формула \\(x^2\\), а также $!.");
		assert.deepEqual(texOf(withLegacy), ["x^2"]);
		assert.ok(withLegacy.body.textContent.includes("$?"));
		assert.ok(withLegacy.body.textContent.includes("$!"));

		const withDoubleDollar = render("Use $? and $$x^2$$ and $!.");
		assert.deepEqual(texOf(withDoubleDollar), ["x^2"]);
		assert.ok(withDoubleDollar.body.textContent.includes("$?"));
		assert.ok(withDoubleDollar.body.textContent.includes("$!"));

		const withInlineCode = render("Переменная $? хранит код, а `code` и $! — PID.");
		assert.deepEqual(texOf(withInlineCode), []);
		assert.equal(withInlineCode.querySelector("code")?.textContent, "code");
	});

	it("does not swallow inline code spans containing dollar signs after shell variables", () => {
		const echoDoc = render('Use $? and $! in `echo "$HOME"`.');
		assert.deepEqual(texOf(echoDoc), []);
		assert.equal(echoDoc.querySelector("code")?.textContent, 'echo "$HOME"');
		assert.ok(echoDoc.body.textContent.includes("$? and $!"));

		const singleTick = render("Use $1 and $2 with `$HOME`");
		assert.deepEqual(texOf(singleTick), []);
		assert.equal(singleTick.querySelector("code")?.textContent, "$HOME");

		const doubleTick = render("Use $1 and $2 with ``$HOME``");
		assert.deepEqual(texOf(doubleTick), []);
		assert.equal(doubleTick.querySelector("code")?.textContent, "$HOME");

		const codeAndMath = render("Use $1 and $2 with `$HOME` and $x$");
		assert.deepEqual(texOf(codeAndMath), ["x"]);
		assert.equal(codeAndMath.querySelector("code")?.textContent, "$HOME");

		const assignAndMath = render("Use $1 with `x=$HOME` and $x$");
		assert.deepEqual(texOf(assignAndMath), ["x"]);
		assert.equal(assignAndMath.querySelector("code")?.textContent, "x=$HOME");

		// Unpaired LaTeX left-quote backticks inside math still parse as math.
		assert.deepEqual(directInlineMath("$`x'$ and $``x''$"), ["`x'", "``x''"]);
		assert.deepEqual(texOf(render("$`x'$ and $``x''$")), ["`x'", "``x''"]);
	});

	it("lets wrapped genuine formulas win over earlier literal currency or shell variables", () => {
		const warnings: string[] = [];
		const originalWarn = console.warn;
		console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
		try {
			for (const [source, expectedText] of [
				["$5 to $10 ($x$ total)", "$5 to $10"],
				["$5 to $10 **$x$**", "$5 to $10"],
				["$? и $! — ($x$)", "$? и $!"],
			] as const) {
				const doc = render(source);
				assert.deepEqual(texOf(doc), ["x"], source);
				assert.equal(doc.querySelectorAll(".katex-error").length, 0, source);
				assert.ok(doc.body.textContent.includes(expectedText), source);
			}
		} finally {
			console.warn = originalWarn;
		}
		assert.deepEqual(warnings, []);

		// Standalone formulas ending in an opening wrapper stay intact when no closer follows.
		assert.deepEqual(directInlineMath("The fragment $a + ($ is incomplete."), ["a + ("]);
		assert.deepEqual(directInlineMath("Compare ($x *$) and ($y$)."), ["x *", "y"]);
	});

	it("keeps blockquote continuation parity between reader and tokenizer without leaking TeX", () => {
		const quoted = "> $? costs \\$5\n>$! is PID.";
		assert.equal(transformMathDelimiters(quoted), quoted);
		assert.equal(repairMathForDisplay(quoted), quoted);
		const doc = render(quoted);
		assert.deepEqual(texOf(doc), []);
		assert.ok(!doc.body.textContent.includes("\\text{\\textdollar}"), doc.body.textContent);
		assert.ok(doc.body.textContent.includes("$? costs $5"));
		assert.ok(doc.body.textContent.includes("$! is PID."));
	});

	it("exercises mathSyntax directly (including escaped dollars) and stays linear in readContentSpans", () => {
		assert.deepEqual(directInlineMath("It costs $x = \\$5$ at market."), ["x = \\$5"]);
		assert.deepEqual(directInlineMath("$\\$$ and $a\\\\$b$"), ["\\$", "a\\\\"]);
		assert.deepEqual(directInlineMath("Переменная $? хранит код, а \\$! — PID."), []);
		assert.deepEqual(directInlineMath("Use $1 and $2 with `$HOME` and $x$"), ["x"]);
		assert.deepEqual(directInlineMath("$5 to $10 ($x$ total)"), ["x"]);

		const repeated = "$a ".repeat(10_000);
		const spans = readContentSpans(repeated);
		assert.equal(spans.length, 1);
		assert.equal(spans[0]?.kind, "prose");
	});

	it("keeps tool-content recovery working alongside literal shell variables", () => {
		const raw = String.raw`В bash $? — код возврата, а $! — PID. Формула: $\\nabla f = 0$.`;
		assert.equal(
			repairMathForDisplay(raw),
			String.raw`В bash $? — код возврата, а $! — PID. Формула: $\nabla f = 0$.`,
		);
		const doc = renderDoc(<ToolContentResponse>{raw}</ToolContentResponse>);
		assert.deepEqual(texOf(doc), [String.raw`\nabla f = 0`]);
		assert.equal(doc.querySelectorAll(".katex-error").length, 0);
		assert.ok(doc.body.textContent.includes("$?"));
		assert.ok(doc.body.textContent.includes("$!"));
	});

	it("preserves legitimate single-dollar, double-dollar, display math, and code spans unchanged", () => {
		for (const [source, expected] of [
			["$x$ and $a + b = c$", ["x", "a + b = c"]],
			["($x$), $y$. $z$; $w$: $u$? $v$!", ["x", "y", "z", "w", "u", "v"]],
			["pairs $a$,$b$ and **$c^2$** and $n$th", ["a", "b", "c^2", "n"]],
			[String.raw`$F_X(2)=0.60$이라고 하자. $P[-1<X\le2]$는 얼마일까?`, ["F_X(2)=0.60", String.raw`P[-1<X\le2]`]],
			[String.raw`（$1\ \text{mm}^2$）`, [String.raw`1\ \text{mm}^2`]],
			["$a +\nb$", ["a +\nb"]],
			["$$ x + y $$ and $$5$$", ["x + y", "5"]],
			["$$\n\\int_0^1 x^2\\,dx\n$$", ["\\int_0^1 x^2\\,dx"]],
		] as const) {
			const doc = render(source);
			assert.deepEqual(texOf(doc), [...expected], source);
			assert.equal(doc.querySelectorAll(".katex-error").length, 0, source);
		}

		const code = render("Use `$x$` and `$?`.\n\n```sh\necho $? $1 $!\n```");
		assert.deepEqual(texOf(code), []);
		assert.ok(code.body.textContent.includes("$x$"));
		assert.ok(code.body.textContent.includes("echo $? $1 $!"));
	});
});
