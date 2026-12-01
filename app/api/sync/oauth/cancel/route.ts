import { z } from "zod";
import { getSyncProvider } from "@/src/server";

export const dynamic = "force-dynamic";

const CancelOAuthSchema = z.object({
	provider: z.enum(["google-drive"]).default("google-drive"),
	attemptId: z.string().optional(),
});

export async function POST(request: Request) {
	let body: unknown = {};
	try {
		const text = await request.text();
		if (text.trim()) body = JSON.parse(text);
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = CancelOAuthSchema.safeParse(body);
	if (!parsed.success) {
		return Response.json({ error: "Invalid OAuth cancel payload" }, { status: 400 });
	}

	try {
		const provider = getSyncProvider(parsed.data.provider);
		await provider.cancelOAuthLogin(parsed.data.attemptId);
		return Response.json({ ok: true });
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : String(error) },
			{ status: 500 },
		);
	}
}
