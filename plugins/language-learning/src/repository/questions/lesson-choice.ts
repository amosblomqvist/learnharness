/** The multiple-choice lesson question: the host's quiz cannot carry the words a question tests, so the language
 * lessons have their own. */
import type { PluginConfidenceValue, PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import type { DeclaredTarget } from "../../speech/contract.ts";
import { TARGET_SCHEMA } from "./declare.ts";
import { GRADED_OPTION_LETTERS, optionResult } from "../../option-order.ts";

interface LessonChoiceOption { label: string; value?: string }

export interface LessonChoicePayload {
  target: DeclaredTarget;
  options: LessonChoiceOption[];
  explanation: string;
  correctAnswer: string | string[];
  multiSelect?: boolean;
}

export type LessonChoiceAnswer = { choices: string[]; confidence: PluginConfidenceValue } | { dontKnow: true };

/** The plugin's part of a lesson question. The host supplies the public question and teaching node. */
export const lessonChoiceQuestionSchema = {
  type: "object",
  properties: {
    target: TARGET_SCHEMA,
    options: {
      type: "array", minItems: 2,
      description: "Two or more answer options. The app supplies the I don't know choice separately.",
      items: {
        type: "object",
        properties: {
          label: { type: "string", pattern: "\\S", description: "The text the learner sees." },
          value: { type: "string", pattern: "\\S", description: "Optional stable key. The label is the key if omitted." },
        },
        required: ["label"], additionalProperties: false,
      },
    },
    multiSelect: { type: "boolean", description: "True when more than one option is correct and the learner must pick all of them." },
    explanation: { type: "string", pattern: "\\S", description: "Why the answer is right, shown only after the learner answers. Write this before correctAnswer." },
    correctAnswer: {
      anyOf: [{ type: "string", pattern: "\\S" }, { type: "array", minItems: 1, items: { type: "string", pattern: "\\S" } }],
      description: "The key (value or label) of the correct option, not its position; with multiSelect, the list of every correct key. Hidden until the learner answers.",
    },
  },
  required: ["target", "options", "explanation", "correctAnswer"], additionalProperties: false,
} as const;

export const lessonChoiceAnswerSchema = {
  anyOf: [
    {
      type: "object",
      properties: {
        choices: { type: "array", minItems: 1, items: { type: "string", pattern: "\\S" } },
        confidence: { enum: [0, 30, 50, 70, 90, 100] },
      },
      required: ["choices", "confidence"], additionalProperties: false,
    },
    {
      type: "object", properties: { dontKnow: { const: true } },
      required: ["dontKnow"], additionalProperties: false,
    },
  ],
} as const;

export function lessonChoiceKey(option: LessonChoiceOption): string {
  return (option.value ?? option.label).trim();
}

/** The keys of the correct options. */
export function lessonChoiceCorrect(payload: Pick<LessonChoicePayload, "correctAnswer">): string[] {
  return [payload.correctAnswer].flat().map(key => key.trim());
}

/** The schema checks shape. Refuse ambiguous keys and answer commitments that cannot be graded. */
export function lessonChoiceProblems(payload: LessonChoicePayload): string[] {
  const problems: string[] = [];
  const keys = new Set<string>();
  for (const [index, option] of payload.options.entries()) {
    const key = lessonChoiceKey(option);
    if (keys.has(key)) problems.push(`options[${index}] repeats the key ${JSON.stringify(key)}.`);
    keys.add(key);
  }
  const correct = lessonChoiceCorrect(payload);
  if (correct.some(key => !keys.has(key))) problems.push("correctAnswer must match the key of one of this question's options.");
  if (new Set(correct).size !== correct.length) problems.push("correctAnswer lists a key twice.");
  if (!payload.multiSelect && correct.length > 1) problems.push("More than one correct answer needs multiSelect: true.");
  return problems;
}

export function lessonChoiceAnswerProblems(payload: LessonChoicePayload, answer: LessonChoiceAnswer): string[] {
  if ("dontKnow" in answer) return [];
  const keys = new Set(payload.options.map(lessonChoiceKey));
  if (answer.choices.some(choice => !keys.has(choice)) || new Set(answer.choices).size !== answer.choices.length) return ["Choose from this question's options."];
  return !payload.multiSelect && answer.choices.length > 1 ? ["Choose one option."] : [];
}

/** Called after validation. The learner's confidence belongs to the answer, not the grade. A multi-select answer is
 * right only when it is exactly the correct set. */
export function gradeLessonChoice(payload: LessonChoicePayload, answer: LessonChoiceAnswer, questionId?: string) {
  const display = payload.multiSelect ? {} : optionResult(payload.options, questionId, lessonChoiceKey, "choices" in answer ? answer.choices[0] : undefined);
  if ("dontKnow" in answer) return { dontKnow: true as const, ...display };
  const correct = lessonChoiceCorrect(payload);
  return { correct: answer.choices.length === correct.length && correct.every(key => answer.choices.includes(key)), ...display };
}

export const CHOICE_TYPE_ID = "choice";
export const CHOICE_PROBE_TOOL = "choice_probe";
export const CHOICE_TEACH_TOOL = "choice_question";
export const CHOICE_PREDICT_TOOL = "choice_prediction";
export const CHOICE_LABEL = "Quiz";
export const CHOICE_PREDICT_LABEL = "Prediction";
export const CHOICE_LESSON_ONLY = "These questions are only available in language lessons.";

const toolDescription = (phase: string) => `Pose one multiple-choice question ${phase}. Write the question in question. The learner picks from payload.options, one option, or several with payload.multiSelect true; the app adds "I don't know", so never add your own. The card marks the pick right or wrong, then shows the correct answer and payload.explanation. Write payload.explanation before payload.correctAnswer: reason first, then commit. The tested words go in payload.target. You receive the picked options, whether they are correct and the learner's confidence, or dontKnow. The call ends your turn. ${GRADED_OPTION_LETTERS}`;

/** The registration without the hooks that need the plugin's state (see the repository backend). */
export const choiceDefinition = {
  id: CHOICE_TYPE_ID,
  label: CHOICE_LABEL,
  contractVersion: 1,
  showThinking: true,
  questionSchema: lessonChoiceQuestionSchema,
  answerSchema: lessonChoiceAnswerSchema,
  probe: { toolName: CHOICE_PROBE_TOOL, description: toolDescription("while probing the learner") },
  teach: { toolName: CHOICE_TEACH_TOOL, description: toolDescription("while teaching") },
} satisfies PluginQuestionTypeDefinition;
