/** Where a saved chat can be cut, and what survives the cut. Edit and delete
 * cut right before a learner message; a branch cuts right after a teacher step.
 * Both keep message ids, so anchors, coverage and citations stay valid. */
import type { ChatRecord, PlanTree, SideChatThread } from "./contracts.ts";
import { hasUnresolvedQuestion, needsContinuation, probeHandoffOwed, type LhMessage } from "./native-messages.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import type { LhViewPart } from "./view.ts";

/** The message-owned fields of a cut record. Everything else is the caller's. */
export interface ChatCut {
	messages: LhMessage[];
	tree: PlanTree | undefined;
	sideChats: SideChatThread[];
}

/** Why a message cannot be a cut point. The text is learner-facing. */
export class ChatCutError extends Error {}

/** Learner messages that can be edited or deleted. One sent while the teacher
 * was working sits behind finished tool results: cutting there would owe a new
 * reply, so it is left out. */
export function rewindableMessageIds(messages: readonly LhMessage[]): ReadonlySet<string> {
	const ids = new Set<string>();
	for (const [index, message] of messages.entries()) {
		if (message.role !== "user") continue;
		const kept = messages.slice(0, index);
		if (!needsContinuation(kept) && !probeHandoffOwed(kept)) ids.add(message.id);
	}
	return ids;
}

/** Cut right before one learner message. */
export function rewindCut(record: Pick<ChatRecord, "messages" | "sideChats">, messageId: string): ChatCut {
	if (!rewindableMessageIds(record.messages).has(messageId)) throw new ChatCutError("This message can no longer be changed. Refresh the session.");
	return cutAt(record, record.messages.findIndex((message) => message.id === messageId));
}

/** Cut right after one teacher step, with the results of its own tools. The
 * learner's answer stays out, so a question that ends the step is open again. */
export function branchCut(record: Pick<ChatRecord, "messages" | "sideChats">, messageId: string): ChatCut {
	const { messages } = record;
	const at = messages.findIndex((message) => message.id === messageId && message.role === "assistant");
	if (at < 0) throw new ChatCutError("This reply can no longer be branched. Refresh the session.");
	let end = at + 1;
	while (end < messages.length && belongsToStep(messages[end]!)) end++;
	return cutAt(record, end);
}

function belongsToStep(message: LhMessage): boolean {
	if (message.role === "custom") return message.customType === "plan-block";
	if (message.role !== "toolResult") return false;
	const answer = message.lhQuestionOccurrence !== undefined || (QUESTION_TOOLS as readonly string[]).includes(message.toolName);
	return !answer || message.isError;
}

function cutAt(record: Pick<ChatRecord, "messages" | "sideChats">, end: number): ChatCut {
	const prefix = record.messages.slice(0, end);
	const messages = [...prefix, ...lateJobResults(prefix, record.messages.slice(end))];
	const ids = new Set(messages.map((message) => message.id));
	return {
		messages,
		tree: latestPlan(messages),
		sideChats: (record.sideChats ?? []).filter((thread) => ids.has(thread.anchor.messageId)),
	};
}

/** Background results that landed after the cut for work started before it.
 * The kept history promised them and nothing will deliver them again. They
 * cannot follow an open question: its answer must stay next to its call. */
function lateJobResults(prefix: readonly LhMessage[], dropped: readonly LhMessage[]): LhMessage[] {
	if (hasUnresolvedQuestion(prefix)) return [];
	const calls = toolCallIds(prefix);
	return dropped.filter((message) => {
		if (message.role !== "custom" || (message.customType !== "subagent-steer" && message.customType !== "subagent-abort")) return false;
		const callId = (message.details as { toolCallId?: unknown } | undefined)?.toolCallId;
		return typeof callId === "string" && calls.has(callId);
	});
}

/** Every tool call the teacher made in these messages. */
export function toolCallIds(messages: readonly LhMessage[]): Set<string> {
	return new Set(messages.flatMap((message) => message.role !== "assistant" ? []
		: message.content.flatMap((block) => block.type === "toolCall" ? [block.id] : [])));
}

/** plan_init results carry the whole tree, so the plan at any point is the last one. */
function latestPlan(messages: readonly LhMessage[]): PlanTree | undefined {
	for (const message of messages.toReversed()) {
		if (message.role !== "toolResult" || message.toolName !== "plan_init" || message.isError) continue;
		const details = message.details as { ok?: unknown; tree?: PlanTree } | undefined;
		if (details?.ok === true && details.tree) return details.tree;
	}
	return undefined;
}

/** The teacher step shown just before one position in a rendered reply. */
export function stepBefore(parts: readonly LhViewPart[], index: number): string | undefined {
	return parts.slice(0, index).findLast((part) => part.type === "step-start")?.sourceMessageId;
}

/** "Limits" → "Limits (branch)", then "(branch 2)". A branch of a branch
 * continues the same series instead of stacking suffixes. */
export function branchTitle(title: string, taken: Iterable<string>): string {
	const base = title.replace(/ \(branch(?: \d+)?\)$/, "");
	const used = new Set(taken);
	let candidate = `${base} (branch)`;
	for (let n = 2; used.has(candidate); n++) candidate = `${base} (branch ${n})`;
	return candidate;
}
