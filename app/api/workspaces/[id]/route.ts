import { tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, pluginTransport } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
	return pluginTransport.readWorkspace((await context.params).id);
}
export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		return await pluginTransport.workspaceTitle((await context.params).id, request);
	} finally {
		release();
	}
}
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		return await pluginTransport.deleteWorkspace((await context.params).id, request);
	} finally {
		release();
	}
}
