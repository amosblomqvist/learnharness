// Graph pipeline costs only. Dollars are computed at read time, never stored,
// so a catalog update re-prices the whole history.
import { graphCosts } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json(graphCosts());
}
