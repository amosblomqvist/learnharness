import { z } from "zod";
import { assertNotRestoring, getSyncEngine } from "@/src/server";

export const dynamic = "force-dynamic";

const SyncNowSchema = z.object({
	direction: z.enum(["auto", "push", "pull"]).default("auto"),
});

export async function POST(request: Request) {
	const blocked = assertNotRestoring();
	if (blocked) return blocked;

	let body: unknown = {};
	try {
		const text = await request.text();
		if (text.trim()) body = JSON.parse(text);
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = SyncNowSchema.safeParse(body);
	if (!parsed.success) {
		return Response.json({ error: "Invalid sync direction" }, { status: 400 });
	}

	const result = await getSyncEngine().syncNow({ direction: parsed.data.direction });
	if (!result.ok) {
		return Response.json(
			{ error: result.error, status: result.snapshot },
			{ status: result.status },
		);
	}
	return Response.json({ ok: true, status: result.snapshot });
}
