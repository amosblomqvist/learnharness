import { formulaSheetStore } from "@/src/server";
import type { MustMemorizeItem } from "@/src/core";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const sheet = formulaSheetStore.getSheet(id);
	if (!sheet) return Response.json({ error: "Not found" }, { status: 404 });
	return Response.json({ sheet });
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as {
		title?: unknown;
		course?: unknown;
		markdown?: unknown;
		mustMemorize?: unknown;
	} | null;
	if (!body || typeof body !== "object") {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	try {
		const updated = formulaSheetStore.updateSheet(id, {
			...(typeof body.title === "string" ? { title: body.title } : {}),
			...(typeof body.course === "string" ? { course: body.course } : {}),
			...(typeof body.markdown === "string" ? { markdown: body.markdown } : {}),
			...(Array.isArray(body.mustMemorize) ? { mustMemorize: body.mustMemorize as MustMemorizeItem[] } : {}),
		});
		if (!updated) return Response.json({ error: "Not found" }, { status: 404 });
		return Response.json({ sheet: updated });
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : "Failed to update formula sheet" },
			{ status: 400 },
		);
	}
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const removed = formulaSheetStore.deleteSheet(id);
	if (!removed) return Response.json({ error: "Not found" }, { status: 404 });
	return Response.json({ deleted: true, id });
}
