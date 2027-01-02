import { currentRefresher, saveRefresherResponse } from "@/src/server";

/**
 * GET  /api/refresher → {offer}: the home's current refresher, or null.
 * POST /api/refresher → 204: the learner started, postponed, or stopped it.
 */
export const dynamic = "force-dynamic";

export async function GET(request?: Request) {
	return Response.json({ offer: await currentRefresher(undefined, request?.signal) });
}

export async function POST(request: Request) {
	const body: unknown = await request.json().catch(() => null);
	const result = saveRefresherResponse(body);
	if (result === "stale") return Response.json({ error: "This refresher is no longer available" }, { status: 409 });
	if (result === "invalid") return Response.json({ error: "Invalid refresher response" }, { status: 400 });
	return new Response(null, { status: 204 });
}
