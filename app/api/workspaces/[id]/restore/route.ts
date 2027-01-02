/**
 * POST /api/workspaces/[id]/restore (workspaces wave, Phase 2) — move an
 * archived workspace ([id] = archiveId) back under workspaces/<id>/ and
 * re-register it. 200 { workspace }; 404 unknown archive; 409 when a
 * workspace with the original id (or its folder) already exists again.
 */

import { WorkspaceError, restoreWorkspace } from "@/src/server";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	try {
		const workspace = restoreWorkspace(id);
		return Response.json({ workspace }, { headers });
	} catch (error) {
		if (error instanceof WorkspaceError) {
			return Response.json({ error: error.message }, { status: error.status, headers });
		}
		console.error("[workspaces] restore failed:", error);
		return Response.json({ error: "Workspace restore failed" }, { status: 500, headers });
	}
}
