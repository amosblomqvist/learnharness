import { isChatArchived, isWidgetId, tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, stores, widgets } from "@/src/server";

/** Rebuild a failed widget from its stored spec text. Idempotent while a
 *  build is in flight: the current record comes back unchanged. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string; widgetId: string }> }) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id, widgetId } = await params;
		if (isChatArchived(stores.chatOrganizationStore.read(), id)) return Response.json({ error: "Archived conversations are read-only" }, { status: 400 });
		if (!isWidgetId(widgetId)) return Response.json({ error: "Not found" }, { status: 404 });
		const result = widgets.retry(id, widgetId);
		return result.ok ? Response.json(result.widget) : Response.json({ error: result.error }, { status: result.status });
	} finally {
		release();
	}
}
