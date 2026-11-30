import type { ChatListItem, PracticeSummary, VideoSummary } from "@/src/core";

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

/** A video's Continue line. Finished videos are done, so they are not continued. */
export function videoContinueMeta(v: Pick<VideoSummary, "status" | "progress">): string | null {
	switch (v.status) {
		case "writing": return "Writing the script";
		case "review": return "Script to review";
		case "queued": return "Waiting to render";
		case "making": return v.progress ?? "Making";
		case "failed": return "Needs another try";
		case "stopped": return "Stopped";
		case "ready": return null;
	}
}
