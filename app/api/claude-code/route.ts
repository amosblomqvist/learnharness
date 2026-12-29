import { claudeCodeInstallationResponse } from "@/src/server";

/** Installation, version, and account source; never makes a model request. */
export async function GET(request: Request) {
	return claudeCodeInstallationResponse(request);
}
