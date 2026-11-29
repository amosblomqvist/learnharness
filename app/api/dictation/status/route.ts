import { WHISPER_MODEL_LABEL, warmWhisper, whisperState } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ model: WHISPER_MODEL_LABEL, ...whisperState() });
}

/** Start the worker and load the model ahead of the first segment. */
export async function POST() {
	warmWhisper().catch(() => {});
	return Response.json({ model: WHISPER_MODEL_LABEL, ...whisperState() });
}
