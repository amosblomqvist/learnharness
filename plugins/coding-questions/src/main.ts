import type { PluginFrontendContext, PluginProblemRenderer, PluginQuestionRenderer } from "learnharness-plugin-api";
import type { Translate } from "learnharness-plugin-api";
import { QUESTION_TYPE_ID, PROBLEM_TYPE_ID, type CodingPayload, type CodingQuestionPayload } from "./contract.ts";
import { mountAnswered, mountAnswerEditor, mountSubmissionEditor } from "./editor.ts";
import { mountTestResult, testResultBadge } from "./result-view.ts";
import { mountModelSolution } from "./solution-view.ts";
import { mountSavedQuestion } from "./question-view.ts";
import { readTestResult, type CodingTestResult } from "./test-result.ts";
import { enDefault } from "./i18n-defaults.ts";

type RecordedOutcome = { result: unknown } | { error: string };
function recordedTestResult(outcome: RecordedOutcome, t: Translate = enDefault): CodingTestResult {
  const result = "result" in outcome ? readTestResult(outcome.result) : null;
  return result ?? {
    status: "error", exitCode: null, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false,
    message: "error" in outcome ? outcome.error : t("saved.resultUnavailable"),
  };
}
const formatTestBadge = (outcome: Readonly<RecordedOutcome>, t: Translate = enDefault) => testResultBadge(recordedTestResult(outcome, t), t);
function mountRecordedTests(container: HTMLElement, ctx: PluginFrontendContext, outcome: RecordedOutcome, { signal, headerContainer, footerContainer }: { signal: AbortSignal; headerContainer?: HTMLElement; footerContainer?: HTMLElement }, t: Translate = enDefault): () => void {
  // Old hosts pass the header or neither slot. Only an accepted host badge
  // suppresses the header while retaining the footer on these cards.
  const legacyBadge = headerContainer || !footerContainer ? { headerContainer } : undefined;
  return mountTestResult(footerContainer ?? container, ctx.ui, recordedTestResult(outcome, t), signal, legacyBadge, t);
}

export function activate(ctx: PluginFrontendContext): () => void {
  // i18n seam: scope host-provided translations under this plugin's namespace prefix.
  const hostT = typeof ctx?.t === 'function' ? ctx.t : undefined;
  const tr = hostT ? (key: string, values?: Record<string, unknown>) => hostT('pluginCodingQuestions.' + key, values) : enDefault;
  const unregisterQuestion = ctx.registerQuestionRenderer({
    id: QUESTION_TYPE_ID,
    supportedContractVersions: [1],
    mountAnswerEditor: (container, props) => mountAnswerEditor(container, props, tr),
    formatGradingBadge: outcome => formatTestBadge(outcome, tr),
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
        codeCleanup = mountAnswered(container, props, tr);
        if (props.grading !== undefined) {
          resultCleanup = mountRecordedTests(container, ctx, props.grading, props, tr);
        }
        solutionCleanup = mountModelSolution(props.footerContainer ?? container, ctx.ui, props.input.payload.modelSolution, props.signal, tr);
        return dispose;
      } catch (error) { dispose(); throw error; }
    },
  } satisfies PluginQuestionRenderer<CodingQuestionPayload, string>);
  const unregisterProblem = ctx.registerProblemRenderer({
    id: PROBLEM_TYPE_ID,
    supportedContractVersions: [1],
    mountSubmissionEditor: (container, props) => mountSubmissionEditor(container, props, tr),
    formatProcessingBadge: outcome => formatTestBadge(outcome, tr),
    mountSubmitted(container, props) {
      if (props.signal.aborted) return;
      let codeCleanup: (() => void) | undefined;
      let resultCleanup: (() => void) | undefined;
      const dispose = () => { try { codeCleanup?.(); } finally { resultCleanup?.(); } };
      try {
        codeCleanup = mountAnswered(container, { input: props.input, answer: props.submission, signal: props.signal }, tr);
        if (props.processing !== undefined) {
          resultCleanup = mountRecordedTests(container, ctx, props.processing, props, tr);
        }
        return dispose;
      } catch (error) { dispose(); throw error; }
    },
  } satisfies PluginProblemRenderer<CodingPayload, string>);
  return () => { try { unregisterProblem(); } finally { unregisterQuestion(); } };
}
