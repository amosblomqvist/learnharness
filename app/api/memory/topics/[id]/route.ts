/**
 * GET /api/memory/topics/[id] — one topic with its entries (the Memory
 * page fetches a topic when the learner opens it). 404 for an unknown id.
 */

import { memoryTopic } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	try {
		const topic = memoryTopic(id);
		return topic ? Response.json({ topic }) : Response.json({ error: "No such topic." }, { status: 404 });
	} catch (err) {
		return Response.json({ error: err instanceof Error ? err.message : "Could not read memory." }, { status: 500 });
	}
}
