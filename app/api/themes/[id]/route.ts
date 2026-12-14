/**
 * /api/themes/[id] (theme wave, 2026-11-04; edit wave, phase 2).
 *
 *   PATCH → edit a theme. Body = the encoding in core/theme-patch.ts:
 *           a present key SETS the field (colors partial, fonts partial,
 *           border also "auto"); `reset: ["colors.accent", "fonts.ui",
 *           …]` restores fields from the theme's `basedOn` preset (400
 *           when it has none). One encoding for every field; null is
 *           only ever a font value ("the style's font"). Invalid → 400
 *           naming the field, nothing written.
 *           Custom id  → in place, 200 { theme, created: false }.
 *           Builtin id → the server saves a copy "<Preset> (custom)"
 *           with the edit, selects it, 201 { theme, created: true }.
 *           Every PATCH of a builtin id makes a new copy; a client that
 *           holds the copy patches the copy's id.
 *   DELETE → remove an imported theme. Presets cannot be removed (400);
 *           unknown id 404. 200 { theme, active } where active is the id selected
 *           afterwards. When the removed theme was active, the
 *           record selects its `basedOn` if that still exists, else
 *           "default".
 */

import { tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, patchTheme, removeTheme } from "@/src/server";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id } = await ctx.params;
		const body = await request.json().catch(() => undefined);
		if (body === undefined) return Response.json({ error: "body must be JSON" }, { status: 400 });
		const result = patchTheme(id, body);
		return Response.json(result.body, { status: result.status });
	} finally {
		release();
	}
}

export async function DELETE(_request: Request, ctx: { params: Promise<{ id: string }> }) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id } = await ctx.params;
		const result = removeTheme(id);
		return result.status === 200 ? Response.json({ theme: result.theme, active: result.active }) : Response.json({ error: result.error }, { status: result.status });
	} finally {
		release();
	}
}
