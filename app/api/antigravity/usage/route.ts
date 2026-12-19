import { antigravityUsageResponse } from "@/src/server";

/** Invoked only by the explicit provider-settings action. */
export async function POST(request: Request) {
	return antigravityUsageResponse(request);
}
