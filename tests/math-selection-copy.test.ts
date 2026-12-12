import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import katex from "katex";
import type { ClipboardEvent as ReactClipboardEvent } from "react";
import {
	exposeMathMLForSelectionCopy,
	prepareMathMLForSelectionCopy,
} from "../components/math-selection-copy.ts";

describe("math-selection-copy", () => {
	it("exposes MathML across multiple selection ranges, sets displayMode, and restores DOM", () => {
		const { document } = parseHTML("<html><body></body></html>");
		const root = document.createElement("div");
		root.innerHTML = [
			`<p>Inline ${katex.renderToString("x^2", { output: "html" })} and skipped ${katex.renderToString("\\frac{a}{b}", { output: "html" })}.</p>`,
			`<span class="katex-display">${katex.renderToString("\\int_0^1 x^2\\,dx", { output: "html", displayMode: true })}</span>`,
		].join("");
		const formulas = [...root.querySelectorAll<HTMLElement>(".katex")];
		assert.equal(formulas.length, 3);
		formulas[0]!.setAttribute("data-tex", "x^2");
		formulas[1]!.setAttribute("data-tex", "\\frac{a}{b}");
		formulas[2]!.setAttribute("data-tex", "\\int_0^1 x^2\\,dx");

		const inlineOriginalStyle = formulas[0]!.querySelector(".katex-html")!.getAttribute("style");
		const displayOriginalStyle = formulas[2]!.querySelector(".katex-html")!.getAttribute("style");

		const rangeInline = { intersectsNode: (node: Node) => node === formulas[0] } as Range;
		const rangeDisplay = { intersectsNode: (node: Node) => node === formulas[2] } as Range;

		const restore = exposeMathMLForSelectionCopy(root, [rangeInline, rangeDisplay]);

		const inlineMathml = formulas[0]!.querySelector<HTMLElement>(".katex-mathml");
		assert.ok(inlineMathml, "inline formula in first range exposes MathML");
		assert.equal(inlineMathml.querySelector(".katex"), null, "no nested .katex inside .katex-mathml");
		const inlineMath = inlineMathml.querySelector("math");
		assert.ok(inlineMath);
		assert.equal(inlineMath.getAttribute("display"), null, "inline math must not have display=block");
		assert.equal(inlineMath.querySelector('annotation[encoding="application/x-tex"]')?.textContent, "x^2");
		assert.equal(formulas[0]!.querySelector<HTMLElement>(".katex-html")!.style.display, "none");
		assert.equal(inlineMathml.style.clipPath, "none");
		assert.equal(inlineMathml.style.getPropertyValue("-webkit-clip-path"), "none");

		assert.equal(formulas[1]!.querySelector(".katex-mathml"), null, "unselected formula is untouched");

		const displayMathml = formulas[2]!.querySelector<HTMLElement>(".katex-mathml");
		assert.ok(displayMathml, "display formula in second range exposes MathML");
		const displayMath = displayMathml.querySelector("math");
		assert.ok(displayMath);
		assert.equal(displayMath.getAttribute("display"), "block", "display math carries display=block");
		assert.equal(
			displayMath.querySelector('annotation[encoding="application/x-tex"]')?.textContent,
			"\\int_0^1 x^2\\,dx"
		);
		assert.equal(formulas[2]!.querySelector<HTMLElement>(".katex-html")!.style.display, "none");

		restore();
		for (const formula of formulas) {
			assert.equal(formula.querySelector(".katex-mathml"), null, "temporary MathML removed after restore");
		}
		assert.equal(formulas[0]!.querySelector(".katex-html")!.getAttribute("style"), inlineOriginalStyle);
		assert.equal(formulas[2]!.querySelector(".katex-html")!.getAttribute("style"), displayOriginalStyle);
	});

	it("guards against duplicate/reentrant expansion and leaves pre-existing MathML untouched", () => {
		const { document } = parseHTML("<html><body></body></html>");
		const root = document.createElement("div");
		root.innerHTML = `<p>${katex.renderToString("y^3", { output: "html" })} ${katex.renderToString("z^2", { output: "htmlAndMathml" })}</p>`;
		const formulas = [...root.querySelectorAll<HTMLElement>(".katex")];
		formulas[0]!.setAttribute("data-tex", "y^3");
		formulas[1]!.setAttribute("data-tex", "z^2");
		const originalHtmlStyle = formulas[0]!.querySelector(".katex-html")!.getAttribute("style");
		const range = { intersectsNode: (node: Node) => node === formulas[0] || node === formulas[1] } as Range;

		const restoreFirst = exposeMathMLForSelectionCopy(root, range);
		const restoreSecond = exposeMathMLForSelectionCopy(root, range);

		assert.equal(formulas[0]!.querySelectorAll(".katex-mathml").length, 1, "reentrant call does not duplicate MathML");
		assert.equal(formulas[1]!.querySelectorAll(".katex-mathml").length, 1, "existing MathML is preserved");
		assert.notEqual(formulas[1]!.querySelector<HTMLElement>(".katex-html")!.style.display, "none");

		restoreSecond();
		assert.equal(formulas[0]!.querySelectorAll(".katex-mathml").length, 1, "second restore is a no-op for first expansion");

		restoreFirst();
		assert.equal(formulas[0]!.querySelector(".katex-mathml"), null);
		assert.equal(formulas[0]!.querySelector(".katex-html")!.getAttribute("style"), originalHtmlStyle);
		assert.equal(formulas[1]!.querySelectorAll(".katex-mathml").length, 1, "pre-existing MathML stays intact");
	});

	it("survives malformed/custom TeX without breaking copy for valid formulas", () => {
		const { document } = parseHTML("<html><body></body></html>");
		const root = document.createElement("div");
		root.innerHTML = `<p>${katex.renderToString("a+b", { output: "html" })}</p>`;
		const goodFormula = root.querySelector<HTMLElement>(".katex")!;
		goodFormula.setAttribute("data-tex", "a+b");

		// Simulate a .katex[data-tex] element whose TeX fails strict KaTeX mathml parsing.
		const badWrapper = document.createElement("span");
		badWrapper.innerHTML = katex.renderToString("c+d", { output: "html" });
		const badFormula = badWrapper.querySelector<HTMLElement>(".katex")!;
		badFormula.setAttribute("data-tex", "\\frac{1}{");
		root.appendChild(badFormula);

		const badOriginalStyle = badFormula.querySelector(".katex-html")!.getAttribute("style");

		const range = { intersectsNode: () => true } as unknown as Range;
		const restore = exposeMathMLForSelectionCopy(root, range);

		assert.equal(badFormula.querySelector(".katex-mathml"), null, "invalid TeX does not inject broken MathML");
		assert.equal(badFormula.querySelector(".katex-html")!.getAttribute("style"), badOriginalStyle);
		assert.ok(goodFormula.querySelector(".katex-mathml math"), "valid formula still gets MathML");

		restore();
		assert.equal(goodFormula.querySelector(".katex-mathml"), null);
	});

	it("prepareMathMLForSelectionCopy iterates all selection ranges and restores asynchronously", async () => {
		const { window, document } = parseHTML("<html><body></body></html>");
		const root = document.createElement("div");
		root.innerHTML = `<p>${katex.renderToString("x_1", { output: "html" })} and ${katex.renderToString("x_2", { output: "html" })}</p>`;
		const formulas = [...root.querySelectorAll<HTMLElement>(".katex")];
		formulas[0]!.setAttribute("data-tex", "x_1");
		formulas[1]!.setAttribute("data-tex", "x_2");

		const r0 = { intersectsNode: (node: Node) => node === formulas[0] } as Range;
		const r1 = { intersectsNode: (node: Node) => node === formulas[1] } as Range;
		const prevGetSelection = Object.getOwnPropertyDescriptor(document, "getSelection");
		Object.defineProperty(document, "getSelection", {
			configurable: true,
			value: () => ({
				isCollapsed: false,
				rangeCount: 2,
				getRangeAt: (i: number) => (i === 0 ? r0 : r1),
			}),
		});
		try {
			prepareMathMLForSelectionCopy({
				currentTarget: root,
			} as unknown as ReactClipboardEvent<HTMLElement>);

			assert.ok(formulas[0]!.querySelector(".katex-mathml math"));
			assert.ok(formulas[1]!.querySelector(".katex-mathml math"));
			assert.equal(formulas[0]!.querySelector<HTMLElement>(".katex-html")!.style.display, "none");
			assert.equal(formulas[1]!.querySelector<HTMLElement>(".katex-html")!.style.display, "none");

			await new Promise((resolve) => window.setTimeout(resolve, 10));
			assert.equal(formulas[0]!.querySelector(".katex-mathml"), null);
			assert.equal(formulas[1]!.querySelector(".katex-mathml"), null);
			assert.notEqual(formulas[0]!.querySelector<HTMLElement>(".katex-html")!.style.display, "none");
			assert.notEqual(formulas[1]!.querySelector<HTMLElement>(".katex-html")!.style.display, "none");
		} finally {
			if (prevGetSelection) Object.defineProperty(document, "getSelection", prevGetSelection);
			else Reflect.deleteProperty(document, "getSelection");
		}
	});

	it("widens ranges whose boundaries start or end inside .katex-html and restores original boundaries", () => {
		const { document } = parseHTML("<html><body></body></html>");
		const root = document.createElement("div");
		root.innerHTML = `<p>Before ${katex.renderToString("x^2", { output: "html" })} after.</p>`;
		const formula = root.querySelector<HTMLElement>(".katex")!;
		formula.setAttribute("data-tex", "x^2");
		const innerText = formula.querySelector(".katex-html")!.firstChild!;
		const afterText = root.querySelector("p")!.lastChild!;

		const state = {
			startContainer: innerText as Node,
			startOffset: 0,
			endContainer: afterText as Node,
			endOffset: afterText.textContent!.length,
			setStart(node: Node, offset: number) {
				state.startContainer = node;
				state.startOffset = offset;
			},
			setEnd(node: Node, offset: number) {
				state.endContainer = node;
				state.endOffset = offset;
			},
			setStartBefore(node: Node) {
				const siblings = [...node.parentNode!.childNodes];
				state.startContainer = node.parentNode!;
				state.startOffset = siblings.indexOf(node as ChildNode);
			},
			setEndAfter(node: Node) {
				const siblings = [...node.parentNode!.childNodes];
				state.endContainer = node.parentNode!;
				state.endOffset = siblings.indexOf(node as ChildNode) + 1;
			},
			intersectsNode(node: Node) {
				if (state.startContainer === node || state.startContainer.contains?.(node) || node.contains?.(state.startContainer)) return true;
				const siblings = [...(formula.parentNode?.childNodes ?? [])];
				const fIdx = siblings.indexOf(formula);
				return state.startContainer === formula.parentNode && state.startOffset <= fIdx;
			},
		};
		const range = state as unknown as Range;
		const origStart = range.startContainer;
		const origStartOffset = range.startOffset;
		const origEnd = range.endContainer;
		const origEndOffset = range.endOffset;

		const restore = exposeMathMLForSelectionCopy(root, range);
		const mathml = formula.querySelector(".katex-mathml");
		assert.ok(mathml, "MathML is exposed");
		assert.equal(range.startContainer, formula.parentNode, "widened range starts at formula parent before formula");
		assert.equal(range.intersectsNode(mathml), true, "widened range covers the newly inserted MathML");

		restore();
		assert.equal(formula.querySelector(".katex-mathml"), null);
		assert.equal(range.startContainer, origStart);
		assert.equal(range.startOffset, origStartOffset);
		assert.equal(range.endContainer, origEnd);
		assert.equal(range.endOffset, origEndOffset);
	});
});
