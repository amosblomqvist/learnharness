import { codexCliStatusResponse } from "@/src/server";

export async function GET(request: Request) {
	return codexCliStatusResponse(request);
}
