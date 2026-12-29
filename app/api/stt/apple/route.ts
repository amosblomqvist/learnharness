/** GET /api/stt/apple — whether Apple Speech runs here, its language and model state. */
import { appleSttStatusResponse } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET() {
	return appleSttStatusResponse();
}
