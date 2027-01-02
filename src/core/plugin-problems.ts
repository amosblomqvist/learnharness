/** Plugin-defined practice problems share the native problem/conclude lifecycle. */
import type { Static, TSchema } from "typebox";
import type { PluginCleanup } from "./plugins.ts";
import type { PluginBadgeProps } from "./plugin-ui.ts";
import type { LhMessage } from "./native-messages.ts";
import { problemOwnerIndex } from "./problem-call-owner.ts";
import { preparePluginProblemSubmissionImages, type PluginProblemSubmissionImages } from "./plugin-submissions.ts";
import {
  clonePluginQuestionJson, freezePluginQuestionValue, preparePluginQuestionType, preparePluginQuestionSchema, createPluginQuestionParameters,
  samePluginQuestionOccurrence, type JsonValue, type PluginRegisterEditorSelection, type PluginQuestionEditorKey, type PluginQuestionOccurrence, type PluginQuestionValidationResult,
} from "./plugin-questions.ts";
import { checkPluginSchema, preparePluginSchema } from "./plugin-validation.ts";
import { copyImmutableData, ImmutableReadCache } from "./immutable-data.ts";
import { practiceProblemInputSchema } from "./practice-problems.ts";

export interface PluginProblemInput<Q = JsonValue> {
  statement: string;
  mode: "recall" | "discrimination" | "composition";
  target?: string[];
  modelSolution: string;
  payload: Q;
}
export interface PluginProblemValidationContext<Q = JsonValue> {
  readonly chatId: string;
  readonly contractVersion: number;
  readonly input: PluginProblemInput<Q>;
}
export interface PluginProblemSubmissionValidationContext<Q = JsonValue, S = JsonValue> extends PluginProblemValidationContext<Q> {
  readonly problemId: string;
  readonly submission: S;
}
export interface PluginProblemProcessingContext<Q = JsonValue, S = JsonValue> extends PluginProblemSubmissionValidationContext<Q, S> {
  readonly thinking: string;
  readonly images?: PluginProblemSubmissionImages;
  readonly signal: AbortSignal;
}
/** Per-submission observations, never the model's final problem assessment. */
export type PluginProblemProcessingOutcome = { result: JsonValue } | { error: string };
export interface PluginProblemTypeDefinition<Q extends TSchema = TSchema, S extends TSchema = TSchema> {
  availability?: never;
  id: string;
  label: string;
  contractVersion: number;
  incompatibleContractVersions?: number[];
  tool: { toolName: string; description: string };
  problemSchema: Q;
  submissionSchema: S;
  validateProblem?: (context: PluginProblemValidationContext<Static<Q>>) => undefined | string[];
  validateSubmission?: (context: PluginProblemSubmissionValidationContext<Static<Q>, Static<S>>) => undefined | string[];
  processSubmission?: (context: PluginProblemProcessingContext<Static<Q>, Static<S>>) => JsonValue | Promise<JsonValue>;
}
/** Minimal selected pose: public text and plugin data; target depends on the record. */
export interface PluginSelectedProblemInput<Q = JsonValue> {
  statement: string;
  payload: Q;
  target?: string[];
}
export interface PluginSelectedProblemValidationContext<Q = JsonValue> extends Omit<PluginProblemValidationContext<Q>, "input"> {
  readonly input: PluginSelectedProblemInput<Q>;
}
export interface PluginSelectedProblemSubmissionValidationContext<Q = JsonValue, S = JsonValue> extends PluginSelectedProblemValidationContext<Q> {
  readonly problemId: string;
  readonly submission: S;
}
export interface PluginSelectedProblemProcessingContext<Q = JsonValue, S = JsonValue> extends PluginSelectedProblemSubmissionValidationContext<Q, S> {
  readonly thinking: string;
  readonly images?: PluginProblemSubmissionImages;
  readonly signal: AbortSignal;
}
export interface PluginSelectedProblemTypeDefinition<Q extends TSchema = TSchema, S extends TSchema = TSchema> extends Omit<PluginProblemTypeDefinition<Q, S>, "availability" | "validateProblem" | "validateSubmission" | "processSubmission"> {
  availability: "selected";
  sessionKinds?: never;
  validateProblem?: (context: PluginSelectedProblemValidationContext<Static<Q>>) => undefined | string[];
  validateSubmission?: (context: PluginSelectedProblemSubmissionValidationContext<Static<Q>, Static<S>>) => undefined | string[];
  processSubmission?: (context: PluginSelectedProblemProcessingContext<Static<Q>, Static<S>>) => JsonValue | Promise<JsonValue>;
}
export interface PluginConcludeInput<C = JsonValue> {
  statement: string;
  payload: C;
}
export interface PluginConcludeTypeDefinition<C extends TSchema = TSchema> {
  id: string;
  label: string;
  contractVersion: number;
  tool: { toolName: string; description: string };
  conclusionSchema: C;
}
export type PluginProblemSubmissionState = { status: "empty" } | { status: "unready" | "ready"; value: JsonValue };
export interface PluginProblemMountContext<Q = JsonValue> extends PluginProblemValidationContext<Q> {
  readonly problemId: string;
  readonly signal: AbortSignal;
  /** Optional host capability for a bundled editor. Feature-detect on older hosts. */
  readonly registerEditorSelection?: PluginRegisterEditorSelection;
}
export interface PluginProblemEditorProps<Q = JsonValue> extends PluginProblemMountContext<Q> {
  readonly active: boolean;
  readonly submission: PluginProblemSubmissionState;
  onChange(submission: PluginProblemSubmissionState): void;
}
export interface PluginProblemEditorHandle {
  update(props: { submission: PluginProblemSubmissionState; active: boolean }): void;
  focus(): void;
  handleKeyDown?(key: PluginQuestionEditorKey): "handled" | "pass";
  appendTranscript?(text: string): void | Promise<void>;
  /** Optional preferred content width in positive, finite CSS pixels. Include
   * plugin chrome, not host padding/borders. Called at most once per live
   * mounted editor when expanded and Adapt question layout is on. Use posed
   * content, never the learner's draft. The host may clamp or ignore it. */
  getPreferredContentWidth?(): number | undefined | Promise<number | undefined>;
  dispose(): void;
}
export interface PluginProblemRenderer<Q = JsonValue, S = JsonValue> {
  availability?: never;
  id: string;
  supportedContractVersions: number[];
  mountSubmissionEditor(container: HTMLElement, context: PluginProblemEditorProps<Q>): PluginProblemEditorHandle | Promise<PluginProblemEditorHandle>;
  /** Synchronous badge for saved processing observations, called with a detached,
   * deeply frozen outcome before `mountSubmitted` (if present). A valid descriptor replaces
   * only the legacy `headerContainer`; undefined leaves that slot unchanged. */
  formatProcessingBadge?(processing: Readonly<PluginProblemProcessingOutcome>): PluginBadgeProps | undefined;
  mountSubmitted?(container: HTMLElement, context: PluginProblemMountContext<Q> & {
    readonly submission: S;
    readonly processing?: PluginProblemProcessingOutcome;
    readonly headerContainer?: HTMLElement;
    /** Generation-owned block after host submission images/thinking. */
    readonly footerContainer?: HTMLElement;
  }): void | PluginCleanup | Promise<void | PluginCleanup>;
}
export interface PluginSelectedProblemMountContext<Q = JsonValue> extends Omit<PluginProblemMountContext<Q>, "input"> {
  readonly input: PluginSelectedProblemInput<Q>;
}
export interface PluginSelectedProblemEditorProps<Q = JsonValue> extends Omit<PluginProblemEditorProps<Q>, "input"> {
  readonly input: PluginSelectedProblemInput<Q>;
}
export interface PluginSelectedProblemRenderer<Q = JsonValue, S = JsonValue> extends Omit<PluginProblemRenderer<Q, S>, "availability" | "mountSubmissionEditor" | "mountSubmitted"> {
  availability: "selected";
  mountSubmissionEditor(container: HTMLElement, context: PluginSelectedProblemEditorProps<Q>): PluginProblemEditorHandle | Promise<PluginProblemEditorHandle>;
  mountSubmitted?(container: HTMLElement, context: PluginSelectedProblemMountContext<Q> & {
    readonly submission: S;
    readonly processing?: PluginProblemProcessingOutcome;
    readonly headerContainer?: HTMLElement;
    readonly footerContainer?: HTMLElement;
  }): void | PluginCleanup | Promise<void | PluginCleanup>;
}
type Immutable<T> = T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;
/** Detached, read-only canonical data; runtime presentation never enters storage. */
export interface PluginConcludedProblemData<P = JsonValue, C = JsonValue> {
  readonly chatId: string;
  readonly problemId: string;
  readonly problem: Immutable<{ typeId: string; contractVersion: number; occurrence: PluginQuestionOccurrence; input: PluginSelectedProblemInput<P> }>;
  readonly conclusion: Immutable<{ typeId: string; contractVersion: number; occurrence: PluginQuestionOccurrence; input: PluginConcludeInput<C> }>;
}
export interface PluginConcludeRenderer<P = JsonValue, C = JsonValue> {
  id: string;
  supportedContractVersions: number[];
  /** The accepted conclusion input only, detached and deeply read-only. */
  formatConclusionBadge?(input: Immutable<PluginConcludeInput<C>>): PluginBadgeProps | undefined;
  mountConcluded?(container: HTMLElement, context: PluginConcludedProblemData<P, C> & {
    readonly signal: AbortSignal;
    readonly headerContainer?: HTMLElement;
  }): void | PluginCleanup | Promise<void | PluginCleanup>;
}
/** The host persists this in the genuine pose acknowledgment, never model arguments. */
export interface PluginProblemSnapshot {
  protocolVersion: 1;
  problemId: string;
  pluginId: string;
  typeId: string;
  label: string;
  contractVersion: number;
  input: PluginProblemInput;
  problemSchema: TSchema;
  submissionSchema: TSchema;
  requiresSubmissionRefinement: boolean;
  requiresProcessing: boolean;
}
/** Frozen compatible conclusion capability; the tool name is a contract field, not a lifecycle marker. */
export interface PluginConcludeBinding {
  typeId: string;
  contractVersion: number;
  toolName: string;
  conclusionSchema: TSchema;
}
export interface PluginSelectedProblemSnapshot extends Omit<PluginProblemSnapshot, "protocolVersion" | "input"> {
  protocolVersion: 2;
  input: PluginSelectedProblemInput;
  conclude: PluginConcludeBinding;
}
export type PluginSavedProblemSnapshot = PluginProblemSnapshot | PluginSelectedProblemSnapshot;
export interface PluginProblemSubmission {
  kind: "plugin-problem-submission";
  problemId: string;
  pluginId: string;
  typeId: string;
  contractVersion: number;
  submission: JsonValue;
  thinking: string;
  images?: PluginProblemSubmissionImages;
  processing?: PluginProblemProcessingOutcome;
  submittedAt: string;
}

/** Internal heterogeneous registry; public registration remains schema-generic. */
export type NativePluginProblemDefinition = Omit<PluginProblemTypeDefinition, "validateProblem" | "validateSubmission" | "processSubmission"> & {
  validateProblem?: (context: PluginProblemValidationContext<any>) => undefined | string[];
  validateSubmission?: (context: PluginProblemSubmissionValidationContext<any, any>) => undefined | string[];
  processSubmission?: (context: PluginProblemProcessingContext<any, any>) => JsonValue | Promise<JsonValue>;
};
type ProblemRegistration = Omit<NativePluginProblemDefinition, "availability" | "validateProblem" | "validateSubmission" | "processSubmission"> & {
  availability?: "selected";
  validateProblem?: (context: any) => undefined | string[];
  validateSubmission?: (context: any) => undefined | string[];
  processSubmission?: (context: any) => JsonValue | Promise<JsonValue>;
};
function questionAdapter(definition: ProblemRegistration) {
  return { id: definition.id, label: definition.label, contractVersion: definition.contractVersion,
    incompatibleContractVersions: definition.incompatibleContractVersions, showThinking: true,
    probe: definition.tool, questionSchema: definition.problemSchema, answerSchema: definition.submissionSchema,
    validateQuestion: definition.validateProblem as never, validateAnswer: definition.validateSubmission as never,
    gradeAnswer: definition.processSubmission as never };
}
export function preparePluginProblemType<D extends ProblemRegistration>(definition: D): D {
  if (definition.availability !== undefined && definition.availability !== "selected") throw new Error("Invalid plugin problem availability");
  if (definition.availability === "selected" && (definition as { sessionKinds?: unknown }).sessionKinds !== undefined) throw new Error("Selected plugin problems are scoped by the session kind");
  const prepared = preparePluginQuestionType(questionAdapter(definition));
  return freezePluginQuestionValue({ id: prepared.id, label: prepared.label, contractVersion: prepared.contractVersion,
    ...(definition.availability ? { availability: definition.availability } : {}),
    ...(prepared.incompatibleContractVersions ? { incompatibleContractVersions: prepared.incompatibleContractVersions } : {}),
    tool: prepared.probe!, problemSchema: prepared.questionSchema, submissionSchema: prepared.answerSchema,
    ...(definition.validateProblem ? { validateProblem: definition.validateProblem } : {}),
    ...(definition.validateSubmission ? { validateSubmission: definition.validateSubmission } : {}),
    ...(definition.processSubmission ? { processSubmission: definition.processSubmission } : {}) }) as D;
}
const text = (value: unknown): value is string => typeof value === "string" && !!value.trim();
function concludeAdapter(definition: PluginConcludeTypeDefinition): ProblemRegistration {
  return { ...definition, problemSchema: definition.conclusionSchema, submissionSchema: definition.conclusionSchema };
}
export function preparePluginConcludeType<C extends TSchema>(definition: PluginConcludeTypeDefinition<C>): PluginConcludeTypeDefinition<C> {
  const prepared = preparePluginQuestionType(questionAdapter(concludeAdapter(definition)));
  return freezePluginQuestionValue({ id: prepared.id, label: prepared.label, contractVersion: prepared.contractVersion,
    tool: prepared.probe!, conclusionSchema: prepared.questionSchema as C });
}
export function bindingForPluginConclude(definition: PluginConcludeTypeDefinition): PluginConcludeBinding {
  return freezePluginQuestionValue({ typeId: definition.id, contractVersion: definition.contractVersion,
    toolName: definition.tool.toolName, conclusionSchema: definition.conclusionSchema });
}
const concludeParameters = new ImmutableReadCache<TSchema>();
export function createPluginConcludeParameters(definition: PluginConcludeTypeDefinition): TSchema {
  const schema = preparePluginQuestionSchema(definition.conclusionSchema);
  return concludeParameters.read(schema, undefined, () => envelopeParameters(questionPayload(concludeAdapter(definition))));
}
export function validatePluginConcludeInput(binding: PluginConcludeBinding, value: unknown): PluginConcludeInput | null {
  try {
    const input = freezePluginQuestionValue(clonePluginQuestionJson(value)) as unknown as PluginConcludeInput;
    const parameters = createPluginConcludeParameters({ id: binding.typeId, label: "Conclusion", contractVersion: binding.contractVersion,
      tool: { toolName: binding.toolName, description: "Conclude the problem" }, conclusionSchema: binding.conclusionSchema });
    return text(input?.statement) && checkPluginSchema(parameters, input) ? input : null;
  } catch { return null; }
}
const parameters = new ImmutableReadCache<TSchema>();
function questionPayload(definition: ProblemRegistration): TSchema & { properties: Record<string, TSchema> } {
  // Reuse the existing JSON-schema admission and local-reference rebasing.
  return createPluginQuestionParameters(questionAdapter(definition), "probe") as TSchema & { properties: Record<string, TSchema> };
}
export function createPluginProblemParameters(definition: ProblemRegistration): TSchema {
  const base = questionPayload(definition);
  const selected = definition.availability === "selected";
  return parameters.read(base, selected, () => envelopeParameters(base, selected ? "selected" : "legacy"));
}
function envelopeParameters(base: TSchema & { properties: Record<string, TSchema> }, problem?: "selected" | "legacy"): TSchema {
  const common = preparePluginQuestionSchema(practiceProblemInputSchema) as TSchema & { properties: Record<string, TSchema>; required: string[] };
  const envelope = problem === "legacy" ? common : { type: "object", required: ["statement"],
    properties: { statement: { type: "string", minLength: 1, description: "Public text shown to the learner." }, ...(problem === "selected" ? { target: common.properties.target } : {}) } };
  const prepared = copyImmutableData({ ...envelope, additionalProperties: false,
    properties: { ...envelope.properties, payload: base.properties.payload }, required: [...envelope.required, "payload"] }) as TSchema;
  preparePluginSchema(prepared);
  return prepared;
}
function refinement(callback: ((context: never) => unknown) | undefined, context: unknown): string[] {
  if (!callback) return [];
  try {
    const result = callback(freezePluginQuestionValue(context) as never);
    if (result === undefined) return [];
    if (result && typeof (result as { then?: unknown }).then === "function") {
      void Promise.resolve(result).catch(() => {});
      return ["Problem validation must be synchronous."];
    }
    return Array.isArray(result) && result.every(item => typeof item === "string" && item.trim()) ? result : ["Problem validation must return readable problems or undefined."];
  } catch { return ["Problem validation failed."]; }
}
const failed = <T>(message: string): PluginQuestionValidationResult<T> => ({ ok: false, problems: [message] });
export function validatePluginProblemInput(definition: PluginProblemTypeDefinition, context: { chatId: string; input: unknown }): PluginQuestionValidationResult<PluginProblemInput>;
export function validatePluginProblemInput(definition: ProblemRegistration, context: { chatId: string; input: unknown }): PluginQuestionValidationResult<PluginSelectedProblemInput>;
export function validatePluginProblemInput(definition: ProblemRegistration, context: { chatId: string; input: unknown }): PluginQuestionValidationResult<PluginSelectedProblemInput> {
  try {
    const input = freezePluginQuestionValue(clonePluginQuestionJson(context.input)) as unknown as PluginSelectedProblemInput;
    if (!checkPluginSchema(createPluginProblemParameters(definition), input) || (definition.availability === "selected" && !text(input.statement))) return failed("Problem does not satisfy its input contract.");
    const errors = refinement(definition.validateProblem as never, { chatId: context.chatId, contractVersion: definition.contractVersion, input });
    return errors.length ? { ok: false, problems: errors } : { ok: true, value: input };
  } catch { return failed("Problem must be finite JSON satisfying its input contract."); }
}
const snapshots = new ImmutableReadCache<PluginSavedProblemSnapshot | null>();
export function readPluginProblemSnapshot(value: unknown): PluginSavedProblemSnapshot | null {
  const saved = snapshots.read(value, undefined, () => readProblemSnapshot(value));
  if (saved) snapshots.seed(saved, undefined, saved);
  return saved;
}
function readProblemSnapshot(value: unknown): PluginSavedProblemSnapshot | null {
  try {
    if (!value || typeof value !== "object" || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return null;
    const fields: Record<string, unknown> = {};
    const descriptors = Object.getOwnPropertyDescriptors(value);
    for (const key of Reflect.ownKeys(descriptors)) {
      if (typeof key !== "string") return null;
      const descriptor = descriptors[key]!;
      if (!descriptor.enumerable || !("value" in descriptor)) return null;
      Object.defineProperty(fields, key, { enumerable: true, value: key === "problemSchema" || key === "submissionSchema"
        ? preparePluginQuestionSchema(descriptor.value) : descriptor.value });
    }
    const copy = clonePluginQuestionJson(fields) as unknown as PluginSavedProblemSnapshot;
    // These fields were already detached, checked and frozen above. Preserve
    // their prepared identity instead of compiling a second clone of each.
    copy.problemSchema = fields.problemSchema as TSchema;
    copy.submissionSchema = fields.submissionSchema as TSchema;
    if (!copy || (copy.protocolVersion !== 1 && copy.protocolVersion !== 2) || typeof copy.problemId !== "string" || !copy.problemId.trim() ||
      typeof copy.pluginId !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(copy.pluginId) ||
      typeof copy.requiresSubmissionRefinement !== "boolean" || typeof copy.requiresProcessing !== "boolean") return null;
    const definition: ProblemRegistration = preparePluginProblemType({ id: copy.typeId, label: copy.label, contractVersion: copy.contractVersion,
      ...(copy.protocolVersion === 2 ? { availability: "selected" as const } : {}),
      tool: { toolName: "saved_problem", description: "Saved problem" }, problemSchema: copy.problemSchema, submissionSchema: copy.submissionSchema });
    const accepted = validatePluginProblemInput(definition, { chatId: "", input: copy.input });
    if (!accepted.ok) return null;
    const common = { problemId: copy.problemId, pluginId: copy.pluginId,
      typeId: definition.id, label: definition.label, contractVersion: definition.contractVersion, input: accepted.value,
      problemSchema: definition.problemSchema, submissionSchema: definition.submissionSchema,
      requiresSubmissionRefinement: copy.requiresSubmissionRefinement, requiresProcessing: copy.requiresProcessing };
    if (copy.protocolVersion === 1) return copyImmutableData({ protocolVersion: 1, ...common, input: accepted.value as PluginProblemInput });
    const conclude = copy.conclude && bindingForPluginConclude(preparePluginConcludeType({ id: copy.conclude.typeId, label: "Saved conclusion",
      contractVersion: copy.conclude.contractVersion, tool: { toolName: copy.conclude.toolName, description: "Saved conclusion" }, conclusionSchema: copy.conclude.conclusionSchema }));
    return conclude ? copyImmutableData({ protocolVersion: 2, ...common, conclude }) : null;
  } catch { return null; }
}
export function validatePluginProblemSubmission(snapshot: PluginSavedProblemSnapshot, context: { chatId: string; submission: unknown }, definition?: ProblemRegistration): PluginQuestionValidationResult<JsonValue> {
  try {
    const saved = readPluginProblemSnapshot(snapshot);
    if (!saved) return failed("Problem contract is unreadable.");
    const submission = freezePluginQuestionValue(clonePluginQuestionJson(context.submission));
    if (!checkPluginSchema(saved.submissionSchema, submission)) return failed("Submission does not satisfy the saved problem contract.");
    if (saved.requiresSubmissionRefinement && (!definition || definition.id !== saved.typeId || definition.contractVersion !== saved.contractVersion || !matchesPluginProblemAvailability(saved, definition) || !definition.validateSubmission)) return failed("Required submission validation is unavailable.");
    const errors = saved.requiresSubmissionRefinement ? refinement(definition!.validateSubmission as never,
      { chatId: context.chatId, problemId: saved.problemId, contractVersion: saved.contractVersion, input: saved.input, submission }) : [];
    return errors.length ? { ok: false, problems: errors } : { ok: true, value: submission };
  } catch { return failed("Submission must be finite JSON satisfying its saved problem contract."); }
}

const submissions = new ImmutableReadCache<PluginProblemSubmission | null>();
export function readPluginProblemSubmission(value: unknown): PluginProblemSubmission | null {
  return submissions.read(value, undefined, () => readProblemSubmission(value));
}
function readProblemSubmission(value: unknown): PluginProblemSubmission | null {
  try {
    const copy = clonePluginQuestionJson(value) as unknown as PluginProblemSubmission;
    if (!copy || copy.kind !== "plugin-problem-submission" || typeof copy.problemId !== "string" || !copy.problemId ||
      typeof copy.pluginId !== "string" || typeof copy.typeId !== "string" || !Number.isSafeInteger(copy.contractVersion) || copy.contractVersion < 1 ||
      !Object.hasOwn(copy, "submission") || typeof copy.thinking !== "string" || typeof copy.submittedAt !== "string") return null;
    if (copy.images !== undefined) copy.images = preparePluginProblemSubmissionImages(copy.images);
    if (copy.processing !== undefined) {
      const outcome = copy.processing;
      if (!outcome || typeof outcome !== "object" || Array.isArray(outcome) || Object.keys(outcome).length !== 1 ||
        !(Object.hasOwn(outcome, "result") || (Object.hasOwn(outcome, "error") && typeof (outcome as { error: unknown }).error === "string"))) return null;
    }
    return freezePluginQuestionValue(copy);
  } catch { return null; }
}

export function matchesPluginProblemAvailability(snapshot: PluginSavedProblemSnapshot, definition: { availability?: "selected" }): boolean {
  return (snapshot.protocolVersion === 2) === (definition.availability === "selected");
}

export function pluginProblemById(messages: readonly LhMessage[], problemId: string): PluginSavedProblemSnapshot | null {
  for (const message of messages) if (message.role === "assistant") for (const [contentIndex, call] of message.content.entries()) {
    if (call.type !== "toolCall") continue;
    const snapshot = pluginProblemForCall(messages, { messageId: message.id, contentIndex, toolCallId: call.id, toolName: call.name });
    if (snapshot?.problemId === problemId) return snapshot;
  }
  return null;
}

/** Associate only the actual result batch belonging to this physical call occurrence.
 * Pose ACKs persist in practice, so no second annotation/stream-ledger protocol is needed.
 */
export function pluginProblemForCall(messages: readonly LhMessage[], occurrence: PluginQuestionOccurrence): PluginSavedProblemSnapshot | null {
  const mi = problemOwnerIndex(messages, occurrence.messageId);
  if (mi < 0) return null;
  const owner = messages[mi] as { content: { type: string; id?: string; name?: string }[] };
  const call = owner.content[occurrence.contentIndex];
  if (call?.type !== "toolCall" || call.id !== occurrence.toolCallId || call.name !== occurrence.toolName) return null;
  const exact = practiceResultOccurrence(messages, mi, occurrence);
  if (exact) {
    const marker = exact.message.lhPracticePose;
    if (marker?.occurrence && samePluginQuestionOccurrence(marker.occurrence, occurrence)) {
      const snapshot = readPluginProblemSnapshot(marker.snapshot);
      if (snapshot?.protocolVersion === 2) return snapshot;
    }
  }
  // Preserve the v1 lookup and result format for additive poses.
  for (let index = mi + 1; index < messages.length; index++) {
    const result = messages[index]!;
    if (result.role === "assistant") break;
    if (result.role === "toolResult" && result.toolCallId === call.id && result.toolName === call.name) {
      const snapshot = result.isError ? null : readPluginProblemSnapshot((result.details as { pluginProblem?: unknown } | undefined)?.pluginProblem);
      return snapshot?.protocolVersion === 1 ? snapshot : null;
    }
  }
  return null;
}

/** A unique clean result in the physical batch, not merely an id from the tail. */
export function practiceResultOccurrence(messages: readonly LhMessage[], ownerIndex: number, occurrence: PluginQuestionOccurrence) {
  const owner = messages[ownerIndex];
  if (owner?.role !== "assistant" || owner.stopReason !== "toolUse" || owner.id !== occurrence.messageId) return null;
  const call = owner.content[occurrence.contentIndex];
  if (call?.type !== "toolCall" || call.id !== occurrence.toolCallId || call.name !== occurrence.toolName ||
    owner.content.filter(block => block.type === "toolCall" && block.id === call.id).length !== 1) return null;
  let found: { index: number; message: Extract<LhMessage, { role: "toolResult" }> } | null = null;
  for (let index = ownerIndex + 1; index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role === "assistant" || message.role === "user" || message.role === "custom") break;
    if (message.role !== "toolResult" || message.toolCallId !== call.id) continue;
    if (found || message.isError || message.toolName !== call.name) return null;
    found = { index, message };
  }
  return found;
}
