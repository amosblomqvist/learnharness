/** GET /api/stt/local — managed model state, independent of engine selection. */
import { localSttStatusResponse } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET() {
	return localSttStatusResponse();
}
