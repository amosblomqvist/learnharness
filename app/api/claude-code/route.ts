import { claudeCodeInstallationResponse } from "@/src/server";

/** Installation/version only; never makes a model request. Sign-in status is ./auth. */
export async function GET(request: Request) {
	return claudeCodeInstallationResponse(request);
}
