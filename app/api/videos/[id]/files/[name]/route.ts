import { videoFileResponse } from "@/src/server";

export const dynamic = "force-dynamic";

/** A video's outputs (Range-aware), its captions as .vtt, and its layout frames. ?download=1 saves it. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; name: string }> }) {
	const { id, name } = await params;
	return videoFileResponse(id, name, request.headers.get("range"), new URL(request.url).searchParams.has("download"));
}
