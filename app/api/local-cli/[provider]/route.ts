import { localCliResponse } from "@/src/server";

export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ provider: string }> }) {
	return localCliResponse(request, (await context.params).provider);
}
export async function PUT(request: Request, context: { params: Promise<{ provider: string }> }) {
	return localCliResponse(request, (await context.params).provider);
}
