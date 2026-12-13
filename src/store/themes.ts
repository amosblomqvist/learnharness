/**
 * The custom-theme STORE (theme wave, 2026-11-04): `<id>.json` files under
 * config.THEMES_DIR behind the core ThemeStore port. Files are re-validated
 * on read (a hand-edited or truncated file is skipped, never thrown), and
 * ids follow the slug grammar so a crafted id cannot leave the directory.
 *
 * The one theme not on disk: a settings v1→v2 migration copy whose file
 * could not be written yet (src/store/settings.ts). Until a write
 * succeeds it is listed and read from memory so the migrated record
 * renders the same look.
 */

import fs from "node:fs";
import path from "node:path";
import { THEMES_DIR } from "../../config.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import type { ThemeStore } from "../core/ports.ts";
import { isBuiltinThemeId, isThemeId, sanitizeThemeFile, type Theme, type ThemeFile } from "../core/themes.ts";

function fileFor(id: string): string {
	return path.join(/* turbopackIgnore: true */ THEMES_DIR, `${id}.json`);
}

function read(id: string): Theme | null {
	if (!isThemeId(id) || isBuiltinThemeId(id)) return null;
	try {
		const theme = sanitizeThemeFile(JSON.parse(fs.readFileSync(fileFor(id), "utf-8")));
		return theme ? { ...theme, id, builtin: false } : null;
	} catch {
		return null;
	}
}

/** Every valid custom theme file, sorted by id; the pending copy excluded. */
export function listThemesOnDisk(): Theme[] {
	let names: string[];
	try {
		names = fs.readdirSync(THEMES_DIR);
	} catch {
		return []; // no dir yet = no custom themes
	}
	return names
		.filter((n) => n.endsWith(".json"))
		.map((n) => read(n.slice(0, -".json".length)))
		.filter((t): t is Theme => t !== null)
		.sort((a, b) => a.id.localeCompare(b.id));
}

/** On globalThis, like the restore gate: every route bundle sees it. */
interface PendingThemeGlobal {
	__lhPendingMigrationTheme?: Theme | null;
}

function pendingTheme(): Theme | null {
	return (globalThis as typeof globalThis & PendingThemeGlobal).__lhPendingMigrationTheme ?? null;
}

/** True while a migration copy is served from memory only. */
export function hasPendingMigrationTheme(): boolean {
	return pendingTheme() !== null;
}

/** Set (or clear, with null) the migration copy served from memory. */
export function setPendingMigrationTheme(theme: Theme | null): void {
	(globalThis as typeof globalThis & PendingThemeGlobal).__lhPendingMigrationTheme = theme;
}

/** The disk ThemeStore: one `<id>.json` per imported theme under THEMES_DIR;
 *  unreadable or invalid files are skipped, never thrown. */
export const themeStore: ThemeStore = {
	listThemes(): Theme[] {
		const themes = listThemesOnDisk();
		const pending = pendingTheme();
		if (!pending || themes.some((t) => t.id === pending.id)) return themes;
		return [...themes, pending].sort((a, b) => a.id.localeCompare(b.id));
	},

	readTheme(id: string): Theme | null {
		const pending = pendingTheme();
		return read(id) ?? (pending?.id === id ? pending : null);
	},

	writeTheme(id: string, theme: ThemeFile): void {
		if (!isThemeId(id) || isBuiltinThemeId(id)) throw new Error(`Invalid custom theme id "${id}"`);
		fs.mkdirSync(THEMES_DIR, { recursive: true });
		const file: ThemeFile = {
			format: theme.format,
			name: theme.name,
			mode: theme.mode,
			colors: theme.colors,
			style: theme.style,
			fonts: theme.fonts,
			headingWeight: theme.headingWeight,
			sessionNameSerif: theme.sessionNameSerif,
			basedOn: theme.basedOn,
		};
		writeFileAtomicSync(fileFor(id), `${JSON.stringify(file, null, "\t")}\n`);
	},

	deleteTheme(id: string): void {
		if (!isThemeId(id) || isBuiltinThemeId(id)) return;
		fs.rmSync(fileFor(id), { force: true });
		removeLeftoverTemps(fileFor(id));
	},
};
