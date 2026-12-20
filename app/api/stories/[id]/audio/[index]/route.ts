import { stories } from "@/src/server";

/** GET /api/stories/[id]/audio/[index] — the sound of one scene, with range support for the player. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string; index: string }> }) {
	const { id, index } = await params;
	return stories.audio(id, index, req.headers.get("range"));
}
