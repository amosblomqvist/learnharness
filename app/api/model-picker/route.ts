import { modelPickerResponse } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	return modelPickerResponse(request);
}

export async function PUT(request: Request) {
	return modelPickerResponse(request);
}

export async function POST(request: Request) {
	return modelPickerResponse(request);
}
