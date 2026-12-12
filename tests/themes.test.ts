/**
 * The theme wave's pure core (src/core/themes.ts): the import validator,
 * the presets, the theme → CSS-token adapter (Default pinned against the
 * app/globals.css literals), override precedence across the two override
 * homes, the export, and the style tokens behind Tailwind's utilities.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "tailwindcss";
import {
	BUILTIN_THEMES,
	DEFAULT_THEME,
	effectiveColors,
	exportThemeFile,
	parseThemeFile,
	resolveStyle,
	resolveTheme,
	sanitizeThemeFile,
	STYLE_TOKEN_KEYS,
	styledThemeVars,
	THEME_STYLE_IDS,
	THEME_STYLES,
	THEME_COLOR_KEYS,
	themeIdFromName,
	themeVars,
	type Theme,
} from "../src/core/index.ts";

const mocha = BUILTIN_THEMES.find((t) => t.id === "catppuccin-mocha")!;
const validFile = { name: "My Ayu", mode: "dark", colors: { ...mocha.colors } };

describe("theme files — the import validator", () => {
	it("accepts the documented shape and drops unknown keys", () => {
		const out = sanitizeThemeFile({ ...validFile, author: "me", colors: { ...validFile.colors, extra: "#000" } });
		assert.deepEqual(out, validFile);
	});

	it("names the first bad field", () => {
		const { error: _drop, ...noError } = validFile.colors;
		const cases: Array<[unknown, RegExp]> = [
			[[1], /JSON object/],
			[{ ...validFile, name: "  " }, /name/],
			[{ ...validFile, mode: "sepia" }, /mode/],
			[{ ...validFile, colors: "red" }, /colors must be an object/],
			[{ ...validFile, colors: noError }, /colors\.error/],
			[{ ...validFile, colors: { ...validFile.colors, text: "white" } }, /colors\.text/],
		];
		for (const [raw, message] of cases) {
			const parsed = parseThemeFile(raw);
			assert.equal(parsed.ok, false, JSON.stringify(raw));
			assert.match(!parsed.ok ? parsed.error : "", message);
		}
	});

	it("ids are name slugs, accents folded", () => {
		assert.equal(themeIdFromName("Rosé Pine Moon"), "rose-pine-moon");
		assert.equal(themeIdFromName("  My   Ayu!! "), "my-ayu");
		assert.equal(themeIdFromName("!!!"), "");
		assert.equal(themeIdFromName(`${"a".repeat(63)} b`), "a".repeat(63), "trim after truncation");
		assert.equal(themeIdFromName("a".repeat(100)), "a".repeat(64));
	});
});

describe("presets", () => {
	it("every preset is a valid theme file with a unique id matching its name", () => {
		const ids = new Set<string>();
		for (const t of BUILTIN_THEMES) {
			assert.ok(sanitizeThemeFile(t), t.id);
			assert.ok(!ids.has(t.id), `duplicate ${t.id}`);
			ids.add(t.id);
			assert.equal(t.id, themeIdFromName(t.name));
			assert.equal(t.builtin, true);
		}
		assert.deepEqual([...ids], [
			"default", "catppuccin-latte", "catppuccin-frappe", "catppuccin-macchiato", "catppuccin-mocha",
			"rose-pine", "rose-pine-dawn", "gruvbox-dark", "ivory", "pastel", "nvchad-onedark",
		]);
	});

	it("an unknown or removed id resolves to Default", () => {
		assert.equal(resolveTheme(undefined), DEFAULT_THEME);
		assert.equal(resolveTheme("gone"), DEFAULT_THEME);
		const custom: Theme = { ...validFile, mode: "dark", id: "my-ayu", builtin: false };
		assert.equal(resolveTheme("my-ayu", [custom]), custom);
	});
});

describe("themeVars — the adapter", () => {
	it("lines are the text color at 12% in every theme, the same as the globals.css first paint", () => {
		const line = "color-mix(in oklab, var(--foreground) 12%, transparent)";
		const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
		for (const token of ["--border", "--input"]) {
			assert.equal(themeVars({ ...mocha.colors, border: "#ff0000" }, "dark")[token], line);
			assert.ok(css.includes(`\t${token}: ${line};`), token);
		}
	});

	it("a border color set by the user replaces the 12% lines; an unset one does not", () => {
		const lines = (border: string | null) => {
			const vars = themeVars(effectiveColors(mocha, { colors: { border } }), mocha.mode);
			return [vars["--border"], vars["--input"]];
		};
		assert.deepEqual(lines("#ff0000"), ["#ff0000", "#ff0000"]);
		assert.deepEqual(lines(mocha.colors.border), [mocha.colors.border, mocha.colors.border], "same hex as the theme is still the user's choice");
		const line = "color-mix(in oklab, var(--foreground) 12%, transparent)";
		assert.deepEqual(lines(null), [line, line]);
	});

	it("export flags a border override; the parser keeps only a literal true", () => {
		const out = exportThemeFile(mocha, { colors: { border: "#ff0000" } });
		assert.deepEqual(out.colors, { ...mocha.colors, border: "#ff0000" });
		assert.equal(out.borderOverride, true);
		assert.deepEqual(sanitizeThemeFile(out), out);
		assert.deepEqual(sanitizeThemeFile({ ...validFile, borderOverride: "yes" }), validFile);
	});

	it("the hover surface derives from surface; the theme accent goes to --lh-accent", () => {
		const dark = themeVars(mocha.colors, "dark");
		assert.equal(dark["--accent"], "#3f4052", "surface #313244 + 14 per channel");
		assert.equal(dark["--lh-accent"], mocha.colors.accent);
		assert.equal(dark["--ring"], mocha.colors.accent);
		const latte = BUILTIN_THEMES.find((t) => t.id === "catppuccin-latte")!;
		assert.equal(themeVars(latte.colors, "light")["--accent"], "#d8dbe1", "light hovers darken: mantle #e6e9ef − 14");
	});

});

describe("effectiveColors — overrides over the theme", () => {
	it("no overrides = the theme", () => {
		assert.deepEqual(effectiveColors(mocha, undefined), mocha.colors);
		assert.deepEqual(effectiveColors(mocha, { background: null, colors: { warning: null } }), mocha.colors);
	});

	it("each override wins from its home: background, mdRendering inks, colors", () => {
		const c = effectiveColors(mocha, {
			background: "#101010",
			mdRendering: { boldColor: "#ff0000", italicColor: "#00ff00" },
			colors: { warning: "#fab387", surface: "#222" },
		});
		assert.equal(c.background, "#101010");
		assert.equal(c.bold, "#ff0000");
		assert.equal(c.italic, "#00ff00");
		assert.equal(c.warning, "#fab387");
		assert.equal(c.surface, "#222");
		assert.equal(c.text, mocha.colors.text);
	});
});

describe("exportThemeFile", () => {
	it("is the theme with every override applied, all 12 keys", () => {
		const out = exportThemeFile(mocha, { colors: { warning: "#fab387" } });
		assert.deepEqual(out, { name: "Catppuccin Mocha", mode: "dark", colors: { ...mocha.colors, warning: "#fab387" } });
		assert.deepEqual(Object.keys(out.colors).sort(), [...THEME_COLOR_KEYS].sort());
		assert.ok(sanitizeThemeFile(out), "an export is always importable");
	});
});

describe("theme styles", () => {
	it("the default style adds only --lh-* style vars to the palette's", () => {
		for (const theme of BUILTIN_THEMES) {
			const palette = themeVars(effectiveColors(theme, undefined), theme.mode);
			const styled = styledThemeVars(theme, undefined);
			for (const [name, value] of Object.entries(palette)) assert.equal(styled[name], value, name);
			assert.deepEqual(
				Object.keys(styled).filter((name) => !(name in palette)),
				STYLE_TOKEN_KEYS.map((key) => `--lh-${key}`),
			);
		}
	});

	it("every style defines every token, under its own id", () => {
		for (const id of THEME_STYLE_IDS) {
			assert.equal(THEME_STYLES[id].id, id);
			for (const key of STYLE_TOKEN_KEYS) assert.ok(THEME_STYLES[id].tokens[key], `${id}: ${key}`);
		}
		assert.equal(resolveStyle("gone").id, "default");
	});

	it("a style's fonts and derived colors apply; the user's reading font wins", () => {
		const style = {
			...THEME_STYLES.default,
			fonts: { ui: "Inter", prose: "Lora" },
			deriveColors: () => ({ "--border": "#000000" }),
		};
		const plain = styledThemeVars(mocha, undefined, style);
		assert.equal(plain["--font-ui"], "Inter");
		assert.equal(plain["--font-prose"], "Lora");
		assert.equal(plain["--border"], "#000000");
		assert.ok(!("--font-prose" in styledThemeVars(mocha, { fontFamily: "Georgia" }, style)));
	});
});

const GLOBALS_CSS = fileURLToPath(new URL("../app/globals.css", import.meta.url));

/** The app stylesheet compiled by the installed Tailwind, for the given
 *  utility candidates only (no source scan). */
async function buildUtilities(candidates: string[]): Promise<string> {
	const loadStylesheet = async (id: string, base: string) => {
		const path = id === "tailwindcss" ? fileURLToPath(import.meta.resolve("tailwindcss/index.css")) : resolve(base, id);
		return { path, base: dirname(path), content: await readFile(path, "utf8") };
	};
	const compiler = await compile(readFileSync(GLOBALS_CSS, "utf8"), { base: dirname(GLOBALS_CSS), loadStylesheet });
	return compiler.build(candidates);
}

/** The declarations of `.selector { … }` in compiled CSS. */
function rule(css: string, selector: string): Record<string, string> {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const body = new RegExp(`(?:^|\\n)\\s*${escaped} \\{([^}]*)\\}`).exec(css)?.[1];
	assert.ok(body !== undefined, `no rule for ${selector}`);
	return Object.fromEntries(
		body
			.split(";")
			.map((decl) => decl.trim())
			.filter(Boolean)
			.map((decl) => [decl.slice(0, decl.indexOf(":")).trim(), decl.slice(decl.indexOf(":") + 1).trim()]),
	);
}

describe("theme styles — the stylesheet", () => {
	it("globals.css first-paint fallbacks are the Default style's tokens", () => {
		const css = readFileSync(GLOBALS_CSS, "utf8");
		const root = /\n:root,\n\.dark \{([^}]*)\}/.exec(css)?.[1] ?? "";
		const declared = [...root.matchAll(/^\t--lh-([a-z0-9-]+): ([^;]+);$/gm)]
			.map(([, key = "", value = ""]) => [key, value])
			.filter(([key]) => STYLE_TOKEN_KEYS.some((token) => token === key));
		assert.deepEqual(Object.fromEntries(declared), THEME_STYLES.default.tokens);
		assert.equal(declared.length, STYLE_TOKEN_KEYS.length, "each token once");
	});

	it("Tailwind's shape, depth, motion and border utilities read the style tokens, so a style's value reaches them", async () => {
		const bound: [candidate: string, property: string, value: string][] = [
			["rounded", "border-radius", "var(--lh-radius-md)"],
			["border", "border-width", "var(--lh-border-width)"],
			["shadow", "--tw-shadow", "var(--lh-shadow-sm)"],
			["backdrop-blur", "--tw-backdrop-blur", "blur(var(--lh-blur-sm))"],
			["transition", "transition-duration", "var(--tw-duration, var(--lh-duration))"],
			["transition", "transition-timing-function", "var(--tw-ease, var(--lh-ease))"],
		];
		for (const key of STYLE_TOKEN_KEYS) {
			const [family, rung] = [key.slice(0, key.indexOf("-")), key.slice(key.indexOf("-") + 1)];
			if (family === "radius" && rung !== "pill") bound.push([`rounded-${rung}`, "border-radius", `var(--lh-${key})`]);
			if (family === "shadow") bound.push([`shadow-${rung}`, "--tw-shadow", `var(--lh-${key})`]);
			if (family === "blur") {
				bound.push([`backdrop-blur-${rung}`, "--tw-backdrop-blur", `blur(var(--lh-${key}))`]);
				bound.push([`blur-${rung}`, "--tw-blur", `blur(var(--lh-${key}))`]);
			}
		}
		const css = await buildUtilities([...new Set(bound.map(([candidate]) => candidate)), "rounded-full", "font-ui", "font-mono"]);
		for (const [candidate, property, value] of bound) assert.equal(rule(css, `.${candidate}`)[property], value, candidate);
		assert.equal(rule(css, ".lh-pill")["border-radius"], "var(--lh-radius-pill)");
		assert.equal(rule(css, ".rounded-full")["border-radius"], "calc(infinity * 1px)", "a circle in every style");
		assert.equal(rule(css, ".font-ui")["font-family"], "var(--font-ui)");
		assert.equal(
			rule(css, ".font-mono")["font-family"],
			"var(--font-jetbrains), ui-monospace, SFMono-Regular, monospace",
			"code stays mono, whatever the UI font",
		);

		const square = { ...THEME_STYLES.default, tokens: { ...THEME_STYLES.default.tokens, "radius-md": "0px" } };
		assert.equal(styledThemeVars(mocha, undefined, square)["--lh-radius-md"], "0px");
	});
});

/** Top-level rules of compiled CSS outside any `@layer` or at-rule. */
function unlayeredRules(css: string): { selector: string; body: string }[] {
	const out: { selector: string; body: string }[] = [];
	let depth = 0;
	let start = 0;
	let selector = "";
	for (let i = 0; i < css.length; i++) {
		if (css[i] === "{") {
			if (depth === 0) {
				selector = css.slice(start, i).trim();
				start = i + 1;
			}
			depth++;
		} else if (css[i] === "}") {
			depth--;
			if (depth === 0) {
				if (!selector.startsWith("@")) out.push({ selector, body: css.slice(start, i) });
				start = i + 1;
			}
		} else if (depth === 0 && css[i] === ";") {
			start = i + 1;
		}
	}
	return out;
}

describe("globals.css cascade", () => {
	it("no unlayered global rule sets border-color, so border-<color> utilities apply", async () => {
		const css = await buildUtilities(["border-red-500"]);
		const global = (selector: string) => selector.split(",").some((part) => /^(\*|::?[a-z-]+|html|body)$/.test(part.trim()));
		const offenders = unlayeredRules(css).filter((r) => global(r.selector) && /(^|[;\s{])border(-[a-z]+)?-color\s*:/.test(r.body));
		assert.deepEqual(offenders.map((r) => r.selector), []);
	});
});
