import { regenerateSessionName } from "@/src/server";

/** Regenerate the session's name with the Cheap model. Waits for the result. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await params;
	return regenerateSessionName(id);
}
