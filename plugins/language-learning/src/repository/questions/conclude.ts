/** The plugin's own conclusion tool, paired with every practice problem type in the practice kinds. Its fields are the
 * ones the practice tutor and the extractor work with; `statement`, which the host shows the learner, is the verdict. */
import type { PluginBackendContext } from "learnharness-plugin-api";

export const CONCLUDE_TYPE_ID = "conclude";
export const CONCLUDE_TOOL = "conclude_question";

/** How a question can end. A dismissal is the learner's and never comes through the tool. */
export const OUTCOMES = ["solved", "solvedWithHints", "movedOn", "surrendered"] as const;
export type Outcome = typeof OUTCOMES[number];
const RUNGS = ["R0", "R1", "R2", "R3", "R4", "R5"] as const;
const MISS_CLASSES = ["cue", "discrimination", "execution", "careless", "structural"] as const;

export type ConcludePayload = { outcome: Outcome; rung: typeof RUNGS[number] | null; missClass: typeof MISS_CLASSES[number] | null; retest: boolean };

export const concludeDefinition = {
  id: CONCLUDE_TYPE_ID,
  label: "Conclusion",
  contractVersion: 1,
  tool: {
    toolName: CONCLUDE_TOOL,
    description: "Close the open question: record its outcome and verdict, and show the learner its committed modelSolution. "
      + "`statement` is the verdict the learner reads, in plain words: what was credited and where it broke. "
      + "After the result, say your closing words about the learner's work if useful, then END YOUR TURN: no further tool calls. "
      + "The next question is never posed here: it waits for the learner's explicit go-ahead (a *Next problem* message, or their own words asking for the next one). "
      + "Between questions, answer their questions about the concluded one. Nothing may be concluded unless a question is open.",
  },
  conclusionSchema: {
    type: "object",
    properties: {
      outcome: { enum: [...OUTCOMES], description: "REQUIRED: solved, solvedWithHints, movedOn or surrendered, bare words, no quotes." },
      rung: { anyOf: [{ enum: [...RUNGS] }, { type: "null" }], description: "REQUIRED: the hint-ladder rung the question needed, R0 through R5, or null when no hint was given." },
      missClass: { anyOf: [{ enum: [...MISS_CLASSES] }, { type: "null" }], description: "REQUIRED: the miss classification, cue, discrimination, execution, careless or structural, or null when there was no miss." },
      retest: { type: "boolean", description: "REQUIRED: true marks the question for a fresh-surface retest before the session ends." },
    },
    required: ["outcome", "rung", "missClass", "retest"],
    additionalProperties: false,
  },
} as unknown as Parameters<PluginBackendContext["registerConcludeType"]>[0];
