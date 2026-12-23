/** Agent tools. Read-only. */
import type { PluginBackendContext } from "learnharness-plugin-api";
import type { KindShape } from "./sessions/kinds.ts";
import type { ItemRow, Store } from "./db/store.ts";
import { formKey } from "./words/normalize.ts";
import { compact } from "./extraction/pipeline.ts";
import { DUE_DESCRIPTION, LOOKUP_DESCRIPTION } from "./sessions/instructions.ts";
import { isDue, studyDay } from "./ladder/scheduler.ts";
import { LEVELS } from "./ladder/weights.ts";
import type { DrillForm } from "./questions/drill.ts";
import { parseDeclared, posedProblems, problemSnapshot, toolResults, type LhMessage } from "./extraction/transcript.ts";
import { practiceType } from "./questions/practice-types.ts";
import { itemOf } from "./words/word-match.ts";
import { tokenSiblings } from "./extraction/candidates.ts";
import { DAY_START, HEARD, STATE_VALUE, WRITTEN, abilityStates, stepOf, trackStep, wordStates, type Ability, type AbilityAnswer, type AbilityState, type Attempt, type Step } from "./ladder/abilities.ts";

type ToolList = ReturnType<Parameters<PluginBackendContext["registerTools"]>[0]["create"]>;

const result = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: value });

export function lookup(store: Store, language: string, forms: string[]) {
  const settings = store.settings();
  const keys = [...new Set(forms.map(f => formKey(f, language)).filter(Boolean))];
  // Every word whose dictionary form has a form's letters, optional marks dropped, each once, in key
  // order then by id.
  const directKeys = new Set<string>();
  const ids = new Set<number>();
  const direct: ItemRow[] = [];
  for (const key of keys) for (const item of store.sameLetters(language, key)) {
    directKeys.add(key);
    if (!ids.has(item.id)) { ids.add(item.id); direct.push(item); }
  }
  // A form can also be a spelling the learner got right ("fui" → ir). Such matches say which form found them.
  const aliased = store.itemsByAliasKeys(language, keys);
  const bySpelling: typeof aliased = [];
  for (const r of aliased) if (!ids.has(r.id)) { ids.add(r.id); bySpelling.push(r); }
  const spellingOf = new Map(bySpelling.map(r => [r.id, forms.find(f => formKey(f, language) === r.alias_key)!]));
  const rows = [...direct, ...bySpelling];
  const found = rows.map(item => {
    const current = store.currentAssessment(item.id);
    const recent = current ? store.latestObservations(item.id, settings.lookupLimit, current.last_observation_id) : store.latestObservations(item.id, settings.lookupLimit);
    return {
      id: item.id, form: item.form, ...(spellingOf.has(item.id) ? { matched_spelling: spellingOf.get(item.id) } : {}), kind: item.kind, meaning: item.meaning,
      level: current?.level ?? "not assessed", ...(store.claimedUnknown(item.id) ? { said_unknown: true } : {}), reason: current?.reason, weak_points: current?.weak_points ?? undefined, assessed_at: current?.created_at,
      [current ? "observations_since_assessment" : "latest_observations"]: recent.map(o => { const { id: _id, message_id: _m, ...rest } = compact(o); return rest; }),
    };
  });
  const foundKeys = new Set([...directKeys, ...aliased.map(r => r.alias_key)]);
  const notFound = forms.filter(f => !foundKeys.has(formKey(f, language)));
  // A form with no record, with the saved words that hold it as a whole word.
  const shares: Record<string, { id: number; form: string; kind: string; meaning: string }[]> = {};
  for (const form of notFound) {
    const siblings = tokenSiblings(store, language, formKey(form, language));
    if (siblings.length) shares[form] = siblings.map(item => ({ id: item.id, form: item.form, kind: item.kind, meaning: item.meaning }));
  }
  return { items: found, not_found: notFound, ...(Object.keys(shares).length ? { shares_a_word: shares } : {}) };
}

/** After every written form, an own sentence in a new context or a test against a near-twin. The agent picks. */
const OWN_SENTENCE = { ...trackStep("own_sentence"), note: "own sentence in a new context, or against a near-twin" } as const;

type NextTest = { modality: string; task: string; form: string; note?: string };

/** What a walk over a track reports, answer by answer: an unaided pass, an unaided miss, and a helped answer. */
interface Seen<A> { pass?(step: number, a: A): void; miss?(step: number, a: A): void; helped?(step: number, a: A): void }

/** The passes of a track, by step index, each with its newest pass. A miss is any unaided answer that is not right; it cancels nothing. Help-given answers neither pass nor miss. */
function walk<A extends Attempt>(track: readonly Step[], attempts: readonly A[], seen: Seen<A> = {}): Map<number, A> {
  const passed = new Map<number, A>();
  for (const a of attempts) {
    const step = stepOf(track, a);
    if (step < 0) continue;
    if (a.help !== "none") { if (a.help !== null) seen.helped?.(step, a); continue; }
    if (a.outcome === "right") { passed.set(step, a); seen.pass?.(step, a); }
    else if (a.outcome === "wrong" || a.outcome === "partial") seen.miss?.(step, a);
  }
  return passed;
}

/** The index of the hardest form of a track ever passed without help, or -1 (a miss never removes a pass). */
export function hardestPassed(track: readonly Step[], attempts: readonly Attempt[]): number {
  const passed = walk(track, attempts);
  return passed.size ? Math.min(...passed.keys()) : -1;
}

/** The step indexes of a track with an open miss: an unaided miss there that no later unaided right answer at that
 * step or a harder one has cleared (the page's `clears` rule). */
function openMisses(track: readonly Step[], attempts: readonly Attempt[]): number[] {
  const open = new Set<number>();
  walk(track, attempts, {
    pass(step) { for (const i of open) if (clears(step, i)) open.delete(i); },
    miss(step) { open.add(step); },
  });
  return [...open];
}

/** With an open miss on the written track, that form (the easiest of several). Else the written form one step
 * above the hardest written pass; write_cued with none, or with only read_pick passed. Once own_sentence is passed, the
 * own-sentence note. */
export function nextTest(attempts: readonly Attempt[]): NextTest {
  const missed = openMisses(WRITTEN, attempts);
  if (missed.length) return { ...WRITTEN[Math.max(...missed)]! };
  const index = hardestPassed(WRITTEN, attempts);
  if (index === 0) return { ...OWN_SENTENCE };
  return { ...WRITTEN[index < 0 ? 2 : index - 1]! };
}

/** With an open miss on the heard track, that form (the easiest of several). Else hear_type (a right
 * answer there also counts for hear_pick), until every heard ability is reliable (which needs the answers' dates and the
 * reliable_since time); then none. With no reliable_since time nothing counts toward reliable, so it stays at hear_type. */
export function nextHeard(attempts: readonly AbilityAnswer[], reliableSince: string | undefined, twoTypesSince?: string): NextTest | undefined;
export function nextHeard(attempts: readonly Attempt[]): NextTest | undefined;
export function nextHeard(attempts: readonly Attempt[], reliableSince?: string, twoTypesSince?: string): NextTest | undefined {
  const missed = openMisses(HEARD, attempts);
  if (missed.length) return { ...HEARD[Math.max(...missed)]! };
  const allReliable = reliableSince !== undefined && abilityStates(HEARD, attempts as readonly AbilityAnswer[], { reliableSince, twoTypesSince }).every(a => a.state === "reliable");
  return allReliable ? undefined : { ...HEARD[0]! };
}

/** The ladder step an answer was given to, by the same stepOf the ladders use, or null for an answer on no step
 * (unprompted use, a claim, an answer off both tracks). */
export function ladderPlace(a: Attempt): { track: "written" | "heard"; form: DrillForm } | null {
  const written = stepOf(WRITTEN, a);
  if (written >= 0) return { track: "written", form: WRITTEN[written]!.form };
  const heard = stepOf(HEARD, a);
  return heard >= 0 ? { track: "heard", form: HEARD[heard]!.form } : null;
}

/** One answer with its date, oldest first, for the page's ladder view. */
type DatedAttempt = Attempt & { occurred_at: string };

/** The one rule for when a miss is cleared, by step index on one track (hardest first): an unaided right answer
 * clears a miss at its own step or an easier one. It decides an open miss, the next test and fixed since. */
const clears = (rightStep: number, missStep: number) => rightStep <= missStep;

/** A wrong or partial answer, helped or not, is fixed since when a later unaided right answer on its track
 * clears it. Later means later in time, then saved after it, as the ladder walks. A mistake on no step is never fixed. */
export function fixedSince<A extends DatedAttempt & { id: number }>(mistake: A, answers: readonly A[]): boolean {
  const place = mistake.outcome === "wrong" || mistake.outcome === "partial" ? ladderPlace(mistake) : null;
  if (!place) return false;
  const track = place.track === "written" ? WRITTEN : HEARD;
  const missStep = stepOf(track, mistake);
  const at = Date.parse(mistake.occurred_at);
  return answers.some(a => {
    if (a.help !== "none" || a.outcome !== "right") return false;
    const when = Date.parse(a.occurred_at);
    if (when < at || (when === at && a.id <= mistake.id)) return false;
    const step = stepOf(track, a);
    return step >= 0 && clears(step, missStep);
  });
}

/** One step of a ladder on the word page, by abilityStates. `passed` is true once a pass at this step
 * or a harder one exists; `passedAt` is the date of the newest pass at this step itself.
 * `openMiss` is the newest unaided miss here that no later unaided right answer at this step or a harder one has
 * cleared; a miss cancels nothing, so it carries only its date.
 * `helpedAt` is the newest helped answer here: it fills nothing. `state` is the ability's state,
 * `missedAt` its last unaided miss, `countsFromMiss` whether counting toward reliable starts at that miss (it is at or
 * after the reliable_since time; before it, counting starts at that time), `wasReliable` whether it was reliable
 * before that miss, and `counted` what counts toward reliable since. */
export interface LadderStep {
  form: DrillForm; passed: boolean; passedAt: string | null;
  openMiss: { at: string } | null; helpedAt: string | null;
  state: AbilityState; missedAt: string | null; countsFromMiss: boolean; wasReliable: boolean; counted: Ability["counted"];
}
/** One track: the hardest pass, the steps it fills, whether any answer was placed on it, and
 * whether it has an open miss (the red mark). Steps easiest first. */
export interface LadderTrack { hardest: DrillForm | null; filled: number; tested: boolean; openMiss: boolean; steps: LadderStep[] }
/** The next tests are what nextTest and nextHeard give; next_heard is null once every heard ability is reliable. The
 * learner's right unprompted uses, which sit on no step. */
export interface LadderView { written: LadderTrack; heard: LadderTrack; next_test: NextTest; next_heard: NextTest | null; unprompted: number }

function trackView(track: readonly Step[], attempts: readonly AbilityAnswer[], reliableSince: string | undefined, twoTypesSince: string | undefined): LadderTrack {
  const helpedAt: (string | null)[] = track.map(() => null);
  let tested = false;
  walk(track, attempts, {
    pass() { tested = true; },
    miss() { tested = true; },
    helped(step, a) { tested = true; helpedAt[step] = a.occurred_at; },
  });
  const abilities = abilityStates(track, attempts, { reliableSince, twoTypesSince });
  const steps: LadderStep[] = abilities.map((a, i) => ({
    form: a.form, passed: a.state === "passed" || a.state === "reliable", passedAt: a.passedAt,
    openMiss: a.openMissAt === null ? null : { at: a.openMissAt }, helpedAt: helpedAt[i]!,
    state: a.state, missedAt: a.lastMissAt, wasReliable: a.wasReliable, counted: a.counted,
    countsFromMiss: a.lastMissAt !== null && reliableSince !== undefined && Date.parse(a.lastMissAt) >= Date.parse(reliableSince),
  }));
  const hardest = steps.findIndex(s => s.passed);
  return { hardest: hardest < 0 ? null : track[hardest]!.form, filled: hardest < 0 ? 0 : track.length - hardest, tested,
    openMiss: steps.some(s => s.openMiss !== null), steps: steps.reverse() };
}

/** The repository page's view of a word's two ladders, on the same rules as nextTest, nextHeard and abilityStates: no
 * rule of its own. `attempts` are the word's answers (no claims), oldest first; `reliableSince` is the time the
 * database was created, before which no answer counts toward reliable; `twoTypesSince` is when the two-types rule turned on. */
export function ladderView(attempts: readonly AbilityAnswer[], reliableSince?: string, twoTypesSince?: string): LadderView {
  return {
    written: trackView(WRITTEN, attempts, reliableSince, twoTypesSince), heard: trackView(HEARD, attempts, reliableSince, twoTypesSince),
    next_test: nextTest(attempts), next_heard: nextHeard(attempts, reliableSince, twoTypesSince) ?? null,
    unprompted: attempts.filter(a => a.task === "unprompted" && a.outcome === "right").length,
  };
}

type DueState = "overdue" | "today" | "later";

/** Computed for the view, never stored. "today" also covers items due later in today's study day. */
export function dueState(s: { due: string; due_day: string | null; state: number }, now = Date.now()): DueState {
  const due = Date.parse(s.due);
  const today = studyDay(now, DAY_START);
  const day = s.state === 2 && s.due_day ? s.due_day : studyDay(due, DAY_START);
  if (isDue({ state: s.state as never, due, ...(s.due_day ? { dueDay: s.due_day } : {}) }, now, DAY_START)) return day < today ? "overdue" : "today";
  return day === today ? "today" : "later";
}

/** One item in the session progress: a saved item by id and form, or a word declared by form that isn't saved. */
type ProgressEntry = { id: number; form: string } | { form: string };
type SessionProgress = { done: ProgressEntry[]; retest: ProgressEntry[]; to_do: ProgressEntry[] };

type Block = { type?: string; id?: unknown; name?: unknown; arguments?: unknown };

/** A practice chat: its id and its saved messages. */
type PracticeSession = { chatId: string; messages: readonly LhMessage[] };

/** A key's first answer in a practice problem: its message, whether the learner pressed "I don't know", and the
 * declared entries it judged. */
type FirstAnswer = { messageId: string; dontKnow: boolean; target: unknown };

/** The first answer of each judged key of each practice problem, by problem id, then key, in chat order: the
 * first submission that judges the key, the answer markLaterAnswers counts. A submission that judges nothing (no
 * audio, the text shown) is skipped. A drill has one key, so this is its first answered submission. */
export function firstAnswers(messages: readonly LhMessage[]): Map<string, Map<string, FirstAnswer>> {
  const problems = posedProblems(messages);
  const first = new Map<string, Map<string, FirstAnswer>>();
  for (const m of messages) {
    if (m.role !== "custom" || m.customType !== "plugin-problem-submission") continue;
    const envelope = m.details as { kind?: unknown; problemId?: unknown; typeId?: unknown; submission?: unknown } | null;
    if (envelope?.kind !== "plugin-problem-submission" || typeof envelope.problemId !== "string") continue;
    const posed = problems.get(envelope.problemId);
    if (!posed || posed.type.typeId !== envelope.typeId) continue;
    const judged = posed.type.judged(posed.payload, envelope.submission);
    if (!judged) continue;
    const keys = first.get(envelope.problemId) ?? new Map<string, FirstAnswer>();
    first.set(envelope.problemId, keys);
    if (!keys.has(judged.key)) keys.set(judged.key, { messageId: m.id, dontKnow: posed.type.dontKnow(envelope.submission), target: judged.target });
  }
  return first;
}

/** What this practice chat has done so far, from its concluded drills and other practice problems. An item
 * declared by a saved form counts as that item. The tutor's outcome does not decide.
 * Each item a concluded problem judged is done when its first answer in that problem (the first submission that judged
 * its key; for a drill, the drill's first answered submission) is saved unaided and right;
 * otherwise it owes a retest, until a later drill on it decides again. While that answer is not read yet (its
 * message is not processed for this chat), every item of the drill owes a retest. A drill the learner
 * dismissed, or with no answered submission (only submissions with no audio, or none), is no miss and changes nothing:
 * its items stay as they were (still to do, if nothing else tested them). Items due_items handed out that no concluded drill has tested yet are still to do. */
export function sessionProgress(store: Store, language: string, { chatId, messages }: PracticeSession): SessionProgress {
  const handedOut: number[] = [];
  const results = toolResults(messages);
  const answers = firstAnswers(messages);
  const state = new Map<string, { entry: { id?: number; form?: string }; done: boolean }>();
  const keyOf = (entry: { id?: number; form?: string }) => (entry.id !== undefined ? `id:${entry.id}` : `form:${formKey(entry.form!, language)}`);
  const rightFirst = (itemId: number, messageId: string) => store.allObservations(itemId).some(o =>
    o.chat_id === chatId && o.message_id === messageId && o.claim === null && o.help === "none" && o.outcome === "right");
  /** A declared target's entries; a saved form links to its item by the declared-word rule (its key, a known spelling or
   * an accent variant), so it counts as that item's id here; a form saved by extraction later is found by its form once saved. */
  const entriesOf = (target: unknown) => {
    const { ids, forms } = parseDeclared(target);
    return [...ids.map(id => ({ id })), ...forms.map(form => { const saved = itemOf(store, language, { form }); return saved !== null ? { id: saved } : { form }; })];
  };
  let open: { problemId: string | null } | null = null;
  for (const m of messages) {
    if (m.role === "toolResult" && m.toolName === "due_items" && !m.isError) {
      const items = (m.details as { items?: unknown } | null)?.items;
      if (Array.isArray(items)) for (const item of items as { id?: unknown }[]) if (typeof item?.id === "number" && !handedOut.includes(item.id)) handedOut.push(item.id);
    }
    if (m.role !== "assistant") continue;
    for (const b of m.content as Block[]) {
      if (b.type !== "toolCall" || typeof b.id !== "string") continue;
      const result = results.get(b.id);
      if (!result || result.isError) continue;
      const snapshot = problemSnapshot(result.details);
      if (practiceType(snapshot?.typeId)) {
        open = { problemId: typeof snapshot!.problemId === "string" ? snapshot!.problemId : null };
      } else if (b.name === "conclude" && open) {
        const outcome = (b.arguments as { outcome?: unknown } | undefined)?.outcome;
        const keys = open.problemId === null ? undefined : answers.get(open.problemId);
        // Each judged word is decided by its key's first answer; a word whose key has none changes nothing.
        // An "I don't know" first answer owes a retest whether or not it is read yet.
        if (outcome !== "dismissed" && keys) for (const first of keys.values()) {
          const read = !first.dontKnow && store.processedMessage(chatId, first.messageId);
          for (const entry of entriesOf(first.target)) {
            const key = keyOf(entry);
            state.delete(key);
            state.set(key, { entry, done: read && entry.id !== undefined && rightFirst(entry.id, first.messageId) });
          }
        }
        open = null;
      }
    }
  }
  const forms = new Map(store.itemsByIds(language, [...new Set([...handedOut, ...[...state.values()].flatMap(s => (s.entry.id !== undefined ? [s.entry.id] : []))])]).map(item => [item.id, item.form]));
  const show = (entry: { id?: number; form?: string }): ProgressEntry => (entry.id !== undefined ? { id: entry.id, form: forms.get(entry.id) ?? "" } : { form: entry.form! });
  const tested = [...state.values()];
  return {
    done: tested.filter(s => s.done).map(s => show(s.entry)),
    retest: tested.filter(s => !s.done).map(s => show(s.entry)),
    to_do: handedOut.filter(id => !state.has(`id:${id}`)).map(id => show({ id })),
  };
}

/** What next_heard reads once every heard ability is reliable. */
export const HEARD_DONE = "heard forms reliable";

/** One ability's state as due_items gives it, with the question types
 * of the answers that count toward reliable when it is passed or reliable. */
type DueAbility = { state: "not_tested" | "not_passed_yet" | "passed" | "reliable"; types?: string[] };

/** Every written ability and, only while `heard`, every heard one, easiest first, keyed by form. */
function dueAbilities(answers: readonly AbilityAnswer[], reliableSince: string | undefined, twoTypesSince: string | undefined, heard: boolean): Record<string, DueAbility> {
  const states = wordStates(answers, reliableSince, twoTypesSince);
  const out: Record<string, DueAbility> = {};
  for (const a of [...[...states.written].reverse(), ...(heard ? [...states.heard].reverse() : [])]) {
    out[a.form] = a.state === "passed" || a.state === "reliable" ? { state: STATE_VALUE[a.state], types: a.counted.types } : { state: STATE_VALUE[a.state] };
  }
  return out;
}

function nextForms(attempts: readonly AbilityAnswer[], reliableSince: string | undefined, twoTypesSince: string | undefined, heard: boolean): { next_test: NextTest; next_heard?: NextTest | typeof HEARD_DONE } {
  if (!heard) return { next_test: nextTest(attempts) };
  return { next_test: nextTest(attempts), next_heard: nextHeard(attempts, reliableSince, twoTypesSince) ?? HEARD_DONE };
}

/** Due items, most overdue first; ties → lowest level, then id. In a practice chat, with the
 * session's progress. Each item has its abilities, its written next_test and, only while `heard` (hear drills
 * can be posed now), its heard abilities and its next_heard. */
export function dueItems(store: Store, language: string, params: { limit?: number; early?: boolean }, now = Date.now(), session?: PracticeSession, heard = true) {
  const settings = store.settings();
  const max = Math.min(Math.max(1, Math.floor(params.limit ?? settings.dueLimit)), settings.dueCeiling);
  const rank = (level: string | null) => LEVELS.indexOf((level ?? "unknown") as never);
  const order = (a: { due: string; level: string | null; id: number }, b: typeof a) =>
    Date.parse(a.due) - Date.parse(b.due) || rank(a.level) - rank(b.level) || a.id - b.id;
  const all = store.scheduledItems(language);
  const due = all.filter(i => isDue({ state: i.state, due: Date.parse(i.due), ...(i.due_day ? { dueDay: i.due_day } : {}) }, now, DAY_START)).sort(order);
  const early = due.length === 0 && params.early === true;
  const picked = (early ? [...all].sort(order) : due).slice(0, max);
  const reliableSince = store.reliableSince(), twoTypesSince = store.twoTypesSince();
  const items = picked.map(i => {
    const answers = store.datedAttempts(i.id);
    return {
      id: i.id, form: i.form, kind: i.kind, meaning: i.meaning,
      level: i.level ?? "not assessed", weak_points: i.weak_points ?? undefined, due: i.due, abilities: dueAbilities(answers, reliableSince, twoTypesSince, heard), ...nextForms(answers, reliableSince, twoTypesSince, heard),
    };
  });
  return { items, due_total: due.length, ...(due.length === 0 ? { nothing_due: true as const } : {}), ...(early ? { early: true as const } : {}),
    ...(session ? { session: sessionProgress(store, language, session) } : {}) };
}

type ToolAgent = "prober" | "teacher" | "practice";

/** Outside the language kinds → no tools. due_items for the practice agent and, read-only, the prober;
 * lookup_items for every agent. `speechReady` is asked with the session's language on each due_items call: while it is false, items carry no next_heard.
 * create() must stay synchronous (node:sqlite is). */
export function createTools(store: Store, kind: { language: string; shape: KindShape } | null, agent: ToolAgent, session?: () => PracticeSession, speechReady: (language: string) => boolean = () => true): ToolList {
  if (!kind) return [];
  const { language } = kind;
  const tools: unknown[] = [{
    name: "lookup_items", label: "Look up language items", description: LOOKUP_DESCRIPTION,
    parameters: { type: "object", additionalProperties: false, required: ["forms"],
      properties: { forms: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } } } },
    async execute(_id: string, params: { forms: string[] }) { return result(lookup(store, language, params.forms)); },
  }];
  if (agent === "practice" || agent === "prober") tools.push({
    name: "due_items", label: "List due language items", description: DUE_DESCRIPTION,
    parameters: { type: "object", additionalProperties: false,
      properties: { limit: { type: "integer", minimum: 1, maximum: store.settings().dueCeiling }, early: { type: "boolean" } } },
    async execute(_id: string, params: { limit?: number; early?: boolean }) {
      const progress = agent === "practice" && kind.shape === "practice" && session ? session() : undefined;
      return result(dueItems(store, language, params ?? {}, Date.now(), progress, speechReady(language)));
    },
  });
  return tools as ToolList;
}
