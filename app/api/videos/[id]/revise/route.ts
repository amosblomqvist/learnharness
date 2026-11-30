import { reviseScript } from "@/src/server";

export const dynamic = "force-dynamic";

/** Ask for changes: { feedback }. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	let body: { feedback?: unknown } = {};
	try { body = await request.json(); } catch { /* empty */ }
	if (typeof body.feedback !== "string" || !body.feedback.trim()) return Response.json({ error: "Say what to change." }, { status: 400 });
	const video = reviseScript((await params).id, body.feedback);
	return video ? Response.json({ video }) : Response.json({ error: "Not found." }, { status: 404 });
}
