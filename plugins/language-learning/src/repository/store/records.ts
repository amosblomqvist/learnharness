/** The records the language repository saves, and the checks a saved row must pass to be read. A row this version
 * does not understand is refused: nothing is skipped or rewritten. */
import type { Level } from "../ladder/weights.ts";

/** The version of the files under repository/. */
export const FORMAT_VERSION = 1;

/** The form of the question an observation answers: a drill form, or the kind of a typed task. Null for answers with
 * no form. */
const QUESTION_FORMS = ["read_pick", "hear_pick", "write_cued", "hear_type", "write_free", "own_sentence", "recall", "construction"] as const;

/** The type of question an answer was given to: a drill, a lesson question, a drill that plays a dialogue, a
 * dictogloss, a hinge reading question or a story turn. */
export const QUESTION_TYPES = ["drill", "lesson", "dialogue", "dictogloss", "hinge_reading", "story_relay"] as const;
export type QuestionType = typeof QUESTION_TYPES[number];

/** The quote saved with "asked the meaning" when the learner taps a word of a hinge reading text. Such a tap is not
 * read as the learner saying they don't know the word. */
export const HINGE_TAP_QUOTE = "(tapped the word for its meaning)";

export type Kind = "word" | "expression";

export interface ObservationRow {
  id: number; item_id: number;
  modality: string | null; task: string | null; help: string | null; outcome: string | null; claim: string | null;
  used_form: string | null; usage: string | null; quote: string; fix: string | null;
  chat_id: string; message_id: string; occurred_at: string;
  /** The drill form or typed task kind the answer was given to; null for other answers. */
  question_form: string | null;
  /** One of QUESTION_TYPES; null for answers to no question. */
  question_type: string | null;
}
export interface AssessmentRow {
  id: number; item_id: number; level: Level; reason: string; weak_points: string | null;
  trigger: "threshold" | "contradiction"; model: string; last_observation_id: number; created_at: string;
}
/** One way of saying a word, with the part of its saved meaning that goes with it. */
export interface Pronunciation { pronunciation: string; notation: string; meaning: string }

/** words.jsonl: a word, a question that used a saved word, or an addition to a word's meaning. `op` names the write
 * that saved the row. */
export type WordRecord = { op: string } & (
  | { type: "word"; id: number; language: string; kind: Kind; form: string; form_key: string; meaning: string; chat_id: string; message_id: string | null }
  /** `question` is the tool call that asked it, so words with the same letters stay apart. With `message_id` it names one
   * question, also in a saved chat that repeats a call id. */
  | { type: "use"; item_id: number; chat_id: string; message_id: string; question?: string }
  | { type: "meaning"; item_id: number; addition: string; chat_ids: string[] }
);
/** observations.jsonl. `spelling`: a right answer in it may teach the word a spelling. */
export type ObservationRecord = ObservationRow & { op: string; spelling: boolean };
/** assessments.jsonl. */
export type AssessmentRecord = AssessmentRow & { op: string; cited: number[] };
/** pronunciations.jsonl: one lookup, with the meaning it was asked for. The last one of a word counts. */
export type PronunciationRecord = { op: string; item_id: number; fetched_at: string; meaning: string; pronunciations: Pronunciation[] };
/** The highest ids ever given out, kept when records are removed so an id is never used twice. */
export interface Ids { item: number; observation: number; assessment: number }
/** finalized.jsonl: a completed write. A batch's row holds its outcome and the messages it read; a batch with nothing
 * found has a row and no records. */
export type FinalizedRecord = { op: string; chat_id?: string; batch_id?: string; message_ids?: string[]; outcome?: "saved" | "skipped"; ids?: Ids };
/** retry.json: failure counts, the words waiting to be judged again, and the sessions whose traces the learner asked
 * to remove. Those are never recorded again. */
export interface Retry {
  batches: { chat_id: string; first_message_id: string; failures: number; crashes: number }[];
  assessments: { item_id: number; last_observation_id: number; attempts: number }[];
  review: number[];
  removing?: string[];
}
export const emptyRetry = (): Retry => ({ batches: [], assessments: [], review: [] });

// ─── checks ─────────────────────────────────────────────────────────────

type Check = (value: unknown) => boolean;
const text: Check = v => typeof v === "string";
const name: Check = v => typeof v === "string" && v.length > 0;
const count: Check = v => Number.isSafeInteger(v) && (v as number) >= 0;
const nullable = (check: Check): Check => v => v === null || check(v);
const optional = (check: Check): Check => v => v === undefined || check(v);
const oneOf = (...values: readonly string[]): Check => v => typeof v === "string" && values.includes(v);
const list = (check: Check): Check => v => Array.isArray(v) && v.every(check);
const shape = (fields: Record<string, Check>): Check => v => !!v && typeof v === "object" && !Array.isArray(v)
  && Object.keys(v).every(key => Object.hasOwn(fields, key))
  && Object.entries(fields).every(([key, check]) => check((v as Record<string, unknown>)[key]));

const level = oneOf("unknown", "claimed", "recognizes", "understands", "produces_with_help", "produces");
const observationFields: Record<keyof ObservationRow, Check> = {
  id: count, item_id: count, modality: nullable(oneOf("heard", "read", "spoke", "wrote")),
  task: nullable(oneOf("options", "cued_recall", "free_recall", "unprompted")), help: nullable(oneOf("none", "hinted", "after_correction", "primed")),
  outcome: nullable(oneOf("right", "wrong", "partial")), claim: nullable(oneOf("dont_know", "asked_meaning", "knows")),
  used_form: nullable(text), usage: nullable(text), quote: text, fix: nullable(text), chat_id: name, message_id: name, occurred_at: name,
  question_form: nullable(oneOf(...QUESTION_FORMS)), question_type: nullable(oneOf(...QUESTION_TYPES)),
};
const word = shape({ op: name, type: oneOf("word"), id: count, language: name, kind: oneOf("word", "expression"), form: text, form_key: text, meaning: text,
  chat_id: name, message_id: nullable(text) });
const use = shape({ op: name, type: oneOf("use"), item_id: count, chat_id: name, message_id: name, question: optional(name) });
const meaning = shape({ op: name, type: oneOf("meaning"), item_id: count, addition: text, chat_ids: list(name) });

export const isWordRecord: Check = v => word(v) || use(v) || meaning(v);
/** A claim has no answer fields, an answer has all of them, and only a wrong or partial answer has a fix. */
export function observationError(o: ObservationRow): string | undefined {
  const invalid = Object.entries(observationFields).find(([key, check]) => !check((o as unknown as Record<string, unknown>)[key]));
  if (invalid) return `Invalid observation ${invalid[0]}.`;
  // Schedules are worked out from this time.
  if (Number.isNaN(Date.parse(o.occurred_at))) return "Invalid observation occurred_at.";
  const answer = [o.modality, o.task, o.help, o.outcome];
  if (o.claim !== null ? answer.some(v => v !== null) : answer.some(v => v === null) || o.used_form === null) return "An observation is either a claim or a whole answer.";
  if (o.fix !== null && o.outcome !== "wrong" && o.outcome !== "partial") return "Only a wrong or partial answer has a fix.";
  return undefined;
}
const observationShape = shape({ op: name, spelling: v => typeof v === "boolean", ...observationFields });
export const isObservationRecord: Check = v => observationShape(v) && observationError(v as ObservationRow) === undefined;
export const isAssessmentRecord = shape({ op: name, id: count, item_id: count, level, reason: text, weak_points: nullable(text),
  trigger: oneOf("threshold", "contradiction"), model: text, last_observation_id: count, created_at: name, cited: list(count) });
export const isPronunciationRecord = shape({ op: name, item_id: count, fetched_at: name, meaning: text,
  pronunciations: list(shape({ pronunciation: text, notation: text, meaning: text })) });
export const isFinalizedRecord = shape({ op: name, chat_id: optional(name), batch_id: optional(name), message_ids: optional(list(name)),
  outcome: optional(oneOf("saved", "skipped")), ids: optional(shape({ item: count, observation: count, assessment: count })) });
export const isRetry = shape({
  batches: list(shape({ chat_id: name, first_message_id: name, failures: count, crashes: count })),
  assessments: list(shape({ item_id: count, last_observation_id: count, attempts: count })),
  review: list(count),
  removing: optional(list(name)),
});
