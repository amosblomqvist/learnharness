import { currentRefresher, saveRefresherResponse } from "@/src/server";

/**
 * GET  /api/refresher → {offer}: the home's current refresher, or null.
 * POST /api/refresher → 204: the learner started, postponed, or stopped it.
 */
export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ offer: currentRefresher() });
}

export async function POST(request: Request) {
	const body: unknown = await request.json().catch(() => null);
	if (!saveRefresherResponse(body)) return Response.json({ error: "Invalid refresher response" }, { status: 400 });
	return new Response(null, { status: 204 });
}
