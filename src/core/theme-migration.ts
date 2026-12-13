/**
 * SETTINGS v1 → v2, appearance half (theme wave, phase 2): a v1 record
 * carried look overrides in `appearance` (background, colors.*, the
 * mdRendering inks and heading weight, fontFamily, sessionNameSerif,
 * style) on top of the active theme. v2 keeps the look in the theme
 * only, so the overrides fold into a copy of the active theme, named
 * "<Active> (custom)", which becomes the active theme. What renders is
 * unchanged. Pure: the store adapter (src/store/settings.ts) reads the
 * raw record and the themes on disk, and writes the result.
 *
 * A custom theme already holding the copy's id with the same `basedOn` is
 * reused as it is (its content wins over the overrides): a crash between
 * the two writes, or an older device syncing legacy keys over edits.
 *
 * The copy's `basedOn` is the active preset's id; a copy of a custom
 * theme takes that theme's own `basedOn`, so Reset still restores the
 * preset the chain started from.
 */

import {
	isBuiltinThemeId,
	isHex,
	isThemeStyle,
	THEME_FILE_FORMAT,
	type Theme,
	type ThemeColors,
	type ThemeFile,
	themeIdFromName,
} from "./themes.ts";

/** The v1 appearance keys that described the look. v2 records have none. */
export const LEGACY_LOOK_KEYS = ["style", "background", "colors", "fontFamily", "sessionNameSerif", "mdRendering"] as const;

/** The v1 `appearance.colors` keys (the other three colors lived in
 *  `background` and `mdRendering.boldColor/italicColor`). */
const V1_COLOR_KEYS = ["surface", "border", "text", "textMuted", "accent", "code", "error", "success", "warning"] as const;

/** The theme copy a migration selects: `onDisk` = an identical file with
 *  this id already exists (an earlier run, or another device), so nothing
 *  needs writing. */
export interface MigratedTheme {
	id: string;
	theme: ThemeFile;
	onDisk: boolean;
}

export interface AppearanceMigration {
	/** The raw appearance without LEGACY_LOOK_KEYS, `theme` pointing at the
	 *  copy when there is one. Not an object in = returned as is. */
	appearance: unknown;
	/** null when no override changed what the active theme renders. */
	copy: MigratedTheme | null;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The fields that decide what a theme renders and what its file holds,
 *  in a fixed order, so equal themes give equal strings. */
function fileKey(t: ThemeFile): string {
	const c = t.colors;
	return JSON.stringify([
		t.format, t.name, t.mode, t.style, t.fonts.ui, t.fonts.reading, t.headingWeight, t.sessionNameSerif, t.basedOn,
		c.background, c.accent, c.surface, c.bold, c.border, c.italic, c.text, c.code, c.textMuted, c.error, c.success, c.warning,
	]);
}

/** The active theme with the v1 overrides applied, read the way the v1
 *  sanitizer and renderer read them: an invalid or null value is no
 *  override. */
function fold(active: Theme, a: Record<string, unknown>): ThemeFile {
	const colors: ThemeColors = { ...active.colors };
	if (isHex(a.background)) colors.background = a.background;
	const md = isObject(a.mdRendering) ? a.mdRendering : {};
	if (isHex(md.boldColor)) colors.bold = md.boldColor;
	if (isHex(md.italicColor)) colors.italic = md.italicColor;
	const c = isObject(a.colors) ? a.colors : {};
	for (const key of V1_COLOR_KEYS) {
		const v = c[key];
		if (isHex(v)) colors[key] = v;
	}
	const w = md.headingWeight;
	return {
		format: THEME_FILE_FORMAT,
		name: active.name,
		mode: active.mode,
		colors,
		style: isThemeStyle(a.style) ? a.style : active.style,
		fonts: {
			ui: active.fonts.ui,
			reading: typeof a.fontFamily === "string" && a.fontFamily.trim() ? a.fontFamily : active.fonts.reading,
		},
		headingWeight: typeof w === "number" && Number.isFinite(w) ? Math.min(900, Math.max(100, Math.round(w))) : active.headingWeight,
		sessionNameSerif: typeof a.sessionNameSerif === "boolean" ? a.sessionNameSerif : active.sessionNameSerif,
		basedOn: active.basedOn,
	};
}

/** The slot for `theme`: "<name>", "<name> 2", … with ids "<id>", "<id>-2",
 *  … (the import route's suffixes). A custom already holding the id with
 *  the same `basedOn` (same lineage) is reused as it is: an earlier run,
 *  or edits made since, win over the incoming overrides. A file with that
 *  id but another `basedOn` is a different theme: take the next suffix. */
function place(theme: ThemeFile, customs: readonly Theme[]): MigratedTheme {
	const baseId = themeIdFromName(theme.name);
	for (let n = 1; ; n++) {
		const suffix = n === 1 ? "" : `-${n}`;
		const id = n === 1 ? baseId : `${baseId.slice(0, 64 - suffix.length).replace(/-+$/g, "")}${suffix}`;
		if (isBuiltinThemeId(id)) continue;
		const existing = customs.find((t) => t.id === id);
		if (!existing) return { id, theme: { ...theme, name: n === 1 ? theme.name : `${theme.name} ${n}` }, onDisk: false };
		if (existing.basedOn === theme.basedOn) return { id, theme: existing, onDisk: true };
	}
}

/** Fold a v1 `appearance` into a copy of `active` (the theme the record
 *  renders today, from `customs` or the presets). */
export function migrateAppearanceV1(rawAppearance: unknown, active: Theme, customs: readonly Theme[]): AppearanceMigration {
	if (!isObject(rawAppearance)) return { appearance: rawAppearance, copy: null };
	const appearance: Record<string, unknown> = { ...rawAppearance };
	for (const key of LEGACY_LOOK_KEYS) delete appearance[key];
	const folded = fold(active, rawAppearance);
	if (fileKey(folded) === fileKey(active)) return { appearance, copy: null };
	const copy = place({
		...folded,
		name: `${active.name} (custom)`,
		basedOn: active.builtin ? active.id : active.basedOn,
	}, customs);
	return { appearance: { ...appearance, theme: copy.id }, copy };
}
