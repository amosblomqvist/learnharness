import { videoToolsStatus } from "@/src/server";

export const dynamic = "force-dynamic";

/** Is the video toolchain installed? Missing pieces come with install lines. */
export async function GET() {
	return Response.json(await videoToolsStatus());
}
