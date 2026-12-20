import { stories } from "@/src/server";

/** GET /api/stories/[id]/events — everything that happened, then what happens next (SSE; Last-Event-ID resumes). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const last = Number(req.headers.get("last-event-id") ?? -1);
	const response = stories.events((await params).id, Number.isInteger(last) ? last : -1);
	return response ?? Response.json({ error: "No such story" }, { status: 404 });
}
