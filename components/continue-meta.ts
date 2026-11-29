import type { ChatListItem, PracticeSummary } from "@/src/core";

/** The Continue row's state line: only when it says something useful. */
export function continueMeta(chat: Pick<ChatListItem, "busy" | "compacting" | "pendingQuestion" | "pendingProblem">): string {
	if (chat.busy || chat.compacting) return "Working";
	if (chat.pendingQuestion) return "Waiting for your answer";
	if (chat.pendingProblem) return "Problem waiting";
	return "";
}

/** A quiz or exam's Continue line. Graded sets are done, so they are not continued. */
export function practiceContinueMeta(s: Pick<PracticeSummary, "status" | "kind">): string | null {
	if (s.status === "generating") return "Writing problems";
	if (s.status === "grading") return "Grading";
	if (s.status === "failed") return "Needs another try";
	if (s.status === "ready") return s.kind === "exam" ? "Exam to hand in" : "Quiz to hand in";
	return null;
}
