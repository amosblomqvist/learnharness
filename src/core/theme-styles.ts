/**
 * THEME STYLES: the shape of the UI (radii, lines, depth, motion, fonts),
 * independent of the color palette in themes.ts. The record names one in
 * `appearance.style`; theme files stay palette-only. Pure and browser-safe.
 */

import type { AppearanceSettings } from "./settings.ts";
import { effectiveColors, themeVars, type ThemeFile, type ThemeMode } from "./themes.ts";

export const THEME_STYLE_IDS = ["default"] as const;
export type ThemeStyle = (typeof THEME_STYLE_IDS)[number];

export function isThemeStyle(value: unknown): value is ThemeStyle {
	return (THEME_STYLE_IDS as readonly unknown[]).includes(value);
}

/** Each key is set on <html> as `--lh-<key>`. */
export const STYLE_TOKEN_KEYS = [
	"radius-sm",
	"radius-md",
	"radius-lg",
	"radius-xl",
	"radius-pill",
	"border-width",
	"shadow-xs",
	"shadow-sm",
	"shadow-md",
	"shadow-lg",
	"shadow-xl",
	"blur-xs",
	"blur-sm",
	"blur-md",
	"blur-lg",
	"blur-xl",
	"duration",
	"ease",
] as const;
export type StyleTokens = Record<(typeof STYLE_TOKEN_KEYS)[number], string>;

export interface StyleDef {
	id: ThemeStyle;
	name: string;
	tokens: StyleTokens;
	/** CSS font-family values; null keeps the stylesheet's. The user's
	 *  `appearance.fontFamily` wins over `prose`. */
	fonts: { ui: string | null; prose: string | null };
	/** Color variables this style changes, computed from the palette's. */
	deriveColors?: (vars: Record<string, string>, mode: ThemeMode) => Record<string, string>;
}

export const DEFAULT_THEME_STYLE_ID: ThemeStyle = "default";

export const THEME_STYLES: Record<ThemeStyle, StyleDef> = {
	// Radii: app/globals.css `@theme inline` (the pill is fully round, as
	// `.lh-pill`). Shadows, blur and motion: Tailwind v4's theme defaults.
	default: {
		id: "default",
		name: "Default",
		tokens: {
			"radius-sm": "4px",
			"radius-md": "8px",
			"radius-lg": "12px",
			"radius-xl": "16px",
			"radius-pill": "9999px",
			"border-width": "1px",
			"shadow-xs": "0 1px 2px 0 rgb(0 0 0 / 0.05)",
			"shadow-sm": "0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)",
			"shadow-md": "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)",
			"shadow-lg": "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)",
			"shadow-xl": "0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)",
			"blur-xs": "4px",
			"blur-sm": "8px",
			"blur-md": "12px",
			"blur-lg": "16px",
			"blur-xl": "24px",
			duration: "150ms",
			ease: "cubic-bezier(0.4, 0, 0.2, 1)",
		},
		fonts: { ui: null, prose: null },
	},
};

export function resolveStyle(id: string | null | undefined): StyleDef {
	return THEME_STYLES[isThemeStyle(id) ? id : DEFAULT_THEME_STYLE_ID];
}

/** The palette's variables plus the style's: the one source for both the
 *  server's first paint and the live provider. */
export function styledThemeVars(
	theme: ThemeFile,
	appearance: Pick<AppearanceSettings, "background" | "colors" | "mdRendering" | "fontFamily" | "style"> | undefined,
	style: StyleDef = resolveStyle(appearance?.style),
): Record<string, string> {
	const colors = themeVars(effectiveColors(theme, appearance), theme.mode);
	const vars = { ...colors, ...style.deriveColors?.(colors, theme.mode) };
	for (const key of STYLE_TOKEN_KEYS) vars[`--lh-${key}`] = style.tokens[key];
	if (style.fonts.ui !== null) vars["--font-ui"] = style.fonts.ui;
	if (style.fonts.prose !== null && !appearance?.fontFamily) vars["--font-prose"] = style.fonts.prose;
	return vars;
}
