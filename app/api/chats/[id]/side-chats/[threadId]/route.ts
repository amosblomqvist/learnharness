/**
 * One durable side conversation. GET attaches to its current answer (also
 * after reload); PATCH changes window visibility. Closing never deletes it.
 */
import { parseSideOpenInput, SideChatInputError, tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, sideChats } from "@/src/server";

type Ctx = { params: Promise<{ id: string; threadId: string }> };

export async function PATCH(request: Request, ctx: Ctx): Promise<Response> {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id, threadId } = await ctx.params;
		let open: boolean;
		try {
			open = parseSideOpenInput(await request.json().catch(() => null));
		} catch (err) {
			if (err instanceof SideChatInputError) return Response.json({ error: err.message }, { status: 400 });
			throw err;
		}
		const result = sideChats.setOpen(id, threadId, open);
		if (result === "unknown-chat") return Response.json({ error: "Unknown chat" }, { status: 404 });
		if (result === "unknown-thread") return Response.json({ error: "Unknown side thread" }, { status: 404 });
		return Response.json({ thread: result });
	} finally {
		release();
	}
}

export async function GET(_req: Request, ctx: Ctx): Promise<Response> {
	const { id, threadId } = await ctx.params;
	return sideChats.watch(id, threadId);
}
