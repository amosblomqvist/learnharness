import type { PluginConfidenceValue } from "learnharness-plugin-api";
import type { DeclaredTarget } from "../../speech/contract.ts";
import { TARGET_SCHEMA } from "./declare.ts";

interface LessonChoiceOption { label: string; value?: string }

export interface LessonChoicePayload {
  target: DeclaredTarget;
  options: LessonChoiceOption[];
  explanation: string;
  correctAnswer: string;
}

export type LessonChoiceAnswer = { choice: string; confidence: PluginConfidenceValue } | { dontKnow: true };

/** The plugin's part of a lesson question. The host supplies the public question and teaching node. */
export const lessonChoiceQuestionSchema = {
  type: "object",
  properties: {
    target: TARGET_SCHEMA,
    options: {
      type: "array", minItems: 2,
      description: "Two or more answer options. Use one correct option. The app supplies the I don't know choice separately.",
      items: {
        type: "object",
        properties: {
          label: { type: "string", pattern: "\\S", description: "The text the learner sees." },
          value: { type: "string", pattern: "\\S", description: "Optional stable key. The label is the key if omitted." },
        },
        required: ["label"], additionalProperties: false,
      },
    },
    explanation: { type: "string", pattern: "\\S", description: "Why the answer is right, shown only after the learner answers. Write this before correctAnswer." },
    correctAnswer: { type: "string", pattern: "\\S", description: "The key (value or label) of the correct option, not its position. Hidden until the learner answers." },
  },
  required: ["target", "options", "explanation", "correctAnswer"], additionalProperties: false,
} as const;

export const lessonChoiceAnswerSchema = {
  anyOf: [
    {
      type: "object",
      properties: { choice: { type: "string", pattern: "\\S" }, confidence: { enum: [0, 30, 50, 70, 90, 100] } },
      required: ["choice", "confidence"], additionalProperties: false,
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

/** The schema checks shape. Refuse ambiguous keys and answer commitments that cannot be graded. */
export function lessonChoiceProblems(payload: LessonChoicePayload): string[] {
  const problems: string[] = [];
  const keys = new Set<string>();
  for (const [index, option] of payload.options.entries()) {
    const key = lessonChoiceKey(option);
    if (keys.has(key)) problems.push(`options[${index}] repeats the key ${JSON.stringify(key)}.`);
    keys.add(key);
  }
  if (!keys.has(payload.correctAnswer.trim())) problems.push("correctAnswer must match the key of one of this question's options.");
  return problems;
}

export function lessonChoiceAnswerProblems(payload: LessonChoicePayload, answer: LessonChoiceAnswer): string[] {
  return "dontKnow" in answer || payload.options.some(option => lessonChoiceKey(option) === answer.choice)
    ? [] : ["Choose one of this question's options."];
}

/** Called after validation. The learner's confidence belongs to the answer, not the grade. */
export function gradeLessonChoice(payload: LessonChoicePayload, answer: LessonChoiceAnswer): { correct: boolean } | { dontKnow: true } {
  return "dontKnow" in answer ? { dontKnow: true } : { correct: answer.choice === payload.correctAnswer.trim() };
}
