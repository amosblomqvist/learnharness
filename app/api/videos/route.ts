import { createVideo, listVideoSummaries, videoUsage } from "@/src/server";
import { parseVideoSettings } from "@/src/core";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	if (new URL(request.url).searchParams.has("usage")) return Response.json({ usage: videoUsage() });
	return Response.json({ videos: listVideoSummaries() });
}

export async function POST(request: Request) {
	let body: unknown;
	try { body = await request.json(); } catch { body = null; }
	const parsed = parseVideoSettings(body);
	if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
	return Response.json({ video: createVideo(parsed.settings) }, { status: 201 });
}
