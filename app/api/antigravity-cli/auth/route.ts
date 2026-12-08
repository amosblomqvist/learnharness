import { antigravityCliAuthResponse } from "@/src/server";

export async function POST(request: Request) {
	return antigravityCliAuthResponse(request);
}
