import { storageHealthGetResponse, storageHealthPostResponse } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return storageHealthGetResponse();
}

export async function POST(request: Request) {
	return storageHealthPostResponse(request);
}
