import { z } from "zod";
import { assertNotRestoring, getSyncEngine } from "@/src/server";

export const dynamic = "force-dynamic";

const ResolveSchema = z.object({
	choice: z.enum(["use_local", "use_remote"]),
});

export async function POST(request: Request) {
	const blocked = assertNotRestoring();
	if (blocked) return blocked;

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = ResolveSchema.safeParse(body);
	if (!parsed.success) {
		return Response.json({ error: "Invalid resolution choice" }, { status: 400 });
	}

	const result = await getSyncEngine().resolveConflict(parsed.data.choice);
	if (!result.ok) {
		return Response.json(
			{ error: result.error, status: result.snapshot },
			{ status: result.status },
		);
	}
	return Response.json({ ok: true, status: result.snapshot });
}
