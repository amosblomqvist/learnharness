import { isDeepStrictEqual } from "node:util";
import { planObservation, type AcceptedObservation } from "../extraction/accepted-observation.ts";
import { planPoseBinding, type AuthorizedPoseBinding, type PoseSlot } from "../words/pose-binding.ts";
import { admit, canonical, prepare, readFormat, readIntent, readObservationRow, readPending, readReceipt, readWordRow,
  type Introduction, type JsonValue, type ObservationRow, type Prepared, type WordRow, type WriteIntent } from "./records.ts";

/** The consumed subset of approved Q248. The host supplies serialization, file durability and tail recovery. */
export interface WriteScope {
  readJsonl(path: string, options?: { confirmDurable?: boolean }): readonly JsonValue[];
  appendJsonl(path: string, rows: readonly JsonValue[]): void;
  readText(path: string): string | undefined;
  replaceText(path: string, text: string): void;
}
export interface RepositoryStorage {
  withWriteScope<T>(write: (scope: WriteScope) => T, options?: { signal?: AbortSignal }): Promise<T>;
}

const FORMAT = "repository/format.json", WORDS = "repository/words.jsonl", OBSERVATIONS = "repository/observations.jsonl";
const FINALIZED = "repository/finalized.jsonl", PENDING = "repository/pending.json";
const MIB = 1024 * 1024;
const MAX_ROW_BYTES = MIB, MAX_WRITE_BYTES = 16 * MIB, MAX_LEDGER_BYTES = 64 * MIB, MAX_LEDGER_ROWS = 100_000;

interface Projection {
  words: Map<string, Introduction>;
  bindings: Map<string, AuthorizedPoseBinding>;
  observations: Map<string, AcceptedObservation>;
  observationIds: Set<string>;
}
const slotKey = ({ occurrenceId, slot }: PoseSlot) => JSON.stringify([occurrenceId, slot]);

/** Check field identity and references against finalized history. A new operation in this slice cannot claim a row
 * already owned by a different operation. Replay of a completed operation is handled by its receipt instead. */
function project(intent: WriteIntent, view: Projection, apply: boolean): void {
  const conflict = (message: string) => new Error(`Repository conflict: ${message}`);
  const introduced = new Map<string, Introduction>();
  const addWord = (entry: Introduction) => {
    if (view.words.has(entry.itemId) || introduced.has(entry.itemId)) throw conflict(`item ${entry.itemId} is already introduced.`);
    introduced.set(entry.itemId, entry);
  };
  const known = (itemId: string) => view.words.has(itemId) || introduced.has(itemId);
  if (intent.kind === "pose") {
    const plan = planPoseBinding(intent.binding, slot => view.bindings.get(slotKey(slot)));
    if (plan.outcome !== "append") throw conflict("pose slot is already bound.");
    const { itemId, introduction } = plan.binding;
    if (introduction) addWord({ itemId, word: introduction });
    if (!known(itemId)) throw conflict(`binding refers to unknown item ${itemId}.`);
    if (apply) view.bindings.set(slotKey(plan.binding), plan.binding);
  } else {
    for (const word of intent.introductions) addWord(word);
    const accepted = new Map<string, AcceptedObservation>();
    const ids = new Set<string>();
    for (const observation of intent.observations) {
      if (!known(observation.itemId)) throw conflict(`observation refers to unknown item ${observation.itemId}.`);
      if (view.observationIds.has(observation.observationId) || ids.has(observation.observationId)) throw conflict("observation ID is already in use.");
      const plan = planObservation(observation, occurrence => accepted.get(occurrence) ?? view.observations.get(occurrence));
      if (plan.outcome !== "append") throw conflict("observation occurrence is already bound.");
      accepted.set(observation.occurrenceId, plan.observation);
      ids.add(observation.observationId);
    }
    if (apply) for (const observation of accepted.values()) {
      view.observations.set(observation.occurrenceId, observation);
      view.observationIds.add(observation.observationId);
    }
  }
  if (apply) for (const word of introduced.values()) view.words.set(word.itemId, word);
}

function isPrefix<T>(written: readonly T[], expected: readonly T[]): boolean {
  return written.length <= expected.length && written.every((row, i) => isDeepStrictEqual(row, expected[i]));
}

function load(scope: WriteScope, confirmDurable = false) {
  const format = scope.readText(FORMAT);
  if (format !== undefined) readFormat(format);
  const pendingText = scope.readText(PENDING);
  const options = confirmDurable ? { confirmDurable: true } : undefined;
  const words = scope.readJsonl(WORDS, options), observations = scope.readJsonl(OBSERVATIONS, options), receipts = scope.readJsonl(FINALIZED, options);
  if (format === undefined && (pendingText !== undefined || words.length || observations.length || receipts.length))
    throw new Error("Repository format is absent but repository data exists.");
  const pending = readPending(pendingText);
  const view: Projection = { words: new Map(), bindings: new Map(), observations: new Map(), observationIds: new Set() };
  const receipted = new Map<string, Prepared>();
  let wordEnd = 0, observationEnd = 0, lastKey: string | undefined;
  for (const value of receipts) {
    const receipt = readReceipt(value);
    if (receipted.has(receipt.key)) throw new Error("Duplicate finalized repository receipt.");
    const observationCount = receipt.rows.filter(ref => ref[0] === "observation").length;
    const wordCount = receipt.rows.length - observationCount;
    const plan: Prepared = { version: 1, receipt, words: words.slice(wordEnd, wordEnd + wordCount).map(readWordRow),
      observations: observations.slice(observationEnd, observationEnd + observationCount).map(readObservationRow) };
    // A readable receipt may not have flushed. Only clearing the matching pending plan publishes its rows.
    project(readIntent(plan), view, receipt.key !== pending?.receipt.key);
    receipted.set(receipt.key, plan);
    lastKey = receipt.key;
    wordEnd += wordCount;
    observationEnd += observationCount;
  }
  const wordPrefix = words.slice(wordEnd).map(readWordRow), observationPrefix = observations.slice(observationEnd).map(readObservationRow);
  if (pending && !receipted.has(pending.receipt.key)) {
    if (!isPrefix(wordPrefix, pending.words) || !isPrefix(observationPrefix, pending.observations)
      || (observationPrefix.length && wordPrefix.length !== pending.words.length)) throw new Error("Repository pending prefix does not match the prepared write.");
    project(readIntent(pending), view, false);
  } else {
    if (wordPrefix.length || observationPrefix.length) throw new Error("Unexplained rows after finalized repository history.");
    if (pending && (pending.receipt.key !== lastKey || !isDeepStrictEqual(receipted.get(pending.receipt.key), pending)))
      throw new Error("Repository pending data differs from its finalized operation.");
  }
  return { fresh: format === undefined, pending, receipted, view, words, observations, receipts, wordPrefix, observationPrefix };
}

function lineBytes(value: JsonValue): number { return Buffer.byteLength(JSON.stringify(value), "utf8") + 1; }
/** Q248 exposes parsed rows, not their physical byte lengths. Preflight sizes the compact encoding only.
 * If the host's actual cap refuses an append after staging, pending remains blocked and unpublished.
 * This format has no rollover or automatic disposal of a full ledger. */
function preflight(before: readonly JsonValue[], append: readonly JsonValue[]): void {
  if (before.length + append.length > MAX_LEDGER_ROWS) throw new Error("Repository JSONL row count cap exceeded.");
  let bytes = 0;
  for (const value of append) {
    const size = lineBytes(value);
    if (size > MAX_ROW_BYTES) throw new Error("Repository compact JSONL row byte cap exceeded.");
    bytes += size;
  }
  if (bytes > MAX_WRITE_BYTES) throw new Error("Repository compact JSONL append byte cap exceeded.");
  if (before.reduce<number>((total, row) => total + lineBytes(row), bytes) > MAX_LEDGER_BYTES)
    throw new Error("Repository compact JSONL byte cap exceeded.");
}

/** Unwired persistence consumer. `authorize` must check the actual caller/source within the scope; this module
 * supplies neither live host authority nor a policy for disposing of pending data when that authority is gone. */
export function createRepositoryWriter(storage: RepositoryStorage, authorize: (intent: WriteIntent) => boolean) {
  return {
    read(options?: { signal?: AbortSignal }) {
      return storage.withWriteScope(scope => {
        const { view } = load(scope);
        return { words: [...view.words.values()], bindings: [...view.bindings.values()], observations: [...view.observations.values()] };
      }, options);
    },
    async write(raw: unknown, options?: { signal?: AbortSignal }): Promise<{ outcome: "saved" | "duplicate" }> {
      const intent = admit(raw);
      return storage.withWriteScope(scope => {
        if (authorize(structuredClone(intent)) !== true) throw new Error("Repository write is not authorized.");
        let state = load(scope);
        const plan = prepare(intent);
        if (state.pending && state.pending.receipt.key !== intent.key) throw new Error("Repository recovery required for a different operation.");
        const existing = state.pending ?? state.receipted.get(intent.key);
        if (existing && !isDeepStrictEqual(existing, plan)) throw new Error("Repository conflict: operation differs from its prepared or finalized write.");
        if (existing) state = load(scope, true); // Flush complete retry rows before trusting them.
        if (state.receipted.has(intent.key)) {
          if (state.pending) scope.replaceText(PENDING, "null\n"); // Publish only after matching authorization and confirmation.
          return { outcome: "duplicate" };
        }
        const accepted = state.pending ?? plan;
        project(readIntent(accepted), state.view, false);
        const words = accepted.words.slice(state.wordPrefix.length).map(row => canonical(row));
        const observations = accepted.observations.slice(state.observationPrefix.length).map(row => canonical(row));
        const receipt = canonical(accepted.receipt);
        const pending = JSON.stringify(accepted) + "\n";
        if (Buffer.byteLength(pending, "utf8") > MAX_WRITE_BYTES) throw new Error("Repository pending write cap exceeded.");
        preflight(state.words, words);
        preflight(state.observations, observations);
        preflight(state.receipts, [receipt]);
        if (state.fresh) scope.replaceText(FORMAT, '{"version":1}\n');
        if (!state.pending) scope.replaceText(PENDING, pending);
        if (words.length) scope.appendJsonl(WORDS, words);
        if (observations.length) scope.appendJsonl(OBSERVATIONS, observations);
        scope.appendJsonl(FINALIZED, [receipt]);
        scope.replaceText(PENDING, "null\n");
        return { outcome: "saved" };
      }, options);
    },
  };
}
