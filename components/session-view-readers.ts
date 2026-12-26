/** Private read-only bridges to the actual mounted input owners; never a second state model. */
import { samePluginQuestionOccurrence, type QuestionData, type PluginSubmissionOccurrence, type PluginSubmissionTarget, type PluginNativeQuestionViewDraft, type PluginSessionViewInput } from "@/src/core";
export interface ViewReaderRef<T> { current: (() => T) | null; changed?(): void }
export interface NativeQuestionViewState {
  question: QuestionData;
  draft: Omit<PluginNativeQuestionViewDraft, "readingThinking">;
}
export type SessionInputViewReader = ViewReaderRef<PluginSessionViewInput>;
function viewOccurrence(input: PluginSessionViewInput): PluginSubmissionOccurrence | undefined {
  switch (input.type) {
    case "text": return undefined;
    case "answer":
    case "plugin-question-answer":
    case "selected-plugin-question-answer": return input.question.occurrence;
    case "thinking":
    case "plugin-problem-submission":
    case "selected-plugin-problem-submission": return input.problem.occurrence;
    case "unavailable": return input.occurrence;
  }
  void (input satisfies never);
}

/** Never let a dock reader from a stale mount retarget a page action. */
export function readViewInput(expected: PluginSubmissionOccurrence | undefined, unreadable: boolean, read: SessionInputViewReader["current"], text: () => Extract<PluginSessionViewInput, { type: "text" }>): PluginSessionViewInput {
  if (!expected && !unreadable) return text();
  const current = read?.();
  const occurrence = current && viewOccurrence(current);
  if (current && expected && occurrence && samePluginQuestionOccurrence(expected, occurrence)) return current;
  return { type: "unavailable", ...(expected ? { occurrence: expected } : {}), expanded: false, revealed: false };
}

export interface SessionViewTargets {
  text: Extract<PluginSubmissionTarget, { type: "text" }>;
  answer(question: QuestionData): Extract<PluginSubmissionTarget, { type: "answer" }> | undefined;
  thinking?: Extract<PluginSubmissionTarget, { type: "thinking" }>;
  pluginQuestion?: Extract<PluginSubmissionTarget, { type: "plugin-question-answer" }>;
  pluginProblem?: Extract<PluginSubmissionTarget, { type: "plugin-problem-submission" }>;
}
