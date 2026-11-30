import { WHISPER_MODEL_LABEL, requestFeature, runtimeStatus, warmWhisper, whisperState } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ model: WHISPER_MODEL_LABEL, ...whisperState() });
}

/** Start the worker and load the model ahead of the first segment. The first turn-on
 *  (the shortcut included) asks for dictation's download. */
export async function POST() {
	if (runtimeStatus().stage.dictation === "needs-choice") requestFeature("dictation");
	warmWhisper().catch(() => {});
	return Response.json({ model: WHISPER_MODEL_LABEL, ...whisperState() });
}
