import { antigravityCliGetResponse, antigravityCliPutResponse } from "@/src/server";

export async function GET(request: Request) {
	return antigravityCliGetResponse(request);
}

export async function PUT(request: Request) {
	return antigravityCliPutResponse(request);
}
