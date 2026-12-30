import type { PluginBackendContext, Translate } from "learnharness-plugin-api";
import { definition, instructions, practiceInstructions, problemDefinition, readTests } from "./contract.ts";
import { runTests } from "./runner.ts";
import { enDefault } from "./i18n-defaults.ts";

export function activate(ctx: PluginBackendContext): () => void {
  // i18n seam: scope host-provided translations under this plugin's namespace prefix.
  const hostT = typeof ctx?.t === 'function' ? ctx.t : undefined;
  const tr = hostT ? (key: string, values?: Record<string, unknown>) => hostT('pluginCodingQuestions.' + key, values) : enDefault;
  const unregisterQuestion = ctx.registerQuestionType({
    ...definition,
    label: tr("labels.codingQuestion"),
    gradeAnswer(context) {
      if (typeof context.answer !== "string") throw new Error(tr("errors.answersMustBeStrings"));
      return runTests({
        dataDirectory: ctx.dataDirectory,
        questionId: context.questionId,
        answer: context.answer,
        tests: readTests(context.input.payload, tr),
        signal: context.signal,
        t: tr,
      });
    },
  });
  const unregisterProblem = ctx.registerProblemType({
    ...problemDefinition,
    label: tr("labels.codingProblem"),
    processSubmission(context) {
      if (typeof context.submission !== "string") throw new Error(tr("errors.submissionsMustBeStrings"));
      return runTests({
        dataDirectory: ctx.dataDirectory,
        questionId: context.problemId,
        answer: context.submission,
        tests: readTests(context.input.payload, tr),
        signal: context.signal,
        t: tr,
      });
    },
  });
  const unregisterPracticeInstructions = ctx.registerInstructions({ agents: ["practice"], text: practiceInstructions });
  const unregisterInstructions = ctx.registerInstructions({ agents: ["teacher"], text: instructions });
  return () => {
    unregisterInstructions();
    unregisterPracticeInstructions();
    unregisterProblem();
    unregisterQuestion();
  };
}
