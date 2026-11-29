import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { DEFAULT_THEME } from "../src/core/themes.ts";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const rootBlock = css.slice(css.indexOf(":root,\n.dark {"), css.indexOf("}", css.indexOf(":root,\n.dark {")));
const decl = (block: string, name: string) => block.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1]?.trim();

describe("Just Learn Things design tokens", () => {
	it("the default palette is the Warp-derived warm dark palette", () => {
		const expected: Record<string, string> = {
			"--background": "#2b2622",
			"--card": "#383330",
			"--popover": "#383330",
			"--border": "#3f3a36",
			"--foreground": "#f7f5f0",
			"--muted-foreground": "#aea69c",
			"--lh-success": "#8cbf7a",
			"--lh-error": "#e2816f",
			"--jlt-sunk": "#24201d",
			"--jlt-hover": "#322d29",
			"--jlt-active": "#423c37",
			"--jlt-faint": "#7d756c",
			"--jlt-track": "#4a443f",
			"--jlt-strong": "#dad2c1",
			"--jlt-body": "#c9c0ad",
			"--jlt-mute": "#aea69c",
			"--radius": "4px",
		};
		for (const [name, value] of Object.entries(expected)) assert.equal(decl(rootBlock, name), value, name);
	});

	it("the default theme matches the stylesheet so first paint and runtime agree", () => {
		assert.equal(DEFAULT_THEME.colors.background, "#2b2622");
		assert.equal(DEFAULT_THEME.colors.surface, "#383330");
		assert.equal(DEFAULT_THEME.colors.border, "#3f3a36");
		assert.equal(DEFAULT_THEME.colors.text, "#f7f5f0");
		assert.equal(DEFAULT_THEME.colors.success, "#8cbf7a");
		assert.equal(DEFAULT_THEME.colors.error, "#e2816f");
	});

	it("CMU Concrete is bundled in regular and bold and is the reading font", () => {
		for (const weight of ["400", "700"]) {
			assert.match(css, new RegExp(`font-family: "CMU Concrete";[^}]*font-weight: ${weight};`), `weight ${weight}`);
		}
		for (const f of ["cmu-concrete-500-roman", "cmu-concrete-500-italic", "cmu-concrete-700-roman", "cmu-concrete-700-italic"]) {
			assert.ok(existsSync(new URL(`../public/fonts/${f}.woff2`, import.meta.url)), f);
		}
		assert.match(css, /--font-prose:\s*"CMU Concrete"/);
		assert.match(css, /--font-title:\s*"CMU Concrete"/);
	});

	it("the interface uses Inter and numbers use DM Mono", () => {
		assert.match(css, /--font-ui:\s*var\(--font-inter\)/);
		assert.match(css, /--font-sans:\s*var\(--font-inter\)/);
		assert.match(css, /--font-mono:\s*var\(--font-dmmono\)/);
		const layout = readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8");
		assert.match(layout, /Inter\(/);
		assert.match(layout, /DM_Mono\(/);
	});
});
