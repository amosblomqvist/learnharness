/** Every read and write of the language repository. No model code here. The records under repository/ are the only
 * saved state; reads answer from memory, and each write is on disk before its promise resolves. */
import { randomUUID } from "node:crypto";
import type { PluginStorage, PluginWriteScope } from "learnharness-plugin-api";
import { accentFree, displayForm, formKey, markFold, trimEnds } from "../words/normalize.ts";
import { DEFAULT_SETTINGS, cloneSettings, languagesError, parseSettings, type Settings } from "../sessions/settings.ts";
import { languageError } from "../sessions/languages.ts";
import type { Level } from "../ladder/weights.ts";
import { applyRatings } from "../ladder/rating.ts";
import type { Schedule, ScheduleState } from "../ladder/scheduler.ts";
import { assessmentRow, derive, grown, observationRow, pair, type Alias, type Index, type ItemRow, type PronunciationRow } from "./derive.ts";
import { RepositoryFull, commit, fitsLedger, fullLedger, load, markRemoving, rewrite, writeRetry, writeSettings, type Change, type Records } from "./files.ts";
import {
  HINGE_TAP_QUOTE, QUESTION_TYPES, observationError,
  type AssessmentRow, type Ids, type Kind, type ObservationRow, type Pronunciation, type Retry, type WordRecord,
} from "./records.ts";

export type { ItemRow, PronunciationRow } from "./derive.ts";
export type { Kind, ObservationRow } from "./records.ts";

export interface NewItem {
  /** Local reference used by observations in the same save. */
  ref: string;
  language: string; kind: Kind; form: string; form_key: string; meaning: string;
}
export type NewObservation = Omit<ObservationRow, "id" | "item_id" | "usage" | "question_form" | "question_type">
  & { usage?: string | null; question_form?: string | null; question_type?: string | null;
    /** Whether the background check marked the used form as the same word form written
     * another way. The batch pipeline, the one production caller, always gives it; a caller that leaves it out lets the
     * answer teach the spelling, under the code's refusals. */
    spelling?: boolean } & ({ item_id: number } | { item_ref: string });
/** A word a question brought, with the message that posed it and the question's tool call. */
export interface BroughtWord { form: string; meaning: string; new?: boolean; messageId?: string; question?: string }
export interface ScheduleRow {
  item_id: number; due: string; due_day: string | null; stability: number; difficulty: number; elapsed_days: number;
  scheduled_days: number; reps: number; lapses: number; learning_steps: number; state: ScheduleState; last_review: string | null;
}

function toRow(itemId: number, s: Schedule): ScheduleRow {
  return {
    item_id: itemId, due: new Date(s.due).toISOString(), due_day: s.dueDay ?? null, stability: s.stability, difficulty: s.difficulty,
    elapsed_days: s.elapsed_days, scheduled_days: s.scheduled_days, reps: s.reps, lapses: s.lapses, learning_steps: s.learning_steps,
    state: s.state, last_review: s.last_review === null ? null : new Date(s.last_review).toISOString(),
  };
}

const byTime = (a: ObservationRow, b: ObservationRow) => (a.occurred_at < b.occurred_at ? -1 : a.occurred_at > b.occurred_at ? 1 : a.id - b.id);
const untested = (list: readonly ObservationRow[]) => list.every(o => o.claim !== null);
/** The item has no tested observation, and a claim that the learner does not know it or asked what it means, a tap in a
 * hinge reading included: it waits for an answer and is never due. */
const waits = (list: readonly ObservationRow[]) => untested(list) && list.some(o => o.claim === "dont_know" || o.claim === "asked_meaning");
/** The same, with a claim where the learner said so. A tap on a supporting word of a hinge reading asked its meaning
 * and says nothing about knowing it. */
const saidUnknown = (list: readonly ObservationRow[]) => untested(list)
  && list.some(o => o.claim === "dont_know" || (o.claim === "asked_meaning" && o.quote !== HINGE_TAP_QUOTE));
const max = (values: Iterable<number>) => { let top = 0; for (const value of values) if (value > top) top = value; return top; };

/** The highest ids given out so far, removed records included. */
function highestIds(records: Records): Ids {
  const kept = records.finalized.flatMap(row => (row.ids ? [row.ids] : []));
  return {
    item: max([...records.words.map(row => (row.type === "word" ? row.id : 0)), ...kept.map(ids => ids.item)]),
    observation: max([...records.observations.map(row => row.id), ...kept.map(ids => ids.observation)]),
    assessment: max([...records.assessments.map(row => row.id), ...kept.map(ids => ids.assessment)]),
  };
}

/** One question that was asked: the message its uses are saved under (a practice pose's result, a lesson question's tutor
 * message) and its tool call. The call id alone can repeat in a saved chat. */
export interface AskedQuestion { messageId: string; question: string }

type Use = { itemId: number; messageId: string; question?: string };
export type ChatUse = Use & { chatId: string };

/** `words` with a use row for each use read from a saved question, where the file has room for them. */
function withUses(words: WordRecord[], read: readonly ChatUse[]): WordRecord[] {
  const at = (itemId: number, chatId: string, messageId: string, question = "") => pair(pair(pair(itemId, chatId), messageId), question);
  const known = new Set(words.flatMap(row => (row.type === "use" ? [at(row.item_id, row.chat_id, row.message_id, row.question)] : [])));
  const saved = new Set(words.flatMap(row => (row.type === "word" ? [row.id] : [])));
  const op = randomUUID();
  const all = [...words];
  for (const { itemId, chatId, messageId, question } of read) {
    const key = at(itemId, chatId, messageId, question);
    if (known.has(key) || !saved.has(itemId)) continue;
    known.add(key);
    all.push({ op, type: "use", item_id: itemId, chat_id: chatId, message_id: messageId, ...(question === undefined ? {} : { question }) });
  }
  return fitsLedger(all) ? all : words;
}

interface StoreOptions {
  /** Dates a new repository; tests pass their own. */
  now?: () => number;
  /** The real size of a file under the plugin's data folder, where it is known. */
  bytesOnDisk?: (file: string) => number | undefined;
}

export class Store {
  private index!: Index;
  private schedules = new Map<number, ScheduleRow | undefined>();
  private parsedSettings: Settings | undefined;
  /** A write failed part way: the files are read again before the next one. */
  private stale = false;
  private writes: Promise<unknown> = Promise.resolve();
  private fullError: RepositoryFull | null = null;
  private removed = 0;

  private constructor(private readonly storage: PluginStorage, private records: Records,
    private readonly reload: (scope: PluginWriteScope) => Records) {
    this.refresh();
  }

  /** Reads the repository, finishing an interrupted write first. */
  static async open(storage: PluginStorage, { now = Date.now, bytesOnDisk, signal }: StoreOptions & { signal?: AbortSignal } = {}): Promise<Store> {
    const reload = (scope: PluginWriteScope) => load(scope, now, bytesOnDisk);
    const records = await storage.withWriteScope(reload, signal ? { signal } : undefined);
    return new Store(storage, records, reload);
  }

  /** Resolves once every write asked for so far has ended. */
  async settled(): Promise<void> { await this.writes; }

  /** Waits for the writes asked for so far and, when one stopped part way, finishes it. Called before a model is
   * asked about anything, so what is already saved is not asked about again. */
  async recover(): Promise<void> {
    await this.settled();
    if (this.stale) await this.write(() => undefined);
  }

  /** Why nothing more is recorded: a file at its limit, or a write that did not fit. Removing records lifts it. */
  full(): RepositoryFull | null { return this.fullError ?? fullLedger(this.records); }
  /** How many times records have been removed since the repository was read. */
  removals(): number { return this.removed; }
  /** Refuses to go on with what was read before a removal was asked, which may hold what is being removed: before it
   * is sent to a model, and before what came back is saved. */
  requireNoRemovalSince(removals: number): void {
    if (removals !== this.removed) throw new Error("Records were removed while this was being read. It will be read again.");
  }
  /** The sessions whose traces the learner asked to remove. Nothing is saved from them. */
  removing(): ReadonlySet<string> { return new Set(this.records.retry.removing); }
  private isRemoving(chatId: string): boolean { return !!this.records.retry.removing?.includes(chatId); }
  /** Whether any record still comes from this session. */
  holdsTraces(chatId: string): boolean {
    const { words, observations, finalized, retry } = this.records;
    return observations.some(o => o.chat_id === chatId) || finalized.some(row => row.chat_id === chatId) || retry.batches.some(b => b.chat_id === chatId)
      || words.some(row => (row.type === "meaning" ? row.chat_ids.includes(chatId) : row.chat_id === chatId));
  }

  private refresh(): void {
    this.index = derive(this.records);
    this.schedules.clear();
    this.parsedSettings = undefined;
  }

  /** Run one write in the storage scope. The call enters the storage queue at once, so it keeps the authority of the
   * hook or handler that made it. */
  private write<T>(step: (scope: PluginWriteScope) => T, signal?: AbortSignal, first?: (scope: PluginWriteScope) => void): Promise<T> {
    const run = this.storage.withWriteScope(scope => {
      first?.(scope);
      if (this.stale) { this.records = this.reload(scope); this.stale = false; this.refresh(); }
      try { return step(scope); }
      catch (error) {
        // A write that does not fit is refused before anything is written.
        if (error instanceof RepositoryFull) this.fullError = error;
        else this.stale = true;
        throw error;
      } finally { this.refresh(); }
    }, signal ? { signal } : undefined);
    this.writes = Promise.allSettled([this.writes, run]);
    return run;
  }

  private save(scope: PluginWriteScope, change: Change): void { commit(scope, this.records, change); }

  // ─── settings and dates ─────────────────────────────────────────────────
  /** Until a languages list is saved, it is pre-filled with the languages already in the records. */
  settings(): Settings {
    if (!this.parsedSettings) {
      const saved = this.records.settings as { languages?: unknown } | undefined;
      const settings = saved ? parseSettings(saved) : cloneSettings(DEFAULT_SETTINGS);
      if (!saved || languagesError(saved.languages) !== undefined) settings.languages = this.storedLanguages();
      this.parsedSettings = settings;
    }
    return cloneSettings(this.parsedSettings);
  }
  /** Refused while settings.json can't be read, so it is never overwritten. */
  saveSettings(settings: Settings): Promise<void> {
    const saved = cloneSettings(settings);
    return this.write(scope => writeSettings(scope, this.records, saved));
  }
  /** Change the settings as they are when the write runs, so two changes at once both hold. `saved` runs in the same
   * turn as the successful disk write, before any work waiting on the old settings can resume. */
  updateSettings(change: (current: Settings) => Settings, saved?: (next: Settings) => void): Promise<Settings> {
    return this.write(scope => {
      const next = change(this.settings());
      writeSettings(scope, this.records, cloneSettings(next));
      saved?.(next);
      return next;
    });
  }
  /** Every language with a saved item. */
  storedLanguages(): string[] { return this.languages().filter(code => languageError(code) === undefined); }
  languages(): string[] { return [...new Set([...this.index.items.values()].map(item => item.language))].sort(); }
  /** The time the repository was created, from which answers count toward reliable. */
  reliableSince(): string { return this.records.createdAt; }
  /** The time the two-types rule turned on: it has been on since the repository was created. */
  twoTypesSince(): string { return this.records.createdAt; }

  // ─── processed batches ──────────────────────────────────────────────────
  skippedBatches(): Map<string, number> {
    const out = new Map<string, number>();
    for (const { chatId, outcome } of this.index.batches.values()) if (outcome === "skipped") out.set(chatId, (out.get(chatId) ?? 0) + 1);
    return out;
  }
  batchState(chatId: string, batchId: string): { outcome: "saved" | "skipped" } | undefined {
    const batch = this.index.batches.get(pair(chatId, batchId));
    return batch && { outcome: batch.outcome };
  }
  /** Whether a saved batch read this message of the chat. */
  processedMessage(chatId: string, messageId: string): boolean { return this.index.processed.has(pair(chatId, messageId)); }
  /** Whether a batch that read this message of the chat was given up on. */
  skippedMessage(chatId: string, messageId: string): boolean { return this.index.skippedMessages.has(pair(chatId, messageId)); }
  /** Count one strike at a batch, kept by the batch's first message so a batch that grows keeps its count. A rejected
   * answer counts toward `limit` rejections and ends a run of crashes; a crash counts toward `limit` crashes in a row.
   * At either limit the batch is marked skipped, with the messages it read. */
  recordBatchFailure(chatId: string, batchId: string, firstMessageId: string, strike: "rejected" | "crash", limit: number,
    messageIds: readonly string[] = []): Promise<"retry" | "skipped"> {
    return this.write(scope => {
      if (this.isRemoving(chatId)) return "skipped";
      const { failures, crashes } = this.batchStrikes(chatId, firstMessageId);
      const next = { chat_id: chatId, first_message_id: firstMessageId, failures: strike === "rejected" ? failures + 1 : failures, crashes: strike === "rejected" ? 0 : crashes + 1 };
      const retry: Retry = { ...this.records.retry, batches: [...this.records.retry.batches.filter(b => b.chat_id !== chatId || b.first_message_id !== firstMessageId), next] };
      const skipped = next.failures >= limit || next.crashes >= limit;
      this.save(scope, { retry, ...(skipped ? { finalized: { chat_id: chatId, batch_id: batchId, message_ids: [...messageIds], outcome: "skipped" as const } } : {}) });
      return skipped ? "skipped" : "retry";
    });
  }
  batchStrikes(chatId: string, firstMessageId: string): { failures: number; crashes: number } {
    const row = this.records.retry.batches.find(b => b.chat_id === chatId && b.first_message_id === firstMessageId);
    return { failures: row?.failures ?? 0, crashes: row?.crashes ?? 0 };
  }

  // ─── items ──────────────────────────────────────────────────────────────
  item(id: number): ItemRow | undefined {
    const item = this.index.items.get(id);
    return item && { ...item };
  }
  /** The lowest-id word with this exact key. For tests and reading only: it never decides which word a form is. */
  itemByKey(language: string, formKey: string): ItemRow | undefined { return this.itemsIn(language).find(item => item.form_key === formKey); }
  itemsIn(language: string): ItemRow[] { return [...this.index.items.values()].filter(item => item.language === language).map(item => ({ ...item })); }
  /** The words whose dictionary form is this key after markFold, punctuation at the ends ignored,
   * first by id. Known spellings are not included. */
  sameLetters(language: string, formKey: string): ItemRow[] {
    const folded = markFold(trimEnds(formKey));
    return this.itemsIn(language).filter(r => markFold(trimEnds(r.form_key)) === folded);
  }
  itemsByIds(language: string, ids: number[]): ItemRow[] {
    return [...new Set(ids)].sort((a, b) => a - b).flatMap(id => { const item = this.item(id); return item?.language === language ? [item] : []; });
  }
  /** Another item whose key is the same once accents are removed. Kind doesn't matter. Only for
   * offering look-alikes to the background check; tying a text to a saved word uses markVariants. */
  nearCandidates(language: string, formKey: string): ItemRow[] {
    const stripped = accentFree(formKey);
    return this.itemsIn(language).filter(r => r.form_key !== formKey && accentFree(r.form_key) === stripped);
  }
  /** The saved items whose key, or one of whose spellings, is this key after markFold
   * (exact letters, optional reading aids dropped), first by id, each once. Kind doesn't matter. */
  /** Whether a question of this chat used or brought the word. */
  usedBy(chatId: string, itemId: number): boolean { return this.index.used.get(chatId)?.has(itemId) ?? false; }
  /** The words the question recorded. */
  askedIds(chatId: string, asked: AskedQuestion): ReadonlySet<number> { return this.index.asked.get(pair(pair(chatId, asked.messageId), asked.question)) ?? new Set(); }
  /** Whether this question of the chat used or brought the word. */
  askedBy(chatId: string, asked: AskedQuestion, itemId: number): boolean { return this.askedIds(chatId, asked).has(itemId); }
  markVariants(language: string, formKey: string): ItemRow[] {
    // Punctuation at the ends is ignored on both sides ("¿cuánto es?" for "cuánto es").
    const folded = markFold(trimEnds(formKey));
    return this.itemsByIds(language, this.spellings(language).filter(s => markFold(trimEnds(s.key)) === folded).map(s => s.item_id));
  }
  private aliasesWhere(keep: (alias: Alias) => boolean): Alias[] { return this.index.aliases.filter(keep); }
  /** Every spelling of the language: each item's form key, then each remembered spelling (alias is null for a form key). */
  spellings(language: string): { key: string; item_id: number; alias: string | null }[] {
    return [
      ...this.itemsIn(language).map(item => ({ key: item.form_key, item_id: item.id, alias: null })),
      ...this.aliasesWhere(a => a.language === language).map(a => ({ key: a.alias_key, item_id: a.item_id, alias: a.alias })),
    ];
  }
  /** Items that have one of these keys as a remembered spelling, with the key that matched. */
  itemsByAliasKeys(language: string, keys: string[]): (ItemRow & { alias_key: string })[] {
    const wanted = new Set(keys);
    return this.aliasesWhere(a => a.language === language && wanted.has(a.alias_key))
      .sort((a, b) => (a.alias_key < b.alias_key ? -1 : a.alias_key > b.alias_key ? 1 : a.item_id - b.item_id))
      .map(a => ({ ...this.item(a.item_id)!, alias_key: a.alias_key }));
  }
  /** The time of each item's newest observation. */
  lastObserved(ids: number[]): Map<number, string> {
    const out = new Map<number, string>();
    for (const id of ids) for (const o of this.index.observations.get(id) ?? []) if (o.occurred_at > (out.get(id) ?? "")) out.set(id, o.occurred_at);
    return out;
  }
  /** The spellings remembered for an item, oldest first. */
  aliases(itemId: number): string[] { return this.aliasesWhere(a => a.item_id === itemId).map(a => a.alias); }
  /** The remembered spellings of every word of a language (or of all), by word, oldest first. */
  aliasesByItem(language: string | null): Map<number, string[]> {
    const out = new Map<number, string[]>();
    for (const a of this.index.aliases) if (language === null || a.language === language) out.set(a.item_id, [...(out.get(a.item_id) ?? []), a.alias]);
    return out;
  }

  // ─── pronunciations ─────────────────────────────────────────────────────
  /** A word's pronunciations, in their order. */
  pronunciations(itemId: number): PronunciationRow[] {
    return (this.index.items.has(itemId) ? this.index.pronunciations.get(itemId)?.pronunciations ?? [] : []).map((row, position) => ({ item_id: itemId, position, ...row }));
  }
  /** The pronunciations of every word of a language (or of all), by word, in their order. */
  pronunciationsByItem(language: string | null): Map<number, PronunciationRow[]> {
    const out = new Map<number, PronunciationRow[]>();
    for (const item of this.index.items.values()) {
      const rows = language === null || item.language === language ? this.pronunciations(item.id) : [];
      if (rows.length) out.set(item.id, rows);
    }
    return out;
  }
  /** A new fetch replaces the word's pronunciations. `meaning` is the meaning the fetch was asked for; when the saved
   * meaning changed since, the rows are saved and the word stays out of date. `removals` is the count when the fetch
   * was asked for: after a removal the answer may rest on what was removed, so it is not saved. */
  replacePronunciations(itemId: number, rows: readonly Pronunciation[], fetchedAt: string, meaning?: string, removals = this.removed, signal?: AbortSignal): Promise<void> {
    return this.write(scope => {
      signal?.throwIfAborted();
      if (removals !== this.removed) throw new Error("Records were removed while this was being fetched. Fetch it again.");
      const item = this.index.items.get(itemId);
      if (!item) throw new Error(`Unknown item ${itemId}.`);
      this.save(scope, { pronunciations: [{ item_id: itemId, fetched_at: fetchedAt, meaning: meaning ?? item.meaning,
        pronunciations: rows.map(row => ({ pronunciation: row.pronunciation, notation: row.notation, meaning: row.meaning })) }] });
    }, signal);
  }
  /** The notation most of the learner's other words in the language are written in (counted by words; a tie goes
   * to the most recently fetched), leaving out the words in `exceptIds`. Null when none has a pronunciation. */
  notationInUse(language: string, exceptIds: readonly number[]): string | null {
    const used = new Map<string, { words: number; latest: string }>();
    for (const item of this.index.items.values()) {
      if (item.language !== language || exceptIds.includes(item.id)) continue;
      for (const notation of new Set(this.pronunciations(item.id).map(row => row.notation))) {
        const seen = used.get(notation) ?? { words: 0, latest: "" };
        const fetched = item.pronunciations_fetched_at ?? "";
        used.set(notation, { words: seen.words + 1, latest: fetched > seen.latest ? fetched : seen.latest });
      }
    }
    const [best] = [...used].sort(([a, x], [b, y]) => y.words - x.words || (y.latest < x.latest ? -1 : y.latest > x.latest ? 1 : a < b ? -1 : 1));
    return best ? best[0] : null;
  }

  // ─── batch save ─────────────────────────────────────────────────────────
  /** Redelivery-safe: a batchId already saved or skipped writes nothing. Every new item is saved as a new
   * word, also when a word with its letters is saved: the pipeline decides. An observation for an item and message that
   * already has one is left out, so an edited message seen again adds nothing. Each of `messageIds` (the batch's
   * messages) is recorded as processed for the chat. `signal` is the batch's: once it is revoked nothing is saved. */
  /** `removals` is the count read before the models were asked: what they were shown may since have been asked to be
   * removed, so the batch is then refused and read again. */
  saveBatch(chatId: string, batchId: string, items: NewItem[], observations: NewObservation[],
    meaningAdditions: { item_id: number; addition: string }[] = [], messageIds: readonly string[] = [], signal?: AbortSignal,
    removals = this.removed): Promise<{ itemIds: number[]; already: boolean }> {
    return this.write(scope => {
      if (this.isRemoving(chatId) || this.batchState(chatId, batchId)) return { itemIds: [], already: true };
      this.requireNoRemovalSince(removals);
      const ids = highestIds(this.records);
      const refs = new Map<string, number>();
      for (const item of items) refs.set(item.ref, ++ids.item);
      const answered = new Set<string>();
      const touched = new Set<number>();
      const rows: NonNullable<Change["observations"]> = [];
      for (const o of observations) {
        const itemId = "item_id" in o ? o.item_id : refs.get(o.item_ref);
        if (itemId === undefined) throw new Error(`Unknown item reference ${(o as { item_ref: string }).item_ref}.`);
        if (!this.index.items.has(itemId) && ![...refs.values()].includes(itemId)) throw new Error(`Unknown item ${itemId}.`);
        const questionType = o.question_type ?? null;
        if (questionType !== null && !(QUESTION_TYPES as readonly string[]).includes(questionType)) throw new Error(`Unknown question type "${questionType}".`);
        const row: ObservationRow = { id: ids.observation + 1, item_id: itemId, modality: o.modality, task: o.task, help: o.help, outcome: o.outcome, claim: o.claim,
          used_form: o.used_form, usage: o.usage ?? null, quote: o.quote, fix: o.fix, chat_id: o.chat_id, message_id: o.message_id, occurred_at: o.occurred_at,
          question_form: o.question_form ?? null, question_type: questionType };
        const invalid = observationError(row);
        if (invalid) throw new Error(invalid);
        const at = pair(pair(itemId, o.chat_id), o.message_id);
        if (this.index.answered.has(at) || answered.has(at)) continue; // this item already has an observation from this message
        answered.add(at);
        touched.add(itemId);
        ids.observation++;
        rows.push({ ...row, spelling: o.spelling !== false });
      }
      this.save(scope, {
        words: [
          ...items.map(item => ({ type: "word" as const, id: refs.get(item.ref)!, language: item.language, kind: item.kind, form: item.form, form_key: item.form_key,
            meaning: item.meaning, chat_id: chatId, message_id: rows.find(row => row.item_id === refs.get(item.ref))?.message_id ?? null })),
          ...meaningAdditions.flatMap(({ item_id, addition }) => (this.index.items.has(item_id) && addition.trim()
            ? [{ type: "meaning" as const, item_id, addition: addition.trim(), chat_ids: [chatId] }] : [])),
        ],
        observations: rows,
        finalized: { chat_id: chatId, batch_id: batchId, message_ids: [...messageIds], outcome: "saved" },
      });
      return { itemIds: [...touched], already: false };
    }, signal);
  }

  /** Saves the words a practice question brings, each with its meaning, as a word, or as an
   * expression when its form holds a space or "…". A form a saved item matches by key, known spelling or mark
   * variant (markVariants) saves nothing, unless it is marked "new" (a second word with those letters).
   * One word per letters per call, and a meaning is never overwritten. No observation: a word is due only
   * after its first rated answer. Returns the new items' ids. */
  saveBroughtWords(language: string, words: readonly BroughtWord[], chatId: string): Promise<number[]> {
    return this.saveQuestions(language, words, chatId, () => []);
  }

  /** Saves what a turn's questions bring in one write: the new words (saveBroughtWords) and the saved words each
   * question used. `uses` is asked once the new words are in the records it reads. */
  saveQuestions(language: string, words: readonly BroughtWord[], chatId: string, uses: () => readonly Use[]): Promise<number[]> {
    return this.write(scope => {
      if (this.isRemoving(chatId)) return [];
      let id = highestIds(this.records).item;
      const inserted = new Map<string, number>();
      const rows: NonNullable<Change["words"]> = [];
      /** The new words, each with the questions that brought it. */
      const brought: Use[] = [];
      for (const { form, meaning, new: isNew, messageId, question } of words) {
        const key = formKey(form, language);
        // The same letters, optional marks and punctuation at the ends aside, as the identity lookup (sameLetters).
        const letters = markFold(trimEnds(key));
        let made = inserted.get(letters);
        if (made === undefined) {
          if (isNew !== true && this.markVariants(language, key).length) continue;
          const shown = displayForm(form);
          made = ++id;
          rows.push({ type: "word", id: made, language, kind: /\s|…/.test(shown) ? "expression" : "word", form: shown, form_key: key, meaning: meaning.trim(),
            chat_id: chatId, message_id: messageId ?? null });
          inserted.set(letters, made);
        }
        if (messageId !== undefined && question !== undefined) brought.push({ itemId: made, messageId, question });
      }
      this.index = derive({ ...this.records, words: [...this.records.words, ...rows.map(row => ({ op: "", ...row }))] });
      const at = (itemId: number, messageId: string, question = "") => pair(pair(itemId, messageId), question);
      const known = new Set(this.records.words.flatMap(row => (row.type === "use" && row.chat_id === chatId ? [at(row.item_id, row.message_id, row.question)] : [])));
      for (const { itemId, messageId, question } of [...brought, ...uses()]) {
        const key = at(itemId, messageId, question);
        if (known.has(key) || !this.index.items.has(itemId)) continue;
        known.add(key);
        rows.push({ type: "use", item_id: itemId, chat_id: chatId, message_id: messageId, ...(question === undefined ? {} : { question }) });
      }
      this.save(scope, { words: rows });
      return [...inserted.values()];
    });
  }

  /** The observations saved from one message of the chat, oldest first (an answer's results). */
  observationsFor(chatId: string, messageId: string): ObservationRow[] {
    return this.records.observations.filter(o => o.chat_id === chatId && o.message_id === messageId && this.index.items.has(o.item_id))
      .sort((a, b) => a.id - b.id).map(observationRow);
  }

  // ─── purge ──────────────────────────────────────────────────────────────
  /** Saves that the learner asked to remove this session's traces. From then on it is never recorded again, and the
   * removal is finished at the next start if it stops. */
  markRemoving(chatId: string): Promise<void> {
    const run = this.storage.withWriteScope(scope => {
      markRemoving(scope, this.records, chatId);
      // What is being fetched now was asked with this session's words, so it is not saved.
      this.removed++;
      this.refresh();
    });
    this.writes = Promise.allSettled([this.writes, run]);
    return run;
  }

  /** Remove one chat's records from the files: its observations (and so the spellings only they taught), its question
   * uses and meaning additions (with the pronunciations of a word that loses one, which may describe it), then every
   * word the chat saved that no other chat answered or used. The words that keep observations from other chats lose
   * their assessments (an assessment may rest on the removed ones; the next run assesses them again from what is left).
   * Returns the ids of the words removed.
   *
   * A removal that stops part way can be run again: the chat is marked first, so nothing records it again, and each
   * file is rewritten before the records it is worked out from, so observations come after what depends on them and
   * words come last. */
  purgeChat(chatId: string, otherUses: () => readonly ChatUse[] = () => []): Promise<number[]> {
    return this.write(scope => {
      const records = this.records;
      // Uses read from other sessions' saved questions, which may not be recorded yet. They keep a word by
      // themselves, whether or not there is room to record them.
      // Read with every word in view: a word readers no longer see may be one a saved question holds.
      this.index = derive(records, true);
      const read = otherUses().filter(use => !this.isRemoving(use.chatId));
      this.refresh();
      this.removed++;
      // Ids already given out are kept first: removing records must not free them. Only the last such row is needed.
      // The chat's receipts go in the same replacement, so a full file has room for that row.
      const ids = { op: randomUUID(), ids: highestIds(records) };
      rewrite(scope, records, "finalized", [...records.finalized.filter(row => !row.ids && row.chat_id !== chatId), ids]);

      const observations = records.observations.filter(o => o.chat_id !== chatId);
      const theirs = records.observations.filter(o => o.chat_id === chatId);
      const touched = new Set(theirs.map(o => o.item_id)), gone = new Set(theirs.map(o => o.id));
      /** Another chat that answered or used the word, with the message that did. */
      const supporter = new Map<number, { chat_id: string; message_id: string }>();
      for (const row of records.words) if (row.type === "use" && row.chat_id !== chatId) supporter.set(row.item_id, row);
      for (const use of read) supporter.set(use.itemId, { chat_id: use.chatId, message_id: use.messageId });
      for (const o of observations) supporter.set(o.item_id, o);
      const removed = new Set<number>();
      const shrunk = new Set(records.words.flatMap(row => (row.type === "meaning" && row.chat_ids.includes(chatId) ? [row.item_id] : [])));
      const words = records.words.flatMap<WordRecord>(row => {
        if (row.type === "use") return row.chat_id === chatId ? [] : [row];
        if (row.type === "meaning") return row.chat_ids.includes(chatId) ? [] : [row];
        if (row.chat_id !== chatId) return [row];
        const other = supporter.get(row.id);
        if (other) return [{ ...row, chat_id: other.chat_id, message_id: other.message_id }];
        removed.add(row.id);
        return [];
      }).filter(row => row.type === "word" || !removed.has(row.item_id));
      const reassess = (itemId: number) => touched.has(itemId) || shrunk.has(itemId) || removed.has(itemId);

      rewrite(scope, records, "assessments", records.assessments.filter(a => !reassess(a.item_id) && !a.cited.some(id => gone.has(id))));
      rewrite(scope, records, "pronunciations", records.pronunciations.filter(p => !removed.has(p.item_id) && !shrunk.has(p.item_id)));
      writeRetry(scope, records.retry = {
        batches: records.retry.batches.filter(b => b.chat_id !== chatId),
        assessments: records.retry.assessments.filter(a => !reassess(a.item_id)),
        review: records.retry.review.filter(itemId => !removed.has(itemId)),
        removing: records.retry.removing,
      });
      rewrite(scope, records, "observations", observations);
      rewrite(scope, records, "words", withUses(words, read));
      this.fullError = null;
      return [...removed];
    }, undefined, scope => markRemoving(scope, this.records, chatId));
  }

  // ─── schedules ──────────────────────────────────────────────────────────
  /** When a word is next due, worked out from its observations with the retention setting of now. */
  schedule(itemId: number): ScheduleRow | undefined {
    if (!this.schedules.has(itemId)) {
      const next = applyRatings(null, this.index.observations.get(itemId) ?? [], { retention: this.settings().retention });
      this.schedules.set(itemId, next ? toRow(itemId, next) : undefined);
    }
    const row = this.schedules.get(itemId);
    return row && { ...row };
  }
  /** Scheduled items of one language with their current level and weak points (for due_items). An item
   * that waits for an answer (see waitsForAnswer) is left out; it comes in once it is tested. */
  scheduledItems(language: string): ScheduledItem[] {
    return this.itemsIn(language).flatMap(item => {
      const schedule = this.schedule(item.id);
      if (!schedule || this.waitsForAnswer(item.id)) return [];
      const assessment = this.currentAssessment(item.id);
      const { due, due_day, state, last_review } = schedule;
      return [{ ...item, level: assessment?.level ?? null, weak_points: assessment?.weak_points ?? null, due, due_day, state, last_review }];
    });
  }
  /** True when the item's record holds no tested observation and one of its claims says the learner does not
   * know it (dont_know, or asked_meaning that is not a hinge tap). */
  claimedUnknown(itemId: number): boolean { return saidUnknown(this.index.observations.get(itemId) ?? []); }
  /** True when the item's record holds no tested observation and a "don't know" or "asked the meaning"
   * claim, a hinge tap included: it is not scheduled for the learner until it has an answer. */
  waitsForAnswer(itemId: number): boolean { return waits(this.index.observations.get(itemId) ?? []); }
  /** Every answer (no claims) of a language's words, or of all, by word, oldest first. */
  attemptsByItem(language: string | null): Map<number, ObservationRow[]> {
    const out = new Map<number, ObservationRow[]>();
    for (const item of this.index.items.values()) {
      const rows = language === null || item.language === language ? this.datedAttempts(item.id) : [];
      if (rows.length) out.set(item.id, rows);
    }
    return out;
  }
  /** One word's answers as attemptsByItem reads them. */
  datedAttempts(itemId: number): ObservationRow[] {
    return (this.index.observations.get(itemId) ?? []).filter(o => o.claim === null).sort(byTime).map(o => ({ ...o }));
  }
  /** The quotes of an item's answers saved as right, newest first (the pronunciation call's sentences). */
  rightQuotes(itemId: number): string[] { return this.datedAttempts(itemId).reverse().filter(o => o.outcome === "right").map(o => o.quote); }

  // ─── observations & assessments ─────────────────────────────────────────
  currentAssessment(itemId: number): AssessmentRow | undefined {
    const record = this.index.assessments.get(itemId)?.at(-1);
    return record && assessmentRow(record);
  }
  /** The words with a stored level, by id. */
  assessedItems(): number[] { return [...this.index.assessments.keys()].sort((a, b) => a - b); }
  assessments(itemId: number): AssessmentRow[] { return (this.index.assessments.get(itemId) ?? []).map(assessmentRow).reverse(); }
  citations(assessmentId: number): number[] {
    return [...this.records.assessments.find(a => a.id === assessmentId)?.cited ?? []].sort((a, b) => a - b);
  }
  observationsAfter(itemId: number, afterId: number): ObservationRow[] {
    return (this.index.observations.get(itemId) ?? []).filter(o => o.id > afterId).map(o => ({ ...o }));
  }
  latestObservations(itemId: number, limit: number, afterId = 0): ObservationRow[] { return this.observationsAfter(itemId, afterId).slice(-limit); }
  allObservations(itemId: number): ObservationRow[] { return this.observationsAfter(itemId, 0).reverse(); }
  /** Whether a pending removal touches the word, so it is not assessed. */
  withheld(itemId: number): boolean { return this.index.withheld.has(itemId); }
  /** Saves a judgment, which ends the word's wait for one. `review` marks it for a fresh one instead, as for a level
   * the code moved. Nothing is saved, and null returned, for a withheld word: the judgment was asked before the
   * removal was. */
  saveAssessment(a: Omit<AssessmentRow, "id">, citedIds: number[], meaningAddition: string | undefined, { review = false } = {}): Promise<number | null> {
    return this.write(scope => {
      if (this.withheld(a.item_id)) return null;
      const item = this.index.items.get(a.item_id);
      if (!item) throw new Error(`Unknown item ${a.item_id}.`);
      const unknown = citedIds.find(id => !this.index.observationIds.has(id));
      if (unknown !== undefined) throw new Error(`Unknown observation ${unknown}.`);
      const id = highestIds(this.records).assessment + 1;
      const { retry } = this.records;
      const others = retry.review.filter(itemId => itemId !== a.item_id);
      // The chats whose answers the judgment could rest on: removing one removes the meaning it added.
      const chats = [...new Set(this.records.observations.filter(o => o.item_id === a.item_id && o.id <= a.last_observation_id).map(o => o.chat_id))];
      this.save(scope, {
        assessments: [{ id, ...a, cited: [...new Set(citedIds)] }],
        ...(meaningAddition && grown(item.meaning, meaningAddition) !== item.meaning
          ? { words: [{ type: "meaning" as const, item_id: a.item_id, addition: meaningAddition.trim(), chat_ids: chats }] } : {}),
        ...(review || retry.review.includes(a.item_id) || retry.assessments.some(f => f.item_id === a.item_id)
          ? { retry: { ...retry, assessments: retry.assessments.filter(f => f.item_id !== a.item_id), review: review ? [...others, a.item_id] : others } } : {}),
      });
      return id;
    });
  }
  /** The words marked for a fresh assessment, by id. */
  markedForReview(): number[] { return this.records.retry.review.filter(id => this.index.items.has(id)).sort((a, b) => a - b); }
  /** Failed tries at assessing the item since `newestObservationId` became its newest observation. */
  assessmentFailures(itemId: number, newestObservationId: number): number {
    return this.records.retry.assessments.find(a => a.item_id === itemId && a.last_observation_id === newestObservationId)?.attempts ?? 0;
  }
  /** Count one failed try. Returns the tries so far for this newest observation. */
  /** The count of failures on this evidence, or null for a withheld word, which counts none. */
  recordAssessmentFailure(itemId: number, newestObservationId: number): Promise<number | null> {
    return this.write(scope => {
      if (this.withheld(itemId)) return null;
      const attempts = this.assessmentFailures(itemId, newestObservationId) + 1;
      const { retry } = this.records;
      this.save(scope, { retry: { ...retry, assessments: [...retry.assessments.filter(a => a.item_id !== itemId), { item_id: itemId, last_observation_id: newestObservationId, attempts }] } });
      return attempts;
    });
  }
  /** Items with observations newer than their current assessment (candidates for the due check). */
  itemsWithUnassessedEvidence(): number[] {
    return [...this.index.observations].filter(([itemId, list]) => list.at(-1)!.id > (this.currentAssessment(itemId)?.last_observation_id ?? 0)).map(([itemId]) => itemId);
  }

  // ─── read models for tools and the view ─────────────────────────────────
  itemSummaries(language: string | null): ItemSummary[] {
    return [...this.index.items.values()].filter(item => language === null || item.language === language).map(item => {
      const assessment = this.currentAssessment(item.id);
      const schedule = this.schedule(item.id);
      const observations = this.index.observations.get(item.id) ?? [];
      return {
        ...item, level: assessment?.level ?? null, assessed_at: assessment?.created_at ?? null,
        due: schedule?.due ?? null, due_day: schedule?.due_day ?? null, state: schedule?.state ?? null, last_review: schedule?.last_review ?? null,
        observation_count: observations.length, last_seen: this.lastObserved([item.id]).get(item.id) ?? null,
        said_unknown: saidUnknown(observations), waits_for_answer: waits(observations),
      };
    }).sort((a, b) => ((a.last_seen ?? "") < (b.last_seen ?? "") ? 1 : (a.last_seen ?? "") > (b.last_seen ?? "") ? -1 : b.id - a.id));
  }
}

interface ScheduledItem extends ItemRow {
  level: Level | null; weak_points: string | null; due: string; due_day: string | null; state: ScheduleState; last_review: string | null;
}

interface ItemSummary extends ItemRow {
  level: Level | null; assessed_at: string | null; observation_count: number; last_seen: string | null;
  due: string | null; due_day: string | null; state: ScheduleState | null; last_review: string | null;
  /** The learner only said they do not know it (see claimedUnknown): listed, never counted as due. */
  said_unknown: boolean;
  /** No answer yet, only a "don't know" or "asked the meaning" claim (see waitsForAnswer): never due. */
  waits_for_answer: boolean;
}
