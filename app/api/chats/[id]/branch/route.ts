import { assertNotRestoring, branchChatSession, stores } from "@/src/server";
import { isChatArchived, tryEnterAdmittedWrite } from "@/src/core";

/** Branch the session after one teacher step into a new session. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id } = await params;
		const body = (await req.json().catch(() => null)) as { messageId?: unknown } | null;
		if (typeof body?.messageId !== "string" || !body.messageId) return Response.json({ error: "messageId is required" }, { status: 400 });
		if (isChatArchived(stores.chatOrganizationStore.read(), id)) return Response.json({ error: "Archived conversations are read-only" }, { status: 400 });
		return branchChatSession(id, body.messageId);
	} finally {
		release();
	}
}
