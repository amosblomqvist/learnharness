import { isWidgetId } from "@/src/core";
import { widgets } from "@/src/server";

/** One inline widget's record (html included once ready). Reading a build
 *  orphaned by a restart restarts it (src/server/widgets.ts). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; widgetId: string }> }) {
	const { id, widgetId } = await params;
	const widget = isWidgetId(widgetId) ? widgets.get(id, widgetId) : null;
	if (!widget) return Response.json({ error: "Not found" }, { status: 404 });
	return Response.json(widget, { headers: { "Cache-Control": "private, no-store" } });
}
