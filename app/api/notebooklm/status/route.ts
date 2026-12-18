import { notebookLmClient } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	const status = await notebookLmClient.getStatus();
	return Response.json(status);
}
