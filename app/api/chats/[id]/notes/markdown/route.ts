import { getChat, sessionNotesMarkdown, notesAttachment, NotesRequestError } from "@/src/server";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const mode = new URL(request.url).searchParams.get("mode");
	if (mode !== "handout" && mode !== "liveNotes") {
		return Response.json({ error: "Choose handout or liveNotes." }, { status: 400 });
	}
	try {
		const { id } = await params;
		const markdown = sessionNotesMarkdown(id, mode);
		const title = `${getChat(id)?.title ?? "Session notes"} - ${mode === "handout" ? "Handout" : "Live notes"}`;
		return new Response(markdown, { headers: {
			"Content-Type": "text/markdown; charset=utf-8",
			"Content-Disposition": notesAttachment(title, "md"),
			"Cache-Control": "no-store",
		} });
	} catch (error) {
		return Response.json({ error: error instanceof Error ? error.message : "Could not read notes." },
			{ status: error instanceof NotesRequestError ? error.status : 500 });
	}
}
