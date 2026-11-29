import { practiceWorkImage } from "@/src/server";

export const dynamic = "force-dynamic";

/** A graded problem's work, cropped from the uploaded page. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string; n: string }> }) {
	const { id, n } = await params;
	const image = await practiceWorkImage(id, Number(n));
	if (!image) return Response.json({ error: "Not found." }, { status: 404 });
	return new Response(new Uint8Array(image.bytes), { headers: { "Content-Type": image.mimeType, "Cache-Control": "private, no-cache" } });
}
