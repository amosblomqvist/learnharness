import { stopVideo } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	const video = stopVideo((await params).id);
	return video ? Response.json({ video }) : Response.json({ error: "Not found." }, { status: 404 });
}
