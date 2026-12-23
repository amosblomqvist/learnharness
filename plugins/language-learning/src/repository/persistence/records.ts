import { isDeepStrictEqual, types } from "node:util";
import type { AcceptedObservation } from "../extraction/accepted-observation.ts";
import type { AuthorizedPoseBinding } from "../words/pose-binding.ts";

// The JSON values of Q248. This is a local type until the storage SDK lands; no filesystem implementation here.
export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
interface JsonObject { [key: string]: JsonValue }

type Source = { readonly chatId: string; readonly occurrenceId: string; readonly revision: string };
type Word = NonNullable<AuthorizedPoseBinding["introduction"]>;
export type Introduction = { readonly itemId: string; readonly word: Word };
export type WriteIntent = { readonly key: string; readonly source: Source } & (
  | { readonly kind: "pose"; readonly binding: AuthorizedPoseBinding }
  | { readonly kind: "extraction"; readonly introductions: readonly Introduction[]; readonly observations: readonly AcceptedObservation[] }
);

export type WordRow = { operationKey: string } & (
  | ({ type: "introduction" } & Introduction)
  | { type: "binding"; occurrenceId: string; slot: string; itemId: string }
);
export type ObservationRow = { operationKey: string; observation: AcceptedObservation };
type RowKey = ["word", string] | ["binding", string, string] | ["observation", string];
export type Receipt = { key: string; kind: WriteIntent["kind"]; source: Source; rows: RowKey[]; outcome: "saved" };
export type Prepared = { version: 1; receipt: Receipt; words: WordRow[]; observations: ObservationRow[] };

// Repository admission limit for complete ledger rows (root = depth 0).
const MAX_ROW_DEPTH = 64;

/** Snapshot plain data before inspecting any fields. JSON would silently change -0, nonfinite numbers and holes. */
export function canonical(value: unknown, ancestors = new Set<object>(), remainingDepth = Infinity): JsonValue {
  if (remainingDepth < 0) throw new Error("Repository input nesting depth cap exceeded.");
  const invalid = () => new Error("Expected canonical repository data (plain objects, dense arrays and lossless JSON scalars).");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return value;
  if (typeof value !== "object" || types.isProxy(value) || ancestors.has(value)) throw invalid();
  const array = Array.isArray(value);
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) throw invalid();
  const keys = Reflect.ownKeys(value);
  ancestors.add(value);
  try {
    const entry = (key: string) => {
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (!property?.enumerable || !("value" in property)) throw invalid();
      return canonical(property.value, ancestors, remainingDepth - 1);
    };
    if (array) {
      if (keys.length !== value.length + 1) throw invalid();
      return Array.from({ length: value.length }, (_, i) => entry(String(i)));
    }
    return Object.fromEntries(keys.map(key => {
      if (typeof key !== "string") throw invalid();
      return [key, entry(key)];
    }));
  } finally { ancestors.delete(value); }
}

function object(value: JsonValue | undefined): JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid repository object shape.");
  return value;
}
function shape(value: JsonValue | undefined, fields: string[], optional: string[] = []): JsonObject {
  const row = object(value);
  if (fields.some(field => !Object.hasOwn(row, field)) || Object.keys(row).some(key => !fields.includes(key) && !optional.includes(key)))
    throw new Error(`Invalid repository shape; expected ${fields.join(", ")}.`);
  return row;
}
function string(value: JsonValue | undefined): string {
  if (typeof value !== "string") throw new Error("Invalid repository shape; expected a string.");
  return value;
}
function id(value: JsonValue | undefined): string {
  const result = string(value);
  if (!result) throw new Error("Invalid repository shape; expected a nonempty identity.");
  return result;
}
function array(value: JsonValue | undefined): JsonValue[] {
  if (!Array.isArray(value)) throw new Error("Invalid repository shape; expected an array.");
  return value;
}
function source(value: JsonValue | undefined): Source {
  const row = shape(value, ["chatId", "occurrenceId", "revision"]);
  return { chatId: id(row.chatId), occurrenceId: id(row.occurrenceId), revision: id(row.revision) };
}
function word(value: JsonValue | undefined): Word {
  const row = shape(value, ["language", "kind", "form", "formKey", "meaning"]);
  if (row.kind !== "word" && row.kind !== "expression") throw new Error("Invalid repository word kind.");
  return { language: id(row.language), kind: row.kind, form: string(row.form), formKey: string(row.formKey), meaning: string(row.meaning) };
}
function binding(value: JsonValue | undefined): AuthorizedPoseBinding {
  const row = shape(value, ["occurrenceId", "slot", "itemId"], ["introduction"]);
  return { occurrenceId: id(row.occurrenceId), slot: id(row.slot), itemId: id(row.itemId),
    ...(Object.hasOwn(row, "introduction") ? { introduction: word(row.introduction) } : {}) };
}
function introduction(value: JsonValue): Introduction {
  const row = shape(value, ["itemId", "word"]);
  return { itemId: id(row.itemId), word: word(row.word) };
}
function observation(value: JsonValue | undefined): AcceptedObservation {
  const row = shape(value, ["occurrenceId", "revision", "observationId", "itemId", "evidence", "interpretation", "provenance"]);
  return { occurrenceId: id(row.occurrenceId), revision: id(row.revision), observationId: id(row.observationId), itemId: id(row.itemId),
    evidence: object(row.evidence), interpretation: object(row.interpretation), provenance: object(row.provenance) };
}

/** The one admission boundary for supplied write intents. The rows use exactly these admitted DTOs. */
export function admit(value: unknown): WriteIntent {
  // Guard the recursive snapshot itself. The raw intent envelope is not a ledger row;
  // use a looser ceiling here and check the actual row wrappers in prepare.
  const data = canonical(value, new Set(), 2 * MAX_ROW_DEPTH);
  if (object(data).kind === "pose") {
    const row = shape(data, ["key", "source", "kind", "binding"]);
    return { key: id(row.key), source: source(row.source), kind: "pose", binding: binding(row.binding) };
  }
  const row = shape(data, ["key", "source", "kind", "introductions", "observations"]);
  if (row.kind !== "extraction") throw new Error("Invalid repository operation kind.");
  return { key: id(row.key), source: source(row.source), kind: "extraction", introductions: array(row.introductions).map(introduction),
    observations: array(row.observations).map(observation) };
}

export function readFormat(text: string): void {
  const row = shape(JSON.parse(text), ["version"]);
  if (row.version !== 1) throw new Error("Unsupported repository format version.");
}
export function readWordRow(value: JsonValue): WordRow {
  const data = canonical(value);
  if (object(data).type === "introduction") {
    const row = shape(data, ["operationKey", "type", "itemId", "word"]);
    return { operationKey: id(row.operationKey), type: "introduction", itemId: id(row.itemId), word: word(row.word) };
  }
  const row = shape(data, ["operationKey", "type", "occurrenceId", "slot", "itemId"]);
  if (row.type !== "binding") throw new Error("Invalid repository word row type.");
  return { operationKey: id(row.operationKey), type: "binding", occurrenceId: id(row.occurrenceId), slot: id(row.slot), itemId: id(row.itemId) };
}
export function readObservationRow(value: JsonValue): ObservationRow {
  const row = shape(canonical(value), ["operationKey", "observation"]);
  return { operationKey: id(row.operationKey), observation: observation(row.observation) };
}
function readRowKey(value: JsonValue): RowKey {
  const row = array(value);
  if (row.length === 2 && (row[0] === "word" || row[0] === "observation")) return [row[0], id(row[1])];
  if (row.length === 3 && row[0] === "binding") return [row[0], id(row[1]), id(row[2])];
  throw new Error("Invalid repository row key.");
}
export function readReceipt(value: JsonValue): Receipt {
  const row = shape(canonical(value), ["key", "kind", "source", "rows", "outcome"]);
  if ((row.kind !== "pose" && row.kind !== "extraction") || row.outcome !== "saved") throw new Error("Invalid repository receipt.");
  return { key: id(row.key), kind: row.kind, source: source(row.source), rows: array(row.rows).map(readRowKey), outcome: "saved" };
}
export function readPending(text: string | undefined): Prepared | null {
  if (text === undefined) return null;
  const value: JsonValue = JSON.parse(text);
  if (value === null) return null;
  const row = shape(value, ["version", "receipt", "words", "observations"]);
  if (row.version !== 1) throw new Error("Unsupported repository pending format version.");
  return { version: 1, receipt: readReceipt(row.receipt!), words: array(row.words).map(readWordRow),
    observations: array(row.observations).map(readObservationRow) };
}

export function rowKeys(words: readonly WordRow[], observations: readonly ObservationRow[]): RowKey[] {
  return [
    ...words.map((row): RowKey => row.type === "introduction" ? ["word", row.itemId] : ["binding", row.occurrenceId, row.slot]),
    ...observations.map((row): RowKey => ["observation", row.observation.observationId]),
  ];
}

/** Validate the plain, admitted row before staging; every property or array slot adds an edge. */
function requireRowDepth(value: unknown, remainingDepth = MAX_ROW_DEPTH): void {
  if (remainingDepth < 0) throw new Error("Repository JSONL row nesting depth cap exceeded.");
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) requireRowDepth(child, remainingDepth - 1);
  }
}

export function prepare(input: WriteIntent): Prepared {
  const operationKey = input.key;
  const introductions = input.kind === "extraction" ? input.introductions
    : input.binding.introduction ? [{ itemId: input.binding.itemId, word: input.binding.introduction }] : [];
  const words: WordRow[] = introductions.map(({ itemId, word }) => ({ operationKey, type: "introduction", itemId, word }));
  if (input.kind === "pose") {
    const { occurrenceId, slot, itemId } = input.binding;
    words.push({ operationKey, type: "binding", occurrenceId, slot, itemId });
  }
  const observations = input.kind === "extraction" ? input.observations.map(observation => ({ operationKey, observation })) : [];
  const receipt: Receipt = { key: input.key, kind: input.kind, source: input.source, rows: rowKeys(words, observations), outcome: "saved" };
  for (const row of words) requireRowDepth(row);
  for (const row of observations) requireRowDepth(row);
  requireRowDepth(receipt);
  return { version: 1, receipt, words, observations };
}

/** Reconstruct the exact authorized domain values, never the word's present meaning or a spelling match. */
export function readIntent(plan: Prepared): WriteIntent {
  const { receipt, words, observations } = plan;
  const { key, kind, source } = receipt;
  const invalid = () => new Error(`Invalid finalized or pending repository rows for operation ${key}.`);
  if (!isDeepStrictEqual(receipt.rows, rowKeys(words, observations))
    || words.some(row => row.operationKey !== key) || observations.some(row => row.operationKey !== key)) throw invalid();
  const introductions = words.flatMap(row => row.type === "introduction" ? [{ itemId: row.itemId, word: row.word }] : []);
  if (kind === "extraction") {
    if (introductions.length !== words.length || !observations.length) throw invalid();
    return { key, kind, source, introductions, observations: observations.map(row => row.observation) };
  }
  const last = words.at(-1), created = introductions[0];
  if (last?.type !== "binding" || words.length !== introductions.length + 1 || introductions.length > 1 || observations.length
    || last.occurrenceId !== source.occurrenceId || (created && created.itemId !== last.itemId)) throw invalid();
  const { occurrenceId, slot, itemId } = last;
  return { key, kind, source, binding: { occurrenceId, slot, itemId, ...(created ? { introduction: created.word } : {}) } };
}
