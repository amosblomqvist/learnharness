import { formulaSheetStore } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as {
		title?: unknown;
		formula?: unknown;
		note?: unknown;
		chatId?: unknown;
	} | null;
	if (!body || typeof body !== "object" || typeof body.formula !== "string" || !body.formula.trim()) {
		return Response.json({ error: "formula is required" }, { status: 400 });
	}
	try {
		const res = formulaSheetStore.addMustMemorize(id, {
			title: typeof body.title === "string" ? body.title : undefined,
			formula: body.formula,
			note: typeof body.note === "string" ? body.note : undefined,
			chatId: typeof body.chatId === "string" ? body.chatId : undefined,
		});
		if (!res) return Response.json({ error: "Not found" }, { status: 404 });
		return Response.json(res, { status: 201 });
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : "Failed to save must-memorize item" },
			{ status: 400 },
		);
	}
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const url = new URL(req.url);
	let itemId = url.searchParams.get("itemId") ?? "";
	if (!itemId) {
		const body = (await req.json().catch(() => null)) as { itemId?: unknown } | null;
		if (body && typeof body.itemId === "string") itemId = body.itemId;
	}
	if (!itemId) return Response.json({ error: "itemId is required" }, { status: 400 });
	const sheet = formulaSheetStore.deleteMustMemorize(id, itemId);
	if (!sheet) return Response.json({ error: "Not found" }, { status: 404 });
	return Response.json({ sheet });
}
