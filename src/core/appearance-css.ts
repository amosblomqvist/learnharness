import { FACTORY_SETTINGS, type AppearanceSettings } from "./settings.ts";
import { effectiveColors, themeVars, type Theme } from "./themes.ts";

/** The root styles shared by the server's first paint and the live provider. */
export function appearanceBootVars(
	theme: Theme,
	appearance: Pick<AppearanceSettings, "background" | "colors" | "mdRendering" | "proseFontSize"> | undefined,
): Record<string, string> {
	return {
		...themeVars(effectiveColors(theme, appearance), theme.mode),
		"--lh-prose-size": `${appearance?.proseFontSize ?? FACTORY_SETTINGS.appearance.proseFontSize}px`,
	};
}
