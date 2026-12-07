import { batchTranscriptionPost } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request, ctx: { params: Promise<{ engine: string }> }) {
	return batchTranscriptionPost(request, (await ctx.params).engine);
}
