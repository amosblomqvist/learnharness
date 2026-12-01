import { requestFeature, runtimeStatus } from "@/src/server";

export const dynamic = "force-dynamic";

/** Starts downloading what a feature needs (`{ feature: "videos" | "dictation" | "voice" | "practice" }`;
 *  practice: TeX again, after your own LaTeX was switched back to the download). */
export async function POST(request: Request) {
	let body: unknown;
	try { body = await request.json(); } catch { body = null; }
	const feature = body && typeof body === "object" ? (body as { feature?: unknown }).feature : undefined;
	if (feature !== "videos" && feature !== "dictation" && feature !== "voice" && feature !== "practice") return Response.json({ error: 'feature must be "videos", "dictation", "voice" or "practice"' }, { status: 400 });
	requestFeature(feature);
	return Response.json(runtimeStatus());
}
