// POST /api/chats/[id]/follow-ups — the learner's click on waiting results.
// Antigravity chats without background use never wake on their own: finished
// job results (and the lesson start after the probe) wait for the learner's
// next message or this click, which runs them as one foreground turn.
import { getChat, releaseFollowUps } from "@/src/server";

export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	if (!getChat(id)) return Response.json({ error: "unknown chat" }, { status: 404 });
	if (!releaseFollowUps(id)) return Response.json({ error: "nothing is waiting" }, { status: 409 });
	return Response.json({ ok: true });
}
