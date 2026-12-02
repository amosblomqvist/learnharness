import { getChat, sessionNotesPdf, NotesRequestError, notesAttachment } from "@/src/server";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	try {
		const { id } = await params;
		const bytes = await sessionNotesPdf(id);
		return new Response(new Uint8Array(bytes), {
			headers: {
				"Content-Type": "application/pdf",
				"Content-Disposition": notesAttachment(getChat(id)?.title ?? "Session notes", "pdf"),
				"Cache-Control": "no-store",
			},
		});
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : "Could not read PDF." },
			{ status: error instanceof NotesRequestError ? error.status : 500 },
		);
	}
}
