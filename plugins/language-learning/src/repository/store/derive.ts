/** What the records say, worked out from them: words with their meanings, remembered spellings, answers by word and
 * the current rows. None of it is saved, so it follows the records when they change. */
import { displayForm, formKey, markFold, mixedScripts, romanized, spacedScript } from "../words/normalize.ts";
import type { Records } from "./files.ts";
import type { AssessmentRecord, AssessmentRow, Kind, ObservationRecord, ObservationRow, Pronunciation, PronunciationRecord } from "./records.ts";

/** A meaning stops growing at this many characters. */
const MEANING_MAX = 300;

export interface ItemRow {
  id: number; language: string; kind: Kind; form: string; form_key: string; meaning: string;
  /** When the pronunciations were last fetched, or null when never; and 1 once the meaning changed since. */
  pronunciations_fetched_at: string | null; pronunciations_stale: 0 | 1;
}
export interface PronunciationRow extends Pronunciation { item_id: number; position: number }
export interface Alias { language: string; alias_key: string; item_id: number; alias: string; observation_id: number }

/** A marked spelling the code still refuses, by its key and the item's: a romanised form; a form that mixes scripts
 * (a Latin o in молокo); a form of several words for an item of one word, in a script written with spaces
 * ("kaufe ich heute im Supermarkt ein" for einkaufen; in a script written without them a space is no word break);
 * punctuation at either end ("ご注文は?"), except an apostrophe at the end; and a form equal to the item's after
 * markFold, which already finds the item. */
function spellingRefused(aliasKey: string, itemKey: string, language: string): boolean {
  if (romanized(aliasKey, language) || mixedScripts(aliasKey)) return true;
  if (spacedScript(language) && /\s/u.test(aliasKey) && !/\s/u.test(itemKey)) return true;
  // An apostrophe at the end stays (the key holds a curly one as "'"): "perche'" is how an Italian accent is
  // typed without the key for it.
  if (/^\p{P}/u.test(aliasKey) || (/\p{P}$/u.test(aliasKey) && !aliasKey.endsWith("'"))) return true;
  return markFold(aliasKey) === markFold(itemKey);
}

/** A right answer, helped or not, teaches its word a spelling only when the background check marked the used form as
 * the same word form written another way. Claims never do. A pick from options never does either: the learner produced
 * nothing, and the picked label is often a meaning in another language. Only a written or spoken answer does: a read or
 * heard answer is a meaning, often typed in another language. */
const teaches = (o: ObservationRecord) => o.spelling && o.outcome === "right" && o.claim === null && o.task !== "options"
  && (o.modality === "wrote" || o.modality === "spoke") && !!o.used_form;

/** Add to a meaning with "; ". Text it already holds (any case) is skipped, and so is an addition that would take it
 * past MEANING_MAX characters. */
export function grown(meaning: string, addition: string): string {
  const added = addition.trim();
  if (!added || meaning.toLowerCase().includes(added.toLowerCase())) return meaning;
  const next = meaning ? `${meaning}; ${added}` : added;
  return next.length > MEANING_MAX ? meaning : next;
}

export const observationRow = ({ op: _op, spelling: _spelling, ...row }: ObservationRecord): ObservationRow => row;
export const assessmentRow = ({ op: _op, cited: _cited, ...row }: AssessmentRecord): AssessmentRow => row;

export function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value); else map.set(key, [value]);
}

export interface Index {
  /** Words by id, in id order. */
  items: Map<number, ItemRow>;
  /** Each word's observations, by id. */
  observations: Map<number, ObservationRow[]>;
  /** "item\0chat\0message" of every observation: one per word and message of a chat. */
  answered: Set<string>;
  /** The words each chat's questions used or brought, by chat id. */
  used: Map<string, Set<number>>;
  /** The words each question used or brought, by "chat\0call". */
  asked: Map<string, Set<number>>;
  observationIds: Set<number>;
  /** The words a pending removal touches or deletes: they have no assessment, and get none, until it is finished. */
  withheld: Set<number>;
  /** Remembered spellings, by the observation that first taught each. */
  aliases: Alias[];
  /** Each word's assessments, by id. */
  assessments: Map<number, AssessmentRecord[]>;
  pronunciations: Map<number, PronunciationRecord>;
  /** A batch's outcome, by batch id. */
  batches: Map<string, { chatId: string; outcome: "saved" | "skipped" }>;
  /** "chat\0message" of the messages saved batches read, and of those given up on. */
  processed: Set<string>;
  skippedMessages: Set<string>;
}

export const pair = (a: string | number, b: string) => `${a}\u0000${b}`;

/** While a session's removal is unfinished, this reads the records as the finished removal leaves them, so nothing
 * new is made from what it removes: no observation or meaning from that session, no assessment or pronunciation that
 * may rest on one, and no word that nothing else holds up. `everyWord` keeps those words, for the removal itself,
 * which may still find another session holding one. */
export function derive(records: Records, everyWord = false): Index {
  const removing = new Set(records.retry.removing);
  const withheld = new Set<number>();
  const supported = new Set<number>();
  for (const row of records.words) if (row.type === "use" && !removing.has(row.chat_id)) supported.add(row.item_id);
  for (const row of records.observations) if (!removing.has(row.chat_id)) supported.add(row.item_id);
  const items = new Map<number, ItemRow>();
  for (const row of records.words) if (row.type === "word") {
    if (removing.has(row.chat_id) && !supported.has(row.id)) { withheld.add(row.id); if (!everyWord) continue; }
    items.set(row.id, { id: row.id, language: row.language, kind: row.kind, form: row.form, form_key: row.form_key, meaning: row.meaning,
      pronunciations_fetched_at: null, pronunciations_stale: 0 });
  }
  /** The words that lose an addition to their meaning. */
  const shrunk = new Set<number>();
  for (const row of records.words) if (row.type === "meaning") {
    if (row.chat_ids.some(chatId => removing.has(chatId))) { shrunk.add(row.item_id); withheld.add(row.item_id); continue; }
    const item = items.get(row.item_id);
    if (item) item.meaning = grown(item.meaning, row.addition);
  }
  const pronunciations = new Map(records.pronunciations.filter(row => !shrunk.has(row.item_id)).map(row => [row.item_id, row]));
  for (const [itemId, row] of pronunciations) {
    const item = items.get(itemId);
    if (item) { item.pronunciations_fetched_at = row.fetched_at; item.pronunciations_stale = row.meaning === item.meaning ? 0 : 1; }
  }

  const observations = new Map<number, ObservationRow[]>();
  const answered = new Set<string>(), observationIds = new Set<number>(), taught = new Set<string>();
  const aliases: Alias[] = [];
  for (const record of [...records.observations].sort((a, b) => a.id - b.id)) {
    const item = items.get(record.item_id);
    if (removing.has(record.chat_id)) withheld.add(record.item_id);
    if (!item || removing.has(record.chat_id)) continue;
    push(observations, record.item_id, observationRow(record));
    answered.add(pair(pair(record.item_id, record.chat_id), record.message_id));
    observationIds.add(record.id);
    if (!teaches(record)) continue;
    const key = formKey(record.used_form!, item.language);
    if (!key || key === item.form_key || spellingRefused(key, item.form_key, item.language)) continue;
    const at = pair(item.id, key);
    if (taught.has(at)) continue;
    taught.add(at);
    aliases.push({ language: item.language, alias_key: key, item_id: item.id, alias: displayForm(record.used_form!), observation_id: record.id });
  }

  const assessments = new Map<number, AssessmentRecord[]>();
  for (const record of [...records.assessments].sort((a, b) => a.id - b.id)) if (items.has(record.item_id) && !withheld.has(record.item_id)) push(assessments, record.item_id, record);

  const batches: Index["batches"] = new Map();
  const processed = new Set<string>(), skippedMessages = new Set<string>();
  for (const row of records.finalized) {
    if (row.chat_id === undefined || row.batch_id === undefined || row.outcome === undefined) continue;
    batches.set(pair(row.chat_id, row.batch_id), { chatId: row.chat_id, outcome: row.outcome });
    for (const messageId of row.message_ids ?? []) (row.outcome === "saved" ? processed : skippedMessages).add(pair(row.chat_id, messageId));
  }
  const used = new Map<string, Set<number>>(), asked = new Map<string, Set<number>>();
  const add = (map: Map<string, Set<number>>, key: string, id: number) => map.set(key, (map.get(key) ?? new Set<number>()).add(id));
  for (const row of records.words) if (row.type !== "meaning") {
    add(used, row.chat_id, row.type === "word" ? row.id : row.item_id);
    if (row.type === "use" && row.question !== undefined) add(asked, pair(pair(row.chat_id, row.message_id), row.question), row.item_id);
  }
  return { items, observations, answered, used, asked, observationIds, withheld, aliases, assessments, pronunciations, batches, processed, skippedMessages };
}
