/** The typed task, a lesson question the learner answers by typing. Two kinds the tutor picks:
 * recall (bring up a word or a part from a cue) and construction (build a new sentence). The answer, the other
 * accepted answers and the reason are committed before posing and shown after answering; the card marks nothing
 * right or wrong: the tutor grades in its next message. The plugin can define only `payload`, so `kind` lives
 * there. Lesson kinds only, never practice. */
import type { PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import { TARGET_SCHEMA } from "./declare.ts";
import type { DeclaredTarget } from "../../speech/contract.ts";

export const TYPED_TYPE_ID = "typed";
const TYPED_LABEL = "Typed task";
const TYPED_PROBE_TOOL = "typed_probe";
const TYPED_TEACH_TOOL = "typed_question";
export const TYPED_PREDICT_TOOL = "typed_prediction";
/** One typed task tests one to three items, like a drill. */
export const MAX_TYPED_TARGET = 3;

const TYPED_KINDS = ["recall", "construction"] as const;
type TypedKind = typeof TYPED_KINDS[number];
/** The card's label by kind. */
export const KIND_LABELS: Record<TypedKind, string> = { recall: "Recall", construction: "Sentence construction" };
/** The code sets the task of a typed answer from its kind; the extractor never judges it. */
export const KIND_TASKS: Record<TypedKind, "cued_recall" | "free_recall"> = { recall: "cued_recall", construction: "free_recall" };

export type TypedPayload = {
  kind: TypedKind;
  target: DeclaredTarget;
  correctAnswer: string;
  alsoAccepted?: string[];
  explanation: string;
};
export type TypedAnswer = { text: string } | { dontKnow: true };

export const typedQuestionSchema = {
  type: "object",
  properties: {
    kind: { enum: [...TYPED_KINDS], description: "recall: bring up a word or a part from a cue (type a meaning, fill a gap). construction: build a new sentence in the language being learned." },
    target: {
      ...TARGET_SCHEMA,
      description: "REQUIRED. The one to 3 words or fixed phrases of the language being learned that this task tests. One entry each: {\"id\": 12} for a saved item (ids come from lookup_items and due_items), or {\"form\": \"碗\"} for a word that isn't saved yet, in its dictionary form. For a word with the letters of a saved item and an unrelated meaning, add its meaning and \"new\": true. To test a pattern, declare the fixed word it depends on (把, 一…就).",
      minItems: 1,
      maxItems: MAX_TYPED_TARGET,
    },
    correctAnswer: { type: "string", pattern: "\\S", description: "Committed before posing: the answer you expect, in full. Shown after the learner answers, as \"The answer\"." },
    alsoAccepted: {
      type: "array",
      description: "Optional. Other answers you would accept, each in full. Shown after the learner answers, as \"Also accepted\".",
      items: { type: "string", pattern: "\\S" },
    },
    explanation: { type: "string", pattern: "\\S", description: "Why the answer is right: the word, the pattern or the order it turns on. Shown after the learner answers, as \"Why\"." },
  },
  required: ["kind", "target", "correctAnswer", "explanation"],
  additionalProperties: false,
} as const;

export const typedAnswerSchema = {
  anyOf: [
    {
      type: "object",
      properties: { text: { type: "string", pattern: "\\S", description: "What the learner typed." } },
      required: ["text"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { dontKnow: { const: true } },
      required: ["dontKnow"],
      additionalProperties: false,
    },
  ],
} as const;

/** Refused outside a language lesson: the tools are offered there only, so this guards a stale or edited call. */
export const TYPED_LESSON_ONLY = "Typed tasks are only available in language lessons.";

const toolDescription = (phase: string) => `Pose one typed task ${phase}: the learner answers by typing. Set payload.kind. "recall": the learner brings up a word or a part from a cue: type what a sentence means, fill a gap. "construction": the learner builds a new sentence in the language being learned, from a situation or a meaning. Write the task in question. Decide the right answer first and commit it in payload.correctAnswer; put other answers you would accept in payload.alsoAccepted and the reason in payload.explanation. They stay hidden until the learner has answered, then the card shows them. The tested words go in payload.target. This tool has no top-level target field. The learner can press "I don't know" instead of typing. You receive the typed text, or dontKnow. The card marks nothing right or wrong: grade the learner's words strictly against your committed answer in your next message. The call ends your turn.`;

/** The kind of a saved payload, or null for a bad shape (an edited record). */
export function typedKind(payload: unknown): TypedKind | null {
  const kind = payload && typeof payload === "object" ? (payload as { kind?: unknown }).kind : undefined;
  return TYPED_KINDS.includes(kind as TypedKind) ? kind as TypedKind : null;
}

/** Whether a saved answer is the "I don't know" press. */
export function isDontKnow(answer: unknown): boolean {
  return !!answer && typeof answer === "object" && (answer as { dontKnow?: unknown }).dontKnow === true;
}

/** Authoring problems the schema cannot express, besides the target (checked by the repository). */
export function typedProblems(payload: TypedPayload): string[] {
  const problems: string[] = [];
  const answer = payload.correctAnswer.trim();
  const seen = new Set<string>([answer]);
  (payload.alsoAccepted ?? []).forEach((other, index) => {
    const key = other.trim();
    if (seen.has(key)) problems.push(`alsoAccepted[${index}] repeats "${key}"; list each other answer once and leave out correctAnswer.`);
    seen.add(key);
  });
  return problems;
}

/** The registration without the hooks that need the plugin's state (see the repository backend). No grading: the
 * tutor grades the typed text itself. */
export const typedDefinition = {
  id: TYPED_TYPE_ID,
  label: TYPED_LABEL,
  contractVersion: 1,
  showThinking: false,
  questionSchema: typedQuestionSchema,
  answerSchema: typedAnswerSchema,
  probe: { toolName: TYPED_PROBE_TOOL, description: toolDescription("while probing the learner") },
  teach: { toolName: TYPED_TEACH_TOOL, description: toolDescription("while teaching") },
} satisfies PluginQuestionTypeDefinition;
