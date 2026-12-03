import { getChat, regenerateSessionTitle } from "@/src/server";

/**
 * Regenerate title: name the session again with the title model, whatever
 * its kind or who set the current title. Empty body.
 *   200 {title}
 *   404 unknown session (or deleted while the call ran)
 *   409 code "title_changed" (renamed during the call) or "nothing_to_title"
 *   502 code "title_unusable" or "title_failed"
 *   503 the models_not_configured / provider_key_missing envelope, or
 *       code "model_unavailable" / "background_use_off"
 * One call per session: a request while the automatic title is being
 * generated joins it.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	return regenerateSessionTitle(id);
}
