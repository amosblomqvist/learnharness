import { deleteVideo, getVideo, reviewFrames, updateScript, videoCost } from "@/src/server";
import { transcriptFrom } from "@/src/core";
import { readVideoDurations } from "@/src/server/video-read";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

function payload(id: string) {
	const video = getVideo(id);
	if (!video) return null;
	const durations = video.status === "ready" && video.script ? readVideoDurations(video) : null;
	return { video, cost: videoCost(video), frames: reviewFrames(id), transcript: durations && video.script ? transcriptFrom(durations, video.script) : [] };
}

export async function GET(_request: Request, { params }: Ctx) {
	const body = payload((await params).id);
	return body ? Response.json(body) : Response.json({ error: "Not found." }, { status: 404 });
}

/** { edits: [{ key, text }] } changes script lines during review. */
export async function PATCH(request: Request, { params }: Ctx) {
	const { id } = await params;
	let body: { edits?: unknown } = {};
	try { body = await request.json(); } catch { /* empty */ }
	const edits = Array.isArray(body.edits) ? body.edits.filter((e): e is { key: string; text: string } => !!e && typeof e.key === "string" && typeof e.text === "string").slice(0, 400) : [];
	if (edits.length) updateScript(id, edits);
	const out = payload(id);
	return out ? Response.json(out) : Response.json({ error: "Not found." }, { status: 404 });
}

export async function DELETE(_request: Request, { params }: Ctx) {
	return deleteVideo((await params).id) ? new Response(null, { status: 204 }) : Response.json({ error: "Not found." }, { status: 404 });
}
