/**
 * The teaching assistant, server side: the trigger after a settled turn, the
 * render-failure intake, and the production wiring of the checker
 * (agent/subagents/assistant-checker.ts) to the role engine, turn liveness
 * and the wake pipeline.
 */

import { ASSISTANT_CHECK_GRACE_MS, abortAssistantCheck, createAssistantChecker } from "../agent/subagents/assistant-checker.ts";
import type { AssistantCheckView, RenderFailure } from "../core/assistant-check.ts";
import type { ChatKind } from "../core/contracts/chat.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { automaticFollowUpAllowed, deliverJobResult } from "./jobs.ts";
import { resolveRoleEngine } from "./role-engine.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

const checker = createAssistantChecker({
	chatStore: stores.chatStore,
	// The slot's (or the override's) own thinking level: a check reads and judges.
	engineFor: () => resolveRoleEngine("teachingAssistant", { purpose: "background" }),
	isTurnRunning,
	automaticAllowed: (chatId) => automaticFollowUpAllowed(chatId),
	deliver: (steer) => deliverJobResult(steer),
});

/** Teaching and practice turns that reached a model and were not interrupted
 *  are checked; an intake interview is not. */
export function assistantCheckDue(turn: { dispatched: boolean; aborted: boolean; kind: ChatKind | undefined }): boolean {
	return turn.dispatched && !turn.aborted && turn.kind !== "intake";
}

/** The check after a turn settles. Fire-and-forget: never blocks or fails
 *  the turn. Skipped under tests (scripted chats are fixtures; the checker
 *  is tested directly with scripted runs). `messages` are the turn's own. */
// The checker's first step is a timer, so nothing here runs on the settle path.
export function triggerAssistantCheck(chatId: string, turn: { dispatched: boolean; aborted: boolean; kind: ChatKind | undefined; messages: readonly LhMessage[] }): void {
	if (process.env.NODE_ENV === "test" || !assistantCheckDue(turn)) return;
	const turnIds = turn.messages.map((message) => message.id);
	// Off the settle path (the record read can be large), and after a short
	// wait for blocks the browser was still rendering when the turn ended.
	void checker.turnSettled(chatId, turnIds, ASSISTANT_CHECK_GRACE_MS);
}

/** POST /api/chats/:id/render-failures: the learner's app could not render
 *  these. False when the session is unknown. */
export function noteRenderFailures(chatId: string, failures: readonly RenderFailure[]): boolean {
	const record = stores.chatStore.getChat(chatId);
	if (!record) return false;
	if (record.kind !== "intake") void checker.renderFailures(chatId, failures);
	return true;
}

/** Before a turn's agent registers: any note that never reached the
 *  transcript joins the wake pipeline's queue again and rides this run. */
export function restoreAssistantRepairs(chatId: string): void {
	try { checker.restoreRepairs(chatId); }
	catch (error) { console.error(`[chat ${chatId}] teaching assistant note restore failed:`, error); }
}

export function listAssistantChecks(chatId: string): AssistantCheckView[] | null {
	return checker.list(chatId);
}

export function dismissAssistantCheck(chatId: string, checkId: string): "ok" | "queued" | "not_found" {
	return checker.dismiss(chatId, checkId);
}

export function markAssistantCheckSent(chatId: string, checkId: string): "ok" | "not_found" {
	return checker.markSent(chatId, checkId);
}

export { abortAssistantCheck };
