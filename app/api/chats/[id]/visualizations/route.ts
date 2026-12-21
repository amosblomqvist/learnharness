import { selectionVisualResponse } from "@/src/server";
export const runtime = "nodejs";
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) { return selectionVisualResponse(request, (await ctx.params).id); }
export const POST = GET;
