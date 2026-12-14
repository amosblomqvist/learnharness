import { tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, pluginPageRoutes } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		return await pluginPageRoutes.ensure(request);
	} finally {
		release();
	}
}

export async function PATCH(request: Request) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		return await pluginPageRoutes.syncView(request);
	} finally {
		release();
	}
}
