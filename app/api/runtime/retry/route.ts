import { retryRuntimeSetup, runtimeStatus } from "@/src/server";

export const dynamic = "force-dynamic";

/** Re-runs setup for every piece that is not ready. */
export function POST() {
	retryRuntimeSetup();
	return Response.json(runtimeStatus());
}
