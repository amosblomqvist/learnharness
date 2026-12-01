import { makeShortFrom } from "@/src/server";

export const dynamic = "force-dynamic";

/** Make a short from this video. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	const video = makeShortFrom((await params).id);
	if (video && "error" in video) return Response.json({ error: video.error }, { status: 409 });
	return video ? Response.json({ video }, { status: 201 }) : Response.json({ error: "Not found." }, { status: 404 });
}
