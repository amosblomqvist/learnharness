// GENERATED FILE - do not hand-edit. Mirrors messages/en.json pluginCodingQuestions.*
// byte-for-byte as the local EN fallback (inc-14 Option A). Drift-guard tests pin
// both sides. One shared map covers EVERY key so transitive fallback chains
// (e.g. main -> result-view -> disclosure) can never leak raw keys when a fixture omits ctx.t.
import type { Translate } from "learnharness-plugin-api";

/** Local EN fallback: interpolation semantics mirror src/core/i18n.ts translateIn
 *  exactly (absent values keep the placeholder; no values returns verbatim). */
export const enDefault: Translate = (key, values) => {
  const templates: Record<string, string> = {
    // labels
    "labels.codingQuestion": "Coding question",
    "labels.codingProblem": "Coding problem",
    // badges
    "badges.testsPassed": "Tests passed",
    "badges.testsFailed": "Tests failed",
    "badges.couldNotRunTests": "Could not run tests",
    // disclosures
    "disclosures.testOutput": "Test output",
    "disclosures.hideTestOutput": "Hide test output",
    "disclosures.modelSolution": "Model solution",
    "disclosures.hideModelSolution": "Hide model solution",
    // editor
    "editor.codeAnswer": "Code answer",
    "editor.submittedCode": "Submitted code",
    "editor.plainText": "Plain text",
    "editor.loadingHighlighting": "Loading highlighting…",
    // diagnostics
    "diagnostics.syntaxProblem": "Syntax problem.",
    // results
    "results.truncatedAtLimit": "{label} truncated at 64 KiB.",
    // errors
    "errors.answersMustBeStrings": "Coding answers must be strings.",
    "errors.submissionsMustBeStrings": "Coding submissions must be strings.",
    // contract
    "contract.payloadUnavailable": "Coding question payload is unavailable.",
    "contract.recipeUnavailable": "Coding question test recipe is unavailable.",
    "contract.recipeInvalid": "Coding question test recipe is invalid.",
    // runner
    "runner.aborted": "Test run aborted",
    "runner.launchFailed": "Could not launch test process: {detail}",
    "runner.timeoutExceeded": "Test process exceeded the 30 second timeout",
    "runner.signalTerminated": "Test process terminated by signal {signal}",
    "runner.noExitCode": "Test process exited without an exit code",
    "runner.unsafeQuestionId": "questionId must be a single safe path segment",
    // saved
    "saved.resultUnavailable": "Saved test result is unavailable.",
  };
  const tpl = templates[key];
  if (tpl === undefined) return key;
  if (!values) return tpl;
  return tpl.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = values[name];
    return value === undefined ? whole : String(value);
  });
};
