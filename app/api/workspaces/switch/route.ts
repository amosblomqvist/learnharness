/**
 * POST /api/workspaces/switch (workspaces wave, Phase 2) — switch the
 * active workspace: { id } (or { workspaceId }).
 *
 *   200 → the refreshed { activeId, epoch, workspaces, archived } list
 *   404 → unknown workspace
 *   409 → { error, busyReasons } while activity is still running
 *
 * A switch to the already-active workspace is a no-op 200.
 */

import { WorkspaceBusyError, WorkspaceError, switchWorkspace } from "@/src/server";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
	const body: unknown = await request.json().catch(() => undefined);
	if (body === undefined) return Response.json({ error: "body must be JSON" }, { status: 400, headers });
	const id = (body as { id?: unknown; workspaceId?: unknown })?.id ?? (body as { workspaceId?: unknown })?.workspaceId;
	if (typeof id !== "string" || !id) return Response.json({ error: "workspace id is required" }, { status: 400, headers });
	try {
		const list = await switchWorkspace(id);
		return Response.json(list, { headers });
	} catch (error) {
		if (error instanceof WorkspaceBusyError) {
			return Response.json({ error: error.message, busyReasons: error.busyReasons }, { status: 409, headers });
		}
		if (error instanceof WorkspaceError) {
			return Response.json({ error: error.message }, { status: error.status, headers });
		}
		console.error("[workspaces] switch failed:", error);
		return Response.json({ error: "Workspace switch failed" }, { status: 500, headers });
	}
}
