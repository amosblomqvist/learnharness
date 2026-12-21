import { selectionVisualResponse } from "@/src/server";
export const runtime = "nodejs";
export async function GET(request: Request, ctx: { params: Promise<{ id: string; visualId: string }> }) {
	const { id, visualId } = await ctx.params;
	return selectionVisualResponse(request, id, visualId);
}
export const POST = GET;
