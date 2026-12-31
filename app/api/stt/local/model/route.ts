/** POST starts the explicit model download; DELETE cancels or removes it. */
import { localSttDownloadResponse, localSttRemoveResponse, localSttRequest } from "@/src/server";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
	return localSttRequest(request, localSttDownloadResponse);
}

export function DELETE(request: Request) {
	return localSttRequest(request, localSttRemoveResponse);
}
