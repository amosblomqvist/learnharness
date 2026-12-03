/**
 * GET /api/memory/topics/[id]?projectId= — one topic with its entries (the
 * Memory page fetches a topic when the learner opens it). 404 for an id
 * that is not in the project's view (the Profile or the project's own
 * topics), and for a projectId that is not a registered project. An absent
 * projectId means the current project.
 */

import { memoryTopic, requestedMemoryProject } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	const projectId = requestedMemoryProject(new URL(req.url).searchParams.get("projectId"));
	if (projectId === null) return Response.json({ error: "No such project" }, { status: 404 });
	try {
		const topic = memoryTopic(projectId, id);
		return topic ? Response.json({ topic }) : Response.json({ error: "No such topic." }, { status: 404 });
	} catch (err) {
		return Response.json({ error: err instanceof Error ? err.message : "Could not read memory." }, { status: 500 });
	}
}
