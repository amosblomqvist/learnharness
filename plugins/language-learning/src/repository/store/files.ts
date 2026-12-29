/** The repository's files under repository/: reading them, finishing an interrupted write, and appending one.
 * Every function runs inside a storage write scope.
 *
 * A write of more than one row is first put in pending.json whole, then appended file by file, its finalized.jsonl
 * row last. A write found in pending.json without that row is finished from pending.json, so no model is asked again.
 * Every file and the whole of that write are checked before anything is changed. */
import { randomUUID } from "node:crypto";
import type { PluginWriteScope } from "learnharness-plugin-api";
import {
  FORMAT_VERSION, emptyRetry, isAssessmentRecord, isFinalizedRecord, isObservationRecord, isPronunciationRecord, isRetry, isWordRecord,
  type AssessmentRecord, type FinalizedRecord, type ObservationRecord, type PronunciationRecord, type Retry, type WordRecord,
} from "./records.ts";

const DIR = "repository/";
const FORMAT = `${DIR}format.json`, PENDING = `${DIR}pending.json`, RETRY = `${DIR}retry.json`, SETTINGS = `${DIR}settings.json`;
const LEDGERS = ["words", "observations", "assessments", "pronunciations", "finalized"] as const;
type Ledger = typeof LEDGERS[number];
const path = (ledger: Ledger) => `${DIR}${ledger}.jsonl`;

interface LedgerRows {
  words: WordRecord[]; observations: ObservationRecord[]; assessments: AssessmentRecord[];
  pronunciations: PronunciationRecord[]; finalized: FinalizedRecord[];
}
const CHECKS: Record<Ledger, (value: unknown) => boolean> = {
  words: isWordRecord, observations: isObservationRecord, assessments: isAssessmentRecord,
  pronunciations: isPronunciationRecord, finalized: isFinalizedRecord,
};

/** What the files hold. */
export interface Records extends LedgerRows {
  createdAt: string;
  retry: Retry;
  /** settings.json as parsed; undefined when there is none or it can't be read. */
  settings: unknown;
  /** The size of each .jsonl file. */
  size: Record<Ledger, { rows: number; bytes: number }>;
}

/** The host's limits for one .jsonl file. A few rows are left free so records can still be removed from a full one. */
export const LIMITS = { rows: 100_000 - 10, bytes: 64 * 1024 * 1024 - 4096 };
/** The host's limit for one row. */
const MAX_ROW_BYTES = 1024 * 1024;
/** The host's limit for one write of text or rows, a little under. */
const MAX_WRITE_BYTES = 16 * 1024 * 1024 - 4096;
/** A write that would not fit. Nothing was written. */
export class RepositoryFull extends Error {
  constructor(file: string) { super(`The language records are full: ${file} reached its size limit, so nothing new is recorded. Lessons keep working.`); }
}

const unreadable = (file: string, why: string) => new Error(`The language records can't be read: ${file} ${why}. Nothing was changed.`);
const lineBytes = (row: unknown) => Buffer.byteLength(JSON.stringify(row), "utf8") + 1;
const sizeOf = (rows: readonly unknown[]) => ({ rows: rows.length, bytes: rows.reduce<number>((sum, row) => sum + lineBytes(row), 0) });
// The host's rows are plain JSON values; the record types are too.
const json = (rows: readonly object[]) => rows as unknown as Parameters<PluginWriteScope["appendJsonl"]>[1];

function parse(file: string, textValue: string): unknown {
  try { return JSON.parse(textValue); }
  catch { throw unreadable(file, "is not valid JSON"); }
}

function readLedger<K extends Ledger>(scope: PluginWriteScope, ledger: K, confirmDurable: boolean): LedgerRows[K] {
  let rows: readonly unknown[];
  try { rows = scope.readJsonl(path(ledger), confirmDurable ? { confirmDurable: true } : undefined); }
  catch (error) { throw unreadable(path(ledger), `gave an error (${error instanceof Error ? error.message : String(error)})`); }
  rows.forEach((row, i) => { if (!CHECKS[ledger](row)) throw unreadable(path(ledger), `has a row this version does not understand (row ${i + 1})`); });
  return [...rows] as LedgerRows[K];
}

/** One write: rows to append, a new retry.json, and the finalized row. */
export interface Change {
  words?: DistributiveOmit<WordRecord, "op">[];
  observations?: Omit<ObservationRecord, "op">[];
  assessments?: Omit<AssessmentRecord, "op">[];
  pronunciations?: Omit<PronunciationRecord, "op">[];
  finalized?: Omit<FinalizedRecord, "op">;
  retry?: Retry;
}
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** pending.json: one write, whole. `finalized` is its finalized.jsonl row. */
interface Pending { version: typeof FORMAT_VERSION; rows: Partial<LedgerRows>; finalized: FinalizedRecord; retry?: Retry }

function readPending(scope: PluginWriteScope): Pending | null {
  const saved = scope.readText(PENDING);
  if (saved === undefined) return null;
  const value = parse(PENDING, saved) as Pending | null;
  if (value === null) return null;
  const rows = value.rows as Record<string, unknown[]> | undefined;
  if (value.version !== FORMAT_VERSION || !rows || !isFinalizedRecord(value.finalized) || (value.retry !== undefined && !isRetry(value.retry))
    || !Object.entries(rows).every(([ledger, list]) => ledger in CHECKS && Array.isArray(list) && list.every(CHECKS[ledger as Ledger])))
    throw unreadable(PENDING, "holds a write this version does not understand");
  return value;
}

const clearPending = (scope: PluginWriteScope) => scope.replaceText(PENDING, "null\n");

const APPENDED = ["words", "observations", "assessments", "pronunciations"] as const;

/** Whether an unfinished write came from this session. */
function writtenFor(pending: Pending, chatId: string): boolean {
  return pending.finalized.chat_id === chatId || (pending.rows.words ?? []).some(row => (row.type === "meaning" ? row.chat_ids.includes(chatId) : row.chat_id === chatId))
    || (pending.rows.observations ?? []).some(row => row.chat_id === chatId);
}

/** The rows an interrupted write still lacks. Its rows are told apart by `op`: those already on disk must be the
 * write's first ones exactly, and all of them when its finalized row is there. */
function unfinished(rows: LedgerRows, pending: Pending): { rows: Partial<LedgerRows>; done: boolean } {
  const { op } = pending.finalized;
  const marker = rows.finalized.filter(row => row.op === op);
  const done = marker.length > 0;
  const differs = () => unreadable(PENDING, "does not match the records it was writing");
  if (done && (marker.length !== 1 || JSON.stringify(marker[0]) !== JSON.stringify(pending.finalized))) throw differs();
  const missing: Partial<Record<Ledger, object[]>> = {};
  for (const ledger of APPENDED) {
    const whole: readonly { op: string }[] = pending.rows[ledger] ?? [];
    const present = rows[ledger].filter(row => row.op === op);
    if (whole.some(row => row.op !== op) || present.length > whole.length || (done && present.length !== whole.length)
      || present.some((row, i) => JSON.stringify(row) !== JSON.stringify(whole[i]))) throw differs();
    if (present.length < whole.length) missing[ledger] = whole.slice(present.length);
  }
  return { rows: missing as Partial<LedgerRows>, done };
}

/** What is wrong between the files, or null: an id used twice, or a row about a word or observation that isn't there. */
function inconsistency(rows: LedgerRows): { ledger: Ledger; why: string } | null {
  const unique = (ledger: Ledger, ids: readonly number[]) => (new Set(ids).size === ids.length ? null : { ledger, why: "uses an id twice" });
  const words = rows.words.flatMap(row => (row.type === "word" ? [row.id] : []));
  const known = new Set(words), observations = new Set(rows.observations.map(row => row.id));
  const lost = (ledger: Ledger, list: readonly { item_id: number }[]) => (list.every(row => known.has(row.item_id)) ? null : { ledger, why: "names a word that isn't saved" });
  return unique("words", words) ?? unique("observations", rows.observations.map(row => row.id)) ?? unique("assessments", rows.assessments.map(row => row.id))
    ?? lost("words", rows.words.flatMap(row => (row.type === "word" ? [] : [row]))) ?? lost("observations", rows.observations)
    ?? lost("assessments", rows.assessments) ?? lost("pronunciations", rows.pronunciations)
    ?? (rows.assessments.every(row => row.cited.every(id => observations.has(id))) ? null : { ledger: "assessments" as const, why: "cites an observation that isn't saved" });
}

/** Read every file, then finish an interrupted write. A new folder gets format.json with the time `now`, from which
 * answers count toward reliable. A newer, unreadable or inconsistent file is refused before anything is changed.
 * `bytesOnDisk` gives the size of a file's complete rows where it is known. */
export function load(scope: PluginWriteScope, now: () => number, bytesOnDisk?: (file: string) => number | undefined): Records {
  let format = scope.readText(FORMAT);
  if (format === undefined) {
    const orphan = [...LEDGERS.map(path), PENDING, RETRY].find(file => scope.readText(file) !== undefined);
    if (orphan) throw unreadable(FORMAT, `is missing although ${orphan} exists`);
    format = `${JSON.stringify({ version: FORMAT_VERSION, createdAt: new Date(now()).toISOString() })}\n`;
    scope.replaceText(FORMAT, format);
  }
  const { version, createdAt } = (parse(FORMAT, format) ?? {}) as { version?: unknown; createdAt?: unknown };
  if (version !== FORMAT_VERSION)
    throw unreadable(FORMAT, `names version ${String(version)}, and this plugin reads version ${FORMAT_VERSION}. Update the plugin`);
  if (typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt))) throw unreadable(FORMAT, "has no creation date");

  const pending = readPending(scope);
  let retry = readRetry(scope);
  const durable = pending !== null;
  const rows: LedgerRows = {
    words: readLedger(scope, "words", durable), observations: readLedger(scope, "observations", durable),
    assessments: readLedger(scope, "assessments", durable), pronunciations: readLedger(scope, "pronunciations", durable),
    finalized: readLedger(scope, "finalized", durable),
  };
  let left = pending && unfinished(rows, pending);
  // A write from a session whose traces are to be removed is dropped, not finished.
  const removing = retry.removing;
  const dropped = !!pending && !!left && !left.done && !!removing?.some(chatId => writtenFor(pending, chatId));
  // What the files will hold: the write without its rows, or finished.
  const remove: Ledger[] = [];
  if (pending && dropped) {
    for (const ledger of APPENDED) {
      const kept = (rows[ledger] as { op: string }[]).filter(row => row.op !== pending.finalized.op);
      if (kept.length !== rows[ledger].length) { (rows as unknown as Record<Ledger, object[]>)[ledger] = kept; remove.push(ledger); }
    }
    left = null;
  }
  const finish = !!pending && !!left && !left.done;
  if (pending && left && finish) {
    const added: Partial<Record<Ledger, object[]>> = { ...left.rows, finalized: [pending.finalized] };
    for (const [ledger, list] of Object.entries(added) as [Ledger, object[]][]) {
      // The file's real size: its rows may be written longer than this plugin would write them.
      const bytes = (bytesOnDisk?.(path(ledger)) ?? sizeOf(rows[ledger]).bytes) + sizeOf(list).bytes;
      (rows[ledger] as object[]).push(...list);
      if (list.some(row => lineBytes(row) > MAX_ROW_BYTES) || rows[ledger].length > LIMITS.rows || bytes > LIMITS.bytes)
        throw unreadable(PENDING, `holds a write that does not fit in ${path(ledger)}`);
    }
  }
  const wrong = inconsistency(rows);
  if (wrong) throw unreadable(path(wrong.ledger), wrong.why);
  if (pending && dropped) {
    // Dependent rows first, so a drop that stops part way can be done again.
    for (const ledger of [...remove].reverse()) scope.replaceJsonl(path(ledger), json(rows[ledger]));
    clearPending(scope);
  }
  if (pending && left) {
    if (finish) {
      for (const ledger of APPENDED) { const list = left.rows[ledger]; if (list) scope.appendJsonl(path(ledger), json(list)); }
      // The write's retry.json may be older than a removal asked for since.
      if (pending.retry) writeRetry(scope, (retry = { ...pending.retry, ...(removing ? { removing } : {}) }));
      scope.appendJsonl(path("finalized"), json([pending.finalized]));
    }
    clearPending(scope);
  }
  const size = Object.fromEntries(LEDGERS.map(ledger => [ledger,
    { rows: rows[ledger].length, bytes: bytesOnDisk?.(path(ledger)) ?? sizeOf(rows[ledger]).bytes }])) as Records["size"];
  return { createdAt, retry, settings: readSettings(scope).value, size, ...rows };
}

/** Whether `rows` fit in one .jsonl file. */
export function fitsLedger(rows: readonly object[]): boolean {
  const size = sizeOf(rows);
  return size.rows <= LIMITS.rows && size.bytes <= LIMITS.bytes;
}

/** A ledger that takes no more: at its row limit, or with less room than a usual row needs. */
export function fullLedger(records: Records): RepositoryFull | null {
  const ledger = LEDGERS.find(name => records.size[name].rows >= LIMITS.rows || records.size[name].bytes > LIMITS.bytes - 4096);
  return ledger ? new RepositoryFull(path(ledger)) : null;
}

/** Append one write. `records` is updated to match once everything is on disk; after a throw it must be loaded again. */
export function commit(scope: PluginWriteScope, records: Records, change: Change): void {
  const op = randomUUID();
  const rows: Partial<Record<Ledger, { op: string }[]>> = {};
  for (const ledger of ["words", "observations", "assessments", "pronunciations"] as const)
    if (change[ledger]?.length) rows[ledger] = change[ledger]!.map(row => ({ op, ...row }));
  const parts = Object.values(rows).reduce((sum, list) => sum + list.length, 0) + (change.retry ? 1 : 0) + (change.finalized ? 1 : 0);
  if (!parts) return;
  // One row, or one file replaced, is written as a whole by the host. More can stop part way, so it is journalled.
  const whole = parts > 1;
  // A journalled write needs a finalized row to show it is complete.
  const finalized = whole || change.finalized ? { op, ...change.finalized } : undefined;

  const added = (Object.entries({ ...rows, ...(finalized ? { finalized: [finalized] } : {}) }) as [Ledger, object[]][])
    .map(([ledger, list]) => ({ ledger, list, size: sizeOf(list) }));
  // A row the host refuses must not get into pending.json, or finishing that write would fail for good.
  for (const { ledger, list } of added)
    if (list.some(row => lineBytes(row) > MAX_ROW_BYTES)) throw new Error(`A language record for ${path(ledger)} is over 1 MiB, so nothing was written.`);
  for (const { ledger, size } of added)
    if (records.size[ledger].rows + size.rows > LIMITS.rows || records.size[ledger].bytes + size.bytes > LIMITS.bytes) throw new RepositoryFull(path(ledger));

  const pending = whole ? `${JSON.stringify({ version: FORMAT_VERSION, rows, finalized, retry: change.retry })}\n` : undefined;
  if (Buffer.byteLength(pending ?? "", "utf8") > MAX_WRITE_BYTES || added.some(({ size }) => size.bytes > MAX_WRITE_BYTES))
    throw new Error("One write of language records is over 16 MiB, so nothing was written.");
  if (pending) scope.replaceText(PENDING, pending);
  for (const [ledger, list] of Object.entries(rows) as [Ledger, object[]][]) scope.appendJsonl(path(ledger), json(list));
  if (change.retry) scope.replaceText(RETRY, `${JSON.stringify(change.retry)}\n`);
  if (finalized) scope.appendJsonl(path("finalized"), json([finalized]));
  if (whole) clearPending(scope);

  for (const { ledger, list, size } of added) {
    (records[ledger] as object[]).push(...list);
    records.size[ledger] = { rows: records.size[ledger].rows + size.rows, bytes: records.size[ledger].bytes + size.bytes };
  }
  if (change.retry) records.retry = change.retry;
}

/** Replace one .jsonl file, to remove records. */
export function rewrite<K extends Ledger>(scope: PluginWriteScope, records: Records, ledger: K, rows: LedgerRows[K]): void {
  scope.replaceJsonl(path(ledger), json(rows));
  (records as LedgerRows)[ledger] = rows;
  records.size[ledger] = sizeOf(rows);
}

function readRetry(scope: PluginWriteScope): Retry {
  const saved = scope.readText(RETRY);
  const retry = saved === undefined ? emptyRetry() : parse(RETRY, saved);
  if (!isRetry(retry)) throw unreadable(RETRY, "is not in the expected shape");
  return retry as Retry;
}

export function writeRetry(scope: PluginWriteScope, retry: Retry): void {
  scope.replaceText(RETRY, `${JSON.stringify(retry)}\n`);
}

/** Saves that a session's traces are to be removed. It reads retry.json alone, so it can be saved while another write
 * is unfinished. */
export function markRemoving(scope: PluginWriteScope, records: Records, chatId: string): void {
  const retry = readRetry(scope);
  const removing = retry.removing ?? [];
  if (!removing.includes(chatId)) writeRetry(scope, { ...retry, removing: [...removing, chatId] });
  records.retry = { ...records.retry, removing: removing.includes(chatId) ? removing : [...removing, chatId] };
}

/** settings.json as it is now: `broken` when there is a file that is not a JSON object. */
export function readSettings(scope: PluginWriteScope): { value: unknown; broken: boolean } {
  const saved = scope.readText(SETTINGS);
  if (saved === undefined) return { value: undefined, broken: false };
  let value: unknown;
  try { value = JSON.parse(saved); } catch { return { value: undefined, broken: true }; }
  const object = !!value && typeof value === "object" && !Array.isArray(value);
  return { value: object ? value : undefined, broken: !object };
}

export function writeSettings(scope: PluginWriteScope, records: Records, settings: object): void {
  if (readSettings(scope).broken)
    throw new Error(`${SETTINGS} in the plugin's data folder can't be read, so it was not overwritten. Fix or remove it, then save again.`);
  scope.replaceText(SETTINGS, `${JSON.stringify(settings, null, 2)}\n`);
  records.settings = JSON.parse(JSON.stringify(settings));
}
