import { tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, pluginTransport, workspaceService } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
	const url = new URL(request.url);
	if (url.searchParams.get("inspect") === "true") {
		return pluginTransport.inspectWorkspaces();
	}
	return Response.json(workspaceService.list());
}

export async function POST(request: Request) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		return await pluginTransport.createWorkspace(request);
	} finally {
		release();
	}
}
