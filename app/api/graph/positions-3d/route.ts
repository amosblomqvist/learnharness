/**
 * The 3D view's separate layout ledger (data/positions-3d.json).
 *
 *   GET → 200 {positions: {id: {x, y, z}}} (empty object = no ledger yet;
 *         the 3D view then seeds from the 2D positions).
 *   PUT → 200 {positions: {...}} with whatever survived sanitizing
 *         (empty object = nothing written). Never touches the 2D ledger
 *         and never runs a settle — see src/server/commit-positions-3d.ts.
 */
import { commitPositions3D, readPositions3D } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ positions: readPositions3D() });
}

export async function PUT(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "invalid JSON body" }, { status: 400 });
	}
	return Response.json({ positions: commitPositions3D(body) });
}
