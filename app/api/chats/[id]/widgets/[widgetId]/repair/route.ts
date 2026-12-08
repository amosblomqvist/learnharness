import { isChatArchived, isWidgetId, tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, CustomBodyLimitError, readBoundedJson, stores, widgets } from "@/src/server";

const MAX_BODY_BYTES = 16 * 1024;

/** Plan D8: a runtime error reported by the widget's iframe goes to the
 *  widget builder (never to the chat). Body: { error: string }. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string; widgetId: string }> }) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id, widgetId } = await params;
		if (!isWidgetId(widgetId)) return Response.json({ error: "Not found" }, { status: 404 });
		if (isChatArchived(stores.chatOrganizationStore.read(), id)) return Response.json({ error: "Archived conversations are read-only" }, { status: 400 });
		let body: { error?: unknown } | null = null;
		try {
			body = (await readBoundedJson(req, MAX_BODY_BYTES)) as { error?: unknown } | null;
		} catch (err) {
			if (err instanceof CustomBodyLimitError) return Response.json({ error: "Body is too large" }, { status: 413 });
			// not JSON: the 400 below
		}
		const error = typeof body?.error === "string" ? body.error.trim() : "";
		if (!error) return Response.json({ error: "Body must be { error: string }" }, { status: 400 });
		const result = widgets.repair(id, widgetId, error);
		return result.ok ? Response.json(result.widget) : Response.json({ error: result.error }, { status: result.status });
	} finally {
		release();
	}
}
