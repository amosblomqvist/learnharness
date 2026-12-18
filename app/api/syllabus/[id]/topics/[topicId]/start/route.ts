import { startTopicSession } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(
	request: Request,
	ctx: { params: Promise<{ id: string; topicId: string }> },
) {
	const { id, topicId } = await ctx.params;
	const body = (await request.json().catch(() => ({}))) as { mode?: unknown };
	const mode = body.mode === "practice" ? "practice" : "teach";
	try {
		const result = await startTopicSession(id, topicId, mode);
		return Response.json(result);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return Response.json({ error: message }, { status: /not found/i.test(message) ? 404 : 500 });
	}
}
