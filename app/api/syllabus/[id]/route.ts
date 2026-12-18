import { deleteSyllabus, getBatchExtractionState, getSyllabusView } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	const syllabus = getSyllabusView(id);
	if (!syllabus) {
		return Response.json({ error: "Syllabus not found" }, { status: 404 });
	}
	return Response.json({ syllabus, batch: getBatchExtractionState(id) });
}

export async function DELETE(_request: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	const deleted = deleteSyllabus(id);
	if (!deleted) {
		return Response.json({ error: "Syllabus not found" }, { status: 404 });
	}
	return Response.json({ ok: true });
}
