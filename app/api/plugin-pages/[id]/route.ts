import { tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, pluginPageRoutes } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		return await pluginPageRoutes.update((await context.params).id, request);
	} finally {
		release();
	}
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		return await pluginPageRoutes.remove((await context.params).id);
	} finally {
		release();
	}
}
