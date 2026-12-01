import { getSyncEngine } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST() {
	try {
		const engine = getSyncEngine();
		await engine.disconnect();
		return Response.json({ ok: true, status: await engine.getStatus() });
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : String(error) },
			{ status: 500 },
		);
	}
}
