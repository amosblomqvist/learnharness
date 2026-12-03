import { getChat } from "@/src/server";

/** The session's resolved question attachments (image/pdf snapshots and crop
 *  state), by question toolCallId. Notify-then-fetch: views refetch on
 *  question-attachments-changed. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const chat = getChat(id);
	if (!chat) return Response.json({ error: "Unknown chat" }, { status: 404 });
	return Response.json({ records: chat.questionAttachments ?? {} }, { headers: { "Cache-Control": "private, no-store" } });
}
