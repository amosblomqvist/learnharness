import { isChatArchived, isWidgetId, tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, stores, widgets } from "@/src/server";

/** Rebuild a widget from its stored spec text. Idempotent while a build is
 *  in flight: the current record comes back unchanged. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string; widgetId: string }> }) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id, widgetId } = await params;
		if (isChatArchived(stores.chatOrganizationStore.read(), id)) return Response.json({ error: "Archived conversations are read-only" }, { status: 400 });
		const widget = isWidgetId(widgetId) ? widgets.retry(id, widgetId) : null;
		if (!widget) return Response.json({ error: "Not found" }, { status: 404 });
		return Response.json(widget);
	} finally {
		release();
	}
}
