import { NotesInputError, parseNotesInput, isChatArchived, tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, readChatNotes, saveChatNotes, stores } from "@/src/server";

/** The saved notes — re-read on mount, since Back/Forward can replay a stale page payload. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const text = readChatNotes((await params).id);
	if (text === null) return Response.json({ error: "Unknown chat" }, { status: 404 });
	return Response.json({ text });
}

/** Save the session's Markdown notes — a per-field write on the record. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id } = await params;
		if (isChatArchived(stores.chatOrganizationStore.read(), id)) return Response.json({ error: "Archived conversations are read-only" }, { status: 400 });
		const body = await req.json().catch(() => null);
		let text: string;
		try {
			text = parseNotesInput(body);
		} catch (e) {
			if (e instanceof NotesInputError) return Response.json({ error: e.message }, { status: 400 });
			throw e;
		}
		if (!saveChatNotes(id, text)) return Response.json({ error: "Unknown chat" }, { status: 404 });
		return Response.json({ ok: true });
	} finally {
		release();
	}
}
