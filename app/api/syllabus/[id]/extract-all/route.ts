import {
	cancelBatchExtraction,
	getBatchExtractionState,
	getSyllabusView,
	startBatchExtractRemaining,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	const syllabus = getSyllabusView(id);
	if (!syllabus) {
		return Response.json({ error: "Syllabus not found" }, { status: 404 });
	}
	return Response.json({ batch: getBatchExtractionState(id), syllabus });
}

export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	try {
		const batch = startBatchExtractRemaining(id);
		return Response.json({ batch });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return Response.json({ error: message }, { status: /not found/i.test(message) ? 404 : 500 });
	}
}

export async function DELETE(_request: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	const cancelled = cancelBatchExtraction(id);
	return Response.json({ cancelled, batch: getBatchExtractionState(id) });
}
