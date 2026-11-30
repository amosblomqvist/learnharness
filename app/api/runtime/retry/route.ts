import { retryRuntimeSetup, runtimeStatus } from "@/src/server";

export const dynamic = "force-dynamic";

/** Re-runs setup for every piece that is not ready. */
export async function POST() {
	await retryRuntimeSetup();
	return Response.json(runtimeStatus());
}
