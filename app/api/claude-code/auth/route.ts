import { claudeCodeAuthResponse } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sign-in status and desktop-only sign-in/sign-out through the CLI's own `claude auth` commands. */
export async function GET(request: Request) {
	return claudeCodeAuthResponse(request);
}

export async function POST(request: Request) {
	return claudeCodeAuthResponse(request);
}
