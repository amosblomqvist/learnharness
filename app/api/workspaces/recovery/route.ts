import { tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, pluginTransport } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
	return pluginTransport.inspectWorkspaces();
}

export async function POST(request: Request) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		return await pluginTransport.recoverWorkspace(request);
	} finally {
		release();
	}
}
