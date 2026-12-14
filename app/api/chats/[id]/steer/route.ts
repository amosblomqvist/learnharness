// POST /api/chats/[id]/steer — the composer's mid-turn steering rail
// (owner arc 2026-10-03). The learner's message for a RUNNING turn rides
// pi's steering queue: drained at the next response boundary INSIDE the
// same run (agent.steer + steeringMode "all"), forwarded verbatim on the
// live stream (the client upserts the card by the client-minted id), and
// persisted by the turn's own settlement.
//
// This is steering, NOT follow-ups: the route never starts a turn and
// never extends an ended one. No live turn → 409 and the client falls
// back to a plain text send (the settle race). Stranding safety: the
// registry copy survives a question termination or abort and rides the
// chat's next run.
import { ChatInputError, parseUserSteerInput } from "@/src/core";
import { chatInputErrorText, getChat, prepareAndSteerChat, serverLocale, serverTranslate } from "@/src/server";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const locale = serverLocale();
	const { id } = await ctx.params;
	if (!getChat(id)) return Response.json({ error: serverTranslate(locale, "serverErrors.unknownChatLower") }, { status: 404 });
	let body: { input?: unknown } | null;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: serverTranslate(locale, "serverErrors.invalidJsonBody") }, { status: 400 });
	}
	let input;
	try {
		input = parseUserSteerInput(body?.input);
	} catch (err) {
		if (err instanceof ChatInputError) return Response.json({ error: chatInputErrorText(err, locale) }, { status: 400 });
		throw err;
	}
	try {
		const result = await prepareAndSteerChat(id, input);
		if (result === "stale") return Response.json({ code: "submission-stale", error: serverTranslate(locale, "serverErrors.liveSubmissionTargetChanged") }, { status: 412 });
		if (result === "settled") return Response.json({ error: serverTranslate(locale, "serverErrors.noLiveTurnToSteer") }, { status: 409 });
		return Response.json({ ok: true });
	} catch (err) {
		if (err instanceof ChatInputError) return Response.json({ error: chatInputErrorText(err, locale) }, { status: 400 });
		throw err;
	}
}
