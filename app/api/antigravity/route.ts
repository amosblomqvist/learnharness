import { antigravityInstallationResponse, antigravitySignInResponse } from "@/src/server";

/** Installation/version plus sign-in state; never reads the token or makes a model request. */
export async function GET(request: Request) {
	return antigravityInstallationResponse(request);
}

/** Drives the in-app Google sign-in: agy prints the link and receives the pasted code. */
export async function POST(request: Request) {
	return antigravitySignInResponse(request);
}
