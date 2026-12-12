import { communityPluginCatalog } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	return new URL(request.url).searchParams.has("notes")
		? communityPluginCatalog.releaseNotes(id, request)
		: communityPluginCatalog.readme(id, request);
}
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
	return communityPluginCatalog.install((await context.params).id, request);
}
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
	return communityPluginCatalog.uninstall((await context.params).id, request);
}
