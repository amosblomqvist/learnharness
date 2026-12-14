/**
 * A theme EDIT (theme wave, phase 2): the body of PATCH /api/themes/[id].
 * One encoding for every field: a present key SETS the value, and the
 * `reset` list names fields to restore from the theme's `basedOn` preset.
 * No null-means-reset anywhere, so `fonts.ui: null` keeps its file
 * meaning ("the style's font").
 *
 *   {
 *     name?: string, mode?: "dark" | "light", style?: ThemeStyle,
 *     colors?: { <key>?: "#hex" }   (border also accepts "auto"),
 *     fonts?: { ui?: string | null, reading?: string | null },
 *     headingWeight?: number, sessionNameSerif?: boolean,
 *     reset?: ThemeResetPath[]      ("mode", "style", "colors.<key>",
 *                                    "fonts.ui", "fonts.reading",
 *                                    "headingWeight", "sessionNameSerif")
 *   }
 *
 * The merged result goes through parseThemeFile, the import validator, so
 * an edit can never store what an import would refuse. Pure.
 */

import { FONT_NAME_MAX, parseThemeFile, THEME_COLOR_KEYS, THEME_NAME_MAX, type ThemeFile } from "./themes.ts";

export type ThemeResetPath =
	| "mode"
	| "style"
	| `colors.${(typeof THEME_COLOR_KEYS)[number]}`
	| "fonts.ui"
	| "fonts.reading"
	| "headingWeight"
	| "sessionNameSerif";

const RESET_PATHS: readonly string[] = [
	"mode", "style", ...THEME_COLOR_KEYS.map((k) => `colors.${k}`), "fonts.ui", "fonts.reading", "headingWeight", "sessionNameSerif",
];
const PATCH_KEYS = ["name", "mode", "style", "colors", "fonts", "headingWeight", "sessionNameSerif", "reset"];

export interface ThemePatch {
	name?: unknown;
	mode?: unknown;
	style?: unknown;
	colors?: Record<string, unknown>;
	fonts?: Record<string, unknown>;
	headingWeight?: unknown;
	sessionNameSerif?: unknown;
	reset: ThemeResetPath[];
}

function isObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Shape check only (keys and containers); values are validated by the
 *  merged parseThemeFile in applyThemePatch. */
export function parseThemePatch(raw: unknown): { ok: true; patch: ThemePatch } | { ok: false; error: string } {
	if (!isObject(raw)) return { ok: false, error: "body must be a JSON object" };
	const stray = Object.keys(raw).find((k) => !PATCH_KEYS.includes(k));
	if (stray) return { ok: false, error: `unknown field "${stray}"` };
	for (const group of ["colors", "fonts"] as const) {
		const v = raw[group];
		if (v === undefined) continue;
		if (!isObject(v)) return { ok: false, error: `${group} must be an object` };
		const allowed: readonly string[] = group === "colors" ? THEME_COLOR_KEYS : ["ui", "reading"];
		const bad = Object.keys(v).find((k) => !allowed.includes(k));
		if (bad) return { ok: false, error: `unknown field "${group}.${bad}"` };
	}
	const reset = raw.reset ?? [];
	if (!Array.isArray(reset)) return { ok: false, error: "reset must be a list of field paths" };
	for (const path of reset) {
		if (typeof path !== "string" || !RESET_PATHS.includes(path)) return { ok: false, error: `reset has an unknown field path ${JSON.stringify(path)}` };
	}
	const paths = reset as ThemeResetPath[];
	const setTwice = paths.find((p) => {
		const [group, key] = p.split(".");
		const set = key ? (raw[group!] as Record<string, unknown> | undefined)?.[key] : raw[p];
		return set !== undefined;
	});
	if (setTwice) return { ok: false, error: `"${setTwice}" cannot be both set and reset` };
	return {
		ok: true,
		patch: {
			name: raw.name, mode: raw.mode, style: raw.style,
			colors: raw.colors as Record<string, unknown> | undefined, fonts: raw.fonts as Record<string, unknown> | undefined,
			headingWeight: raw.headingWeight, sessionNameSerif: raw.sessionNameSerif, reset: paths,
		},
	};
}

/** The edited file: patch values set, `reset` fields copied from `base`
 *  (the basedOn theme; null = none, which makes any reset an error). */
export function applyThemePatch(theme: ThemeFile, patch: ThemePatch, base: ThemeFile | null): { ok: true; theme: ThemeFile } | { ok: false; error: string } {
	if (patch.reset.length > 0 && !base) return { ok: false, error: "reset needs a theme based on a preset that still exists" };
	// Length caps guard what this edit writes; an over-long value already on disk still loads.
	if (typeof patch.name === "string" && patch.name.trim().length > THEME_NAME_MAX) {
		return { ok: false, error: `name must be at most ${THEME_NAME_MAX} characters` };
	}
	if (typeof patch.fonts?.ui === "string" && patch.fonts.ui.length > FONT_NAME_MAX) {
		return { ok: false, error: `fonts.ui must be at most ${FONT_NAME_MAX} characters` };
	}
	if (typeof patch.fonts?.reading === "string" && patch.fonts.reading.length > FONT_NAME_MAX) {
		return { ok: false, error: `fonts.reading must be at most ${FONT_NAME_MAX} characters` };
	}
	const draft = {
		...theme,
		colors: { ...theme.colors, ...patch.colors },
		fonts: { ...theme.fonts, ...patch.fonts },
	} as Record<string, unknown> & { colors: Record<string, unknown>; fonts: Record<string, unknown> };
	for (const key of ["name", "mode", "style", "headingWeight", "sessionNameSerif"] as const) {
		if (patch[key] !== undefined) draft[key] = patch[key];
	}
	for (const path of patch.reset) {
		const [group, key] = path.split(".");
		if (key) draft[group!] = { ...(draft[group!] as Record<string, unknown>), [key]: (base![group as "colors" | "fonts"] as Record<string, unknown>)[key] };
		else draft[path] = base![path as "mode"];
	}
	return parseThemeFile(draft, false);
}
