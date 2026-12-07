import { studyScheduleGetResponse, studySchedulePostResponse, studySchedulePutResponse } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return studyScheduleGetResponse();
}

export async function PUT(request: Request) {
	return studySchedulePutResponse(request);
}

export async function POST(request: Request) {
	return studySchedulePostResponse(request);
}
