import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

/** The animation audit (2026-11-29), pinned. */
const read = (f: string) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const css = read("app/globals.css");
/** The body of the first rule whose selector is exactly `selector`. */
const rule = (selector: string) => {
	const i = css.indexOf(`${selector} {`);
	assert.ok(i >= 0, `no rule for ${selector}`);
	return css.slice(i, css.indexOf("}", i));
};

test("⌘K opens instantly: the palette is keyboard-opened many times a day", () => {
	assert.doesNotMatch(read("components/command-palette.tsx"), /data-testid="command-palette" className="lh-pop/);
});

test("the graph search results don't pop in while you type", () => {
	assert.doesNotMatch(read("components/graph-screen.tsx"), /role="listbox" aria-label="Matching claims" className="lh-pop/);
});

test("buttons transition only what changes, never `all`", () => {
	const button = read("components/ui/button.tsx");
	assert.doesNotMatch(button, /transition-all/);
	assert.match(button, /transition-\[color,background-color,border-color,box-shadow,opacity,transform\]/);
	// The press (2026-12-02): every enabled button gives under the pointer.
	assert.match(button, /enabled:active:scale-\[0\.97\]/);
});

test("lesson pages turn, and grading plays in, with the house curves and a reduced-motion fallback", () => {
	assert.match(css, /\.jlt-page\[data-turn="forward"\] \{ animation: jlt-page-forward 240ms var\(--jlt-ease\) both; \}/);
	assert.match(css, /\.jlt-graded \.jlt-mark \{[^}]*var\(--jlt-ease-out\)/);
	assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^@]*\.jlt-page\[data-turn="forward"\],/);
});

test("the sidebar slide stops when the system asks for reduced motion", () => {
	assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^@]*\.sidebar-motion \{\s*transition: none !important;/);
});

test("popovers above their trigger rise out of it; menus scale from the trigger's side and edge", () => {
	assert.match(rule(".lh-pop-up"), /animation: jlt-pop-up 160ms var\(--jlt-ease\)/);
	assert.match(css, /@keyframes jlt-pop-up \{\s*from \{\s*opacity: 0;\s*transform: scale\(0\.97\) translateY\(2px\);/);
	assert.match(css, /\[data-lh-menu\]\[data-side="up"\]\.lh-pop \{\s*animation-name: jlt-pop-up;/);
	assert.match(css, /\[data-lh-menu\]\[data-side="down"\]\[data-align="right"\] \{ transform-origin: top right; \}/);
	assert.match(css, /\[data-lh-menu\]\[data-side="up"\]\[data-align="left"\] \{ transform-origin: bottom left; \}/);
	assert.match(read("components/stats-bar.tsx"), /className="lh-pop-up absolute bottom-full/);
	assert.match(read("components/background-work-line.tsx"), /className="lh-pop-up absolute bottom-full left-0 origin-bottom-left/);
});

test("every menu pops in the same way", () => {
	for (const f of ["components/model-picker.tsx", "components/citation-chip.tsx", "components/citation-comment-popover.tsx", "components/dictation-language.tsx"]) {
		for (const m of read(f).matchAll(/menuClass="([^"]*)"/g)) assert.match(m[1]!, /(^| )lh-pop( |$)/, `${f}: ${m[1]}`);
	}
});

test("one set of easing curves: the house curve and a strong ease-out, no hand-typed copies", () => {
	assert.match(css, /--jlt-ease-out: cubic-bezier\(0\.23, 1, 0\.32, 1\);/);
	const typed = [...css.matchAll(/cubic-bezier\([^)]*\)/g)].map((m) => m[0]);
	assert.deepEqual(typed.sort(), ["cubic-bezier(0.23, 1, 0.32, 1)", "cubic-bezier(0.32, 0.72, 0, 1)"]);
	for (const sel of [".dock-variant", ".settings-dialog-pop", ".graph-chrome-fade-in", ".lh-card-enter"]) assert.match(rule(sel), /var\(--jlt-ease-out\)/, sel);
	assert.match(rule(".jlt-reveal-in"), /var\(--jlt-ease\)/);
});

test("no classes from an animation plugin the app doesn't load", () => {
	for (const f of ["components/ui/tooltip.tsx", "components/ai-elements/reasoning.tsx"]) {
		assert.doesNotMatch(read(f), /\banimate-(in|out)\b|fade-(in|out)-0|zoom-(in|out)-95|slide-(in|out)-(from|to)-/, f);
	}
});
