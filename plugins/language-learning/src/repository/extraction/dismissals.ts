/** The host hands a plugin its accepted conclusions but not its accepted dismissals, and its SDK has types only, so a
 * dismissal and its answers are checked here as the host checks them. */
import type { PluginRecordBatch } from "learnharness-plugin-api";

type Occurrence = { messageId?: unknown; contentIndex?: unknown; toolCallId?: unknown; toolName?: unknown };
type Snapshot = { protocolVersion?: unknown; problemId?: unknown; pluginId?: unknown; typeId?: unknown; contractVersion?: unknown;
  submissionSchema?: unknown; conclude?: { typeId?: unknown; contractVersion?: unknown; toolName?: unknown } };
type Close = { problemId?: unknown; problem?: Occurrence; pluginId?: unknown; typeId?: unknown; contractVersion?: unknown; attemptIds?: unknown };
interface Open { snapshot: Snapshot; occurrence: Occurrence; attempts: string[] }

const sameOccurrence = (a: Occurrence | undefined, b: Occurrence) => !!a && a.messageId === b.messageId && a.contentIndex === b.contentIndex
  && a.toolCallId === b.toolCallId && a.toolName === b.toolName;

const KEYWORDS = new Set(["anyOf", "type", "properties", "required", "additionalProperties", "items", "const", "enum",
  "minLength", "pattern", "minimum", "maximum", "minItems", "uniqueItems", "description"]);

/** The part of JSON Schema that this plugin's submission schemas use. Anything else matches nothing. */
export function matches(schema: unknown, value: unknown): boolean {
  if (!schema || typeof schema !== "object" || Object.keys(schema).some(key => !KEYWORDS.has(key))) return false;
  const s = schema as { anyOf?: unknown[]; type?: string; properties?: Record<string, unknown>; required?: string[]; additionalProperties?: unknown;
    items?: unknown; const?: unknown; enum?: unknown[]; minLength?: number; pattern?: string; minimum?: number; maximum?: number; minItems?: number; uniqueItems?: boolean };
  if (s.anyOf && !s.anyOf.some(option => matches(option, value))) return false;
  if ("const" in s && value !== s.const) return false;
  if (s.enum && !s.enum.includes(value)) return false;
  const object = !!value && typeof value === "object" && !Array.isArray(value);
  if (s.type === "object" ? !object : s.type === "array" ? !Array.isArray(value) : s.type === "integer" ? !Number.isInteger(value)
    : s.type !== undefined && typeof value !== s.type) return false;
  if (typeof value === "string") return value.length >= (s.minLength ?? 0) && (s.pattern === undefined || new RegExp(s.pattern, "u").test(value));
  if (typeof value === "number") return value >= (s.minimum ?? -Infinity) && value <= (s.maximum ?? Infinity);
  if (Array.isArray(value)) return value.length >= (s.minItems ?? 0) && (!s.uniqueItems || new Set(value.map(v => JSON.stringify(v))).size === value.length)
    && (s.items === undefined || value.every(item => matches(s.items, item)));
  if (object) {
    const properties = s.properties ?? {};
    return (s.required ?? []).every(key => Object.hasOwn(value, key))
      && Object.entries(value).every(([key, entry]) => (Object.hasOwn(properties, key) ? matches(properties[key], entry) : s.additionalProperties !== false));
  }
  return true;
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/** Attached images as the host accepts them, down to canonical base64. */
function validImages(images: unknown): boolean {
  return isObject(images) && Object.entries(images).every(([key, list]) => (key === "submission" || key === "thinking") && Array.isArray(list)
    && list.every(image => isObject(image) && Object.keys(image).length === 3 && image.type === "image" && IMAGE_TYPES.includes(image.mimeType as string)
      && typeof image.data === "string" && image.data !== "" && Buffer.from(image.data, "base64").toString("base64") === image.data));
}

/** What grading left on an answer: one result, or one error text. */
const validProcessing = (value: unknown) => isObject(value) && Object.keys(value).length === 1
  && (Object.hasOwn(value, "result") || typeof value.error === "string");

/** Whether the result at `index` is the one clean result of the call it names, so the host takes it as that call's pose. */
function posedBy(messages: PluginRecordBatch["context"]["messages"], index: number, occurrence: Occurrence, unique: (id: unknown) => boolean): boolean {
  const at = messages.findIndex(m => m.id === occurrence.messageId);
  const owner = messages[at] as { role?: string; stopReason?: string; content?: { type?: string; id?: string; name?: string }[] } | undefined;
  if (at < 0 || at > index || owner?.role !== "assistant" || owner.stopReason !== "toolUse" || !unique(occurrence.messageId)) return false;
  const calls = owner.content!, call = calls[occurrence.contentIndex as number];
  if (call?.type !== "toolCall" || call.id !== occurrence.toolCallId || call.name !== occurrence.toolName
    || calls.filter(block => block.type === "toolCall" && block.id === call.id).length !== 1) return false;
  const results: number[] = [];
  for (let i = at + 1; i < messages.length; i++) {
    const m = messages[i] as { role: string; toolCallId?: string; toolName?: string; isError?: boolean };
    if (m.role === "assistant" || m.role === "user" || m.role === "custom") break;
    if (m.role !== "toolResult" || m.toolCallId !== call.id) continue;
    if (m.isError || m.toolName !== call.name) return false;
    results.push(i);
  }
  return results.length === 1 && results[0] === index;
}

/** Whether a saved message is an answer to the open question under its contract. */
function answers(message: unknown, open: Open): boolean {
  const m = message as { details?: unknown; lhPracticeAttempt?: Occurrence };
  const d = m.details as { kind?: unknown; problemId?: unknown; pluginId?: unknown; typeId?: unknown; contractVersion?: unknown; submission?: unknown;
    thinking?: unknown; submittedAt?: unknown; images?: unknown; processing?: unknown } | null;
  const s = open.snapshot;
  return sameOccurrence(m.lhPracticeAttempt, open.occurrence) && d?.kind === "plugin-problem-submission" && typeof d.thinking === "string"
    && typeof d.submittedAt === "string" && d.problemId === s.problemId && d.pluginId === s.pluginId && d.typeId === s.typeId
    && d.contractVersion === s.contractVersion && matches(s.submissionSchema, d.submission)
    && (d.images === undefined || validImages(d.images)) && (d.processing === undefined || validProcessing(d.processing));
}

/** Whether a conclusion saved in an earlier batch ended the open question. */
function concludes(close: Close, open: Open): boolean {
  const s = open.snapshot;
  return close.problemId === s.problemId && !!close.problem && sameOccurrence(close.problem, open.occurrence) && close.pluginId === s.pluginId
    && close.typeId === s.conclude?.typeId && close.contractVersion === s.conclude?.contractVersion
    && JSON.stringify(close.attemptIds) === JSON.stringify(open.attempts);
}

/** The dismissals the host admitted, by message index, with each dismissed problem's admitted answers. One question is
 * open at a time: a later pose never takes its place. A message whose id is used twice is not admitted. */
export function acceptedDismissals(context: PluginRecordBatch["context"]): { indexes: Set<number>; attempts: Map<string, Set<string>> } {
  const indexes = new Set<number>(), attempts = new Map<string, Set<string>>();
  const seen = new Set<string>(), twice = new Set<string>();
  for (const m of context.messages) if (m.id) (seen.has(m.id) ? twice : seen).add(m.id);
  const unique = (id: unknown): id is string => typeof id === "string" && !!id && !twice.has(id);
  const concluded = new Set((context.practiceConclusions ?? []).map(c => c.close.resultMessageIndex));
  let open: Open | null = null;
  context.messages.forEach((m, i) => {
    const stamped = m as { lhPracticePose?: { occurrence?: Occurrence; snapshot?: Snapshot }; lhPracticeClose?: Close };
    if (m.role === "toolResult" && !m.isError) {
      const { snapshot, occurrence } = stamped.lhPracticePose ?? {};
      if (open && (concluded.has(i) || (stamped.lhPracticeClose && concludes(stamped.lhPracticeClose, open)))) open = null;
      else if (!open && snapshot?.protocolVersion === 2 && typeof snapshot.problemId === "string" && occurrence && unique(m.id)
        && posedBy(context.messages, i, occurrence, unique))
        open = { snapshot, occurrence, attempts: [] };
      return;
    }
    if (m.role !== "custom" || !open || !unique(m.id)) return;
    const details = m.details as { problemId?: unknown; occurrence?: Occurrence } | null;
    if (m.customType === "plugin-problem-submission") { if (answers(m, open)) open.attempts.push(m.id); }
    else if (m.customType === "selected-practice-dismissed" && details?.problemId === open.snapshot.problemId
      && details?.occurrence && sameOccurrence(details.occurrence, open.occurrence)) {
      indexes.add(i);
      attempts.set(open.snapshot.problemId as string, new Set(open.attempts));
      open = null;
    }
  });
  return { indexes, attempts };
}
