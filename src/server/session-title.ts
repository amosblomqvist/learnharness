/**
 * Session titles, server side: the automatic trigger after a settled turn
 * and the Regenerate title action. The call itself lives in
 * agent/subagents/session-title.ts; this module injects the production
 * engine (cheap slot, lowest thinking level the model supports) and turns
 * outcomes into log lines or HTTP responses.
 */

import { createSessionTitler, type SessionTitleOutcome, type SessionTitler } from "../agent/subagents/session-title.ts";
import { resolveRoleEngine } from "./role-engine.ts";
import { stores } from "./stores.ts";

/** "off" is a request: pi's clamp moves it to the lowest level the model supports. */
const productionTitler = createSessionTitler({
	chatStore: stores.chatStore,
	engineFor: (purpose) => resolveRoleEngine("sessionTitle", { purpose, thinkingLevel: "off" }),
});

/** Only a turn that reached a model and ran to its end names the session: a
 *  turn that never dispatched taught nothing, and an interrupted first turn
 *  may hold little more than the first message. */
export function sessionTitleDue(turn: { dispatched: boolean; aborted: boolean }): boolean {
	return turn.dispatched && !turn.aborted;
}

/** The automatic title, after a turn settles. Fire-and-forget: never blocks
 *  or fails the turn. Skipped under tests (scripted chats are fixtures; the
 *  titler is tested directly with faux engines). A refusal (no key, no model,
 *  background use off) is a silent skip and the next settled turn tries again. */
export function triggerSessionTitle(chatId: string, turn: { dispatched: boolean; aborted: boolean }, titler: SessionTitler = productionTitler): void {
	if (process.env.NODE_ENV === "test" || !sessionTitleDue(turn)) return;
	// Off the settle path: the record read can be large (image snapshots).
	setImmediate(() => {
		void titler.run(chatId, "auto").then((outcome) => {
			if (outcome.status === "refused") console.info(`[chat ${chatId}] session title skipped — ${JSON.stringify(outcome.refusal.body)}`);
		}).catch((error) => {
			if ((error as { name?: string }).name === "AbortError") return;
			console.error(`[chat ${chatId}] session title failed:`, error);
		});
	});
}

/** Regenerate title: any session, the learner waiting. 200 {title}, or the
 *  status the failure maps to (see the route). */
export async function regenerateSessionTitle(chatId: string, titler: SessionTitler = productionTitler): Promise<Response> {
	let outcome: SessionTitleOutcome;
	try {
		outcome = await titler.run(chatId, "manual");
	} catch (error) {
		if ((error as { name?: string }).name === "AbortError") return Response.json({ error: "Not found" }, { status: 404 }); // deleted mid-run
		console.error(`[chat ${chatId}] regenerate title failed:`, error);
		return Response.json({ error: "Could not generate a title.", code: "title_failed" }, { status: 502 });
	}
	switch (outcome.status) {
		case "written": return Response.json({ title: outcome.title });
		case "gone": return Response.json({ error: "Not found" }, { status: 404 });
		case "superseded": return Response.json({ error: "The title changed while a new one was being generated.", code: "title_changed" }, { status: 409 });
		case "unusable": return Response.json({ error: "The model did not return a usable title.", code: "title_unusable" }, { status: 502 });
		case "refused": return Response.json(outcome.refusal.body, { status: outcome.refusal.status });
		case "skipped": return Response.json({ error: "This session has no conversation to name yet.", code: "nothing_to_title" }, { status: 409 });
	}
}
