/**
 * POST → stop a running side answer (inline side questions, 2026-11-02).
 * The partial answer is saved with `stopped: true`. 409 when nothing runs.
 */
import { tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, sideChats } from "@/src/server";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string; threadId: string }> }): Promise<Response> {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id, threadId } = await ctx.params;
		if (!sideChats.stop(id, threadId)) return Response.json({ error: "No side answer is running" }, { status: 409 });
		return Response.json({ ok: true });
	} finally {
		release();
	}
}
