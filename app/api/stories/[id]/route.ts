import { stories } from "@/src/server";

/** GET /api/stories/[id] — the stored story with its scenes. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const story = stories.get((await params).id);
	return story ? Response.json(story) : Response.json({ error: "No such story" }, { status: 404 });
}
