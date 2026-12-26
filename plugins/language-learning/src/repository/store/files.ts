/** The repository's files under repository/: reading them, finishing an interrupted write, and appending one.
 * Every function runs inside a storage write scope.
 *
 * A write that touches several files is first put in pending.json whole, then appended file by file, its
 * finalized.jsonl row last. A write found in pending.json without that row is finished from pending.json, so no model
 * is asked again. */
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
  const rows: readonly unknown[] = scope.readJsonl(path(ledger), confirmDurable ? { confirmDurable: true } : undefined);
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

/** Append what an interrupted write still lacks: its rows are told apart by `op`. */
function finish(scope: PluginWriteScope, pending: Pending): void {
  const { op } = pending.finalized;
  if (!readLedger(scope, "finalized", true).some(row => row.op === op)) {
    for (const ledger of LEDGERS) {
      const rows = pending.rows[ledger];
      if (!rows?.length) continue;
      const present = readLedger(scope, ledger, true).filter(row => row.op === op).length;
      scope.appendJsonl(path(ledger), json(rows.slice(present)));
    }
    if (pending.retry) scope.replaceText(RETRY, `${JSON.stringify(pending.retry)}\n`);
    scope.appendJsonl(path("finalized"), json([pending.finalized]));
  }
  clearPending(scope);
}

/** Read every file, after finishing an interrupted write. A new folder gets format.json with the time `now`, from
 * which answers count toward reliable. A newer or unreadable file is refused, never rewritten. */
export function load(scope: PluginWriteScope, now: () => number): Records {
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
  if (typeof createdAt !== "string") throw unreadable(FORMAT, "has no creation date");

  const pending = readPending(scope);
  if (pending) finish(scope, pending);

  const savedRetry = scope.readText(RETRY);
  const retry = savedRetry === undefined ? emptyRetry() : parse(RETRY, savedRetry);
  if (!isRetry(retry)) throw unreadable(RETRY, "is not in the expected shape");
  const rows: LedgerRows = {
    words: readLedger(scope, "words", false), observations: readLedger(scope, "observations", false),
    assessments: readLedger(scope, "assessments", false), pronunciations: readLedger(scope, "pronunciations", false),
    finalized: readLedger(scope, "finalized", false),
  };
  const size = Object.fromEntries(LEDGERS.map(ledger => [ledger, sizeOf(rows[ledger])])) as Records["size"];
  return { createdAt, retry: retry as Retry, settings: readSettings(scope).value, size, ...rows };
}

/** Append one write. `records` is updated to match once everything is on disk; after a throw it must be loaded again. */
export function commit(scope: PluginWriteScope, records: Records, change: Change): void {
  const op = randomUUID();
  const rows: Partial<Record<Ledger, { op: string }[]>> = {};
  for (const ledger of ["words", "observations", "assessments", "pronunciations"] as const)
    if (change[ledger]?.length) rows[ledger] = change[ledger]!.map(row => ({ op, ...row }));
  const files = Object.keys(rows).length + (change.retry ? 1 : 0) + (change.finalized ? 1 : 0);
  if (!files) return;
  const whole = files > 1;
  // A write in several files needs a finalized row to show it is complete.
  const finalized = whole || change.finalized ? { op, ...change.finalized } : undefined;

  const added = (Object.entries({ ...rows, ...(finalized ? { finalized: [finalized] } : {}) }) as [Ledger, object[]][])
    .map(([ledger, list]) => ({ ledger, list, size: sizeOf(list) }));
  // A row the host refuses must not get into pending.json, or finishing that write would fail for good.
  for (const { ledger, list } of added)
    if (list.some(row => lineBytes(row) > MAX_ROW_BYTES)) throw new Error(`A language record for ${path(ledger)} is over 1 MiB, so nothing was written.`);
  for (const { ledger, size } of added)
    if (records.size[ledger].rows + size.rows > LIMITS.rows || records.size[ledger].bytes + size.bytes > LIMITS.bytes) throw new RepositoryFull(path(ledger));

  if (whole) scope.replaceText(PENDING, `${JSON.stringify({ version: FORMAT_VERSION, rows, finalized, retry: change.retry })}\n`);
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

export function writeRetry(scope: PluginWriteScope, records: Records, retry: Retry): void {
  scope.replaceText(RETRY, `${JSON.stringify(retry)}\n`);
  records.retry = retry;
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
