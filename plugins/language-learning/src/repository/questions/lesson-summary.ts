/** The lesson summary card. A plain tool for the teacher of the lesson kinds; the
 * plugin's tool renderer draws the card. It is the tutor's account of the lesson, never evidence, so the transcript
 * builder renders nothing for it. It is refused while a plan step was never reached, unless the learner ended the
 * lesson early, and a lesson has one card. */
import type { ChatRecord } from "learnharness-plugin-api";
import { text } from "./json.ts";

export const SUMMARY_TOOL = "lesson_summary";
export const SUMMARY_LABEL = "Lesson summary";

export type SummaryWord = { form: string; reading?: string; meaning: string };
export type SummaryPattern = { pattern: string; example: string; reading?: string; meaning: string };
export type SummaryInput = { words: SummaryWord[]; patterns: SummaryPattern[]; outcomes: string[]; endedEarly?: boolean };
/** What a shown card's result carries for the renderer: the chat's language, for the play buttons. */
export type SummaryDetails = { language: string };


export const summarySchema = {
  type: "object",
  properties: {
    words: {
      type: "array",
      description: "The new words and fixed phrases this lesson taught, in the order they were taught.",
      items: {
        type: "object",
        properties: {
          form: text("The word or fixed phrase in its normal written form."),
          reading: text("Its pronunciation, such as pinyin with tone marks. Leave it out for a language that needs none."),
          meaning: text("A short meaning, in the language you explain in."),
        },
        required: ["form", "meaning"],
        additionalProperties: false,
      },
    },
    patterns: {
      type: "array",
      description: "Every pattern the lesson discussed.",
      items: {
        type: "object",
        properties: {
          pattern: text("The pattern by its fixed words, with a few words on what it does, such as \"我要 + X: I'd like X\"."),
          example: text("One example sentence with the pattern, in the language being learned."),
          reading: text("The example's pronunciation. Leave it out for a language that needs none."),
          meaning: text("What the example means, in the language you explain in."),
        },
        required: ["pattern", "example", "meaning"],
        additionalProperties: false,
      },
    },
    outcomes: {
      type: "array",
      description: "What the learner can now do, one short sentence each. Only outcomes reached in this lesson.",
      items: { type: "string", pattern: "\\S" },
    },
    endedEarly: { type: "boolean", description: "true when the learner ended the lesson before every step of the plan was reached." },
  },
  required: ["words", "patterns", "outcomes"],
  additionalProperties: false,
} as const;

export const SUMMARY_DESCRIPTION = "Show the lesson summary card. Call it once, at the end of the lesson: after the closing round, or when the learner ends the lesson early. words: the new words and fixed phrases this lesson taught. patterns: every pattern the lesson discussed, each with one example sentence. outcomes: what the learner can now do, in short sentences, only outcomes reached in this lesson (\"Order a bowl of noodles and say if you want it spicy\"). The card is your account of the lesson, never evidence about the learner. It is refused while a step of the plan was never reached, unless endedEarly is true. A lesson has one card; a second call is refused.";

export const unreachedRefusal = (nodes: string) => `These plan steps were never reached: ${nodes}. Teach them first, or set endedEarly to true if the learner ended the lesson early.`;
export const SECOND_CARD = "This lesson already has its summary card. Answer in plain text.";

type Block = { type?: string; id?: unknown; name?: unknown; arguments?: unknown };

/** The plan nodes the saved chat has reached: every node a teaching question call was tagged with. Copied from the
 * app's derivePlanStatusesLh (src/core/contracts/plan.ts), which reads quiz and explain calls and posed plugin
 * questions of the teach variant, in any state; the helper is not part of the plugin API. The app counts the current
 * node apart from the visited ones; here both are reached. */
export function reachedNodes(messages: readonly ChatRecord["messages"][number][]): Set<string> {
  const reached = new Set<string>();
  for (const m of messages) {
    if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
    const questions = (m as { lhQuestions?: Record<string, unknown> }).lhQuestions;
    (m.content as Block[]).forEach((block, index) => {
      if (block.type !== "toolCall") return;
      const annotation = questions?.[String(index)] as { questionId?: unknown; variant?: unknown; input?: { nodeId?: unknown } } | undefined;
      let input: unknown;
      if (annotation !== undefined) {
        // An attempt or an unreadable entry has no posed input: like the app, it moves nothing.
        if (typeof annotation.questionId !== "string" || annotation.variant !== "teach") return;
        input = annotation.input;
      } else if (block.name === "quiz" || block.name === "explain") input = block.arguments;
      else return;
      const nodeId = (input as { nodeId?: unknown } | undefined)?.nodeId;
      if (typeof nodeId === "string") reached.add(nodeId);
    });
  }
  return reached;
}

/** The plan's nodes the chat never reached, in plan order, as "id (title)". None without a plan. */
export function unreachedNodes(record: Pick<ChatRecord, "tree" | "messages"> | null): string[] {
  const nodes = record?.tree?.nodes ?? [];
  if (!nodes.length) return [];
  const reached = reachedNodes(record!.messages);
  return nodes.filter(node => !reached.has(node.id)).map(node => `${node.id} (${node.title})`);
}

/** Whether the saved chat already shows a summary card. */
function hasSummary(messages: readonly ChatRecord["messages"][number][]): boolean {
  return messages.some(m => m.role === "toolResult" && m.toolName === SUMMARY_TOOL && !m.isError);
}

/** The tool for one teacher turn. The turn's own messages are not saved yet, so a card shown earlier in this turn is
 * remembered here. */
export function summaryTool(language: string, read: () => Pick<ChatRecord, "tree" | "messages"> | null) {
  let shown = false;
  return {
    name: SUMMARY_TOOL, label: SUMMARY_LABEL, description: SUMMARY_DESCRIPTION, parameters: summarySchema,
    async execute(_id: string, params: SummaryInput) {
      const record = read();
      if (shown || hasSummary(record?.messages ?? [])) throw new Error(SECOND_CARD);
      if (params.endedEarly !== true) {
        const left = unreachedNodes(record);
        if (left.length) throw new Error(unreachedRefusal(left.join(", ")));
      }
      shown = true;
      const details: SummaryDetails = { language };
      return { content: [{ type: "text" as const, text: "The lesson summary card is shown to the learner." }], details };
    },
  };
}
