import { storyVoiceFiles } from "@/src/server";

/** GET /api/story-voice — whether the voice is downloaded, and progress. */
export async function GET() {
	return Response.json(storyVoiceFiles().status());
}

/** POST /api/story-voice {action: download | cancel | remove} — only a learner's click gets here. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { action?: unknown };
	const files = storyVoiceFiles();
	if (body.action === "download") files.download();
	else if (body.action === "cancel") files.cancel();
	else if (body.action === "remove") await files.remove();
	else return Response.json({ error: "action must be download, cancel or remove" }, { status: 400 });
	return Response.json(files.status());
}
