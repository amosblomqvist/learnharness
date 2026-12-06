/** The ability states of a word's ladders. Pure: no store, no model, apart from correctLevels, which reads
 * and writes through the store it is given. A track's steps are its abilities, hardest first; an answer is placed on
 * one ability by stepOf. */
import type { Store } from "../db/store.ts";
import { FORM_TESTS, type DrillForm } from "../questions/drill.ts";
import { studyDay } from "./scheduler.ts";
import { LEVELS, type Level } from "./weights.ts";

/** Reliable is this many counted answers on this many study days, in this many question types (the two-types rule). */
export const RELIABLE_ANSWERS = 3;
export const RELIABLE_DAYS = 2;
export const RELIABLE_TYPES = 2;
/** The plugin_meta key that holds the time the two-types rule turned on. */
const TWO_TYPES_SINCE = "two_types_since";

/** The scheduler's default study-day start; the reliable rule's days use it too. */
export const DAY_START = 4;

/** One answer, oldest first. `question_form` may be missing. */
export type Attempt = { modality: string | null; task: string | null; outcome: string | null; help: string | null; question_form?: string | null };
export type Step = { modality: string; task: string; form: DrillForm };
/** An answer with what the reliable rule reads: its time, id and question type. */
export type AbilityAnswer = Attempt & { occurred_at: string; id: number; question_type?: string | null };

/** Two tracks of drill forms, hardest first. A form is passed by an unaided right answer to it, and a pass on
 * a form counts for every easier form of its track. A miss cancels no pass. An answer with a saved question form is placed by that form, so write_free and
 * own_sentence are told apart; a typed recall task counts as write_cued and a sentence construction task as
 * write_free. A typed recall task answered with a meaning (modality read) is a reading recall, placed at read_pick. An answer with no saved form is placed by its modality and task, where write_free and own_sentence share
 * wrote/free_recall, so it reads as own_sentence. */
export const trackStep = (form: DrillForm): Step => ({ modality: FORM_TESTS[form].modality, task: FORM_TESTS[form].task, form });
export const WRITTEN = (["own_sentence", "write_free", "write_cued", "read_pick"] as const).map(trackStep);
export const HEARD = (["hear_type", "hear_pick"] as const).map(trackStep);

/** Typed task kinds stand on the written track like these drill forms. */
const KIND_STEPS: Record<string, DrillForm> = { recall: "write_cued", construction: "write_free" };

/** The index in `track` of the form an answer was given to, or -1 for an answer off the track. An answer with a
 * saved question form is placed by that form; a typed recall task counts as write_cued and a sentence construction task
 * as write_free. A typed recall task answered with a meaning (modality read) is a reading recall, placed at
 * read_pick. An answer with no saved form is placed by its modality and task. */
export function stepOf(track: readonly Step[], a: Attempt): number {
  // A word used on the learner's own is recorded, and is never a pass (nor a miss) on the ladder.
  if (a.task === "unprompted") return -1;
  const form = a.question_form === "recall" && a.modality === "read" ? "read_pick" : a.question_form ? KIND_STEPS[a.question_form] ?? a.question_form : null;
  if (form) return track.findIndex(s => s.form === form);
  return track.findIndex(s => s.modality === a.modality && s.task === a.task);
}

/** First match wins: reliable, passed, not passed yet (an answer is placed here, none passes it), not tested. */
export type AbilityState = "reliable" | "passed" | "not_passed" | "not_tested";

/** A state as the tutors and the auditor read it. */
export const STATE_VALUE = { not_tested: "not_tested", not_passed: "not_passed_yet", passed: "passed", reliable: "reliable" } as const;
export type StateValue = (typeof STATE_VALUE)[AbilityState];

export interface Ability {
  form: DrillForm;
  state: AbilityState;
  /** The newest unaided right answer placed at this ability itself, or null. */
  passedAt: string | null;
  /** The last miss here when no later unaided right answer here or harder has cleared it, or null. */
  openMissAt: string | null;
  /** The last unaided miss placed here, cleared or not, or null. */
  lastMissAt: string | null;
  /** Whether the ability was reliable just before its last miss. */
  wasReliable: boolean;
  /** The answers counted toward reliable since the last miss here, their study days, and their question types in the
   * order first seen. */
  counted: { answers: number; days: number; types: string[] };
}

const isMiss = (a: Attempt) => a.help === "none" && (a.outcome === "wrong" || a.outcome === "partial");
const isPass = (a: Attempt) => a.help === "none" && a.outcome === "right";

/** The states of a track's abilities, in the track's order (hardest first). `answers` are a word's answers, no claims,
 * in time order (occurred_at, then id), as the store reads them.
 * - Passed: by any unaided right answer placed here or harder, with any label, at any time; a miss never removes it.
 * - Counted: an unaided right answer placed here or harder, code-labelled (a question form), not
 *   earlier than `reliableSince`, and after the last miss here. With no `reliableSince`, nothing counts.
 * - Reliable: with RELIABLE_ANSWERS counted answers on RELIABLE_DAYS study days, in RELIABLE_TYPES question types.
 * - With `twoTypesSince` (the time the two-types rule turned on), an ability with no miss here at or
 *   after that time is also reliable when its counted answers up to that time meet the rule without types: it keeps
 *   the "reliable" it had then until its next miss here. With no `twoTypesSince`, the full rule applies.
 * - Miss: an unaided wrong or partial answer placed here exactly, with any label, at any time. It
 *   restarts the count here only. */
export function abilityStates(track: readonly Step[], answers: readonly AbilityAnswer[],
  options: { reliableSince: string | undefined; twoTypesSince?: string | undefined }): Ability[] {
  const since = options.reliableSince === undefined ? Infinity : Date.parse(options.reliableSince);
  const typesSince = options.twoTypesSince !== undefined ? Date.parse(options.twoTypesSince) : undefined;
  const enoughAnswers = (counted: readonly AbilityAnswer[]) =>
    counted.length >= RELIABLE_ANSWERS && new Set(counted.map(a => studyDay(Date.parse(a.occurred_at), DAY_START))).size >= RELIABLE_DAYS;
  const enoughTypes = (counted: readonly AbilityAnswer[]) => new Set(counted.flatMap(a => (a.question_type ? [a.question_type] : []))).size >= RELIABLE_TYPES;
  const reliable = (w: { counted: readonly AbilityAnswer[]; missedSinceTypes: boolean }) => (enoughAnswers(w.counted) && enoughTypes(w.counted))
    || (typesSince !== undefined && !w.missedSinceTypes && enoughAnswers(w.counted.filter(a => Date.parse(a.occurred_at) <= typesSince)));
  const work = track.map(s => ({ form: s.form, tested: false, passed: false, passedAt: null as string | null, openMissAt: null as string | null,
    lastMissAt: null as string | null, wasReliable: false, counted: [] as AbilityAnswer[], missedSinceTypes: false }));
  for (const a of answers) {
    const step = stepOf(track, a);
    if (step < 0) continue;
    work[step]!.tested = true;
    if (isPass(a)) {
      const counts = a.question_form != null && Date.parse(a.occurred_at) >= since;
      work.forEach((w, i) => {
        if (i < step) return; // a harder ability
        w.passed = true;
        w.openMissAt = null;
        if (counts) w.counted.push(a);
      });
      work[step]!.passedAt = a.occurred_at;
    } else if (isMiss(a)) {
      const w = work[step]!;
      w.wasReliable = reliable(w);
      w.counted = [];
      if (typesSince !== undefined && Date.parse(a.occurred_at) >= typesSince) w.missedSinceTypes = true;
      w.lastMissAt = w.openMissAt = a.occurred_at;
    }
  }
  return work.map(w => {
    const state: AbilityState = reliable(w) ? "reliable" : w.passed ? "passed" : w.tested ? "not_passed" : "not_tested";
    const types: string[] = [];
    for (const a of w.counted) if (a.question_type && !types.includes(a.question_type)) types.push(a.question_type);
    return { form: w.form, state, passedAt: w.passedAt, openMissAt: w.openMissAt, lastMissAt: w.lastMissAt, wasReliable: w.wasReliable,
      counted: { answers: w.counted.length, days: new Set(w.counted.map(a => studyDay(Date.parse(a.occurred_at), DAY_START))).size, types } };
  });
}

/** A word's ability states on both tracks, each hardest first, as abilityStates gives them. */
interface WordStates { written: Ability[]; heard: Ability[] }

export function wordStates(answers: readonly AbilityAnswer[], reliableSince: string | undefined, twoTypesSince?: string): WordStates {
  return { written: abilityStates(WRITTEN, answers, { reliableSince, twoTypesSince }), heard: abilityStates(HEARD, answers, { reliableSince, twoTypesSince }) };
}

/** Every ability's state on both tracks, easiest first, keyed by form (the auditor's `abilities`). */
export function stateValues(states: WordStates): Record<string, StateValue> {
  const out: Record<string, StateValue> = {};
  for (const a of [...[...states.written].reverse(), ...[...states.heard].reverse()]) out[a.form] = STATE_VALUE[a.state];
  return out;
}

/** The lowest and the highest level a word's ladders allow. */
export interface LevelBounds { lowest: Level; highest: Level }

const RECALL = ["write_cued", "write_free", "own_sentence"] as const;
const isPassed = (a: Ability | undefined) => a?.state === "passed" || a?.state === "reliable";

/** `answers` are the word's answers, no claims; `claims` its claim values.
 * - Floor: "recognizes" when any ability is passed; "understands" when write_cued or harder is passed, or hear_type is
 *   passed; "produces" when write_cued or harder is reliable. Else "unknown".
 * - Ceiling: "claimed" with no answer and a "knows" claim; "unknown" with no answer; "understands" when no answer is
 *   placed at write_cued or harder; "produces_with_help" when one is and write_cued is not passed; else "produces". An
 *   unprompted use is an answer, but it is placed nowhere, so it lifts no ceiling. */
export function levelBounds(states: WordStates, answers: readonly Attempt[], claims: readonly (string | null)[]): LevelBounds {
  const at = (form: DrillForm) => [...states.written, ...states.heard].find(a => a.form === form);
  const recall = RECALL.map(at);
  const lowest: Level = recall.some(a => a?.state === "reliable") ? "produces"
    : recall.some(isPassed) || isPassed(at("hear_type")) ? "understands"
    : [...states.written, ...states.heard].some(isPassed) ? "recognizes" : "unknown";
  const highest: Level = answers.length === 0 ? (claims.includes("knows") ? "claimed" : "unknown")
    : recall.every(a => !a || a.state === "not_tested") ? "understands"
    : !isPassed(at("write_cued")) ? "produces_with_help" : "produces";
  return { lowest, highest };
}

/** A level outside its bounds moves to the nearest bound; one inside stays. */
export function clampLevel(level: Level, bounds: LevelBounds): Level {
  const rank = LEVELS.indexOf(level);
  if (rank < LEVELS.indexOf(bounds.lowest)) return bounds.lowest;
  if (rank > LEVELS.indexOf(bounds.highest)) return bounds.highest;
  return level;
}

/** The reason of a level the code moved. */
export const MOVED_REASON = "Moved by the app into the range its ladders allow. A fresh assessment follows.";
type LevelStore = Pick<Store, "assessedItems" | "currentAssessment" | "datedAttempts" | "allObservations" | "reliableSince" | "twoTypesSince" | "saveAssessment"
  | "citations" | "markForReview">;

/** Move each word's stored level that falls outside its bounds to the nearest bound, and mark the
 * word for a fresh assessment. Nothing is deleted: the moved level is a new assessment row by the code (model `code`,
 * trigger `contradiction`, the old weak points, last observation and citations). `ids`: the words to check (the
 * touched words of a batch); without it, every word with a stored level. Returns the ids moved. */
export function correctLevels(store: LevelStore, now: string, ids?: readonly number[]): number[] {
  const moved: number[] = [];
  for (const itemId of ids ?? store.assessedItems()) {
    const current = store.currentAssessment(itemId);
    if (!current) continue;
    const answers = store.datedAttempts(itemId);
    const level = clampLevel(current.level, levelBounds(wordStates(answers, store.reliableSince(), store.twoTypesSince()), answers, store.allObservations(itemId).map(o => o.claim)));
    if (level === current.level) continue;
    store.saveAssessment({ item_id: itemId, level, reason: MOVED_REASON, weak_points: current.weak_points, trigger: "contradiction", model: "code",
      last_observation_id: current.last_observation_id, created_at: now }, store.citations(current.id), undefined);
    store.markForReview([itemId]);
    moved.push(itemId);
  }
  return moved;
}

/** On the first start, save the time the two-types rule turned on, once. A database that already
 * has the time keeps it. */
export function startTwoTypesOnce(store: Pick<Store, "twoTypesSince" | "setMeta">, now: string): void {
  if (store.twoTypesSince() === undefined) store.setMeta(TWO_TYPES_SINCE, now);
}
