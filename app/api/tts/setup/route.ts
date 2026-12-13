import { startKokoroModelSetup, getLocalTtsStatus } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST() {
	try {
		// Kick off background download (idempotent single-flight) and immediately return current status
		void startKokoroModelSetup();
		const status = await getLocalTtsStatus();
		return Response.json(status, {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : "Failed to start Kokoro model download";
		return Response.json({ error: message }, { status: 500 });
	}
}
