import { assertNotRestoring, rewindChatSession, stores } from "@/src/server";
import { isChatArchived, tryEnterAdmittedWrite } from "@/src/core";

/** Edit or delete a learner message: drop it and everything after it. The
 * client sends the edited text as an ordinary message afterwards. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id } = await params;
		const body = (await req.json().catch(() => null)) as { messageId?: unknown; intent?: unknown } | null;
		if (typeof body?.messageId !== "string" || !body.messageId) return Response.json({ error: "messageId is required" }, { status: 400 });
		if (body.intent !== "edit" && body.intent !== "delete") return Response.json({ error: 'intent must be "edit" or "delete"' }, { status: 400 });
		if (isChatArchived(stores.chatOrganizationStore.read(), id)) return Response.json({ error: "Archived conversations are read-only" }, { status: 400 });
		return await rewindChatSession(id, body.messageId, body.intent);
	} finally {
		release();
	}
}
