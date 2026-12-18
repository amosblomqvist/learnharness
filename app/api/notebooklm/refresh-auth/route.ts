import { notebookLmClient } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST() {
	try {
		const message = await notebookLmClient.refreshAuth();
		const status = await notebookLmClient.getStatus();
		return Response.json({ ok: true, message, status });
	} catch (err) {
		return Response.json(
			{ ok: false, error: err instanceof Error ? err.message : String(err) },
			{ status: 500 },
		);
	}
}
