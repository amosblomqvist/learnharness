/**
 * /api/workspaces/[id] (workspaces wave, Phase 2) — one workspace.
 *
 *   PATCH  { name?, authMode? } → 200 { workspace }
 *          (rename is allowed on "default"; an authMode change on the
 *           ACTIVE workspace is busy-guarded → 409 { error, busyReasons })
 *   DELETE → archive it: 200 { archived }
 *          ("default" → 400, the active workspace → 409, busy → 409)
 *   DELETE ?permanent=1 → permanently delete an ARCHIVED workspace
 *          (the [id] is then the archiveId; only _archived/ is deletable)
 */

import {
	WorkspaceBusyError,
	WorkspaceError,
	archiveWorkspace,
	permanentlyDeleteArchivedWorkspace,
	updateWorkspace,
} from "@/src/server";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

function errorResponse(error: unknown): Response {
	if (error instanceof WorkspaceBusyError) {
		return Response.json({ error: error.message, busyReasons: error.busyReasons }, { status: 409, headers });
	}
	if (error instanceof WorkspaceError) {
		return Response.json({ error: error.message }, { status: error.status, headers });
	}
	console.error("[workspaces] request failed:", error);
	return Response.json({ error: "Workspace operation failed" }, { status: 500, headers });
}

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	const body: unknown = await request.json().catch(() => undefined);
	if (body === undefined) return Response.json({ error: "body must be JSON" }, { status: 400, headers });
	try {
		const workspace = updateWorkspace(id, body as { name?: string; authMode?: "shared" | "isolated" });
		return Response.json({ workspace }, { headers });
	} catch (error) {
		return errorResponse(error);
	}
}

export async function DELETE(request: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	try {
		if (new URL(request.url).searchParams.get("permanent") === "1") {
			const deleted = permanentlyDeleteArchivedWorkspace(id);
			return Response.json({ deleted: true, archiveId: deleted.archiveId }, { headers });
		}
		const archived = archiveWorkspace(id);
		return Response.json({ archived }, { headers });
	} catch (error) {
		return errorResponse(error);
	}
}
