/** POST starts the explicit model download; DELETE cancels or removes it. */
import { localSttDownloadResponse, localSttRemoveResponse } from "@/src/server";

export const dynamic = "force-dynamic";

export function POST() {
	return localSttDownloadResponse();
}

export function DELETE() {
	return localSttRemoveResponse();
}
