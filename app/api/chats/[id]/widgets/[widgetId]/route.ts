import { isWidgetId } from "@/src/core";
import { widgets } from "@/src/server";

/** One inline widget's record (html included once ready). Read-only: builds
 *  orphaned by a restart are restarted when the chat page opens. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; widgetId: string }> }) {
	const { id, widgetId } = await params;
	const widget = isWidgetId(widgetId) ? widgets.get(id, widgetId) : null;
	if (!widget) return Response.json({ error: "Not found" }, { status: 404 });
	return Response.json(widget, { headers: { "Cache-Control": "private, no-store" } });
}
