import { antigravityBrowserResponse } from "@/src/server";

/** One-use redirect to Google's Antigravity sign-in page. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
	return antigravityBrowserResponse(request);
}
export async function POST(request: Request) {
	return antigravityBrowserResponse(request);
}
