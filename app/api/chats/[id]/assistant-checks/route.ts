/**
 * The teaching assistant's cards for one session.
 *
 * GET  → 200 { checks }  (dismissed ones left out; `repair` is "queued"
 *        while the note to the teacher waits, "delivered" once it is in the
 *        transcript)
 *      → 404 unknown chat
 * POST { op: "dismiss", id } → 200 { ok: true }
 *      → 409 { code: "repair-queued" } while its note still waits
 * POST { op: "sent", id }    → 200 { ok: true }  (the learner sent the
 *        card's findings to the teacher)
 *      → 400 bad body, 404 unknown chat or check
 *
 * Thin wrapper over the server barrel (the import law).
 */
import { dismissAssistantCheck, listAssistantChecks, markAssistantCheckSent } from "@/src/server";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const checks = listAssistantChecks(id);
	if (!checks) return Response.json({ error: "Unknown chat" }, { status: 404 });
	return Response.json({ checks });
}

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const body = (await request.json().catch(() => null)) as { op?: unknown; id?: unknown } | null;
	if (!body || (body.op !== "dismiss" && body.op !== "sent") || typeof body.id !== "string" || !body.id) {
		return Response.json({ error: "body must be { op: \"dismiss\" | \"sent\", id: string }" }, { status: 400 });
	}
	const outcome = body.op === "dismiss" ? dismissAssistantCheck(id, body.id) : markAssistantCheckSent(id, body.id);
	if (outcome === "not_found") return Response.json({ error: "Unknown chat or check" }, { status: 404 });
	if (outcome === "queued") return Response.json({ error: "The teacher has not been told yet.", code: "repair-queued" }, { status: 409 });
	return Response.json({ ok: true });
}
