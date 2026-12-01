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

it("track: the horizontal scroller, vertical scroll only as an overflow valve", () => {
	assert.deepEqual(declarationsFor(".lh-column-track"), [
		"position: absolute",
		"inset: 0",
		"display: block",
		"overflow-x: auto",
		"overflow-y: auto",
		"overscroll-behavior-x: contain",
		// One edge on all four sides: the foot used to be 6rem against a 1.5rem
		// head, so a column ended on a margin four times as thick as the one it
		// started from (owner, 2026-11-29: "columns height could be increased to
		// use same margin as above"). The fill cap subtracts it twice.
		"--lh-column-edge: 1.5rem",
		"--lh-column-fill: calc(100cqh - 2 * var(--lh-column-edge))",
		"--lh-column-air: 0.75",
		"padding: var(--lh-column-edge) 2rem",
		// Paint containment: the board's own paint work stays inside this box.
		"contain: paint",
		// The card cap is THIS box's height minus the card's own chrome.
		"container-type: size",
	]);
});

it("board: one column wide, so the used column width is the learner's measure", () => {
	// Load-bearing: the same multicol on a box as wide as the track resolves to a
	// single column of track width, and the cards lay out a track wide inside it.
	assert.deepEqual(declarationsFor(".lh-column-board"), [
		"width: var(--lh-column-width, 68ch)",
		"height: 100%",
		"column-width: var(--lh-column-width, 68ch)",
		"column-gap: 3rem",
		"column-fill: auto",
	]);
});

it("board: display math and code keep their own scroll box inside the column", () => {
	// Load-bearing (owner, 2026-11-28): the wrapper reset outranks the bare
	// `.katex-display` rule, so a wide equation painted across the next column
	// instead of scrolling in its own. The board-scoped rule restores the box.
	for (const selector of [
		".lh-column-track .is-assistant > .katex-display",
		".lh-column-track .is-user > .katex-display",
		".lh-column-track .is-assistant > pre",
		".lh-column-track .is-assistant > [data-testid=\"md-table\"]",
	]) {
		assert.deepEqual(declarationsFor(selector), [
			"max-width: 100%",
			"overflow-x: auto",
			"overflow-y: hidden",
			"overscroll-behavior-x: contain",
		]);
	}
});

it("pane: plain block flow; the dock is no longer a column", () => {
	assert.deepEqual(declarationsFor(".lh-column-pane"), ["display: block"]);
	// The dock floats over the board's bottom edge (a layer in chat.tsx), so it
	// must not keep column rules of its own.
	assert.equal(rulesFor('.lh-column-pane[data-testid="column-dock-pane"]').length, 0);
});

it("blocks are atomic: cards, code, tables and math never split across columns", () => {
	const atomic = styles.filter(style => style.declarations.includes("break-inside: avoid"));
	const atomicSelectors = atomic.map(style => style.selector).join(" ");
	for (const hook of [
		'[data-testid="answered-card"]',
		'[data-testid="plan-block-compact"]',
		'[data-testid="md-table"]',
		".katex-display",
		"pre",
		'[data-kbdrow]',
	]) {
		assert.ok(atomicSelectors.includes(hook), `atomic blocks cover ${hook}`);
	}
	assert.equal(
		styles.some(style => style.selector.includes("data-question-layout] > div")),
		false,
		"the adaptive card layout is no longer forced open",
	);
	// Blink slices through flex containers, so the message wrappers must be
	// block flow before a card's break-inside can be honoured.
	for (const wrapper of [".is-assistant", ".is-user", ".is-assistant > *", ".is-user > *"]) {
		const declarations = rulesFor(`.lh-column-track ${wrapper}`).flatMap(style => style.declarations);
		assert.ok(declarations.includes("display: block"), `${wrapper} is block flow in column mode`);
		assert.ok(declarations.includes("overflow: visible"), `${wrapper} does not clip (a clipping box is monolithic)`);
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
		const declarations = rulesFor(box).flatMap(style => style.declarations);
		assert.ok(declarations.includes("overscroll-behavior-x: contain"), box);
	}
	// The board's display-math box never scrolls vertically: an 8px horizontal bar
	// shrinks the client box below `scrollHeight` and a stray vertical bar then
	// swallows the wheel before it can pan the board.
	const mathBox = rulesFor(".lh-column-track .katex-display").flatMap(style => style.declarations);
	assert.ok(mathBox.includes("max-height: var(--lh-column-fill, calc(100cqh - 2rem))"), "the equation is still capped to the column");
	assert.ok(mathBox.includes("overflow-y: hidden"), "and never scrolls vertically");
	assert.ok(!mathBox.includes("overflow-y: auto"), "a vertical bar would swallow the wheel before the board pans");
	// Vertical mode keeps its own boxes untouched — the containment is column-scoped.
	assert.deepEqual(declarationsFor(".katex-display"), ["overflow-x: auto", "overflow-y: hidden"]);
});

it("a card taller than one column scrolls inside the column instead of being sliced", () => {
	const declarations = rulesFor(".lh-column-track [data-answered-card-body]").flatMap(style => style.declarations);
	assert.ok(
		declarations.includes("max-height: calc(var(--lh-column-fill, 100cqh) - 6rem)"),
		"the card body is capped at 80% of the track height (the room to display it)",
	);
	assert.ok(declarations.includes("overflow-y: auto"), "the over-tall card scrolls in place");
	// The vertical rule is display: contents and matches in the board too; a
	// box that generates no box has nothing to cap or scroll.
	assert.ok(declarations.includes("display: block"), "the board card body IS a box");
	// The scroll box is the body, never the card: a clipping card is a scroll
	// container, and the adaptive question layout measures the card's width.
	const card = rulesFor('.lh-column-track [data-testid="answered-card"]').flatMap(style => style.declarations);
	assert.ok(!card.some(d => d.startsWith("overflow")), "the card itself never clips or scrolls");
	assert.ok(!card.some(d => d.startsWith("max-height")), "the cap is on the body, not the card");
	// Vertical mode adds no box at all: the wrapper is display: contents.
	assert.deepEqual(rulesFor("[data-session-surface] .lh-answered-card-body").map(style => style.declarations), [["display: contents"]]);
});

it("an answer's choice gives its formula a definite width, and the formula keeps the scroll box", () => {
	for (const label of [
		'.lh-column-track [data-answered-option-label]',
		'.lh-column-track [data-testid="answered-other"] > span',
	]) {
		const declarations = rulesFor(label).flatMap(style => style.declarations);
		assert.ok(declarations.includes("flex: 1 1 0"), `${label} takes the rest of its row`);
		assert.ok(declarations.includes("min-width: 0"), `${label} may shrink below its content`);
		// The label must NOT scroll: the formula's own box carries 0.4em of
		// glyph-room slack, so a scrolling label would bar every formula.
		assert.ok(!declarations.some(d => d.startsWith("overflow")), `${label} is not the scroll box`);
	}
	// The scroll box stays the formula itself, as in vertical mode.
	const katex = rulesFor("[data-session-surface] :not(.katex-display) > .katex").flatMap(style => style.declarations);
	assert.ok(katex.includes("overflow-x: auto"), "the inline formula scrolls");
	assert.ok(katex.some(d => d.startsWith("max-width: calc(100% + 0.4em + var(--lh-math-box-slack")), "and is capped at its container plus the slack");
	// Vertical mode is untouched: no label-scoped box outside the board.
	assert.equal(rulesFor('[data-answered-option-label]').length, 0);
});

it("older rows stay painted in column mode: no content-visibility: auto oscillation", () => {
	assert.deepEqual(declarationsFor(".lh-column-track [data-older-transcript-row]"), [
		"content-visibility: visible",
		"contain-intrinsic-block-size: none",
	]);
	// Vertical mode keeps its content-visibility optimization untouched.
	assert.deepEqual(declarationsFor("[data-older-transcript-row]"), [
		"content-visibility: auto",
		"contain-intrinsic-block-size: auto 800px",
	]);
});

it("the history ends on a half-column of air, not a column", () => {
	// Owner, 2026-11-29: "add a single column spacer at end of history for
	// breathing room" -> "padding of half a column width" (a whole spacer
	// column read as "very wide"), then 2026-12-02: half a column was "not enough
	// breathing room", widened to 0.75 of the measure rather than a blank column
	// (which would be transcript-dependent: a full measure plus gap). The air is
	// measured, not styled: the board's trailing padding does not extend the
	// scroller's overflow at all (re-measured 2026-12-02: scrollWidth 21696 with
	// the air, 21696 with none), and a spacer column is always a full measure. So
	// it is an absolutely placed, 1px-tall strip just past the last column
	// (components/column-track.tsx places it): it only extends the track's
	// NATIVE scroll range, so the drag, the fling and the stick-to-right all end
	// there with nothing to fight the scrollbar over.
	assert.deepEqual(declarationsFor('.lh-column-track [data-testid="column-pane"]:last-child'),
		["padding-bottom: 0"]);
	assert.deepEqual(declarationsFor('.lh-column-track [data-testid="column-end-air"]'), [
		"position: absolute",
		"top: 0",
		"left: 0",
		"height: 1px",
		"width: calc(var(--lh-column-width, 68ch) * var(--lh-column-air))",
		"pointer-events: none",
	]);
	assert.ok(
		!declarationsFor(".lh-column-board").some(decl => decl.startsWith("padding")),
		"the air is not padding on the board: that does not extend the scroller",
	);
	assert.ok(
		!styles.some(rule => selectorList(rule.selector).includes('.lh-column-track [data-testid="board-end-column"]')),
		"no spacer column is left to add scroll range",
	);
});
it("the board reserves no column for the dock or the plan", () => {
	// Owner, 2026-11-29: "drop custom pill, spacing columns and custom
	// animations", then "remove plan column" — the dock lies over the board with
	// the vertical layout's geometry and the document is history and nothing
	// else, so the rules that dressed those columns are gone rather than left
	// behind ("i dont want artefacts like this left in the code").
	for (const gone of ['board-question-card', 'board-question-footer', 'board-plan-layer', 'board-question-column', 'board-blank-column', 'board-plan-frame', 'board-plan-column', 'board-plan']) {
		const selector = `.lh-column-track [data-testid="${gone}"]`;
		assert.ok(!styles.some(rule => selectorList(rule.selector).includes(selector)), `${gone} has no rule left`);
	}
});

it("vertical mode: .lh-transcript-column keeps its single max-width rule", () => {
	assert.deepEqual(declarationsFor(".lh-transcript-column"), ["max-width: calc(var(--lh-transcript-max) + 1rem)"]);
});
