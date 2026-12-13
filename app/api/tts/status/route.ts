import { getLocalTtsStatus } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	try {
		const status = await getLocalTtsStatus();
		return Response.json(status, {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : "Failed to inspect local TTS status";
		return Response.json({ error: message }, { status: 500 });
	}
}
