/**
 * Render tests for the presentation layer (W3): the \(...\)/\[...\] math
 * delimiter contract, single-newline line breaks, and mermaid rendering.
 *
 * Same idiom as render-cards.test.tsx: static HTML via react-dom/server, no
 * DOM. tsx note: tsx uses the CLASSIC JSX transform, so `React` must be a
 * resolvable global — the shim below provides it.
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { MessageResponse, streamdownRemend } from "../components/ai-elements/message.tsx";
import { MermaidError } from "../components/mermaid-error.tsx";
import { transformMathDelimiters, healOverescapedCommands } from "../src/core/math-delims.ts";

/** Render through MessageResponse in static mode (no streaming/remend artifacts). */
function render(md: string): string {
	return renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
}

describe("math delimiter transform (pure unit)", () => {
	it("converts inline \\(...\\) to the two-dollar inline form", () => {
		assert.equal(
			transformMathDelimiters("a \\(x^2\\) b"),
			"a $$x^2$$ b",
		);
	});

	it("converts block-positioned \\[...\\] to flow math in place", () => {
		assert.equal(
			transformMathDelimiters("text\n\n\\[\n\\int x\n\\]\n\nmore"),
			"text\n\n$$\n\\int x\n$$\n\nmore",
		);
	});

	it("pads mid-paragraph \\[...\\) with blank lines (forces a clean block)", () => {
		assert.equal(
			transformMathDelimiters("mid \\[x^2\\] para"),
			"mid \n\n$$\nx^2\n$$\n\n para",
		);
	});

	it("degrades indented display math (list items) to the inline form", () => {
		// An indented $$ flow block half-parses inside list continuations;
		// inline keeps the math inside the item.
		assert.equal(
			transformMathDelimiters("- item\n  \\[\n  x^2\n  \\]\n- next"),
			"- item\n  $$x^2$$\n- next",
		);
	});

	it("leaves currency untouched", () => {
		const md = "It costs $5 and $10 more. $$big$$ sums too.";
		assert.equal(transformMathDelimiters(md), md);
	});

	it("leaves escaped delimiters untouched (\\\\( is a literal backslash)", () => {
		assert.equal(
			transformMathDelimiters("escaped \\\\( and \\\\[ stay"),
			"escaped \\\\( and \\\\[ stay",
		);
	});

	it("does not transform inside fenced code blocks", () => {
		const md = "```js\n\\(x\\) and \\[y\\]\n```";
		assert.equal(transformMathDelimiters(md), md);
	});

	it("does not transform inside inline code spans", () => {
		const md = "run `\\(x\\)` locally";
		assert.equal(transformMathDelimiters(md), md);
	});

	it("leaves unbalanced delimiters untouched (mid-stream chunks)", () => {
		assert.equal(
			transformMathDelimiters("partial \\[ mid-stream"),
			"partial \\[ mid-stream",
		);
		assert.equal(
			transformMathDelimiters("open \\( no close"),
			"open \\( no close",
		);
	});

	it("still converts a later balanced pair when an earlier one is unbalanced", () => {
		assert.equal(
			transformMathDelimiters("\\[ partial\n\nbut \\(ok\\)"),
			"\\[ partial\n\nbut $$ok$$",
		);
	});
});

describe("render — standard dollar math + legacy compatibility (streamdown + KaTeX)", () => {
	it("renders \\(...\\) as inline KaTeX", () => {
		const html = render("The map \\(f(x) = x^2\\) is smooth.");
		assert.ok(html.includes("katex"), `inline math should render, got: ${html.slice(0, 300)}`);
		assert.ok(!html.includes("katex-display"), "parens math is inline, never display");
	});

	it("renders \\[x^2\\] as display math", () => {
		const html = render("Intro:\n\n\\[\n\\int_0^1 x^2\\,dx = \\tfrac{1}{3}\n\\]\n\nOutro.");
		assert.ok(html.includes("katex-display"), "bracket math on its own lines is display math");
	});

	it("renders mid-paragraph \\[...\\] as display math without leaking dollars", () => {
		const html = render("before \\[x^2\\] after");
		assert.ok(html.includes("katex-display"), "mid-paragraph display math is hoisted to a block");
		assert.ok(!html.includes("$$"), "no literal $$ leaks");
		assert.ok(!html.includes("katex-error"), "no KaTeX parse errors");
	});

	it("renders display math inside list items without eating the list", () => {
		const html = render("- item one\n  \\[x^2\\]\n- item two");
		assert.ok(html.includes("katex"), "indented display math degrades to inline KaTeX");
		assert.ok(html.includes("item two"), "the following list item survives");
		const items = html.match(/data-streamdown="list-item"/g) ?? [];
		assert.equal(items.length, 2, "both list items render");
	});

	it("keeps escaped currency literal", () => {
		const html = render("It costs \\$5 and \\$10 more.");
		assert.ok(!html.includes("katex"), "escaped currency must not parse as math");
		assert.match(html, /\$5 and \$10/);
	});

	it("renders standard $...$ math inline", () => {
		const html = render("The map $f(x) = x^2$ is smooth.");
		assert.ok(html.includes("katex"), "single-dollar math renders");
		assert.ok(!html.includes("katex-display"), "single-dollar math is inline");
	});

	it("renders standard dollar commands and fenced display math", () => {
		const html = render("The symbol $\\Omega$ appears here.\n\n$$\nS = k_B \\ln \\Omega\n$$");
		assert.ok(html.includes("katex-display"), "standalone dollar fences render display math");
		assert.ok(html.includes("Ω"), "the command renders as the Greek symbol");
		assert.ok(!html.includes("katex-error"), "both formulas are valid");
	});

	it("keeps dollar examples in inline code and code fences literal", () => {
		const html = render("Use `$x$` here.\n\n```text\n$$\ny = x^2\n$$\n```");
		assert.ok(!html.includes("katex"), "code examples are not math");
		assert.ok(html.includes("$x$"), "inline code retains its delimiters");
	});

	it("keeps \\(...\\) inside a code fence literal", () => {
		const html = render("```\n\\(x^2\\) stays literal\n```");
		assert.ok(!html.includes("katex"), "code fences are never math");
		assert.ok(html.includes("code-block"), "it renders as a code block");
	});

	it("leaves an unbalanced \\[ mid-stream untouched", () => {
		const html = render("partial \\[ mid-stream");
		assert.ok(!html.includes("katex") && !html.includes("$$"), "no math, no dollars");
	});

	it("renders math inside headings and keeps the heading", () => {
		const html = render("## The map \\(f(x)\\)");
		assert.ok(html.includes("<h2"), "heading survives");
		assert.ok(html.includes("katex"), "heading math renders");
	});
});

describe("render — \\ce chemistry formulas (KaTeX's mhchem extension)", () => {
	// The three formulas in issue #896's screenshots. Without mhchem, "#" is a
	// parse error (the raw source shows) and \ce prints as an undefined command.
	const REACTION = "\\ce{HC#CH + NaNH2 -> HC#C^-Na^+ + NH3}";
	const MECHANISM = "\\ce{CH3-CH=CH2 ->[H+] CH3-\\overset{+}{C}H-CH3 ->[Br^-] CH3-CHBr-CH3}";
	const ACIDITY = "pK_a:\\quad \\ce{CH3CH3}\\ 50 \\quad > \\quad \\ce{CH2=CH2}\\ 44 \\quad > \\quad \\ce{HC#CH}\\ 25";

	/** KaTeX prints the name of an undefined command as text in the formula. */
	const printsCommandName = (html: string) => />\\(?:ce|pu)</.test(html);

	it("renders the reported formulas inline, as display math and in legacy delimiters", () => {
		const html = render(`Inline $${REACTION}$ and legacy \\(${ACIDITY}\\).\n\n$$\n${MECHANISM}\n$$`);
		assert.equal((html.match(/class="katex"/g) ?? []).length, 3, "all three formulas render");
		assert.ok(html.includes("katex-display"), "the fenced formula is display math");
		assert.ok(!html.includes("katex-error"), "no KaTeX parse errors: # is a triple bond inside \\ce");
		assert.ok(!printsCommandName(html), "\\ce expands instead of printing as an undefined command");
		assert.ok(html.includes("≡"), "the triple bond renders");
	});

	it("renders \\pu physical units", () => {
		const html = render("The enthalpy is $\\pu{123 kJ//mol}$.");
		assert.ok(!html.includes("katex-error") && !printsCommandName(html), "\\pu expands");
		assert.ok(html.includes(">kJ<"), "the unit is one upright word, not italic variables");
	});

	it("heals a doubled \\\\ce from tool arguments and renders it", () => {
		const html = render(healOverescapedCommands(`$${REACTION.replace(/\\/g, "\\\\")}$`));
		assert.equal((html.match(/class="katex"/g) ?? []).length, 1, "the healed formula renders");
		assert.ok(!html.includes("katex-error") && !printsCommandName(html), "no error, no literal \\ce");
		assert.ok(html.includes("≡"), "the triple bond renders");
	});
});

describe("render — line breaks (remark-breaks)", () => {
	it("renders a single newline as a visible line break", () => {
		const html = render("line one\nline two");
		assert.match(html, /<br\s*\/?>/, "single \\n becomes a hard break");
	});

	it("keeps single newlines inside code blocks as code lines (no <br>)", () => {
		const html = render("```js\nline one\nline two\n```");
		assert.ok(html.includes("code-block"), "code block renders");
		assert.ok(!html.includes("<br"), "code blocks have no injected breaks");
	});

	it("keeps lists as lists (no break-collapse)", () => {
		const html = render("- alpha\n- beta");
		const items = html.match(/data-streamdown="list-item"/g) ?? [];
		assert.equal(items.length, 2, "two list items");
		assert.ok(!html.includes("<br"), "list lines are not breaks");
	});

	it("keeps GFM tables intact (remark-breaks did not replace the defaults)", () => {
		const html = render("| a | b |\n|---|---|\n| 1 | 2 |");
		assert.ok(html.includes("<table"), "GFM table renders");
	});
});

describe("render — mermaid", () => {
	const renderedText = (html: string) => parseHTML(`<html><body>${html}</body></html>`).document.body.textContent ?? "";

	it("renders a mermaid fence synchronously as a Pele diagram container, not a raw code block", () => {
		const html = render("```mermaid\ngraph TD\nA --> B\n```");
		assert.ok(html.includes("pele-flowchart"), "diagram renders synchronously as Pele SVG");
		assert.ok(
			!html.includes('data-streamdown="code-block"'),
			"mermaid fences must not render as code blocks",
		);
		assert.doesNotMatch(renderedText(html), /graph TD/, "chart source is not leaked as text");
	});

	it("renders $$...$$ TeX labels synchronously via Temml MathML Core and falls back cleanly on invalid TeX", () => {
		const valid = render('```mermaid\nflowchart TD\nA["$$\\frac{a}{b} + \\mathbb{R}^n$$"] -->|"$$x^2$$"| B["Done"]\n```');
		assert.ok(valid.includes('class="pele-math"'), "diagram embeds Pele math foreignObject");
		assert.ok(valid.includes('xmlns="http://www.w3.org/1998/Math/MathML"'), "emits XML-namespaced MathML Core");
		assert.match(valid, /<mfrac[\s>]/, "renders fraction as MathML <mfrac>");
		assert.ok(valid.includes("ℝ"), "renders \\mathbb{R} as MathML Core Unicode ℝ");
		assert.doesNotMatch(renderedText(valid), /\$\$/, "no raw $$ delimiters leak when TeX compiles");

		const invalid = render('```mermaid\nflowchart TD\nA["$$\\unknowncmd{x}$$"] --> B["OK"]\n```');
		assert.ok(invalid.includes("pele-flowchart"), "invalid TeX does not break diagram rendering");
		assert.ok(renderedText(invalid).includes("$$\\unknowncmd{x}$$"), "invalid TeX falls back to literal source");
	});

	it("still renders ordinary code fences as code blocks (contrast)", () => {
		const html = render("```js\nconst x = 1;\n```");
		assert.ok(html.includes('data-streamdown="code-block"'), "js fences keep the code-block path");
	});

	it("renders the error fallback for invalid mermaid: error + source + retry", () => {
		// The fallback component mounts client-side when mermaid fails to
		// parse; render it directly to pin its contract.
		const html = renderToStaticMarkup(
			<MermaidError
				chart={"not a diagram @@@\nA --> B"}
				error="Parse error on line 1: unexpected text"
				retry={() => {}}
			/>,
		);
		assert.match(html, /Diagram failed to render/);
		assert.match(html, /Parse error on line 1/);
		assert.match(html, /Show diagram source/);
		assert.match(html, /not a diagram/);
		assert.match(html, />Retry</);
	});
});


describe("render — bold is the real <strong> (the dead Bold-color fix)", () => {
	// Streamdown's default `strong` renders <span class="font-semibold"
	// data-streamdown="strong"> — and the app's ink token rule
	// (.lh-prose :where(strong, b), globals.css) matches strong/b
	// ELEMENTS, so bold never took the --lh-ink-strong color (neither the
	// factory #ee928c nor a settings boldColor). The mdComponents override
	// renders the semantic element.
	it("bold renders a real <strong> element inside .lh-prose", () => {
		const html = render("plain **bold** plain");
		assert.ok(
			html.includes('<strong data-streamdown="strong">bold</strong>'),
			"bold renders as a semantic strong element",
		);
		assert.ok(html.includes("lh-prose"), "the markdown surface carries .lh-prose (the token rule's anchor)");
	});

	it("no span-for-bold regression: the font-semibold span is gone", () => {
		const html = render("plain **bold** plain");
		assert.ok(!html.includes('class="font-semibold"'), "streamdown's span/600 default must not render bold");
	});

	it("italic stays native <em> (the case that always worked)", () => {
		const html = render("plain *emph* plain");
		assert.ok(html.includes("<em>"), "italic renders a native em element");
	});
});

// ─── escaped dollars inside math (owner, 2026-10-12) ────────────────────────
//
// micromark's mathText closer is code-span logic — ANY size-matched `$` run
// closes, `\$` included — so `$x = \$5$` closed at the escape and errored.
// KaTeX itself renders `\$` fine (and its own auto-render scanner skips
// escaped dollars). The fix normalizes at the render seam: inside balanced
// inline spans, `\$` becomes the dollar-free `\text{\textdollar}` BEFORE
// tokenization, so the scanner's closer is the one the author meant.

describe("escaped dollars inside math — transform units", () => {
	it("replaces \\$ inside a balanced inline span", () => {
		assert.equal(
			transformMathDelimiters("It costs $x = \\$5$ at market."),
			"It costs $x = \\text{\\textdollar}5$ at market.",
		);
	});

	it("replaces every escaped dollar in the span, including the \\text{\\$} form", () => {
		assert.equal(
			transformMathDelimiters("$\\$3 + \\text{\\$}4 = \\$7$ exactly."),
			"$\\text{\\textdollar}3 + \\text{\\text{\\textdollar}}4 = \\text{\\textdollar}7$ exactly.",
		);
	});

	it("does NOT replace even-backslash dollars (row break + dollar keeps closing)", () => {
		// `$a\\$` closes at that `$` in micromark today — the parity is load-
		// bearing; replacing it would change span ends for legitimate TeX.
		const md = "$a\\\\$b$ tail";
		assert.equal(transformMathDelimiters(md), md);
	});

	it("leaves prose escaped dollars and bare currency untouched", () => {
		const md = "It costs \\$5 flat, then $5 and $10 more.";
		assert.equal(transformMathDelimiters(md), md);
	});

	it("leaves display spans untouched — a lone $ can't close $$, \\$ already survives", () => {
		const md = "$$x = \\$5,\\ q = \\$12$$";
		assert.equal(transformMathDelimiters(md), md);
	});

	it("leaves code spans, fences, and unbalanced spans untouched", () => {
		assert.equal(transformMathDelimiters("Type `$x = \\$5$` literally."), "Type `$x = \\$5$` literally.");
		assert.equal(transformMathDelimiters("```\n$x = \\$5$\n```"), "```\n$x = \\$5$\n```");
		assert.equal(transformMathDelimiters("Broken: $x = \\$5"), "Broken: $x = \\$5");
	});

	it("clean spans stay byte-identical; only the escape-bearing span changes", () => {
		const md = "$a$ costs $5\\$10$ and $b$";
		assert.equal(
			transformMathDelimiters(md),
			"$a$ costs $5\\text{\\textdollar}10$ and $b$",
		);
	});
});

describe("escaped dollars inside math — rendering", () => {
	it("renders $x = \\$5$ as one clean math span with a visible dollar", () => {
		const html = render("It costs $x = \\$5$ at market.");
		assert.equal((html.match(/class="katex"/g) ?? []).length, 1, "one math span");
		assert.ok(!html.includes("katex-error"), "no KaTeX errors");
		assert.ok(html.includes("\\text{\\textdollar}"), "the dollar-free command reaches KaTeX");
	});

	it("the session cascade case renders every later span cleanly", () => {
		// The latex-testing session's Test 6: the early close used to error
		// and could swallow the following text.
		const html = render("Line A: $x = \\$5$.\n\nLine B: $y = 2$.\n\nWhat is $2 + 2$?");
		assert.equal((html.match(/class="katex"/g) ?? []).length, 3, "all three spans render");
		assert.ok(!html.includes("katex-error"), "no KaTeX errors");
		assert.ok(html.includes("Line B:"), "prose between spans survives");
	});

	it("renders the \\text{\\$} form (Test 5's text-mode dollar)", () => {
		const html = render("Price: $\\text{\\$}12$ today.");
		assert.equal((html.match(/class="katex"/g) ?? []).length, 1);
		assert.ok(!html.includes("katex-error"));
	});

	it("legacy \\(...\\$...\\) converts and renders with the dollar intact", () => {
		const html = render("Old form \\(x = \\$5\\) renders.");
		assert.equal((html.match(/class="katex"/g) ?? []).length, 1);
		assert.ok(!html.includes("katex-error"));
	});

	it("code spans keep the escaped dollar literal", () => {
		const html = render("Type `$x = \\$5$` literally.");
		assert.equal((html.match(/class="katex"/g) ?? []).length, 0, "code is not math");
		assert.ok(html.includes("$x = \\$5$"), "the literal source stays visible");
	});
});

describe("over-escaped command heal — doubled backslashes in tool args (owner ruling 2026-10-15)", () => {
	// Field evidence: xiaomi/mimo-v2.6-pro and deepseek-v4.1-flash
	// stochastically DOUBLE LaTeX command backslashes inside JSON tool
	// arguments — sometimes per-field within one call (the gradient-descent
	// session's first probe: question doubled, explanation+options clean).
	// KaTeX reads `\\` as a row break and renders the command name as plain
	// letters — "renders as LaTeX but reads the word nabla". The heal lives
	// at the tool-parts argument seam (restoreMathEscapesDeep); these are its
	// pure units. TS literals: 4 backslashes = 2 real, 6 = 3 real.

	/** The gradient-descent session's probe question (chat_mv7r02og, msg 3)
	 *  in its CLEAN single-backslash form. */
	const GD_QUESTION =
		"Let $f : \\mathbb{R}^n \\to \\mathbb{R}$ be differentiable at $x$, with $\\nabla f(x) \\neq 0$. The directional derivative along a unit direction $u$ is $D_u f(x) = \\nabla f(x)^\\top u$. Among all unit directions $\\|u\\|_2 = 1$, which one makes $D_u f(x) **most negative** (steepest descent)?";

	it("heals a doubled letter command inside $…$", () => {
		assert.equal(healOverescapedCommands("$\\\\nabla f$"), "$\\nabla f$");
	});

	it("heals a quadrupled letter command (the agent's over-correction)", () => {
		assert.equal(healOverescapedCommands("$\\\\\\\\mathbb{R}^n$"), "$\\mathbb{R}^n$");
	});

	it("heals inside multi-line $$…$$ display spans", () => {
		assert.equal(
			healOverescapedCommands("$$\n\\\\nabla f(x)\n$$"),
			"$$\n\\nabla f(x)\n$$",
		);
	});

	it("heals legacy \\(…\\) spans too", () => {
		assert.equal(healOverescapedCommands("\\(\\\\nabla\\)"), "\\(\\nabla\\)");
	});

	it("heals the punctuation commands: \\| \\, \\; \\: \\!", () => {
		assert.equal(healOverescapedCommands("$\\\\|u\\\\|_2$"), "$\\|u\\|_2$");
		assert.equal(healOverescapedCommands("$a\\\\,b$"), "$a\\,b$");
		assert.equal(healOverescapedCommands("$a\\\\;b$"), "$a\\;b$");
		assert.equal(healOverescapedCommands("$a\\\\:b$"), "$a\\:b$");
		assert.equal(healOverescapedCommands("$a\\\\!b$"), "$a\\!b$");
	});

	it("KEEPS legitimate \\ row breaks — space, newline, &, [, digits follow", () => {
		const matrix = "\\begin{pmatrix} 1 \\\\ 2 \\\\\\ 3\\end{pmatrix}"; // \\ then \\\\
		assert.equal(healOverescapedCommands(matrix), matrix);
		const aligned = "f(x) \\\\& g(x) \\\\[6pt] h(x)";
		assert.equal(healOverescapedCommands(aligned), aligned);
	});

	it("KEEPS odd runs — a row break plus a real command cell", () => {
		// 3 real backslashes then a letter: \\ row break + \\nabla command.
		const cell = "$a \\\\\\nabla b$";
		assert.equal(healOverescapedCommands(cell), cell);
	});

	it("touches nothing outside math spans (prose, code spans, fences)", () => {
		assert.equal(healOverescapedCommands("path C:\\\\Users\\\\amos"), "path C:\\\\Users\\\\amos");
		assert.equal(healOverescapedCommands("`$\\\\nabla$` in code"), "`$\\\\nabla$` in code");
		assert.equal(
			healOverescapedCommands("```\n$\\\\nabla$\n```"),
			"```\n$\\\\nabla$\n```",
		);
	});

	it("unbalanced spans pass through untouched (mid-stream safety)", () => {
		assert.equal(healOverescapedCommands("$\\\\nabla"), "$\\\\nabla");
	});

	it("the raw doubled gradient-descent question renders the word-signature (the bug this heal exists for)", () => {
		// The real session record (chat_mv7r02og, msg 3), expressed as the
		// clean form with every backslash doubled — exactly what mimo emitted.
		const raw = GD_QUESTION.replace(/\\/g, "\\\\");
		const html = render(raw);
		assert.ok(!html.includes("∇"), "doubled form does not produce the glyph");
		assert.ok(html.includes("katex-error"), "doubled form errors in KaTeX");
	});

	it("the healed question renders ∇ and ⊤ with zero KaTeX errors", () => {
		const html = render(healOverescapedCommands(GD_QUESTION.replace(/\\/g, "\\\\")));
		assert.ok(html.includes("∇"), "nabla glyph renders");
		assert.ok(html.includes("mathbb"), "mathbb R renders (double-struck class)");
		assert.ok(html.includes("⊤"), "top renders");
		assert.ok(!html.includes("katex-error"), "no KaTeX errors");
	});

	it("the healed inference-runtime question renders ∈ and ×", () => {
		// The real session record (chat_mv8ybpvs, msg 7) — mimo doubled the
		// whole field; clean form with every backslash doubled.
		const ir =
			"Let $A \\in \\mathbb{R}^{m \\times k}$ and $B \\in \\mathbb{R}^{k \\times n}$, and let $C = AB$ be their matrix product.";
		const html = render(healOverescapedCommands(ir.replace(/\\/g, "\\\\")));
		assert.ok(html.includes("∈"), "in renders");
		assert.ok(html.includes("mathbb"), "mathbb renders (double-struck class)");
		assert.ok(html.includes("×"), "times renders");
		assert.ok(!html.includes("katex-error"), "no KaTeX errors");
	});
});


// ─── a gap written as underscores ─────
//
// Remend, Streamdown's repair for markdown cut off mid-stream, reads a gap such
// as `茶 ___ 水` as an unclosed `__` and appends `__` to the text, which then
// showed as a stray "__" at the end of a finished drill statement.
describe("render — a gap written as underscores", () => {
	const live = (md: string) => renderToStaticMarkup(<MessageResponse streaming>{md}</MessageResponse>);
	// Main before the underscore fix: same renderer and plugins, with only
	// the incomplete-HTML repair disabled.
	const mainLive = (md: string) => renderToStaticMarkup(<MessageResponse streaming remend={{ htmlTags: false }}>{md}</MessageResponse>);
	const mainStatic = (md: string) => renderToStaticMarkup(<MessageResponse remend={{ htmlTags: false }}>{md}</MessageResponse>);
	const gaps = [
		"Complete: 茶 ___ 水？\n\nWrite the whole question.", "Fill the gap: ___ .", "Fill the gap: ___ .\r\n\r\nNext.",
		"Fill the gap: ___.", "Fill the gap: _____.", "Fill the gap: ___.\n\nNext.",
		"> Complete: 茶 ___ 水？\n\nNext.", "- Complete: 茶 ___ 水？\n\nNext.", "$$x$$ and ___ y",
		"one ___ two ___ three ___ four", "Complete: 茶 ___ 水？",
	];
	it("adds no closing underscores after a gap", () => {
		for (const md of gaps) {
			// Escaping just the blank in the fixture gives the intended literal
			// render with main's other streaming repairs left enabled.
			const expected = mainLive(md.replace(/_{3,}/g, run => "\\_".repeat(run.length)));
			assert.equal(live(md), expected, JSON.stringify(md));
		}
	});
	it("shows exactly the underscores received at each partial run while streaming", () => {
		for (let count = 1; count <= 6; count++) {
			const md = `Fill: ${"_".repeat(count)}`;
			assert.ok(live(md).includes(`<p>${md}</p>`), JSON.stringify(md));
		}
	});
	it("keeps a partial table row's next cell empty rather than injecting underscores", () => {
		const row = "| a ___ text |";
		assert.ok(live(row).includes(`<p>${row}</p>`));
		const md = `| A | B |\n| --- | --- |\n${row}`;
		const cells = [...live(md).matchAll(/<td\b[^>]*>(.*?)<\/td>/g)].map(match => match[1]);
		assert.deepEqual(cells, ["a ___ text", ""]);
	});
	it("limitation: a later matched underscore delimiter hides an earlier gap from the repair guard", () => {
		const md = "One ___ and __bold__ text";
		const html = live(md);
		assert.equal(html, mainLive(md));
		assert.match(html, /One ___ and <strong[^>]*>bold<\/strong> text__<\/p>/);
	});
	it("limitation: currency before a gap is conservatively treated as possible unclosed math", () => {
		const md = "It costs $5; fill ___ now";
		const html = live(md);
		assert.equal(html, mainLive(md));
		assert.ok(html.includes(`<p>${md}__</p>`));
	});
	for (const suffix of [", please", "? Then answer."]) {
		it(`limitation: punctuation opener in "Fill: ___${suffix}" keeps main's emphasis repair`, () => {
			const md = `Fill: ___${suffix}`;
			const html = live(md);
			assert.equal(html, mainLive(md));
			assert.ok(html.includes("<p>Fill: _<strong") && html.includes(`>${suffix}</strong></p>`), html);
		});
	}
	it("still closes bold cut off mid-stream, and leaves underscores in code alone", () => {
		assert.ok(live("plain **bold").includes("<strong"), "the repair still runs");
		assert.ok(live("a `x ___ y` b").includes("x ___ y"), "inline code is untouched");
		assert.ok(live("snake___case").includes("snake___case"), "underscores inside a word are untouched");
	});
	const unchanged = [
		"___(both)___", '___"quoted"___', "___$2___", "say ___x___ now", "say ___(both", "say ___! important",
		"__bold __more ___ text", "a __bold then ___ gap ___ text",
		"> ___", "a\r\n\r\n___\r\n\r\nb", "a\n\n___\n\nb", "a\n\n _ _ _ \n\nb",
		"a\n\n_ _ _\n\nb", "a\n\n   _____\n\nb", "> ___\n\nNext.", "- ___\n\nNext.",
		"https://example.test/___/file", "<https://example.test/___/file>", "https://example.test/___ next",
		"$$x_{___}$$", "$$\nx_{___}\n$$\n\nNext.", "$x_{ ___ }$ next", "a $$x_{ ___ y", "a $$x **y** ___ z", "a $x_{ ___ y", "before \\(x_{ ___ y",
		"a `x ___ y` b", "a ``x ___ y`` b", "a `x\n___ y` b", "intro\n\n    x ___ y\n\nNext.",
		"~~~\nx ___ y\n~~~\n", "```\nx ___ y", "snake___case", "a___b",
		"| A | B |\n| --- | --- |\n| ___ | x |", "a **bold", "a _italic", "a __bold",
	];
	it("preserves main's streaming rendering of emphasis, rules, URLs, math, code and ordinary syntax", () => {
		for (const md of unchanged) assert.equal(live(md), mainLive(md), JSON.stringify(md));
	});
	it("keeps completed/static rendering byte-identical to main", () => {
		for (const md of [...unchanged, ...gaps]) {
			assert.equal(renderToStaticMarkup(<MessageResponse>{md}</MessageResponse>), mainStatic(md), JSON.stringify(md));
			assert.equal(render(md), mainStatic(md), JSON.stringify(md));
		}
	});
	it("pins remend's double-underscore repair between custom priorities 39 and 40, built-in first on ties", () => {
		const md = "Complete: 茶 ___ 水？";
		const seen: string[] = [];
		const probe = (name: string, priority: number) => ({ name, priority, handle(text: string) { seen.push(text); return text; } });
		renderToStaticMarkup(<MessageResponse streaming remend={{ htmlTags: false, handlers: [probe("before", 39), probe("after", 40)] }}>{md}</MessageResponse>);
		assert.deepEqual(seen, [md, md + "__"], "remend changed its repair order; revisit the bracket");
	});
	it("allocates independent snapshots and clears them after the repair", () => {
		const [beforeA, afterA] = streamdownRemend.handlers;
		const [beforeB, afterB] = streamdownRemend.handlers;
		const a = "茶 ___ 水", b = "stay __bold";
		beforeA!.handle(a);
		beforeB!.handle(b);
		assert.equal(afterA!.handle(a + "__"), a);
		assert.equal(afterB!.handle(b + "__"), b + "__");
		assert.equal(afterA!.handle(a + "__"), a + "__", "snapshot is cleared even when the getter's handlers are reused");
	});
	it("takes four leading spaces as indented code, never as a rule line", () => {
		const html = live("a\n\n    ___\n\nb");
		assert.ok(!html.includes("<hr"), html);
		assert.ok(html.includes("___") && !html.includes("\\_"), html);
	});
	const noEscape = (md: string, kept: string) => {
		const html = live(md);
		assert.ok(html.includes(kept), `${JSON.stringify(md)}: ${html}`);
		assert.ok(!html.includes("\\_"), `${JSON.stringify(md)}: no escape shows: ${html}`);
		return html;
	};
	it("adds nothing after a gap that follows a fenced block with no blank line after it", () => {
		const html = noEscape("```\nlet a = `b\n```\nFill: 茶 ___ 水。\n\nNext.", "茶 ___ 水");
		assert.ok(!html.includes("Next.__"), html);
	});
	it("keeps ___ inside a double-backtick code span, an indented code block, a tilde fence and a fence still streaming", () => {
		noEscape("a ``x ___ y`` b", "x ___ y");
		noEscape("intro\n\n    x ___ y\n", "x ___ y");
		noEscape("intro\n\n\tx ___ y\n", "x ___ y");
		noEscape("~~~\nx ___ y\n~~~\n", "x ___ y");
		noEscape("```\nx ___ y", "x ___ y");
		noEscape("````\nx ___ y\n```\nstill ___ code\n````\n", "still ___ code");
	});
	it("keeps a gap after a closed code span and in a line indented inside a paragraph literal", () => {
		assert.ok(!live("a `code` then 茶 ___ 水.\n\nNext.").includes("Next.__"));
		assert.ok(!live("a ``x`` b `y` c ___ d.\n\nNext.").includes("Next.__"));
		assert.ok(!live("first line\n    茶 ___ 水.\n\nNext.").includes("Next.__"), "a paragraph's continuation line is no code block");
	});
	it("keeps emphasis around a word: ___x___ is still bold italic", () => {
		const html = live("say ___x___ now");
		assert.ok(html.includes("<em>") && html.includes("<strong"), html);
	});
	it("keeps ___ inside a code span that runs across lines", () => {
		const html = live("a `x\n___ y` b");
		assert.ok(html.includes("___ y"), html);
		assert.ok(!html.includes("\\_"), "no escape shows in the code span");
	});
});
