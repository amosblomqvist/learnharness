import type { PluginFrontendContext, PluginProblemRenderer, PluginQuestionRenderer } from "learnharness-plugin-api";
import { QUESTION_TYPE_ID, PROBLEM_TYPE_ID, type CodingPayload, type CodingQuestionPayload } from "./contract.ts";
import { mountAnswered, mountAnswerEditor, mountSubmissionEditor } from "./editor.ts";
import { createTranslator } from "./i18n.ts";
import { mountTestResult, testResultBadge } from "./result-view.ts";
import { mountModelSolution } from "./solution-view.ts";
import { mountSavedQuestion } from "./question-view.ts";
import { readTestResult, type CodingTestResult } from "./test-result.ts";

type RecordedOutcome = { result: unknown } | { error: string };
function recordedTestResult(outcome: RecordedOutcome, unavailableMessage: string): CodingTestResult {
  const result = "result" in outcome ? readTestResult(outcome.result) : null;
  return result ?? {
    status: "error", exitCode: null, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false,
    message: "error" in outcome ? outcome.error : unavailableMessage,
  };
}
function mountRecordedTests(container: HTMLElement, ctx: PluginFrontendContext, outcome: RecordedOutcome, { signal, headerContainer, footerContainer }: { signal: AbortSignal; headerContainer?: HTMLElement; footerContainer?: HTMLElement }): () => void {
  // Old hosts pass the header or neither slot. Only an accepted host badge
  // suppresses the header while retaining the footer on these cards.
  const legacyBadge = headerContainer || !footerContainer ? { headerContainer } : undefined;
  const unavailable = createTranslator(ctx.i18n).t("tests.unavailable");
  return mountTestResult(footerContainer ?? container, ctx.ui, recordedTestResult(outcome, unavailable), signal, legacyBadge, ctx.i18n);
}

export function activate(ctx: PluginFrontendContext): () => void {
  const tr = createTranslator(ctx.i18n);
  const formatTestBadge = (outcome: Readonly<RecordedOutcome>) =>
    testResultBadge(recordedTestResult(outcome, tr.t("tests.unavailable")), ctx.i18n);
  const unregisterQuestion = ctx.registerQuestionRenderer({
    id: QUESTION_TYPE_ID,
    supportedContractVersions: [1],
    mountAnswerEditor: (container, props) => mountAnswerEditor(container, props, ctx.i18n),
    formatGradingBadge: formatTestBadge,
    mountAnswered(container, props) {
      if (props.signal.aborted) return;
      let questionCleanup: (() => void) | undefined;
      let codeCleanup: (() => void) | undefined;
      let resultCleanup: (() => void) | undefined;
      let solutionCleanup: (() => void) | undefined;
      const dispose = () => {
        try { questionCleanup?.(); }
        finally { try { codeCleanup?.(); } finally { try { resultCleanup?.(); } finally { solutionCleanup?.(); } } }
      };
      try {
        questionCleanup = mountSavedQuestion(container, ctx.ui, props.input.question, props.signal);
        if (props.signal.aborted) return dispose;
        codeCleanup = mountAnswered(container, props, ctx.i18n);
        if (props.grading !== undefined) {
          resultCleanup = mountRecordedTests(container, ctx, props.grading, props);
        }
        solutionCleanup = mountModelSolution(props.footerContainer ?? container, ctx.ui, props.input.payload.modelSolution, props.signal, ctx.i18n);
        return dispose;
      } catch (error) { dispose(); throw error; }
    },
  } satisfies PluginQuestionRenderer<CodingQuestionPayload, string>);
  const unregisterProblem = ctx.registerProblemRenderer({
    id: PROBLEM_TYPE_ID,
    supportedContractVersions: [1],
    mountSubmissionEditor: (container, props) => mountSubmissionEditor(container, props, ctx.i18n),
    formatProcessingBadge: formatTestBadge,
    mountSubmitted(container, props) {
      if (props.signal.aborted) return;
      let codeCleanup: (() => void) | undefined;
      let resultCleanup: (() => void) | undefined;
      const dispose = () => { try { codeCleanup?.(); } finally { resultCleanup?.(); } };
      try {
        codeCleanup = mountAnswered(container, { input: props.input, answer: props.submission, signal: props.signal }, ctx.i18n);
        if (props.processing !== undefined) {
          resultCleanup = mountRecordedTests(container, ctx, props.processing, props);
        }
        return dispose;
      } catch (error) { dispose(); throw error; }
    },
  } satisfies PluginProblemRenderer<CodingPayload, string>);
  return () => { try { unregisterProblem(); } finally { unregisterQuestion(); } };
}
