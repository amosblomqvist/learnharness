/** GET /api/stt/local — managed model state, independent of engine selection. */
import { localSttRequest, localSttStatusResponse } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
	return localSttRequest(request, localSttStatusResponse);
}
