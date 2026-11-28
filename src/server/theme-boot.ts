/**
 * THE FIRST-PAINT THEME (theme wave, 2026-11-04): what app/layout.tsx puts
 * on <html> before any client code runs — the record's appearance, the
 * active theme (a preset or an imported file; Default when the id is gone)
 * and its color variables with every override applied. Read the record
 * and only the selected custom file (the layout calls connection()
 * first, so this never bakes into a prerender).
 */

import {
	ACTIVE_BRAND,
	brandTheme,
	effectiveColors,
	isBuiltinThemeId,
	lockedAppearance,
	resolveTheme,
	themeVars,
	type ActiveBrand,
	type AppearanceSettings,
	type Theme,
} from "../core";
import { themeStore } from "../store/themes.ts";
import { readSettings } from "../store/settings.ts";

/** Everything the layout needs for a flash-free first paint. */
export interface ThemeBoot {
	appearance: AppearanceSettings | undefined;
	theme: Theme;
	/** The CSS variables for <html style>. Empty in a branded build: the
	 *  generated brand stylesheet carries both palettes and the mode class
	 *  is set before paint from prefers-color-scheme (the server cannot
	 *  know the visitor's OS scheme). */
	vars: Record<string, string>;
	/** True when a brand pack is active (appearance locked). */
	branded: boolean;
}

/** Read the record and selected custom file; resolve the active theme and its vars.
 *  BRAND PACKS: a branded build ignores the stored theme and overrides —
 *  only the reading size survives (core/brand.ts lockedAppearance). */
export function readThemeBoot(brand: ActiveBrand | null = ACTIVE_BRAND): ThemeBoot {
	if (brand) {
		return { appearance: lockedAppearance(readSettings()?.appearance), theme: brandTheme(brand, "light"), vars: {}, branded: true };
	}
	const appearance = readSettings()?.appearance;
	const id = appearance?.theme;
	const custom = id && !isBuiltinThemeId(id) ? themeStore.readTheme(id) : null;
	const theme = resolveTheme(id, custom ? [custom] : []);
	return { appearance, theme, vars: themeVars(effectiveColors(theme, appearance), theme.mode), branded: false };
}
