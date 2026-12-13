/**
 * Editing and removing themes (theme wave, phase 2). The routes own the
 * admitted-write gate; everything here runs inside it.
 *
 * patchTheme: a builtin id is never edited. The server copies the preset
 * into a new custom theme "<Preset> (custom)" (" 2", " 3" … on a name or
 * id collision), applies the patch, writes it and selects it in the
 * settings record, so the client sees one outcome (created: true). A
 * custom id is edited in place (id fixed, rename changes `name` only).
 * Patching the same builtin again always makes another copy: a client
 * that already holds a copy patches that copy's id.
 *
 * A migration copy still only in memory is flushed first (one ordinary
 * settings write, which also moves the record to v2), so the edit lands
 * on a file whose id the record already points at.
 *
 * Settings writes emit no event today, so neither does this; clients
 * apply the returned theme (see components/settings/appearance.tsx).
 */

import { BUILTIN_THEMES, CURRENT_SETTINGS_VERSION, applyThemePatch, isBuiltinThemeId, isThemeId, parseThemePatch, resolveTheme, themeIdFromName, type Theme } from "../core/index.ts";
import { readSettings, writeSettings } from "../store/settings.ts";
import { hasPendingMigrationTheme, themeStore } from "../store/themes.ts";

export type ThemeEditResult =
	| { status: 200 | 201; body: { theme: Theme; created: boolean } }
	| { status: 400 | 404 | 500; body: { error: string } };

const fail = (status: 400 | 404 | 500, error: string): ThemeEditResult => ({ status, body: { error } });

function selectTheme(id: string): void {
	const record = readSettings() ?? { version: CURRENT_SETTINGS_VERSION };
	writeSettings({ ...record, appearance: { ...record.appearance, theme: id } });
}

function copyName(presetName: string, customs: readonly Theme[]): { name: string; id: string } {
	for (let n = 1; ; n++) {
		const name = n === 1 ? `${presetName} (custom)` : `${presetName} (custom) ${n}`;
		const id = themeIdFromName(name);
		const taken = isBuiltinThemeId(id) || customs.some((t) => t.id === id || t.name === name);
		if (!taken) return { name, id };
	}
}

export function patchTheme(id: string, rawBody: unknown): ThemeEditResult {
	if (!isThemeId(id)) return fail(404, `unknown theme "${id}"`);
	const parsed = parseThemePatch(rawBody);
	if (!parsed.ok) return fail(400, parsed.error);
	if (hasPendingMigrationTheme()) selectTheme(readSettings()?.appearance?.theme ?? "default");

	const customs = themeStore.listThemes();
	const builtin = BUILTIN_THEMES.find((t) => t.id === id);
	const source = builtin ?? customs.find((t) => t.id === id);
	if (!source) return fail(404, `unknown theme "${id}"`);

	const basedOn = builtin ? builtin.id : source.basedOn;
	const base = basedOn ? resolveTheme(basedOn, customs) : null;
	const baseExists = base !== null && (base.id === basedOn);
	const edited = applyThemePatch(builtin ? { ...source, basedOn: builtin.id } : source, parsed.patch, baseExists ? base : null);
	if (!edited.ok) return fail(400, edited.error);
	if (parsed.patch.name !== undefined) {
		const wanted = edited.theme.name.toLowerCase();
		const taken = [...BUILTIN_THEMES, ...customs.filter((t) => t.id !== id)].some((t) => t.name.toLowerCase() === wanted);
		if (taken) return fail(400, `a theme named "${edited.theme.name}" already exists`);
	}

	try {
		if (!builtin) {
			themeStore.writeTheme(id, edited.theme);
			return { status: 200, body: { theme: { ...edited.theme, id, builtin: false }, created: false } };
		}
		const copy = copyName(builtin.name, customs);
		const named = parsed.patch.name === undefined ? { ...edited.theme, name: copy.name } : edited.theme;
		themeStore.writeTheme(copy.id, named);
		try {
			selectTheme(copy.id);
		} catch (error) {
			themeStore.deleteTheme(copy.id);
			throw error;
		}
		return { status: 201, body: { theme: { ...named, id: copy.id, builtin: false }, created: true } };
	} catch (error) {
		return fail(500, error instanceof Error ? error.message : "theme could not be saved");
	}
}

/** Delete a custom theme; when it was the active one, select its basedOn
 *  (a preset or a custom that still exists), else Default. */
export function removeTheme(id: string): { status: 200; theme: Theme; active: string } | { status: 400 | 404; error: string } {
	if (isBuiltinThemeId(id)) return { status: 400, error: `"${id}" is a built-in theme` };
	if (hasPendingMigrationTheme()) selectTheme(readSettings()?.appearance?.theme ?? "default");
	const theme = themeStore.readTheme(id);
	if (!theme) return { status: 404, error: `unknown theme "${id}"` };
	themeStore.deleteTheme(id);
	const record = readSettings();
	let active = record?.appearance?.theme ?? "default";
	if (record && active === id) {
		const target = theme.basedOn && theme.basedOn !== id && (isBuiltinThemeId(theme.basedOn) || themeStore.readTheme(theme.basedOn)) ? theme.basedOn : "default";
		writeSettings({ ...record, appearance: { ...record.appearance, theme: target } });
		active = target;
	}
	return { status: 200, theme, active };
}
