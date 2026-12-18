import { ModelsNotConfiguredError, ProviderKeyMissingError } from "@/src/core";
import { syncSyllabusFromNotebook } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	const body = (await request.json().catch(() => null)) as {
		notebookId?: unknown;
		title?: unknown;
		refreshExistingId?: unknown;
	} | null;
	const notebookId = typeof body?.notebookId === "string" ? body.notebookId.trim() : "";
	if (!notebookId) {
		return Response.json({ error: "notebookId is required" }, { status: 400 });
	}
	const title = typeof body?.title === "string" ? body.title.trim() : undefined;
	const refreshExistingId = typeof body?.refreshExistingId === "string" ? body.refreshExistingId.trim() : undefined;

	try {
		const syllabus = await syncSyllabusFromNotebook({ notebookId, title, refreshExistingId });
		return Response.json({ syllabus });
	} catch (err) {
		if (err instanceof ModelsNotConfiguredError) {
			return Response.json(err.envelope, { status: 503 });
		}
		if (err instanceof ProviderKeyMissingError) {
			return Response.json(err.envelope, { status: 503 });
		}
		return Response.json(
			{ error: err instanceof Error ? err.message : String(err) },
			{ status: 500 },
		);
	}
}
