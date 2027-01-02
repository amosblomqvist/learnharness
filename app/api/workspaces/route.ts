/**
 * /api/workspaces (workspaces wave, Phase 2) — the workspace registry.
 *
 *   GET  → 200 { activeId, epoch, workspaces, archived }
 *   POST { name, mode, sourceId?, authMode? } → 201 { workspace }
 *          (mode: "fresh" | "copy-settings" | "clone";
 *           authMode: "shared" | "isolated", default "shared")
 *
 * Errors are WorkspaceError statuses (400 invalid, 404 unknown source);
 * a busy singleton refuses only switch/archive (see the switch route).
 */

import { WorkspaceError, createWorkspace, listWorkspaces } from "@/src/server";
import type { CreateWorkspaceInput } from "@/src/server";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

function errorResponse(error: unknown): Response {
	if (error instanceof WorkspaceError) {
		return Response.json({ error: error.message }, { status: error.status, headers });
	}
	console.error("[workspaces] request failed:", error);
	return Response.json({ error: "Workspace operation failed" }, { status: 500, headers });
}

export function GET() {
	try {
		return Response.json(listWorkspaces(), { headers });
	} catch (error) {
		return errorResponse(error);
	}
}

export async function POST(request: Request) {
	const body: unknown = await request.json().catch(() => undefined);
	if (body === undefined) return Response.json({ error: "body must be JSON" }, { status: 400, headers });
	try {
		const input = body as Partial<CreateWorkspaceInput>;
		const workspace = createWorkspace({
			name: input?.name as string,
			mode: input?.mode as CreateWorkspaceInput["mode"],
			sourceId: typeof input?.sourceId === "string" ? input.sourceId : undefined,
			authMode: input?.authMode,
		});
		return Response.json({ workspace }, { status: 201, headers });
	} catch (error) {
		return errorResponse(error);
	}
}
