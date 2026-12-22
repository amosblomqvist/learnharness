import { uploadResponse } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// This exact route skips Proxy body cloning, NOT its request policy.
export async function POST(request: Request) {
	return uploadResponse(request);
}
