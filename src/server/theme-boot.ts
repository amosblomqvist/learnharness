/**
 * THE FIRST-PAINT THEME (theme wave, 2026-11-04): what app/layout.tsx puts
 * on <html> before any client code runs — the record's appearance, the
 * active theme (a preset or an imported file; Default when the id is gone)
 * and its color variables with every override applied. Read the record
 * and only the selected custom file (the layout calls connection()
 * first, so this never bakes into a prerender).
 */

import {
	DEFAULT_UI_LANGUAGE,
	effectiveColors,
	isBuiltinThemeId,
	resolveTheme,
	themeVars,
	type AppearanceSettings,
	type Theme,
	type UiLanguage,
} from "../core";
import { themeStore } from "../store/themes.ts";
import { readSettings } from "../store/settings.ts";

/** Everything the layout needs for a flash-free first paint. */
export interface ThemeBoot {
	appearance: AppearanceSettings | undefined;
	theme: Theme;
	/** The CSS variables for <html style>. */
	vars: Record<string, string>;
	/** The persisted UI language (defaults to "en" when unset). */
	language: UiLanguage;
}

/** Read the record and selected custom file; resolve the active theme, its vars, and UI language. */
export function readThemeBoot(): ThemeBoot {
	const settings = readSettings();
	const appearance = settings?.appearance;
	const id = appearance?.theme;
	const custom = id && !isBuiltinThemeId(id) ? themeStore.readTheme(id) : null;
	const theme = resolveTheme(id, custom ? [custom] : []);
	const language = settings?.general?.language ?? DEFAULT_UI_LANGUAGE;
	return { appearance, theme, vars: themeVars(effectiveColors(theme, appearance), theme.mode), language };
}
