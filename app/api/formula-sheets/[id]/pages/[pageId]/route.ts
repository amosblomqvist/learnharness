import fs from "node:fs";
import { formulaSheetStore } from "@/src/server";

export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string; pageId: string }> },
) {
	const { id, pageId } = await params;
	const found = formulaSheetStore.getPageImage(id, pageId);
	if (!found) return Response.json({ error: "Not found" }, { status: 404 });
	try {
		const bytes = fs.readFileSync(found.filePath);
		return new Response(bytes, {
			headers: {
				"Content-Type": found.page.mimeType,
				"Cache-Control": "private, max-age=3600",
			},
		});
	} catch {
		return Response.json({ error: "Image unavailable" }, { status: 404 });
	}
}

export async function DELETE(
	_req: Request,
	{ params }: { params: Promise<{ id: string; pageId: string }> },
) {
	const { id, pageId } = await params;
	const updated = formulaSheetStore.deletePageImage(id, pageId);
	if (!updated) return Response.json({ error: "Not found" }, { status: 404 });
	return Response.json({ sheet: updated });
}
