/**
 * THE FIRST-PAINT THEME (theme wave, 2026-11-04): what app/layout.tsx puts
 * on <html> before any client code runs — the record's appearance, the
 * active theme (a preset or an imported file; Default when the id is gone)
 * its color variables and the personal appearance variables. Read the record
 * and only the selected custom file (the layout calls connection()
 * first, so this never bakes into a prerender).
 */

import { appearanceVars, isBuiltinThemeId, resolveAppearance, resolveTheme, resolveStyle, type AppearanceSettings, type Theme, type ThemeStyle } from "../core";
import { themeStore } from "../store/themes.ts";
import { readSettings } from "../store/settings.ts";

/** Everything the layout needs for a flash-free first paint. */
export interface ThemeBoot {
	appearance: AppearanceSettings | undefined;
	theme: Theme;
	/** The style id for <html data-style>. */
	style: ThemeStyle;
	/** The CSS variables for <html style>: the theme's and the personal knobs (prose size, ligatures, transcript width). */
	vars: Record<string, string>;
}

/** Read the record and selected custom file; resolve the active theme and its vars. */
export function readThemeBoot(): ThemeBoot {
	const appearance = readSettings()?.appearance;
	const id = appearance?.theme;
	const custom = id && !isBuiltinThemeId(id) ? themeStore.readTheme(id) : null;
	const theme = resolveTheme(id, custom ? [custom] : []);
	return { appearance, theme, style: resolveStyle(theme.style).id, vars: appearanceVars(resolveAppearance(appearance), theme) };
}
