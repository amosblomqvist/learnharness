/**
 * THEME STYLES: the shape of the UI (radii, lines, depth, motion, fonts),
 * independent of the color palette in themes.ts. A theme file names one in
 * `style`. Pure and browser-safe.
 */

import { ditherCssVars } from "./dither.ts";
import { isThemeStyle, themeVars, type ThemeFile, type ThemeMode, type ThemeStyle } from "./themes.ts";

/** Each key is set on <html> as `--lh-<key>`. */
export const STYLE_TOKEN_KEYS = [
	"radius-xs",
	"radius-sm",
	"radius-md",
	"radius-lg",
	"radius-xl",
	"radius-2xl",
	"radius-3xl",
	"radius-4xl",
	"radius-pill",
	"border-width",
	"shadow-2xs",
	"shadow-xs",
	"shadow-sm",
	"shadow-md",
	"shadow-lg",
	"shadow-xl",
	"shadow-2xl",
	"blur-xs",
	"blur-sm",
	"blur-md",
	"blur-lg",
	"blur-xl",
	"blur-2xl",
	"blur-3xl",
	"duration",
	"ease",
] as const;
export type StyleTokens = Record<(typeof STYLE_TOKEN_KEYS)[number], string>;

export interface StyleDef {
	id: ThemeStyle;
	name: string;
	tokens: StyleTokens;
	/** CSS font-family values; null keeps the stylesheet's. The theme's
	 *  `fonts.ui` / `fonts.reading` win when set. */
	fonts: { ui: string | null; prose: string | null };
	/** Color variables this style changes, computed from the palette's. */
	deriveColors?: (vars: Record<string, string>, mode: ThemeMode) => Record<string, string>;
	/** Palette-independent variables only this style needs, set on <html>. */
	extraVars?: () => Record<string, string>;
}

export const DEFAULT_THEME_STYLE_ID: ThemeStyle = "default";

const MONO = "var(--font-jetbrains), ui-monospace, SFMono-Regular, Menlo, monospace";

export const THEME_STYLES: Record<ThemeStyle, StyleDef> = {
	// The app's 4/8/12/16px radii, Tailwind v4's defaults for the other
	// rungs and for shadows, blur and motion, and a fully round pill. The
	// app/globals.css :root fallbacks repeat them (tests/themes.test.ts).
	default: {
		id: "default",
		name: "Default",
		tokens: {
			"radius-xs": "0.125rem",
			"radius-sm": "4px",
			"radius-md": "8px",
			"radius-lg": "12px",
			"radius-xl": "16px",
			"radius-2xl": "1rem",
			"radius-3xl": "1.5rem",
			"radius-4xl": "2rem",
			"radius-pill": "9999px",
			"border-width": "1px",
			"shadow-2xs": "0 1px rgb(0 0 0 / 0.05)",
			"shadow-xs": "0 1px 2px 0 rgb(0 0 0 / 0.05)",
			"shadow-sm": "0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)",
			"shadow-md": "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)",
			"shadow-lg": "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)",
			"shadow-xl": "0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)",
			"shadow-2xl": "0 25px 50px -12px rgb(0 0 0 / 0.25)",
			"blur-xs": "4px",
			"blur-sm": "8px",
			"blur-md": "12px",
			"blur-lg": "16px",
			"blur-xl": "24px",
			"blur-2xl": "40px",
			"blur-3xl": "64px",
			duration: "150ms",
			ease: "cubic-bezier(0.4, 0, 0.2, 1)",
		},
		fonts: { ui: null, prose: null },
	},
	// Square, monochrome, flat (no shadows), 2px borders, no blur, no
	// motion, mono type. Surface roles: app/brutalist.css.
	brutalist: {
		id: "brutalist",
		name: "Brutalist",
		tokens: {
			"radius-xs": "0",
			"radius-sm": "0",
			"radius-md": "0",
			"radius-lg": "0",
			"radius-xl": "0",
			"radius-2xl": "0",
			"radius-3xl": "0",
			"radius-4xl": "0",
			"radius-pill": "0",
			"border-width": "2px",
			"shadow-2xs": "0 0 #0000",
			"shadow-xs": "0 0 #0000",
			"shadow-sm": "0 0 #0000",
			"shadow-md": "0 0 #0000",
			"shadow-lg": "0 0 #0000",
			"shadow-xl": "0 0 #0000",
			"shadow-2xl": "0 0 #0000",
			"blur-xs": "0px",
			"blur-sm": "0px",
			"blur-md": "0px",
			"blur-lg": "0px",
			"blur-xl": "0px",
			"blur-2xl": "0px",
			"blur-3xl": "0px",
			duration: "0ms",
			ease: "linear",
		},
		fonts: { ui: MONO, prose: MONO },
		extraVars: ditherCssVars,
	},
	// Apple "Liquid Glass": larger radii, soft diffuse shadows, wide blur
	// rungs and a spring-like ease. The translucent surfaces, specular rim
	// and wallpaper live in app/glass.css.
	glass: {
		id: "glass",
		name: "Glass",
		tokens: {
			"radius-xs": "4px",
			"radius-sm": "8px",
			"radius-md": "12px",
			"radius-lg": "16px",
			"radius-xl": "22px",
			"radius-2xl": "24px",
			"radius-3xl": "28px",
			"radius-4xl": "32px",
			"radius-pill": "9999px",
			"border-width": "1px",
			"shadow-2xs": "0 1px 2px rgb(0 0 0 / 0.04)",
			"shadow-xs": "0 1px 4px rgb(0 0 0 / 0.06)",
			"shadow-sm": "0 2px 8px rgb(0 0 0 / 0.08)",
			"shadow-md": "0 4px 16px rgb(0 0 0 / 0.1)",
			"shadow-lg": "0 8px 32px rgb(0 0 0 / 0.12)",
			"shadow-xl": "0 16px 48px rgb(0 0 0 / 0.14)",
			"shadow-2xl": "0 24px 64px rgb(0 0 0 / 0.18)",
			"blur-xs": "8px",
			"blur-sm": "16px",
			"blur-md": "24px",
			"blur-lg": "32px",
			"blur-xl": "40px",
			"blur-2xl": "56px",
			"blur-3xl": "80px",
			duration: "250ms",
			ease: "cubic-bezier(0.32, 0.72, 0, 1)",
		},
		fonts: { ui: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro", "Inter", system-ui, sans-serif', prose: null },
	},
};

export function resolveStyle(id: string | null | undefined): StyleDef {
	return THEME_STYLES[isThemeStyle(id) ? id : DEFAULT_THEME_STYLE_ID];
}

/** Reading fonts the app ships itself (next/font in app/layout.tsx), by
 *  family name → the CSS variable carrying the bundled face. They work
 *  without being installed: an installed copy wins by name, the bundled
 *  one fills in otherwise. */
export const BUNDLED_READING_FONTS: Readonly<Record<string, string>> = {
	"JetBrains Mono": "var(--font-jetbrains)",
};

function quoteFamily(name: string): string {
	return `"${name.replace(/["\\\r\n]/g, "")}"`;
}

/** The palette's variables plus the style's and the theme's type: the one
 *  source for both the server's first paint and the live provider. */
export function styledThemeVars(theme: ThemeFile): Record<string, string> {
	const style = THEME_STYLES[resolveStyle(theme.style).id];
	const colors = themeVars(theme.colors, theme.mode);
	const vars = { ...colors, ...style.deriveColors?.(colors, theme.mode) };
	for (const key of STYLE_TOKEN_KEYS) vars[`--lh-${key}`] = style.tokens[key];
	Object.assign(vars, style.extraVars?.());
	if (theme.fonts.ui) {
		vars["--font-ui"] = `${quoteFamily(theme.fonts.ui)}, var(--font-jetbrains), ui-monospace, SFMono-Regular, monospace`;
	} else if (style.fonts.ui !== null) {
		vars["--font-ui"] = style.fonts.ui;
	}
	if (theme.fonts.reading) {
		const bundled = BUNDLED_READING_FONTS[theme.fonts.reading];
		vars["--font-prose"] = `${quoteFamily(theme.fonts.reading)}, ${bundled ? `${bundled}, ` : ""}var(--font-sans3), ui-sans-serif, system-ui, sans-serif`;
	} else if (style.fonts.prose !== null) {
		vars["--font-prose"] = style.fonts.prose;
	}
	// Serif titles keep the stylesheet's CMU Serif; off, they use the reading font.
	if (!theme.sessionNameSerif) vars["--font-title"] = "var(--font-prose)";
	vars["--lh-heading-weight"] = String(theme.headingWeight);
	return vars;
}
