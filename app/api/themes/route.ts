/**
 * /api/themes (theme wave, 2026-11-04) — the theme catalog.
 *
 *   GET  → 200 { themes: Theme[] }: the built-in presets, then the
 *          imported customs (config.THEMES_DIR) sorted by id.
 *   POST → body = a ThemeFile (format 2, or a format-1 file that upgrades;
 *          core/themes.ts parseThemeFile). Invalid
 *          → 400 naming the first bad field, nothing written. Valid → the
 *          id is the name's slug (builtin ids reserved, collisions get
 *          -2, -3, …), the file lands at <id>.json → 201 { theme }.
 */

import { BUILTIN_THEMES, isBuiltinThemeId, isThemeId, nextThemeSlot, parseThemeFile, tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, themeStore } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ themes: [...BUILTIN_THEMES, ...themeStore.listThemes()] });
}

export async function POST(request: Request) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const body = await request.json().catch(() => undefined);
		if (body === undefined) return Response.json({ error: "body must be JSON" }, { status: 400 });
		const parsed = parseThemeFile(body);
		if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
		const { id } = nextThemeSlot(parsed.theme.name, (slot) => isBuiltinThemeId(slot.id) || themeStore.readTheme(slot.id) !== null);
		if (!isThemeId(id)) return Response.json({ error: "name must produce a valid theme id" }, { status: 400 });
		themeStore.writeTheme(id, parsed.theme);
		return Response.json({ theme: { ...parsed.theme, id, builtin: false } }, { status: 201 });
	} finally {
		release();
	}
}
