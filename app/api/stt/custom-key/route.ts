import { customSttKeyGet, customSttKeyMutation } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
	return customSttKeyGet(request);
}

export function PUT(request: Request) {
	return customSttKeyMutation(request);
}

export function DELETE(request: Request) {
	return customSttKeyMutation(request);
}
