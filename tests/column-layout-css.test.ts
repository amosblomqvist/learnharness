/**
 * Hybrid column layout CSS (column-layout wave, T3): appearance.layout =
 * "columns" gets its own primitives (.lh-column-track / .lh-column-pane),
 * figure panes stretch wider through :has(), wide math/code/tables keep
 * their horizontal scroll inside their own box, and vertical mode's
 * .lh-transcript-column stays exactly as it was.
 *
 * The stylesheet is compiled with Tailwind first (the same path app/layout
 * takes), so a rule that only looks right as source text — unparsable
 * selectors, a dropped declaration — fails here.
 */

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "tailwindcss";

const require = createRequire(import.meta.url);
const stylesheet = fileURLToPath(new URL("../app/globals.css", import.meta.url));
let styles: { selector: string; declarations: string[] }[];

before(async () => {
	const compiler = await compile(await fs.readFile(stylesheet, "utf8"), {
		base: path.dirname(stylesheet),
		loadStylesheet: async (id, base) => {
			const resolved = require.resolve(id === "tailwindcss" ? "tailwindcss/index.css" : id, { paths: [base] });
			return { path: resolved, base: path.dirname(resolved), content: await fs.readFile(resolved, "utf8") };
		},
	});
	const css = compiler.build([]).replace(/\/\*[\s\S]*?\*\//g, "");
	styles = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
		selector: selector!.replace(/\s+/g, " ").trim(),
		declarations: [...body!.matchAll(/([a-z-]+)\s*:\s*([^;]+);/g)].map(([, property, value]) =>
			`${property}: ${value!.trim()}`),
	}));
});

/** Selector list split that keeps `:has(a, b)` / `:not(a, b)` together. */
function selectorList(selector: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	for (let index = 0; index < selector.length; index += 1) {
		const char = selector[index];
		if (char === "(") depth += 1;
		else if (char === ")") depth -= 1;
		else if (char === "," && depth === 0) {
			parts.push(selector.slice(start, index).trim());
			start = index + 1;
		}
	}
	parts.push(selector.slice(start).trim());
	return parts;
}

function rulesFor(selector: string): { selector: string; declarations: string[] }[] {
	return styles.filter(style => selectorList(style.selector).includes(selector));
}

function declarationsFor(selector: string): string[] {
	const matched = rulesFor(selector);
	assert.equal(matched.length, 1, `expected exactly one rule for ${selector}`);
	return matched[0]!.declarations;
}

it("track: a 68ch horizontal multi-column flow with no vertical scroll", () => {
	assert.deepEqual(declarationsFor(".lh-column-track"), [
		"position: absolute",
		"inset: 0",
		"display: block",
		"overflow-x: auto",
		"overflow-y: hidden",
		"overscroll-behavior-x: contain",
		"column-width: 68ch",
		"column-gap: 3rem",
		"column-fill: auto",
		"padding: 1.5rem 2rem",
	]);
});

it("pane: plain block flow; dock starts in its own rightmost column", () => {
	assert.deepEqual(declarationsFor(".lh-column-pane"), ["display: block"]);
	assert.deepEqual(declarationsFor('.lh-column-pane[data-testid="column-dock-pane"]'), [
		"break-before: column",
	]);
});

it("cards fragment across columns: atomic option rows, no grid or inner scroller", () => {
	const atomic = styles.filter(style => style.declarations.includes("break-inside: avoid"));
	const atomicSelectors = atomic.map(style => style.selector).join(" ");
	for (const hook of ['[data-kbdrow]', '[data-answered-option]', '[data-testid="answered-other"]']) {
		assert.ok(atomicSelectors.includes(hook), `atomic rows cover ${hook}`);
	}
	for (const selector of ['.lh-column-track [data-question-layout] > div', '.lh-column-track [data-testid="question-columns"]']) {
		const matched = rulesFor(selector).flatMap(style => style.declarations);
		assert.ok(matched.includes("display: block"), `${selector} stacks the card`);
	}
	for (const selector of ['.lh-column-track [data-testid="question-columns"]', '.lh-column-track [data-question-layout] [data-dock-scroll-area]']) {
		const declarations = rulesFor(selector).flatMap(style => style.declarations);
		assert.ok(declarations.includes("max-height: none"), `${selector} lifts the cap`);
		assert.ok(declarations.includes("overflow: visible"), `${selector} stops its own scroll`);
	}
});

it("wide math, code and tables scroll inside their own box under the track", () => {
	const boxes = [
		".lh-column-track .katex-display",
		".lh-column-track :not(.katex-display) > .katex",
		'.lh-column-track [data-testid="md-table"] > .overflow-x-auto',
		".lh-column-track pre",
	];
	for (const box of boxes) {
		assert.ok(declarationsFor(box).includes("overscroll-behavior-x: contain"), box);
	}
	// Vertical mode keeps its own boxes untouched — the containment is column-scoped.
	assert.deepEqual(declarationsFor(".katex-display"), ["overflow-x: auto", "overflow-y: hidden"]);
});

it("vertical mode: .lh-transcript-column keeps its single max-width rule", () => {
	assert.deepEqual(declarationsFor(".lh-transcript-column"), ["max-width: calc(var(--lh-transcript-max) + 1rem)"]);
});
