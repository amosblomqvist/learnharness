/** Selected practice wire shapes. Only host settlement can publish a pose or close. */
import type { LhMessage } from "./native-messages.ts";
import { copyImmutableData } from "./immutable-data.ts";
import { checkPluginSchema } from "./plugin-validation.ts";
import { samePluginQuestionOccurrence, type PluginQuestionOccurrence } from "./plugin-questions.ts";
import { practiceResultOccurrence, readPluginProblemSubmission, validatePluginConcludeInput, type PluginConcludeInput, type PluginProblemSubmission, type PluginSelectedProblemSnapshot } from "./plugin-problems.ts";

export interface SelectedPracticePoseAck {
  readonly occurrence: PluginQuestionOccurrence;
  readonly snapshot: PluginSelectedProblemSnapshot;
}
export interface SelectedPracticeCloseAck {
  readonly protocolVersion: 1;
  readonly problemId: string;
  readonly problem: PluginQuestionOccurrence;
  readonly occurrence: PluginQuestionOccurrence;
  readonly pluginId: string;
  readonly typeId: string;
  readonly contractVersion: number;
  readonly input: PluginConcludeInput;
  /** Includes every admitted attempt to date, in saved order. */
  readonly attemptIds: readonly string[];
}
export interface SelectedPracticeDismissal {
  readonly problemId: string;
  readonly occurrence: PluginQuestionOccurrence;
}
export interface SelectedPracticeAttempt {
  readonly messageId: string;
  readonly messageIndex: number;
  readonly pose: SelectedPracticePoseAck;
  readonly data: PluginProblemSubmission;
}

/** No ordinary same-name or lookalike result can publish a conclusion. */
export function selectedPracticeCloseForCall(messages: readonly LhMessage[], ownerIndex: number, occurrence: PluginQuestionOccurrence,
  pose: SelectedPracticePoseAck, attempts: readonly SelectedPracticeAttempt[]) {
  const resolved = practiceResultOccurrence(messages, ownerIndex, occurrence);
  const close = resolved?.message.lhPracticeClose;
  const { snapshot, occurrence: problem } = pose;
  if (!close || close.protocolVersion !== 1 || close.problemId !== snapshot.problemId || !close.problem || !close.occurrence ||
    !samePluginQuestionOccurrence(close.problem, problem) || !samePluginQuestionOccurrence(close.occurrence, occurrence) ||
    close.pluginId !== snapshot.pluginId || close.typeId !== snapshot.conclude.typeId ||
    close.contractVersion !== snapshot.conclude.contractVersion || occurrence.toolName !== snapshot.conclude.toolName ||
    !Array.isArray(close.attemptIds) || close.attemptIds.length !== attempts.length ||
    attempts.some((attempt, index) => attempt.messageId !== close.attemptIds[index])) return null;
  const input = validatePluginConcludeInput(snapshot.conclude, close.input);
  if (!input) return null;
  const canonical: SelectedPracticeCloseAck = copyImmutableData({ protocolVersion: 1, problemId: close.problemId, problem, occurrence,
    pluginId: close.pluginId, typeId: close.typeId, contractVersion: close.contractVersion, input, attemptIds: attempts.map(attempt => attempt.messageId) });
  return { close: canonical, resultMessageIndex: resolved.index };
}

export function selectedPracticeAttemptOf(message: LhMessage, messageIndex: number, pose: SelectedPracticePoseAck): SelectedPracticeAttempt | null {
  if (message.role !== "custom" || message.customType !== "plugin-problem-submission" || !message.id || !message.lhPracticeAttempt ||
    !samePluginQuestionOccurrence(message.lhPracticeAttempt, pose.occurrence)) return null;
  const submission = readPluginProblemSubmission(message.details);
  const snapshot = pose.snapshot;
  return submission?.problemId === snapshot.problemId && submission.pluginId === snapshot.pluginId && submission.typeId === snapshot.typeId &&
    submission.contractVersion === snapshot.contractVersion && checkPluginSchema(snapshot.submissionSchema, submission.submission)
    ? { messageId: message.id, messageIndex, pose, data: submission } : null;
}
