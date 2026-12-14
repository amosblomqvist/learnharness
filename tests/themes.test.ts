/**
 * The theme wave's pure core (src/core/themes.ts): the import validator,
 * the presets, the theme → CSS-token adapter (Default pinned against the
 * app/globals.css literals), serialization (export round trip), and the style tokens behind Tailwind's utilities.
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
	nextThemeSlot,
	parseHex,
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
const validFile = {
	format: 2, name: "My Ayu", mode: "dark", colors: { ...mocha.colors, border: "#45475a" },
	style: "default", fonts: { ui: null, reading: null }, headingWeight: 900, sessionNameSerif: true, basedOn: null,
};
/** A format-1 file: colors and mode only. */
const v1File = { name: "My Ayu", mode: "dark", colors: { ...mocha.colors, border: "#45475a" } };
const AUTO = "color-mix(in oklab, var(--foreground) 12%, transparent)";

describe("theme files — the import validator", () => {
	it("accepts format 2 and drops unknown keys", () => {
		const out = sanitizeThemeFile({ ...validFile, author: "me", colors: { ...validFile.colors, extra: "#000" } });
		assert.deepEqual(out, validFile);
		assert.deepEqual(sanitizeThemeFile({ ...validFile, colors: { ...validFile.colors, border: "auto" } })?.colors.border, "auto");
	});

	it("upgrades a format-1 file: auto lines, default style and fonts, factory weight and serif, no basedOn", () => {
		assert.deepEqual(sanitizeThemeFile(v1File), { ...validFile, colors: { ...validFile.colors, border: "auto" } });
		assert.deepEqual(sanitizeThemeFile({ ...v1File, format: 1 }), sanitizeThemeFile(v1File));
	});

	it("a format-1 borderOverride keeps its hex as the theme's line color; only a literal true counts", () => {
		assert.deepEqual(sanitizeThemeFile({ ...v1File, borderOverride: true }), validFile);
		assert.equal(sanitizeThemeFile({ ...v1File, borderOverride: "yes" })?.colors.border, "auto");
		assert.ok(!("borderOverride" in validFile));
	});

	it("refuses a newer format with a clear message", () => {
		const parsed = parseThemeFile({ ...validFile, format: 3 });
		assert.equal(parsed.ok, false);
		assert.match(!parsed.ok ? parsed.error : "", /format 3 is newer than this app supports \(2\)/);
	});

	it("caps the name at 80 characters after trim and each font name at 200", () => {
		const long = (n: number) => "x".repeat(n);
		assert.equal(parseThemeFile({ ...validFile, name: `  ${long(80)}  ` }).ok, true);
		const name = parseThemeFile({ ...validFile, name: long(81) });
		assert.equal(name.ok, false);
		assert.match(!name.ok ? name.error : "", /name must be at most 80 characters/);
		assert.equal(parseThemeFile({ ...validFile, fonts: { ui: long(200), reading: null } }).ok, true);
		const ui = parseThemeFile({ ...validFile, fonts: { ui: long(201), reading: null } });
		assert.match(!ui.ok ? ui.error : "", /fonts\.ui must be at most 200 characters/);
		const reading = parseThemeFile({ ...validFile, fonts: { ui: null, reading: long(201) } });
		assert.match(!reading.ok ? reading.error : "", /fonts\.reading must be at most 200 characters/);
	});

	it("names the first bad field", () => {
		const { error: _drop, ...noError } = validFile.colors;
		const cases: Array<[unknown, RegExp]> = [
			[[1], /JSON object/],
			[{ ...validFile, format: "2" }, /format must be 2/],
			[{ ...validFile, name: "  " }, /name/],
			[{ ...validFile, mode: "sepia" }, /mode/],
			[{ ...validFile, colors: "red" }, /colors must be an object/],
			[{ ...validFile, colors: noError }, /colors\.error/],
			[{ ...validFile, colors: { ...validFile.colors, text: "white" } }, /colors\.text/],
			[{ ...validFile, colors: { ...validFile.colors, border: "none" } }, /colors\.border must be "auto" or a #hex/],
			[{ ...v1File, colors: { ...v1File.colors, border: "auto" } }, /colors\.border must be a #hex/],
			[{ ...validFile, style: "gone" }, /style must be one of: default, brutalist, glass/],
			[{ ...validFile, fonts: null }, /fonts must be an object/],
			[{ ...validFile, fonts: { ui: "", reading: null } }, /fonts\.ui/],
			[{ ...validFile, fonts: { ui: null, reading: 3 } }, /fonts\.reading/],
			[{ ...validFile, headingWeight: 950 }, /headingWeight/],
			[{ ...validFile, sessionNameSerif: "yes" }, /sessionNameSerif/],
			[{ ...validFile, basedOn: "../x" }, /basedOn/],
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

	it("a numbered slot keeps its id within 64 chars and strips a hyphen the cut leaves", () => {
		const taken = (id: string) => (slot: { id: string }) => slot.id === id;
		const long = nextThemeSlot("a".repeat(63) + " b", taken("a".repeat(63)));
		assert.equal(long.id, `${"a".repeat(62)}-2`);
		assert.equal(long.id.length, 64);
		const hyphen = nextThemeSlot("a".repeat(61) + " b", taken("a".repeat(61) + "-b"));
		assert.equal(hyphen.id, `${"a".repeat(61)}-2`);
	});
});

describe("presets", () => {
	it("every preset is a valid format-2 theme file with auto lines and a unique id matching its name", () => {
		const ids = new Set<string>();
		for (const t of BUILTIN_THEMES) {
			const { id: _id, builtin: _builtin, ...file } = t;
			assert.deepEqual(sanitizeThemeFile(file), file, t.id);
			assert.equal(t.colors.border, "auto", t.id);
			assert.deepEqual(
				[t.format, t.style, t.fonts, t.headingWeight, t.sessionNameSerif, t.basedOn],
				t.style === "brutalist" ? [2, "brutalist", { ui: null, reading: null }, 800, false, null] : t.style === "glass" ? [2, "glass", { ui: null, reading: null }, 700, false, null] : [2, "default", { ui: null, reading: null }, 900, true, null],
				t.id,
			);
			assert.ok(!ids.has(t.id), `duplicate ${t.id}`);
			ids.add(t.id);
			assert.equal(t.id, themeIdFromName(t.name));
			assert.equal(t.builtin, true);
		}
		assert.deepEqual([...ids], [
			"default", "catppuccin-latte", "catppuccin-frappe", "catppuccin-macchiato", "catppuccin-mocha",
			"rose-pine", "rose-pine-dawn", "gruvbox-dark", "ivory", "pastel", "nvchad-onedark",
			"brutalist", "brutalist-light", "liquid-glass", "liquid-glass-dark",
		]);
	});

	it("an unknown or removed id resolves to Default", () => {
		assert.equal(resolveTheme(undefined), DEFAULT_THEME);
		assert.equal(resolveTheme("gone"), DEFAULT_THEME);
		const custom: Theme = { ...sanitizeThemeFile(validFile)!, id: "my-ayu", builtin: false };
		assert.equal(resolveTheme("my-ayu", [custom]), custom);
	});
});

describe("themeVars — the adapter", () => {
	it("auto lines are the text color at 12%, the same as the globals.css first paint; a hex border paints the lines", () => {
		const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
		for (const token of ["--border", "--input"]) {
			assert.equal(themeVars(mocha.colors, "dark")[token], AUTO);
			assert.equal(themeVars({ ...mocha.colors, border: parseHex("#ff0000") }, "dark")[token], "#ff0000");
			assert.ok(css.includes(`\t${token}: ${AUTO};`), token);
		}
	});

	it("a hex border paints the lines; auto paints the text at 12%", () => {
		const hexTheme = { ...mocha, colors: { ...mocha.colors, border: parseHex("#00ff00") } };
		const lines = (theme: Theme) => {
			const vars = themeVars(theme.colors, theme.mode);
			return [vars["--border"], vars["--input"]];
		};
		assert.deepEqual(lines(mocha), [AUTO, AUTO]);
		assert.deepEqual(lines(hexTheme), ["#00ff00", "#00ff00"]);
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

describe("theme file serialization (what Export downloads)", () => {
	const exported = (theme: Theme) => {
		const { id: _id, builtin: _builtin, ...file } = theme;
		return file;
	};

	it("is the whole theme as format 2: all 12 colors, no id, no builtin flag", () => {
		const out = exported(mocha);
		assert.equal(out.format, 2);
		assert.deepEqual(Object.keys(out.colors).sort(), [...THEME_COLOR_KEYS].sort());
		assert.ok(!("id" in out) && !("builtin" in out));
	});

	it("export → import reproduces the same file and the same vars, auto and hex borders alike", () => {
		const custom: Theme = {
			...mocha, id: "mine", builtin: false, basedOn: mocha.id, headingWeight: 600, sessionNameSerif: false,
			colors: { ...mocha.colors, border: parseHex("#ff0000"), warning: parseHex("#fab387") }, fonts: { ui: "Inter", reading: "Georgia" },
		};
		for (const theme of [mocha, custom]) {
			const out = exported(theme);
			const back = sanitizeThemeFile(JSON.parse(JSON.stringify(out)));
			assert.deepEqual(back, out);
			assert.deepEqual(themeVars(back!.colors, back!.mode), themeVars(theme.colors, theme.mode));
		}
	});
});

describe("theme styles", () => {
	it("the default style adds only --lh-* style vars to the palette's", () => {
		for (const theme of BUILTIN_THEMES.filter((t) => t.style === "default")) {
			const palette = themeVars(theme.colors, theme.mode);
			const styled = styledThemeVars(theme);
			for (const [name, value] of Object.entries(palette)) assert.equal(styled[name], value, name);
			assert.deepEqual(
				Object.keys(styled).filter((name) => !(name in palette)),
				[...STYLE_TOKEN_KEYS.map((key) => `--lh-${key}`), "--lh-heading-weight"],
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

	it("the theme's UI and reading fonts set their faces; unset, the stylesheet's stay", () => {
		const own = (fonts: { ui: string | null; reading: string | null }) => ({ ...mocha, fonts });
		assert.equal(styledThemeVars(mocha)["--font-ui"], undefined);
		assert.equal(styledThemeVars(mocha)["--font-prose"], undefined);
		assert.equal(styledThemeVars(own({ ui: null, reading: "Georgia" }))["--font-prose"], `"Georgia", var(--font-sans3), ui-sans-serif, system-ui, sans-serif`);
		assert.equal(styledThemeVars(own({ ui: "Inter", reading: null }))["--font-ui"], `"Inter", var(--font-jetbrains), ui-monospace, SFMono-Regular, monospace`);
	});

	it("the default style's declared fonts and deriveColors reach styledThemeVars", () => {
		const style = THEME_STYLES.default;
		for (const theme of BUILTIN_THEMES.filter((t) => t.style === "default")) {
			const styled = styledThemeVars(theme);
			const derived = style.deriveColors?.(themeVars(theme.colors, theme.mode), theme.mode) ?? {};
			for (const [name, value] of Object.entries(derived)) assert.equal(styled[name], value, `${theme.id}: ${name}`);
			assert.equal(styled["--font-ui"], style.fonts.ui ?? undefined, `${theme.id}: --font-ui`);
			assert.equal(styled["--font-prose"], style.fonts.prose ?? undefined, `${theme.id}: --font-prose`);
		}
	});

	it("the brutalist presets square everything and set mono type", () => {
		const presets = BUILTIN_THEMES.filter((t) => t.id.startsWith("brutalist"));
		assert.deepEqual(presets.map((t) => t.id), ["brutalist", "brutalist-light"]);
		for (const theme of presets) {
			assert.equal(theme.style, "brutalist");
			assert.equal(theme.headingWeight, 800);
			assert.equal(theme.sessionNameSerif, false);
			const vars = styledThemeVars(theme);
			const mono = "var(--font-jetbrains), ui-monospace, SFMono-Regular, Menlo, monospace";
			assert.equal(vars["--font-ui"], mono);
			assert.equal(vars["--font-prose"], mono);
			assert.equal(vars["--lh-radius-pill"], "0");
		}
	});

	it("only the brutalist style emits the dither tiles", () => {
		for (const theme of BUILTIN_THEMES) {
			const names = Object.keys(styledThemeVars(theme)).filter((k) => k.startsWith("--lh-dither-"));
			if (theme.style === "brutalist") {
				assert.deepEqual(names, ["--lh-dither-12", "--lh-dither-25", "--lh-dither-50", "--lh-dither-75"], theme.id);
				assert.match(styledThemeVars(theme)["--lh-dither-50"]!, /^url\("data:image\/svg\+xml,/);
			} else assert.deepEqual(names, [], theme.id);
		}
	});

	it("the Liquid Glass presets use the glass style with Apple's UI stack", () => {
		for (const id of ["liquid-glass", "liquid-glass-dark"]) {
			const theme = BUILTIN_THEMES.find((t) => t.id === id)!;
			assert.equal(theme.style, "glass");
			assert.equal(theme.headingWeight, 700);
			assert.equal(theme.sessionNameSerif, false);
			assert.equal(styledThemeVars(theme)["--font-ui"], THEME_STYLES.glass.fonts.ui);
			assert.match(styledThemeVars(theme)["--font-ui"]!, /^-apple-system, BlinkMacSystemFont, "SF Pro Text"/);
		}
		assert.equal(BUILTIN_THEMES.find((t) => t.id === "liquid-glass")!.mode, "light");
		assert.equal(BUILTIN_THEMES.find((t) => t.id === "liquid-glass-dark")!.mode, "dark");
	});

	it("the theme sets the heading weight and the title face", () => {
		assert.equal(styledThemeVars(mocha)["--lh-heading-weight"], "900");
		assert.ok(!("--font-title" in styledThemeVars(mocha)));
		const vars = styledThemeVars({ ...mocha, headingWeight: 600, sessionNameSerif: false });
		assert.equal(vars["--lh-heading-weight"], "600");
		assert.equal(vars["--font-title"], "var(--font-prose)");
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

		assert.equal(styledThemeVars(mocha)["--lh-radius-md"], THEME_STYLES.default.tokens["radius-md"]);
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
