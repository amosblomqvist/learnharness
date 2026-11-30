import { runtimeStatus } from "@/src/server";

export const dynamic = "force-dynamic";

/** What the runtime folder holds and how far setup has got. */
export function GET() {
	return Response.json(runtimeStatus());
}
