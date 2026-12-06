/** Judge an item's level from its stored record. Auditor model. */
import type { PluginWorkerDefinition } from "learnharness-plugin-api";
import { LEVELS, type Level } from "../../ladder/weights.ts";
import type { LevelBounds, StateValue } from "../../ladder/abilities.ts";

export const ASSESS_ID = "assess-v1";

export interface AssessInput {
  language: string;
  item: { id: number; kind: string; form: string; meaning: string };
  current: { level: Level; reason: string; weak_points: string | null; created_at: string } | null;
  /** The state of each ability on both ladders, easiest first, and the level range they allow. */
  abilities: Record<string, StateValue>;
  level_range: LevelBounds;
  observations: Record<string, unknown>[];
  shownIds: number[];
}
export interface AssessResult { level: Level; reason: string; weak_points?: string; cited_observation_ids: number[]; meaning_addition?: string }

export const ASSESS_INSTRUCTIONS = `You judge how well a language learner knows one item (a word or a fixed phrase) from the stored record of what they did. You never talk to the learner.

Pick one level:
- unknown: no sign they know it, or they said they don't.
- claimed: they said they know it but haven't shown it.
- recognizes: they can pick or recognize it among options.
- understands: they understand it when they read or hear it.
- produces_with_help: they can produce it with a hint, a cue or after a correction.
- produces: they produce it correctly on their own.

How to weigh the record:
- Real performance outweighs anything the learner said about themselves. A claim alone gives at most "claimed".
- Recent observations count more than old ones. Mistakes after a correction matter.
- Help (hinted, after_correction, primed) means the result says less about what they can do alone.
- abilities gives the state of each ability on the item's two ladders: not_tested, not_passed_yet, passed (right without help at least once) or reliable (right without help three times, on more than one day and in more than one question type since the last miss, counting only answers given since this rule was added whose ability the app set; an ability that was already reliable when question types started to count keeps it until its next miss). level_range gives the lowest and the highest level these states allow. Pick a level inside level_range. The app moves a level outside it to the nearest end.
- An observation whose usage starts with "unnatural:" is a right answer that natives would word differently. It does not lower the level. Name it in weak_points with both wordings (e.g. "says „hatte eine Verzögerung"; natives say „es kommt zu einer Verzögerung"").

Write reason in one or two plain sentences. Put gaps in weak_points (e.g. "writes it but confuses the gender"), or leave it out.
Observations may carry usage: the pattern the item was used in. Name weak patterns in weak_points.
cited_observation_ids: the ids of the observations your judgment rests on.
Only include meaning_addition when the record shows a shade of the stored meaning that it doesn't cover. Never add an unrelated meaning: that is another word. You can't change the stored meaning.`;

const ASSESS_SCHEMA = {
  type: "object", additionalProperties: false, required: ["level", "reason", "cited_observation_ids"],
  properties: {
    level: { enum: [...LEVELS] }, reason: { type: "string" }, weak_points: { type: "string" },
    cited_observation_ids: { type: "array", items: { type: "integer" } }, meaning_addition: { type: "string" },
  },
} as unknown as PluginWorkerDefinition["resultSchema"];

export function validateAssess(result: unknown, input: AssessInput): asserts result is AssessResult {
  const r = result as Partial<AssessResult>;
  const problems: string[] = [];
  if (!LEVELS.includes(r.level as Level)) problems.push("level is not one of the allowed levels.");
  if (typeof r.reason !== "string" || !r.reason.trim()) problems.push("reason is empty.");
  if (!Array.isArray(r.cited_observation_ids) || r.cited_observation_ids.length === 0) problems.push("cite at least one observation id.");
  else for (const id of r.cited_observation_ids) if (!input.shownIds.includes(id)) problems.push(`observation ${id} was not shown to you.`);
  if (r.meaning_addition !== undefined && !r.meaning_addition.trim()) problems.push("meaning_addition is empty; leave it out instead.");
  if (problems.length) throw new Error(`Fix these problems and submit again:\n- ${problems.join("\n- ")}`);
}

export function assessDefinition(): PluginWorkerDefinition {
  return { id: ASSESS_ID, instructions: ASSESS_INSTRUCTIONS, resultSchema: ASSESS_SCHEMA,
    validateResult: (result, context) => validateAssess(result, context.input as AssessInput) };
}

export function assessPrompt(input: AssessInput): string {
  const { shownIds: _shown, ...visible } = input;
  return `${JSON.stringify(visible, null, 2)}\n\nCall submit_result with your assessment.`;
}
