/** Every database read and write. No model code here. */
import { DatabaseSync } from "node:sqlite";
import { HINGE_TAP_QUOTE, QUESTION_TYPES, SCHEMA, SCHEMA_VERSION } from "./schema.ts";
import { accentFree, displayForm, formKey, markFold, mixedScripts, romanized, spacedScript, trimEnds } from "../words/normalize.ts";
import { DEFAULT_SETTINGS, cloneSettings, languagesError, parseSettings, type Settings } from "../sessions/settings.ts";
import { languageError } from "../sessions/languages.ts";
import type { Level } from "../ladder/weights.ts";
import { applyRatings, type RatedObservation } from "../ladder/rating.ts";
import type { Schedule, ScheduleState } from "../ladder/scheduler.ts";

export type Kind = "word" | "expression";

/** A meaning stops growing at this many characters. */
const MEANING_MAX = 300;

export interface ItemRow {
  id: number; language: string; kind: Kind; form: string; form_key: string; meaning: string;
  /** When the pronunciations were last fetched, or null when never; and 1 once the meaning grew since. */
  pronunciations_fetched_at: string | null; pronunciations_stale: 0 | 1;
}
/** One way of saying a word, with the part of its saved meaning that goes with it. */
export interface PronunciationRow { item_id: number; position: number; pronunciation: string; notation: string; meaning: string }
type NewPronunciation = Omit<PronunciationRow, "item_id" | "position">;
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
interface AssessmentRow {
  id: number; item_id: number; level: Level; reason: string; weak_points: string | null;
  trigger: "threshold" | "contradiction"; model: string; last_observation_id: number; created_at: string;
}
interface ScheduleRow {
  item_id: number; due: string; due_day: string | null; stability: number; difficulty: number; elapsed_days: number;
  scheduled_days: number; reps: number; lapses: number; learning_steps: number; state: ScheduleState; last_review: string | null;
}

function toSchedule(row: ScheduleRow): Schedule {
  const { item_id: _id, due, due_day, last_review, ...rest } = row;
  return { ...rest, due: Date.parse(due), last_review: last_review === null ? null : Date.parse(last_review), ...(due_day ? { dueDay: due_day } : {}) };
}

function toRow(itemId: number, s: Schedule): ScheduleRow {
  return {
    item_id: itemId, due: new Date(s.due).toISOString(), due_day: s.dueDay ?? null, stability: s.stability, difficulty: s.difficulty,
    elapsed_days: s.elapsed_days, scheduled_days: s.scheduled_days, reps: s.reps, lapses: s.lapses, learning_steps: s.learning_steps,
    state: s.state, last_review: s.last_review === null ? null : new Date(s.last_review).toISOString(),
  };
}

export interface NewItem {
  /** Local reference used by observations in the same save. */
  ref: string;
  language: string; kind: Kind; form: string; form_key: string; meaning: string;
}
export type NewObservation = Omit<ObservationRow, "id" | "item_id" | "usage" | "question_form" | "question_type">
  & { usage?: string | null; question_form?: string | null; question_type?: string | null;
    /** Whether the background check marked the used form as the same word form written
     * another way. Read when the observation is saved, never stored. The batch pipeline, the one production caller,
     * always gives it; a caller that leaves it out saves the spelling, under the code's refusals. */
    spelling?: boolean } & ({ item_id: number } | { item_ref: string });

/** A marked spelling the code still refuses, by its key and the item's: a romanised
 * form; a form that mixes scripts (a Latin o in молокo); a form of several words for an item of one word, in a
 * script written with spaces ("kaufe ich heute im Supermarkt ein" for einkaufen; in a script written without them a
 * space is no word break); punctuation at either end ("ご注文は?"), except an apostrophe at the end; and a form equal to the item's after markFold, which
 * already finds the item. */
function spellingRefused(aliasKey: string, itemKey: string, language: string): boolean {
  if (romanized(aliasKey, language) || mixedScripts(aliasKey)) return true;
  if (spacedScript(language) && /\s/u.test(aliasKey) && !/\s/u.test(itemKey)) return true;
  // An apostrophe at the end stays (the key holds a curly one as "'"): "perche'" is how an Italian accent is
  // typed without the key for it.
  if (/^\p{P}/u.test(aliasKey) || (/\p{P}$/u.test(aliasKey) && !aliasKey.endsWith("'"))) return true;
  return markFold(aliasKey) === markFold(itemKey);
}

const UNTESTED = "NOT EXISTS (SELECT 1 FROM observation o WHERE o.item_id = i.id AND o.claim IS NULL)";
/** The item `i` has no tested observation, and a claim that the learner does not know it or asked what
 * it means, a tap in a hinge reading included: it waits for an answer and is never due. */
const WAITS_FOR_ANSWER = `(${UNTESTED}
  AND EXISTS (SELECT 1 FROM observation o WHERE o.item_id = i.id AND o.claim IN ('dont_know', 'asked_meaning')))`;
/** The same, with a claim where the learner said so. A tap on a supporting word of a hinge reading asked its
 * meaning and says nothing about knowing it. */
const SAID_UNKNOWN = `(${UNTESTED}
  AND EXISTS (SELECT 1 FROM observation o WHERE o.item_id = i.id
    AND (o.claim = 'dont_know' OR (o.claim = 'asked_meaning' AND o.quote <> '${HINGE_TAP_QUOTE}'))))`;

export class Store {
  readonly db: DatabaseSync;

  /** `now` is the clock a new database reads for reliable_since; tests pass their own. */
  constructor(file: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
    this.migrate();
  }

  close(): void { if (this.db.isOpen) this.db.close(); }

  /** A new file gets the schema; a file at this version is used as it is; a newer file is refused, never rewritten. */
  private migrate(): void {
    const version = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version > SCHEMA_VERSION)
      throw new Error(`The language repository database is version ${version}, newer than this plugin (${SCHEMA_VERSION}). Update the plugin.`);
    if (version === SCHEMA_VERSION) return;
    this.transaction(() => {
      this.db.exec(SCHEMA);
      // Answers count toward reliable from the time the database was created.
      this.setMeta("reliable_since", new Date(this.now()).toISOString());
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  // ─── meta ───────────────────────────────────────────────────────────────
  meta(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM plugin_meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }
  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO plugin_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }
  /** Until a languages list is saved, it is pre-filled with the languages already in the database. */
  settings(): Settings {
    const raw = this.meta("settings");
    let parsed: unknown = null;
    if (raw) { try { parsed = JSON.parse(raw); } catch { parsed = null; } }
    const settings = parsed ? parseSettings(parsed) : cloneSettings(DEFAULT_SETTINGS);
    if (!this.hasSavedLanguages(parsed)) settings.languages = this.storedLanguages();
    return settings;
  }
  private hasSavedLanguages(parsed: unknown): boolean {
    return !!parsed && typeof parsed === "object" && languagesError((parsed as { languages?: unknown }).languages) === undefined;
  }
  /** Every language with a saved item. */
  storedLanguages(): string[] {
    return (this.db.prepare("SELECT DISTINCT language FROM symbol_item ORDER BY language").all() as { language: string }[])
      .map(r => r.language).filter(code => languageError(code) === undefined);
  }
  saveSettings(settings: Settings): void { this.setMeta("settings", JSON.stringify(settings)); }
  /** The time the database was created, from which answers count toward reliable. */
  reliableSince(): string | undefined { return this.meta("reliable_since"); }
  /** The time the two-types rule turned on, written once on the first start with the rule on. */
  twoTypesSince(): string | undefined { return this.meta("two_types_since"); }

  // ─── processed batches ──────────────────────────────────────────────────
  skippedBatches(): Map<string, number> {
    const rows = this.db.prepare("SELECT chat_id, COUNT(*) AS n FROM processed_batch WHERE outcome = 'skipped' GROUP BY chat_id").all() as { chat_id: string; n: number }[];
    return new Map(rows.map(r => [r.chat_id, r.n]));
  }
  batchState(batchId: string): { outcome: "saved" | "skipped" | null } | undefined {
    return this.db.prepare("SELECT outcome FROM processed_batch WHERE batch_id = ?").get(batchId) as { outcome: "saved" | "skipped" | null } | undefined;
  }
  /** Count one strike at a batch, kept by the batch's first message so a batch that grows keeps its count. A
   * rejected answer counts toward `max` rejections and ends a run of crashes; a crash counts toward `max` crashes in a
   * row. At either `max` the batch is marked skipped. */
  recordBatchFailure(chatId: string, batchId: string, firstMessageId: string, strike: "rejected" | "crash", max: number): "retry" | "skipped" {
    return this.transaction(() => {
      this.db.prepare(strike === "rejected"
        ? `INSERT INTO batch_strike (chat_id, first_message_id, failures) VALUES (?, ?, 1)
           ON CONFLICT(chat_id, first_message_id) DO UPDATE SET failures = failures + 1, crashes = 0`
        : `INSERT INTO batch_strike (chat_id, first_message_id, crashes) VALUES (?, ?, 1)
           ON CONFLICT(chat_id, first_message_id) DO UPDATE SET crashes = crashes + 1`).run(chatId, firstMessageId);
      const { failures, crashes } = this.batchStrikes(chatId, firstMessageId);
      if (failures < max && crashes < max) return "retry";
      this.db.prepare(`INSERT INTO processed_batch (batch_id, chat_id, outcome) VALUES (?, ?, 'skipped')
        ON CONFLICT(batch_id) DO UPDATE SET outcome = 'skipped'`).run(batchId, chatId);
      return "skipped";
    });
  }
  batchStrikes(chatId: string, firstMessageId: string): { failures: number; crashes: number } {
    const row = this.db.prepare("SELECT failures, crashes FROM batch_strike WHERE chat_id = ? AND first_message_id = ?").get(chatId, firstMessageId) as { failures: number; crashes: number } | undefined;
    return { failures: row?.failures ?? 0, crashes: row?.crashes ?? 0 };
  }

  // ─── items ──────────────────────────────────────────────────────────────
  item(id: number): ItemRow | undefined {
    return this.db.prepare("SELECT * FROM symbol_item WHERE id = ?").get(id) as ItemRow | undefined;
  }
  /** The lowest-id word with this exact key. For tests and reading only: it never decides which word a form is. */
  itemByKey(language: string, formKey: string): ItemRow | undefined {
    return this.db.prepare("SELECT * FROM symbol_item WHERE language = ? AND form_key = ? ORDER BY id LIMIT 1").get(language, formKey) as ItemRow | undefined;
  }
  /** The words whose dictionary form is this key after markFold, punctuation at the ends ignored,
   * first by id. Known spellings are not included. */
  sameLetters(language: string, formKey: string): ItemRow[] {
    const folded = markFold(trimEnds(formKey));
    return this.itemsIn(language).filter(r => markFold(trimEnds(r.form_key)) === folded);
  }
  itemsByIds(language: string, ids: number[]): ItemRow[] {
    if (ids.length === 0) return [];
    const marks = ids.map(() => "?").join(",");
    return this.db.prepare(`SELECT * FROM symbol_item WHERE language = ? AND id IN (${marks}) ORDER BY id`).all(language, ...ids) as unknown as ItemRow[];
  }
  itemsIn(language: string): ItemRow[] {
    return this.db.prepare("SELECT * FROM symbol_item WHERE language = ? ORDER BY id").all(language) as unknown as ItemRow[];
  }
  /** Another item whose key is the same once accents are removed. Kind doesn't matter. Only for
   * offering look-alikes to the background check; tying a text to a saved word uses markVariants. */
  nearCandidates(language: string, formKey: string): ItemRow[] {
    const stripped = accentFree(formKey);
    return this.itemsIn(language).filter(r => r.form_key !== formKey && accentFree(r.form_key) === stripped);
  }
  /** The saved items whose key, or one of whose spellings, is this key after markFold
   * (exact letters, optional reading aids dropped), first by id, each once. Kind doesn't matter. */
  markVariants(language: string, formKey: string): ItemRow[] {
    // Punctuation at the ends is ignored on both sides ("¿cuánto es?" for "cuánto es").
    const folded = markFold(trimEnds(formKey));
    const ids = new Set(this.spellings(language).filter(s => markFold(trimEnds(s.key)) === folded).map(s => s.item_id));
    return this.itemsByIds(language, [...ids]);
  }
  /** Every spelling of the language: each item's form key, then each remembered spelling (alias is null for a form key). */
  spellings(language: string): { key: string; item_id: number; alias: string | null }[] {
    return this.db.prepare(`SELECT form_key AS key, id AS item_id, NULL AS alias, 0 AS source, id AS position FROM symbol_item WHERE language = ?
      UNION ALL SELECT alias_key, item_id, alias, 1, observation_id FROM item_alias WHERE language = ?
      ORDER BY source, position`).all(language, language)
      .map(r => { const row = r as { key: string; item_id: number; alias: string | null }; return { key: row.key, item_id: row.item_id, alias: row.alias }; });
  }
  /** Items that have one of these keys as a remembered spelling, with the key that matched. */
  itemsByAliasKeys(language: string, keys: string[]): (ItemRow & { alias_key: string })[] {
    if (keys.length === 0) return [];
    const marks = keys.map(() => "?").join(",");
    return this.db.prepare(`SELECT i.*, a.alias_key FROM item_alias a JOIN symbol_item i ON i.id = a.item_id
      WHERE a.language = ? AND a.alias_key IN (${marks}) ORDER BY a.alias_key, i.id`).all(language, ...keys) as unknown as (ItemRow & { alias_key: string })[];
  }
  /** The time of each item's newest observation. */
  lastObserved(ids: number[]): Map<number, string> {
    if (ids.length === 0) return new Map();
    const marks = ids.map(() => "?").join(",");
    const rows = this.db.prepare(`SELECT item_id, MAX(occurred_at) AS at FROM observation WHERE item_id IN (${marks}) GROUP BY item_id`).all(...ids) as { item_id: number; at: string }[];
    return new Map(rows.map(r => [r.item_id, r.at]));
  }
  /** The spellings remembered for an item, oldest first. */
  aliases(itemId: number): string[] {
    return (this.db.prepare("SELECT alias FROM item_alias WHERE item_id = ? ORDER BY observation_id").all(itemId) as { alias: string }[]).map(r => r.alias);
  }
  /** The remembered spellings of every word of a language (or of all), by word, oldest first: one query for the page. */
  aliasesByItem(language: string | null): Map<number, string[]> {
    const rows = this.db.prepare(`SELECT a.item_id, a.alias FROM item_alias a JOIN symbol_item i ON i.id = a.item_id
      WHERE (? IS NULL OR i.language = ?) ORDER BY a.item_id, a.observation_id`).all(language, language) as { item_id: number; alias: string }[];
    const out = new Map<number, string[]>();
    for (const row of rows) out.set(row.item_id, [...(out.get(row.item_id) ?? []), row.alias]);
    return out;
  }
  /** Add to the meaning with "; ". Text it already holds (any case) is skipped, and so is an
   * addition that would take it past MEANING_MAX characters. The meaning never gets shorter. A meaning that
   * grew marks the word's fetched pronunciations out of date, in plain code; a word never fetched has none to mark. */
  appendMeaning(itemId: number, addition: string): void {
    const text = addition.trim();
    const current = this.item(itemId)?.meaning;
    if (!text || current === undefined || current.toLowerCase().includes(text.toLowerCase())) return;
    const next = current ? `${current}; ${text}` : text;
    if (next.length > MEANING_MAX) return;
    this.db.prepare(`UPDATE symbol_item SET meaning = ?,
      pronunciations_stale = CASE WHEN pronunciations_fetched_at IS NULL THEN 0 ELSE 1 END WHERE id = ?`).run(next, itemId);
  }

  // ─── pronunciations ─────────────────────────────────────────────────────
  /** A word's pronunciations, in their order. */
  pronunciations(itemId: number): PronunciationRow[] {
    return this.db.prepare("SELECT * FROM item_pronunciation WHERE item_id = ? ORDER BY position").all(itemId) as unknown as PronunciationRow[];
  }
  /** The pronunciations of every word of a language (or of all), by word, in their order: one query for the page. */
  pronunciationsByItem(language: string | null): Map<number, PronunciationRow[]> {
    const rows = this.db.prepare(`SELECT p.* FROM item_pronunciation p JOIN symbol_item i ON i.id = p.item_id
      WHERE (? IS NULL OR i.language = ?) ORDER BY p.item_id, p.position`).all(language, language) as unknown as PronunciationRow[];
    const out = new Map<number, PronunciationRow[]>();
    for (const row of rows) out.set(row.item_id, [...(out.get(row.item_id) ?? []), row]);
    return out;
  }
  /** A new fetch replaces the word's pronunciations in one transaction: the old rows go, the new ones are saved
   * in order, the date is set and the stale mark cleared. `meaning` is the meaning the fetch was asked for; when
   * the saved meaning grew since, the rows are saved and the word stays out of date. */
  replacePronunciations(itemId: number, rows: readonly NewPronunciation[], fetchedAt: string, meaning?: string): void {
    this.transaction(() => {
      const item = this.item(itemId);
      if (!item) throw new Error(`Unknown item ${itemId}.`);
      this.db.prepare("DELETE FROM item_pronunciation WHERE item_id = ?").run(itemId);
      const insert = this.db.prepare("INSERT INTO item_pronunciation (item_id, position, pronunciation, notation, meaning) VALUES (?, ?, ?, ?, ?)");
      rows.forEach((row, position) => insert.run(itemId, position, row.pronunciation, row.notation, row.meaning));
      const stale = meaning !== undefined && meaning !== item.meaning ? 1 : 0;
      this.db.prepare("UPDATE symbol_item SET pronunciations_fetched_at = ?, pronunciations_stale = ? WHERE id = ?").run(fetchedAt, stale, itemId);
    });
  }
  /** The notation most of the learner's other words in the language are written in (counted by words; a tie goes
   * to the most recently fetched), leaving out the words in `exceptIds`. Null when none has a pronunciation. */
  notationInUse(language: string, exceptIds: readonly number[]): string | null {
    const marks = exceptIds.map(() => "?").join(",");
    const row = this.db.prepare(`SELECT p.notation, COUNT(DISTINCT p.item_id) AS words, MAX(i.pronunciations_fetched_at) AS latest
      FROM item_pronunciation p JOIN symbol_item i ON i.id = p.item_id
      WHERE i.language = ?${exceptIds.length ? ` AND i.id NOT IN (${marks})` : ""}
      GROUP BY p.notation ORDER BY words DESC, latest DESC, p.notation LIMIT 1`).get(language, ...exceptIds) as { notation: string } | undefined;
    return row?.notation ?? null;
  }

  // ─── batch save (one transaction) ─────────────────────────────
  /** Redelivery-safe: a batchId already saved or skipped writes nothing. Every new item is saved as a new
   * word, also when a word with its letters is saved: the pipeline decides. An observation for an item and message that already has one is left out,
   * together with its rating and spelling, so an edited message seen again adds nothing. Each of `messageIds`
   * (the batch's messages) is recorded as processed for the chat. */
  saveBatch(chatId: string, batchId: string, items: NewItem[], observations: NewObservation[],
    meaningAdditions: { item_id: number; addition: string }[] = [], messageIds: readonly string[] = []): { itemIds: number[]; already: boolean } {
    return this.transaction(() => {
      if (this.batchState(batchId)?.outcome) return { itemIds: [], already: true };
      const refs = new Map<string, number>();
      const keys = new Map<number, { language: string; form_key: string }>();
      const insertItem = this.db.prepare("INSERT INTO symbol_item (language, kind, form, form_key, meaning) VALUES (?, ?, ?, ?, ?)");
      for (const item of items) {
        const id = Number(insertItem.run(item.language, item.kind, item.form, item.form_key, item.meaning).lastInsertRowid);
        refs.set(item.ref, id);
        keys.set(id, { language: item.language, form_key: item.form_key });
      }
      const itemIds = this.insertObservations(observations, refs, keys);
      for (const { item_id, addition } of meaningAdditions) this.appendMeaning(item_id, addition);
      const processed = this.db.prepare("INSERT OR IGNORE INTO processed_message (chat_id, message_id) VALUES (?, ?)");
      for (const messageId of messageIds) processed.run(chatId, messageId);
      this.db.prepare(`INSERT INTO processed_batch (batch_id, chat_id, outcome) VALUES (?, ?, 'saved')
        ON CONFLICT(batch_id) DO UPDATE SET outcome = 'saved'`).run(batchId, chatId);
      return { itemIds, already: false };
    });
  }

  /** Saves the words a practice question brings, each with its meaning, as a word, or as an
   * expression when its form holds a space or "…". A form a saved item matches by key, known spelling or mark
   * variant (markVariants) saves nothing, unless it is marked "new" (a second word with those letters).
   * One word per letters per call, and a meaning is never overwritten. No schedule and no observation: a word is due only
   * after its first rated answer. Returns the new items' ids. */
  saveBroughtWords(language: string, words: readonly { form: string; meaning: string; new?: boolean }[]): number[] {
    return this.transaction(() => {
      const ids: number[] = [];
      const inserted = new Set<string>();
      const insert = this.db.prepare("INSERT INTO symbol_item (language, kind, form, form_key, meaning) VALUES (?, ?, ?, ?, ?)");
      for (const { form, meaning, new: isNew } of words) {
        const key = formKey(form, language);
        // The same letters, optional marks and punctuation at the ends aside, as the identity lookup (sameLetters).
        const letters = markFold(trimEnds(key));
        if (inserted.has(letters) || (isNew !== true && this.markVariants(language, key).length)) continue;
        const shown = displayForm(form);
        ids.push(Number(insert.run(language, /\s|…/.test(shown) ? "expression" : "word", shown, key, meaning.trim()).lastInsertRowid));
        inserted.add(letters);
      }
      return ids;
    });
  }

  /** Whether a saved batch held this message of the chat. */
  processedMessage(chatId: string, messageId: string): boolean {
    return this.db.prepare("SELECT 1 FROM processed_message WHERE chat_id = ? AND message_id = ?").get(chatId, messageId) !== undefined;
  }
  /** The observations saved from one message of the chat, oldest first (an answer's results). */
  observationsFor(chatId: string, messageId: string): ObservationRow[] {
    return this.db.prepare("SELECT * FROM observation WHERE chat_id = ? AND message_id = ? ORDER BY id").all(chatId, messageId) as unknown as ObservationRow[];
  }

  /** Inserts observations (one per item and message), the spellings right answers teach, and the ratings. Returns
   * the touched item ids. Runs inside the caller's transaction. */
  private insertObservations(observations: NewObservation[], refs: Map<string, number>, keys: Map<number, { language: string; form_key: string }>): number[] {
    const insertAlias = this.db.prepare("INSERT OR IGNORE INTO item_alias (language, alias_key, item_id, alias, observation_id) VALUES (?, ?, ?, ?, ?)");
    const insertObservation = this.db.prepare(`INSERT INTO observation
      (item_id, modality, task, help, outcome, claim, used_form, usage, quote, fix, chat_id, message_id, occurred_at, question_form, question_type)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(item_id, message_id) DO NOTHING`);
    const touched = new Map<number, RatedObservation[]>();
    for (const o of observations) {
      const itemId = "item_id" in o ? o.item_id : refs.get(o.item_ref);
      if (itemId === undefined) throw new Error(`Unknown item reference ${(o as { item_ref: string }).item_ref}.`);
      const questionType = o.question_type ?? null;
      if (questionType !== null && !(QUESTION_TYPES as readonly string[]).includes(questionType)) throw new Error(`Unknown question type "${questionType}".`);
      const result = insertObservation.run(itemId, o.modality, o.task, o.help, o.outcome, o.claim, o.used_form, o.usage ?? null, o.quote, o.fix, o.chat_id, o.message_id, o.occurred_at, o.question_form ?? null, questionType);
      if (!result.changes) continue; // this item already has an observation from this message
      // A right answer, helped or not, teaches the item a spelling only when the background
      // check marks its used form as the same word form written another way (spelling: true). Claims never do. A pick
      // from options never does either: the learner produced nothing, and the picked label is often a meaning in another
      // language. Only a written or spoken answer does: a read or heard answer is a meaning, often typed in another
      // language. A hear_type drill answer is saved as written only when the extractor says the learner wrote the language.
      if (o.spelling !== false && o.outcome === "right" && o.claim === null && o.task !== "options" && (o.modality === "wrote" || o.modality === "spoke") && o.used_form) {
        const item = keys.get(itemId) ?? this.item(itemId);
        if (!item) throw new Error(`Unknown item ${itemId}.`);
        const aliasKey = formKey(o.used_form, item.language);
        if (aliasKey && aliasKey !== item.form_key && !spellingRefused(aliasKey, item.form_key, item.language)) insertAlias.run(item.language, aliasKey, itemId, displayForm(o.used_form), Number(result.lastInsertRowid));
      }
      const list = touched.get(itemId) ?? [];
      list.push({ id: Number(result.lastInsertRowid), occurred_at: o.occurred_at, outcome: o.outcome, help: o.help, claim: o.claim, task: o.task });
      touched.set(itemId, list);
    }
    // Ratings move each touched item's schedule in the same transaction.
    const { retention } = this.settings();
    for (const [itemId, list] of touched) {
      const existing = this.schedule(itemId);
      const next = applyRatings(existing ? toSchedule(existing) : null, list, { retention });
      if (next) this.saveSchedule(toRow(itemId, next));
    }
    return [...touched.keys()];
  }

  // ─── purge ─────────────────────────────────────────────────────────
  /** Remove what one chat contributed: its observations and the spellings only they taught, then every item left with no
   * observation. The items that keep observations from other chats lose their assessments (an assessment may rest on
   * the removed ones; the next run assesses them again from what is left) and get their schedule rebuilt from the
   * observations left. Idempotent. Returns the ids of the items removed. */
  purgeChat(chatId: string): number[] {
    return this.transaction(() => {
      const touched = (this.db.prepare("SELECT DISTINCT item_id FROM observation WHERE chat_id = ?").all(chatId) as { item_id: number }[]).map(r => r.item_id);
      // A spelling another chat also taught stays: it is pointed at an observation left that teaches the same alias
      // key (a right written or spoken answer, no claim, not a pick from options), and goes only when none is left.
      const orphaned = this.db.prepare(`SELECT a.language, a.alias_key, a.item_id FROM item_alias a JOIN observation o ON o.id = a.observation_id
        WHERE o.chat_id = ?`).all(chatId) as { language: string; alias_key: string; item_id: number }[];
      const teachers = this.db.prepare(`SELECT id, used_form FROM observation WHERE item_id = ? AND chat_id <> ? AND outcome = 'right'
        AND claim IS NULL AND task <> 'options' AND modality IN ('wrote', 'spoke') AND used_form IS NOT NULL ORDER BY id`);
      const repoint = this.db.prepare("UPDATE item_alias SET observation_id = ? WHERE language = ? AND alias_key = ? AND item_id = ?");
      const dropAlias = this.db.prepare("DELETE FROM item_alias WHERE language = ? AND alias_key = ? AND item_id = ?");
      for (const a of orphaned) {
        const rows = teachers.all(a.item_id, chatId) as { id: number; used_form: string }[];
        const next = rows.find(r => formKey(r.used_form, a.language) === a.alias_key);
        if (next) repoint.run(next.id, a.language, a.alias_key, a.item_id);
        else dropAlias.run(a.language, a.alias_key, a.item_id);
      }
      for (const itemId of touched) {
        this.db.prepare("DELETE FROM assessment_citation WHERE assessment_id IN (SELECT id FROM assessment WHERE item_id = ?)").run(itemId);
        this.db.prepare("DELETE FROM assessment WHERE item_id = ?").run(itemId);
        this.db.prepare("DELETE FROM assessment_failure WHERE item_id = ?").run(itemId);
      }
      this.db.prepare("DELETE FROM observation WHERE chat_id = ?").run(chatId);
      const removed: number[] = [];
      const { retention } = this.settings();
      for (const itemId of touched) {
        const left = this.db.prepare("SELECT id, occurred_at, outcome, help, claim, task FROM observation WHERE item_id = ?").all(itemId) as { id: number; occurred_at: string; outcome: string | null; help: string | null; claim: string | null; task: string | null }[];
        this.db.prepare("DELETE FROM item_schedule WHERE item_id = ?").run(itemId);
        if (left.length === 0) {
          this.db.prepare("DELETE FROM item_alias WHERE item_id = ?").run(itemId);
          this.db.prepare("DELETE FROM item_pronunciation WHERE item_id = ?").run(itemId);
          this.db.prepare("DELETE FROM assessment_review WHERE item_id = ?").run(itemId);
          this.db.prepare("DELETE FROM symbol_item WHERE id = ?").run(itemId);
          removed.push(itemId);
          continue;
        }
        const next = applyRatings(null, left, { retention });
        if (next) this.saveSchedule(toRow(itemId, next));
      }
      this.db.prepare("DELETE FROM processed_batch WHERE chat_id = ?").run(chatId);
      this.db.prepare("DELETE FROM processed_message WHERE chat_id = ?").run(chatId);
      this.db.prepare("DELETE FROM batch_strike WHERE chat_id = ?").run(chatId);
      return removed;
    });
  }

  // ─── schedules ──────────────────────────────────────────────────────────
  schedule(itemId: number): ScheduleRow | undefined {
    return this.db.prepare("SELECT * FROM item_schedule WHERE item_id = ?").get(itemId) as ScheduleRow | undefined;
  }
  /** Scheduled items of one language with their current level and weak points (for due_items). An item
   * that waits for an answer (see waitsForAnswer) is left out; it comes in once it is tested. */
  scheduledItems(language: string): ScheduledItem[] {
    return this.db.prepare(`SELECT i.*, a.level, a.weak_points, s.due, s.due_day, s.state, s.last_review
      FROM symbol_item i JOIN item_schedule s ON s.item_id = i.id LEFT JOIN current_assessment a ON a.item_id = i.id
      WHERE i.language = ? AND NOT ${WAITS_FOR_ANSWER}`).all(language) as unknown as ScheduledItem[];
  }
  /** True when the item's record holds no tested observation and one of its claims says the learner does not
   * know it (dont_know, or asked_meaning that is not a hinge tap). */
  claimedUnknown(itemId: number): boolean {
    const row = this.db.prepare(`SELECT ${SAID_UNKNOWN} AS only FROM symbol_item i WHERE i.id = ?`).get(itemId) as { only: number } | undefined;
    return row?.only === 1;
  }
  /** True when the item's record holds no tested observation and a "don't know" or "asked the meaning"
   * claim, a hinge tap included: it is not scheduled for the learner until it has an answer. */
  waitsForAnswer(itemId: number): boolean {
    const row = this.db.prepare(`SELECT ${WAITS_FOR_ANSWER} AS waits FROM symbol_item i WHERE i.id = ?`).get(itemId) as { waits: number } | undefined;
    return row?.waits === 1;
  }
  /** Every answer (no claims) of a language's words, or of all, by word, oldest first, with
   * the word, date and id: one query for the page's ladders. */
  attemptsByItem(language: string | null): Map<number, AttemptRow[]> {
    const rows = this.db.prepare(`SELECT o.id, o.item_id, o.modality, o.task, o.outcome, o.help, o.question_form, o.question_type, o.occurred_at
      FROM observation o JOIN symbol_item i ON i.id = o.item_id
      WHERE o.claim IS NULL AND (? IS NULL OR i.language = ?) ORDER BY o.occurred_at, o.id`).all(language, language) as unknown as AttemptRow[];
    const out = new Map<number, AttemptRow[]>();
    for (const row of rows) { const list = out.get(row.item_id); if (list) list.push(row); else out.set(row.item_id, [row]); }
    return out;
  }
  /** One word's answers as attemptsByItem reads them. */
  datedAttempts(itemId: number): AttemptRow[] {
    return this.db.prepare(`SELECT id, item_id, modality, task, outcome, help, question_form, question_type, occurred_at FROM observation
      WHERE item_id = ? AND claim IS NULL ORDER BY occurred_at, id`).all(itemId) as unknown as AttemptRow[];
  }
  /** The quotes of an item's answers saved as right, newest first (the pronunciation call's sentences). */
  rightQuotes(itemId: number): string[] {
    return (this.db.prepare("SELECT quote FROM observation WHERE item_id = ? AND claim IS NULL AND outcome = 'right' ORDER BY occurred_at DESC, id DESC")
      .all(itemId) as { quote: string }[]).map(r => r.quote);
  }
  private saveSchedule(r: ScheduleRow): void {
    this.db.prepare(`INSERT INTO item_schedule (item_id, due, due_day, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, learning_steps, state, last_review)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(item_id) DO UPDATE SET due = excluded.due, due_day = excluded.due_day, stability = excluded.stability, difficulty = excluded.difficulty,
        elapsed_days = excluded.elapsed_days, scheduled_days = excluded.scheduled_days, reps = excluded.reps, lapses = excluded.lapses,
        learning_steps = excluded.learning_steps, state = excluded.state, last_review = excluded.last_review`)
      .run(r.item_id, r.due, r.due_day, r.stability, r.difficulty, r.elapsed_days, r.scheduled_days, r.reps, r.lapses, r.learning_steps, r.state, r.last_review);
  }

  // ─── observations & assessments ─────────────────────────────────────────
  currentAssessment(itemId: number): AssessmentRow | undefined {
    return this.db.prepare("SELECT * FROM current_assessment WHERE item_id = ?").get(itemId) as AssessmentRow | undefined;
  }
  /** The words with a stored level, by id. */
  assessedItems(): number[] {
    return (this.db.prepare("SELECT item_id FROM current_assessment ORDER BY item_id").all() as { item_id: number }[]).map(r => r.item_id);
  }
  assessments(itemId: number): AssessmentRow[] {
    return this.db.prepare("SELECT * FROM assessment WHERE item_id = ? ORDER BY id DESC").all(itemId) as unknown as AssessmentRow[];
  }
  citations(assessmentId: number): number[] {
    return (this.db.prepare("SELECT observation_id FROM assessment_citation WHERE assessment_id = ? ORDER BY observation_id").all(assessmentId) as { observation_id: number }[])
      .map(r => r.observation_id);
  }
  observationsAfter(itemId: number, afterId: number): ObservationRow[] {
    return this.db.prepare("SELECT * FROM observation WHERE item_id = ? AND id > ? ORDER BY id").all(itemId, afterId) as unknown as ObservationRow[];
  }
  latestObservations(itemId: number, limit: number, afterId = 0): ObservationRow[] {
    const rows = this.db.prepare("SELECT * FROM observation WHERE item_id = ? AND id > ? ORDER BY id DESC LIMIT ?")
      .all(itemId, afterId, limit) as unknown as ObservationRow[];
    return rows.reverse();
  }
  allObservations(itemId: number): ObservationRow[] {
    return this.db.prepare("SELECT * FROM observation WHERE item_id = ? ORDER BY id DESC").all(itemId) as unknown as ObservationRow[];
  }
  saveAssessment(a: Omit<AssessmentRow, "id">, citedIds: number[], meaningAddition: string | undefined): number {
    return this.transaction(() => {
      const result = this.db.prepare(`INSERT INTO assessment (item_id, level, reason, weak_points, trigger, model, last_observation_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(a.item_id, a.level, a.reason, a.weak_points, a.trigger, a.model, a.last_observation_id, a.created_at);
      const id = Number(result.lastInsertRowid);
      const cite = this.db.prepare("INSERT INTO assessment_citation (assessment_id, observation_id) VALUES (?, ?)");
      for (const observationId of new Set(citedIds)) cite.run(id, observationId);
      if (meaningAddition) this.appendMeaning(a.item_id, meaningAddition);
      this.db.prepare("DELETE FROM assessment_failure WHERE item_id = ?").run(a.item_id);
      this.db.prepare("DELETE FROM assessment_review WHERE item_id = ?").run(a.item_id);
      return id;
    });
  }
  /** Mark words for a fresh assessment; a word already marked stays marked once. */
  markForReview(itemIds: readonly number[]): void {
    const mark = this.db.prepare("INSERT OR IGNORE INTO assessment_review (item_id) VALUES (?)");
    for (const itemId of itemIds) mark.run(itemId);
  }
  /** The words marked for a fresh assessment, by id. */
  markedForReview(): number[] {
    return (this.db.prepare("SELECT item_id FROM assessment_review ORDER BY item_id").all() as { item_id: number }[]).map(r => r.item_id);
  }
  /** Failed tries at assessing the item since `newestObservationId` became its newest observation. */
  assessmentFailures(itemId: number, newestObservationId: number): number {
    const row = this.db.prepare("SELECT attempts FROM assessment_failure WHERE item_id = ? AND last_observation_id = ?").get(itemId, newestObservationId) as { attempts: number } | undefined;
    return row?.attempts ?? 0;
  }
  /** Count one failed try. Returns the tries so far for this newest observation. */
  recordAssessmentFailure(itemId: number, newestObservationId: number): number {
    const attempts = this.assessmentFailures(itemId, newestObservationId) + 1;
    this.db.prepare(`INSERT INTO assessment_failure (item_id, last_observation_id, attempts) VALUES (?, ?, ?)
      ON CONFLICT(item_id) DO UPDATE SET last_observation_id = excluded.last_observation_id, attempts = excluded.attempts`).run(itemId, newestObservationId, attempts);
    return attempts;
  }
  /** Items with observations newer than their current assessment (candidates for the due check). */
  itemsWithUnassessedEvidence(): number[] {
    return (this.db.prepare(`SELECT DISTINCT o.item_id FROM observation o
      LEFT JOIN current_assessment a ON a.item_id = o.item_id
      WHERE o.id > IFNULL(a.last_observation_id, 0)`).all() as { item_id: number }[]).map(r => r.item_id);
  }

  // ─── read models for tools and the view ─────────────────────────────────
  languages(): string[] {
    return (this.db.prepare("SELECT DISTINCT language FROM symbol_item ORDER BY language").all() as { language: string }[]).map(r => r.language);
  }
  itemSummaries(language: string | null): ItemSummary[] {
    return this.db.prepare(`SELECT i.*, a.level, a.created_at AS assessed_at, s.due, s.due_day, s.state, s.last_review,
        (SELECT COUNT(*) FROM observation o WHERE o.item_id = i.id) AS observation_count,
        (SELECT MAX(occurred_at) FROM observation o WHERE o.item_id = i.id) AS last_seen, ${SAID_UNKNOWN} AS said_unknown,
        ${WAITS_FOR_ANSWER} AS waits_for_answer
      FROM symbol_item i LEFT JOIN current_assessment a ON a.item_id = i.id LEFT JOIN item_schedule s ON s.item_id = i.id
      WHERE (? IS NULL OR i.language = ?)
      ORDER BY last_seen DESC, i.id DESC`).all(language, language)
      .map(r => ({ ...(r as unknown as ItemSummary), said_unknown: (r as { said_unknown: number }).said_unknown === 1,
        waits_for_answer: (r as { waits_for_answer: number }).waits_for_answer === 1 }));
  }
}

interface AttemptRow {
  id: number; item_id: number; modality: string | null; task: string | null; outcome: string | null; help: string | null;
  question_form: string | null; question_type: string | null; occurred_at: string;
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
