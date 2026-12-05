import { isChatArchived, isWidgetId, tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, MAX_REPAIR_ERROR_LENGTH, stores, widgets } from "@/src/server";

/** Plan D8: a runtime error reported by the widget's iframe goes to the
 *  widget builder (never to the chat). Body: { error: string }. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string; widgetId: string }> }) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id, widgetId } = await params;
		if (!isWidgetId(widgetId)) return Response.json({ error: "Not found" }, { status: 404 });
		if (isChatArchived(stores.chatOrganizationStore.read(), id)) return Response.json({ error: "Archived conversations are read-only" }, { status: 400 });
		const body = (await req.json().catch(() => null)) as { error?: unknown } | null;
		const error = typeof body?.error === "string" ? body.error.trim() : "";
		if (!error) return Response.json({ error: "Body must be { error: string }" }, { status: 400 });
		const result = widgets.repair(id, widgetId, error.slice(0, MAX_REPAIR_ERROR_LENGTH));
		return result.ok ? Response.json(result.widget) : Response.json({ error: result.error }, { status: result.status });
	} finally {
		release();
	}
}
