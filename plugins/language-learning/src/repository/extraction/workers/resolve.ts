/** Decide whether a new item is one of the saved items with its letters or that look like it, or new. The strong
 * model, else the auditor. */
import type { PluginWorkerDefinition } from "learnharness-plugin-api";
import { WORD_TEST } from "../../words/word-identity.ts";

export const RESOLVE_ID = "resolve-v1";

/** Why a saved item was found for a new one. */
type ResolveWhy = "accent" | "shared words" | "shared word" | "known spelling" | "same letters" | "declared" | "listed";
/** A candidate shows its fetched pronunciations, when it has any, as a hint. */
export interface ResolveCandidate { id: number; form: string; kind: string; meaning: string; why: ResolveWhy; pronunciations?: { pronunciation: string; meaning: string }[] }
export interface ResolveInput {
  language: string;
  items: { index: number; kind: string; form: string; meaning: string; quote: string; candidates: ResolveCandidate[] }[];
  /** The saved words the batch's questions declared ("declared") and the other saved words the
   * background check was given ("listed"), once per call. Any item may be one of them. */
  listed: ResolveCandidate[];
}
export interface ResolveResult { decisions: { index: number; match: number | "new" }[] }

export const RESOLVE_INSTRUCTIONS = `You keep a learner's vocabulary records free of duplicates. You never talk to the learner.

Each new item comes with its meaning, the learner's quote, and saved records that may be the same item, each with its meaning and why it was found. "same letters" means the saved record has the same dictionary form. After the items comes "listed": saved records the batch's questions declared ("declared") or that the background check was shown ("listed"). A new item may be one of them in another form, such as a plural: then answer with its id. A listed record is only a choice; answer "new" when none is the same word. A saved record may also show its pronunciations. For each new item answer:
- the id of a saved record, from its own records or from listed, when both are the same word or the same fixed phrase: the same dictionary form with the same meaning or a shade of it, another form of the word, or the same phrase written another way ("一…就" and "一 … 就…"), or
- "new", when it is another word or phrase: one that only looks alike ("pena" and "peña"; "tener que" and "tener que ver con"), or one with the same letters and an unrelated meaning.

${WORD_TEST}

Another form of the same word is the same item ("esse" and "essen", "Haus" and "das Haus", "eau" and "l'eau"). Spelling slips in the learner's quote don't make a new item, but a word that differs by a letter or mark its language requires is a different word ("schon" and "schön", "si" and "sí", "su" and "şu"). Answer every item exactly once.`;

const RESOLVE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["decisions"],
  properties: {
    decisions: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["index", "match"],
        properties: { index: { type: "integer" }, match: { anyOf: [{ type: "integer" }, { const: "new" }] } },
      },
    },
  },
} as unknown as PluginWorkerDefinition["resultSchema"];

export function validateResolve(result: unknown, input: ResolveInput): asserts result is ResolveResult {
  const decisions = (result as { decisions?: unknown })?.decisions;
  if (!Array.isArray(decisions)) throw new Error("result.decisions must be an array.");
  const problems: string[] = [];
  const seen = new Set<number>();
  for (const d of decisions as ResolveResult["decisions"]) {
    const item = input.items.find(i => i.index === d.index);
    if (!item) { problems.push(`index ${d.index} is not one of the items.`); continue; }
    if (seen.has(d.index)) problems.push(`index ${d.index} is answered twice.`);
    seen.add(d.index);
    if (d.match !== "new" && !item.candidates.some(c => c.id === d.match) && !(input.listed ?? []).some(c => c.id === d.match)) problems.push(`index ${d.index}: ${d.match} is not one of its candidate ids.`);
  }
  for (const item of input.items) if (!seen.has(item.index)) problems.push(`index ${item.index} has no decision.`);
  if (problems.length) throw new Error(`Fix these problems and submit again:\n- ${problems.join("\n- ")}`);
}

export function resolveDefinition(): PluginWorkerDefinition {
  return { id: RESOLVE_ID, instructions: RESOLVE_INSTRUCTIONS, resultSchema: RESOLVE_SCHEMA,
    validateResult: (result, context) => validateResolve(result, context.input as ResolveInput) };
}

export function resolvePrompt(input: ResolveInput): string {
  return `Language: ${input.language}\n\n${JSON.stringify(input.items, null, 2)}\n\nlisted:\n${JSON.stringify(input.listed ?? [], null, 2)}\n\nCall submit_result with one decision per item.`;
}
