import type { ChatListItem } from "@/src/core";

/** The Continue row's state line: only when it says something useful. */
export function continueMeta(chat: Pick<ChatListItem, "busy" | "compacting" | "pendingQuestion" | "pendingProblem">): string {
	if (chat.busy || chat.compacting) return "Working";
	if (chat.pendingQuestion) return "Waiting for your answer";
	if (chat.pendingProblem) return "Problem waiting";
	return "";
}
