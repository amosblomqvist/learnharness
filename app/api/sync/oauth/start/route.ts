import { z } from "zod";
import { getSyncEngine, getSyncProvider } from "@/src/server";

export const dynamic = "force-dynamic";

const StartOAuthSchema = z.object({
	provider: z.enum(["google-drive"]).default("google-drive"),
});

export async function POST(request: Request) {
	let body: unknown = {};
	try {
		const text = await request.text();
		if (text.trim()) body = JSON.parse(text);
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = StartOAuthSchema.safeParse(body);
	if (!parsed.success) {
		return Response.json({ error: "Unsupported sync provider" }, { status: 400 });
	}

	try {
		const provider = getSyncProvider(parsed.data.provider);
		const result = await provider.startOAuthLogin(() =>
			getSyncEngine().handleOAuthConnected(),
		);
		return Response.json(result);
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : String(error) },
			{ status: 400 },
		);
	}
}
