import { stories } from "@/src/server";

/** POST /api/stories/[id]/outcome — how the learner left the story. The first one wins. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	let body: { outcome?: unknown; scene?: unknown };
	try {
		body = await req.json();
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	if (body.outcome !== "finished" && body.outcome !== "closed" && body.outcome !== "skipped")
		return Response.json({ error: "outcome must be finished, closed or skipped" }, { status: 400 });
	if (!Number.isInteger(body.scene)) return Response.json({ error: "scene must be a number" }, { status: 400 });
	const result = stories.outcome((await params).id, { outcome: body.outcome, scene: body.scene as number });
	return result.status === 404
		? Response.json({ error: "No such story" }, { status: 404 })
		: Response.json({ ok: true, recorded: result.recorded });
}
