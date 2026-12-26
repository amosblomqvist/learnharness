/** What the host saves of a practice question in a chat: the accepted pose, and how the question ended. Both are read
 * from what the host stamped on the saved messages, never from a tool's name or arguments. */
import type { ChatRecord } from "learnharness-plugin-api";

type Message = ChatRecord["messages"][number];

/** An accepted pose, as saved with its tool result. */
export type ProblemSnapshot = { problemId?: unknown; typeId?: unknown; input?: { statement?: unknown; payload?: unknown } };

/** How a question ended: the tutor's accepted conclusion, or the learner's dismissal. */
export type PracticeClose = { problemId: string; outcome: unknown; verdict?: unknown; rung?: unknown; missClass?: unknown };

/** The pose saved on this message, if it is one. */
export function problemSnapshot(message: Message | undefined): ProblemSnapshot | undefined {
  return (message as { lhPracticePose?: { snapshot?: ProblemSnapshot } } | undefined)?.lhPracticePose?.snapshot;
}

/** The end of a question that this message saves, or null. */
export function practiceClose(message: Message): PracticeClose | null {
  if (message.role === "custom") {
    if (message.customType !== "selected-practice-dismissed") return null;
    const problemId = (message.details as { problemId?: unknown } | null)?.problemId;
    return typeof problemId === "string" ? { problemId, outcome: "dismissed" } : null;
  }
  const close = (message as { lhPracticeClose?: { problemId?: unknown; input?: { statement?: unknown; payload?: unknown } } }).lhPracticeClose;
  if (!close || typeof close.problemId !== "string") return null;
  const payload = (close.input?.payload ?? {}) as { outcome?: unknown; rung?: unknown; missClass?: unknown };
  return { problemId: close.problemId, outcome: payload.outcome, verdict: close.input?.statement, rung: payload.rung, missClass: payload.missClass };
}
