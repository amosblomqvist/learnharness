import { ModelsNotConfiguredError, ProviderKeyMissingError } from "@/src/core";
import { extractChapterToGraph, NotesImportError } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(
	_request: Request,
	ctx: { params: Promise<{ id: string; chapterId: string }> },
) {
	const { id, chapterId } = await ctx.params;
	try {
		const result = await extractChapterToGraph(id, chapterId);
		return Response.json(result);
	} catch (err) {
		if (err instanceof ModelsNotConfiguredError) {
			return Response.json(err.envelope, { status: 503 });
		}
		if (err instanceof ProviderKeyMissingError) {
			return Response.json(err.envelope, { status: 503 });
		}
		if (err instanceof NotesImportError) {
			return Response.json(
				{ error: err.message, outcome: err.outcome, stats: err.partialStats },
				{ status: err.outcome === "busy" ? 409 : 500 },
			);
		}
		const message = err instanceof Error ? err.message : String(err);
		const status = /not found/i.test(message) ? 404 : 500;
		return Response.json({ error: message }, { status });
	}
}
