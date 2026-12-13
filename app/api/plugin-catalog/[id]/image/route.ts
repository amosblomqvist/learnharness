import { communityPluginCatalog } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
	return communityPluginCatalog.readmeImage((await context.params).id, request);
}
