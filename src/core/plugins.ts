/** Plugin API v1. Browser-safe contracts; runtime code is trusted local code.
 * The portable SDK is type-only: use supplied context objects at runtime, not
 * runtime imports of these source helpers/constants or private host modules. */
import type { AssistantMessage, AssistantMessageEvent, Context, SimpleStreamOptions, ToolResultMessage } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { TSchema } from "typebox";
import type { ChatRecord, ChatListItem, ChatKind } from "./contracts/chat.ts";
import type { LhMessage } from "./native-messages.ts";
import type { ModelCatalogResponse } from "./contracts/models.ts";
import type { GraphSnapshot, GraphNode, GraphChain, SessionCheckpoint, CoverageEntry, NotesSource, Position } from "./contracts.ts";
export type { ChatRecord, ChatListItem, ChatKind, PluginSessionKindId } from "./contracts/chat.ts";
export type { LhMessage } from "./native-messages.ts";
export type { ModelCatalogResponse } from "./contracts/models.ts";
export type { GraphSnapshot, GraphNode, GraphChain, SessionCheckpoint, CoverageEntry, NotesSource, Position } from "./contracts.ts";
import type { ServerEvent } from "./events.ts";
import type { PluginAgentService, PluginCallPurpose, PluginModelSpec } from "./plugin-agents.ts";
import type { PluginBackgroundMeta, PluginBackgroundTool, PluginWorkerService } from "./plugin-workers.ts";
export type * from "./plugin-workers.ts";
import type { JsonValue, PluginQuestionOccurrence, PluginQuestionRenderer, PluginQuestionTypeDefinition, PluginSelectedQuestionRenderer, PluginSelectedQuestionTypeDefinition } from "./plugin-questions.ts";
export type * from "./plugin-questions.ts";
import type { PluginProblemTypeDefinition, PluginProblemRenderer, PluginSelectedProblemInput, PluginSelectedProblemTypeDefinition, PluginSelectedProblemRenderer, PluginConcludeInput, PluginConcludeTypeDefinition, PluginConcludeRenderer } from "./plugin-problems.ts";
export type * from "./plugin-problems.ts";
import type { PluginSubmissionInterceptor } from "./plugin-submissions.ts";
export type * from "./plugin-submissions.ts";
import { normalizePluginIcon } from "./plugin-icon.ts";

export const PLUGIN_API_VERSION = 1 as const;
export const PLUGIN_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Catalog publication staging is never a plugin or plugin-data root. */
export const COMMUNITY_STAGE_PREFIX = ".catalog-stage-";
/** Release activation/mount resources; the host accepts synchronous or async cleanup. */
export type PluginCleanup = () => void | Promise<void>;
export interface PluginManifest {
	apiVersion: 1;
	id: string;
	name: string;
	version: string;
	minAppVersion: string;
	description?: string;
	author?: string;
	/** Optional Lucide kebab-case name; missing or unsupported names display Puzzle. */
	icon?: string;
	/** Bundled browser ES module. Entry paths must not address plugin data. */
	main?: string;
	/** Bundled Node CommonJS module. Node builtins are available. */
	backend?: string;
	styles?: string;
}
export interface PluginInfo {
	id: string;
	/** Host-owned package provenance; never read from a plugin manifest. */
	origin: "core" | "community";
	manifest?: PluginManifest;
	/** Verified catalog source for the installed build, not a manifest claim. */
	repository?: string;
	restartRequired?: boolean;
	enabled: boolean;
	status: "disabled" | "active" | "error";
	error?: string;
	/** Identifies the loaded build, not merely its enable/disable state. */
	revision: string;
	/** Session kinds this active plugin currently registers (full ids). */
	sessionKinds?: PluginSessionKindSummary[];
	/** Record kinds this active plugin currently registers (full ids). */
	recordKinds?: PluginRecordKindSummary[];
}
/** Host-derived summary of a registered session or record kind. */
export interface PluginKindSummary {
	/** Full id: "<pluginId>:<localId>". */
	id: string;
	label: string;
}
/** Host-derived summary of a registered session kind. */
export interface PluginSessionKindSummary extends PluginKindSummary {
	/** The record it extracts into: "graph", a full record kind id, or absent for no extraction. */
	record?: string;
	/** The lifecycle it runs. The host always sets it; read an absent value as "teaching". */
	shape?: PluginSessionShape;
	/** Trusted SVG markup, when the definition supplies one. */
	icon?: string;
}
/** Host-derived summary of a registered record kind. */
export interface PluginRecordKindSummary extends PluginKindSummary {
	chunkTokens: number;
	/** Whether the record can remove one session's traces (offered on deletion). */
	purge: boolean;
}
export interface PluginNotification {
	pluginId: string;
	topic: string;
	data?: unknown;
}
export interface PluginGraphFileData {
	"nodes.jsonl": GraphNode[];
	"chains.jsonl": GraphChain[];
	"sessions.jsonl": SessionCheckpoint[];
	"coverage.jsonl": CoverageEntry[];
	"sources.json": NotesSource[];
	"positions.json": Record<string, Position>;
	/** Raw versioned metadata rather than a second plugin-specific schema. */
	"render-settings.json": unknown;
	"format.json": unknown;
}
/** Fresh read-only access to saved native learning records. Multiple reads are not
 * a cross-file transaction; keep plugin-derived data in plugin-owned storage. */
export interface PluginLearningData {
	/** Learning-data root, not a credential directory or permission to write core files. */
	readonly directory: string;
	/** List saved session summaries with current busy/compacting flags; no model work.
	 * Plugin-defined kinds keep their exact IDs; an absent saved kind reads as `teach`. */
	listSessions(): ChatListItem[];
	/** Read a complete saved native session, or null when absent. Invalid IDs throw.
	 * Preserves the saved kind (including an exact plugin kind ID) and supported
	 * record version. An absent kind means `teach`; an absent version means `1`.
	 * The native transcript preserves learner answers and thinking not represented by the graph. */
	getSession(id: string): ChatRecord | null;
	/** Read the current graph projection and raw records, without a second query
	 * language. This is not a complete learner-response transcript. */
	graph(): GraphSnapshot;
	/** Read graph ledger/metadata JSON using the host's current file interpretation.
	 * Host validation/version guards apply; unknown file names throw. */
	readGraphFile<K extends keyof PluginGraphFileData>(name: K): PluginGraphFileData[K];
}
/** Host owns credentials and transport; plugins configure generation only. */
export type PluginInferenceOptions = Pick<SimpleStreamOptions,
	| "temperature" | "maxTokens" | "cacheRetention" | "reasoning" | "thinkingBudgets" | "toolChoice"
	| "timeoutMs" | "maxRetries" | "maxRetryDelayMs" | "metadata"
>;
export interface PluginInferenceRequest {
	model: PluginModelSpec;
	context: Context;
	/** User-initiated work versus automatic/background work; existing connection policy applies. */
	purpose: PluginCallPurpose;
	options?: PluginInferenceOptions;
	signal?: AbortSignal;
}
/** Host-authenticated model calls, which can incur cost. Explicit model/purpose and
 * existing consent/quota policy apply; no silent model or API-key fallback. Usage
 * is recorded under plugin data, not in a core chat. Activation abort scopes calls. */
export interface PluginInference {
	/** Return a detached last-known host catalog without refreshing accounts or
	 * choosing a model. Rejects if unavailable or activation has been cancelled. */
	catalog(): Promise<ModelCatalogResponse>;
	/** Stream native assistant events for one request, not a managed tool loop.
	 * Setup/validation failures throw during iteration; transport/error/abort states
	 * can arrive as terminal native error events. Honor request.signal and inspect
	 * the terminal message rather than treating partial text as success. */
	stream(request: PluginInferenceRequest): AsyncIterable<AssistantMessageEvent>;
	/** Consume a request and return its terminal native assistant message, including
	 * error/aborted stopReason. Setup/validation failures can reject; a resolved
	 * message is not necessarily successful. Caller/activation cancellation applies. */
	complete(request: PluginInferenceRequest): Promise<AssistantMessage>;
}
export type PluginAgentKind = "prober" | "teacher" | "practice" | "free";
/** Agent contributions are additive and apply to explicitly selected agent kinds. */
export interface PluginInstructions {
	agents: PluginAgentKind[];
	/** Optional session-kind filter ("teach", "practice" or "<pluginId>:<localId>");
	 * absent applies in every session kind whose agents match. */
	sessionKinds?: ChatKind[];
	text: string;
}
export interface PluginToolContext {
	readonly chatId: string;
	readonly agent: PluginAgentKind;
	/** The running session's exact kind: "teach", "practice" or a plugin kind id. */
	readonly sessionKindId: ChatKind;
}
/** A fresh native Pi loadout per conversation turn; no private app imports. */
export interface PluginTools {
	agents: PluginAgentKind[];
	/** Optional session-kind filter; absent applies in every session kind. */
	sessionKinds?: ChatKind[];
	/** Create fresh native tools for the matching turn's frozen chat/agent context.
	 * Factory/admission errors omit this plugin's contribution for that turn rather
	 * than replacing host tools. Honor each tool execution's cancellation signal. */
	create(context: PluginToolContext): AgentTool<any>[];
}
/** Per-phase native tool delta, in the shape of the user's tool toggles:
 * `false` removes that native tool; absent or `true` keeps it. A user's own
 * `false` still wins. probe_done (prober) and plan_init (teacher) are always kept. */
export type PluginSessionKindToolDelta = Record<string, boolean>;
/** A phase prompt: a string replaces the native phase fragments but keeps the
 * shared base and appendix as used by the shape. Free kinds keep only the shared
 * base. A nonempty ordered list defines the whole phase
 * prompt: nothing else is inherited. `{ segment }` names a shipped host
 * segment (e.g. `shared/15-accuracy.md`) and honors enabled learner overrides;
 * `{ text }` inserts literal plugin text. Unknown segment ids are rejected. */
export type PluginSessionKindPrompt = string | readonly PluginPromptPart[];
export type PluginPromptPart = { readonly text: string } | { readonly segment: string };

/** The lifecycle a session kind runs: teaching (prober → teacher), practice
 * (problem → conclusion), or free (no phase changes, plan, or problem gate). */
export type PluginSessionShape = "teaching" | "practice" | "free";
interface PluginSessionKindDefinitionBase {
	/** Local id (lowercase words joined by hyphens); the full id is "<pluginId>:<id>". */
	id: string;
	label: string;
	/** The record this kind extracts into: "graph" or any plugin's full record kind id. Omit for no extraction. */
	record?: string;
	/** Trusted SVG markup for the host's doors, mode switch and session rows. */
	icon?: string;
}
/** A teaching-shaped session kind (prober → probe_done → teacher); the default
 * when `shape` is absent. */
export interface PluginTeachingSessionKindDefinition extends PluginSessionKindDefinitionBase {
	shape?: "teaching";
	/** This kind's job and method for each phase. */
	prompts: { prober: PluginSessionKindPrompt; teacher: PluginSessionKindPrompt };
	tools?: { prober?: PluginSessionKindToolDelta; teacher?: PluginSessionKindToolDelta };
	/** Nonempty local ids of this plugin's selected quiz types, for their registered phases.
	 * In newly created sessions, they replace additive plugin quiz types; built-ins keep
	 * the ordinary tool delta and learner settings. Existing sessions keep their saved mode. */
	quizTypes?: readonly string[];
}
/** A practice-shaped session kind: one practice phase. Legacy kinds always keep native `conclude`. */
export interface PluginPracticeSessionKindDefinition extends PluginSessionKindDefinitionBase {
	shape: "practice";
	/** This kind's job and method for the practice phase. */
	prompts: { practice: PluginSessionKindPrompt };
	tools?: { practice?: PluginSessionKindToolDelta };
	/** Nonempty pairs of this plugin's local selected problem and conclusion types.
	 * Each problem has one conclusion type; several problems may share one. In new
	 * sessions these replace additive plugin problem types. Native `conclude` is
	 * offered exactly when native `problem` is offered, under the ordinary tool delta. */
	practiceLifecycle?: { readonly problems: readonly PluginPracticeLifecyclePair[] };
}
export interface PluginPracticeLifecyclePair {
	readonly problemTypeId: string;
	readonly concludeTypeId: string;
}
/** An ordinary conversation with no teaching or practice lifecycle. */
export interface PluginFreeSessionKindDefinition extends PluginSessionKindDefinitionBase {
	shape: "free";
	/** The free agent's prompt. Strings follow the shared base without a phase appendix. */
	prompts: { free: PluginSessionKindPrompt };
	/** `false` removes a default tool; learner settings still win. */
	tools?: { free?: PluginSessionKindToolDelta };
}
/** Other plugins' matching instructions and ordinary tools still apply additively. */
export type PluginSessionKindDefinition = PluginTeachingSessionKindDefinition | PluginPracticeSessionKindDefinition | PluginFreeSessionKindDefinition;
type ImmutableRecordJson = null | boolean | number | string | readonly ImmutableRecordJson[] | { readonly [key: string]: ImmutableRecordJson };
/** One accepted selected practice problem of the record's own plugin, as the host
 * admitted it. All indexes refer to `PluginRecordBatch.context.messages`, not
 * `batch.messages`. */
export interface PluginRecordPracticeProblem {
	readonly problem: {
		readonly problemId: string;
		readonly pluginId: string;
		readonly typeId: string;
		readonly contractVersion: number;
		readonly occurrence: Readonly<PluginQuestionOccurrence>;
		readonly resultMessageIndex: number;
		readonly input: Readonly<Omit<PluginSelectedProblemInput<ImmutableRecordJson>, "target">> & { readonly target?: readonly string[] };
	};
	/** Admitted attempt markers in saved order, including ones already covered. */
	readonly attempts: readonly { readonly messageId: string; readonly messageIndex: number }[];
	/** How the problem ended. Absent while it is open. */
	readonly end?:
		| { readonly kind: "concluded"; readonly close: {
			readonly typeId: string;
			readonly contractVersion: number;
			readonly occurrence: Readonly<PluginQuestionOccurrence>;
			readonly resultMessageId: string;
			readonly resultMessageIndex: number;
			readonly input: Readonly<PluginConcludeInput<ImmutableRecordJson>>;
		} }
		| { readonly kind: "dismissed"; readonly messageId: string; readonly messageIndex: number };
}
/** One host-chunked batch of a session's raw saved transcript. */
export interface PluginRecordBatch {
	/** Full record kind id. */
	readonly recordKindId: string;
	readonly chatId: string;
	readonly sessionKindId: ChatKind;
	/** Deterministic for the same uncovered messages: redelivery repeats it. */
	readonly batchId: string;
	/** Only uncovered members of the batch, unfiltered (user, assistant including
	 * thinking and tool calls, tool results, markers). Filtering is the plugin's. */
	readonly messages: readonly LhMessage[];
	/** One immutable saved transcript per run. Context alone does not earn coverage. */
	readonly context: {
		readonly messages: readonly LhMessage[];
		/** For each member, its zero-based index in this saved transcript. */
		readonly batchMessageIndexes: readonly number[];
		/** Opaque saved semantic revision for each member, in the same order. */
		readonly batchMessageFingerprints: readonly string[];
		/** Owner-only: every accepted selected problem in `messages`, in saved order,
		 * the same in every batch of a run. Absent when there is none. A selected
		 * pose, attempt or end of this plugin that isn't listed doesn't count in this
		 * capture, even if it did when it was saved. Reading a listed message does not
		 * give it another coverage credit. */
		readonly practiceProblems?: readonly PluginRecordPracticeProblem[];
	};
	/** Aborted on Stop, extraction Off, source revocation or kind/plugin deactivation. */
	readonly signal: AbortSignal;
}
/** The saved source of a new practice pose, not a mutable record handle. */
export interface PluginPracticeTargetContext {
	readonly chatId: string;
	readonly sessionKindId: ChatKind;
	readonly recordKindId: string;
}

/** Optional record-owned target vocabulary for practice-shaped sessions. */
export interface PluginPracticeTargets {
	/** Describes the references the model may supply in the pose's optional `target` field. */
	readonly description: string;
	/** Synchronously resolve the supplied references to nonempty stable ids, or
	 * report validation problems. Read only: do not write, allocate ids, or
	 * enqueue work here. The host saves accepted ids once; history never calls
	 * this resolver again. */
	resolve(targets: readonly string[], context: PluginPracticeTargetContext):
		| { readonly ids: readonly string[] }
		| { readonly problems: readonly string[] };
}

/** A plugin-owned record that sessions extract into. The host owns chunking,
 * triggering and coverage bookkeeping; the plugin owns extraction and storage. */
export interface PluginRecordKindDefinition {
	/** Local id; the full id is "<pluginId>:<id>". */
	id: string;
	label: string;
	/** Uncovered raw-transcript tokens that start extraction; default 4096, minimum 500. */
	chunkTokens?: number;
	/** Without a resolver, new practice poses may not supply targets for this record. */
	practiceTargets?: PluginPracticeTargets;
	/** Durably fold one batch into the record. Resolving while still authorized lets
	 * the host checkpoint coverage; rejection, revocation or checkpoint failure
	 * leaves it uncovered. Delivery is at-least-once: make writes idempotent by
	 * batchId. The host runs extraction batches and purge hooks
	 * for the same record kind one at a time, across all sessions. */
	extract(batch: PluginRecordBatch): void | Promise<void>;
	/** Remove what one session contributed, when the learner deletes the session
	 * and asks for its traces to go too. Resolving lets the deletion finish;
	 * rejecting refuses it (the session is kept and the learner can retry), so
	 * make it idempotent. The host waits for the hook to settle before starting
	 * another write to this record kind. Honor the signal and await all record
	 * writes. Without purge, deletion keeps the plugin's record data untouched. */
	purge?(chatId: string, signal: AbortSignal): void | Promise<void>;
}
/** What `ctx.records.extractNow(chatId)` did. Refusals and busy are ordinary
 * results: nothing was extracted and nothing is queued. */
export type PluginExtractNowResult =
	/** Every uncovered message was delivered in `batches` batches and is covered now. */
	| { status: "done"; batches: number }
	/** Nothing uncovered: the chat's whole transcript is already covered. */
	| { status: "nothing" }
	/** The chat is extracting right now (a turn trigger, the Extract item or another call). */
	| { status: "busy" }
	/** No saved chat has this id. */
	| { status: "missing" }
	/** `not-own-record`: the chat extracts into the graph, another plugin's record or
	 * nothing. `extraction-off`: the learner turned this record's extraction off.
	 * `re-entry`: called from inside an extract, purge, or storage scope.
	 * `unavailable`: the chat's session kind or record is not registered right now. */
	| { status: "refused"; reason: "not-own-record" | "extraction-off" | "re-entry" | "unavailable" }
	/** A batch rejected or was cancelled; batches before it stay covered and the rest
	 * stays uncovered for a later run. */
	| { status: "failed" | "aborted"; batches: number; error: string };
/** Host calls on the plugin's own record kinds. */
export interface PluginRecords {
	/** Extract everything uncovered in one chat into this plugin's record now, below
	 * the record's chunkTokens too. Runs through the same queue, batching, coverage
	 * and at-least-once delivery as the turn trigger, and resolves when the run ends.
	 * Refuses inside extract, purge, or a storage callback (`re-entry`).
	 * Invalid chat ids throw. */
	extractNow(chatId: string): Promise<PluginExtractNowResult>;
}
/** Plugin-owned file operations usable only during the synchronous write callback.
 * Use relative `/`-separated paths with nonempty `[A-Za-z0-9._-]+` components.
 * Components cannot end in a dot or use `CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`,
 * or `LPT0`–`LPT9` (case-insensitive, including with an extension). Host files
 * and credentials are not accessible through this helper.
 *
 * Each complete JSONL row allows at most 64 edges from its root (depth 0) to
 * any value. Count row wrappers and edges to terminal values, but not the outer
 * array of rows. Writes require plain finite JSON: own enumerable data fields,
 * dense arrays, no cycles, and no getters or custom serialization. Text is
 * strict UTF-8; replacement text cannot contain lone surrogates.
 *
 * If a file method throws, further file methods in that scope fail and the
 * scope rejects even if the callback catches the error. Prior writes are not
 * rolled back. */
export interface PluginWriteScope {
	/** Read complete, valid newline-terminated rows in file order. A missing file
	 * is empty; an unterminated final fragment is not a row, and malformed complete
	 * lines refuse the read. Set confirmDurable to flush the existing ledger before
	 * using recovered rows as commit evidence; this requires write access. */
	readJsonl(path: string, options?: { confirmDurable?: boolean }): readonly JsonValue[];
	/** Discard an unterminated final fragment, then append and flush these rows in
	 * order. A failure can leave a complete prefix. Re-read before retrying. */
	appendJsonl(path: string, rows: readonly JsonValue[]): void;
	/** Atomically replace one file with complete newline-terminated rows. */
	replaceJsonl(path: string, rows: readonly JsonValue[]): void;
	/** Read a UTF-8 file; undefined means it does not exist. */
	readText(path: string): string | undefined;
	/** Atomically replace one UTF-8 file, with no in-place fallback. */
	replaceText(path: string, text: string): void;
}

/** Serialized, process-local read/check/write for one plugin data directory.
 * Not a multi-file transaction, a cross-process lock, or a power-loss guarantee. */
export interface PluginStorage {
	/** Await admission, then perform bounded synchronous work. Do not return a
	 * promise or acquire another scope from the callback. A rejected or cancelled
	 * scope may have committed writes; it does not roll them back. */
	withWriteScope<T>(write: (scope: PluginWriteScope) => T, options?: { signal?: AbortSignal }): Promise<T>;
}

/** Backend activation scope, once per enabled plugin per server, not per window.
 * Trusted Node code must cooperate with cancellation; no forced process isolation. */
export interface PluginBackendContext {
	readonly manifest: PluginManifest;
	/** Absolute code directory: app core-plugins/<id> or community plugins/<id>/dist. */
	readonly directory: string;
	/** Writable records: core-plugin-data/<id> or community plugins/<id>/data. */
	readonly dataDirectory: string;
	/** Serialized storage for ordinary plugin-owned files. */
	readonly storage: PluginStorage;
	/** Aborted when this backend activation ends. Recheck after awaits before
	 * plugin-owned side effects; abort does not force-stop arbitrary code. */
	readonly signal: AbortSignal;
	/** Register resource cleanup for deactivation, also supported as activate's
	 * return value. A cleanup registered after expiry is still invoked. */
	cleanup(dispose: PluginCleanup): void;
	/** Read-only native learning records; not a programmable core-data write API. */
	learning: PluginLearningData;
	/** Host-authenticated raw model requests, scoped to activation; can incur cost. */
	inference: PluginInference;
	/** Persistent plugin conversations, not native data/chats sessions. */
	agents: PluginAgentService;
	/** Durable bounded tasks, independent of frontend views; can incur model cost. */
	workers: PluginWorkerService;
	/** Return a native Pi tool bound to this conversation turn. It acknowledges
	 * worker acceptance immediately and delivers the terminal result later through
	 * native job/steer handling. Host-derived identity forces background purpose;
	 * task outcome and later formatting/delivery are separate. */
	createBackgroundTool<T extends TSchema>(context: PluginToolContext, definition: PluginBackgroundTool<T>): AgentTool<T>;
	/** Add system-prompt text for selected native agent kinds, without replacing host
	 * prompts. Invalid contributions throw; unregister affects future turns only. */
	registerInstructions(contribution: PluginInstructions): () => void;
	/** Add fresh tool factories for selected native agent kinds, preserving built-ins.
	 * Invalid registration throws; per-turn factory/collision errors omit this
	 * plugin's contribution. Returned unregister affects future turns. */
	registerTools(contribution: PluginTools): () => void;
	/** Register a quiz offered only by an opted-in teaching session kind of this plugin that lists its local id. */
	registerQuestionType<Q extends TSchema, A extends TSchema>(definition: PluginSelectedQuestionTypeDefinition<Q, A>): () => void;
	/** Register a type in the host-owned native probe/teach lifecycle with optional
	 * plugin validation/grading. Invalid/duplicate definitions throw; returned
	 * unregister removes availability and aborts this definition's scope. */
	registerQuestionType<Q extends TSchema, A extends TSchema>(definition: PluginQuestionTypeDefinition<Q, A>): () => void;
	/** Register a pose offered only by an opted-in practice kind of this plugin that
	 * lists its local id and pairs it with a registered conclusion type. */
	registerProblemType<Q extends TSchema, S extends TSchema>(definition: PluginSelectedProblemTypeDefinition<Q, S>): () => void;
	/** Register additive practice poses sharing the native active-problem/conclude
	 * lifecycle. Invalid/duplicate definitions throw; returned unregister removes
	 * availability and aborts this definition's scope, not saved history. */
	registerProblemType<Q extends TSchema, S extends TSchema>(definition: PluginProblemTypeDefinition<Q, S>): () => void;
	/** Register a conclusion tool selectable only by this plugin's practice kinds. */
	registerConcludeType<C extends TSchema>(definition: PluginConcludeTypeDefinition<C>): () => void;
	/** Register a named operation for this plugin's frontend call bridge. Inputs and
	 * results must be JSON-compatible; validate input in the handler. Invalid or
	 * duplicate names throw. Returns unregister; this is not an arbitrary HTTP API. */
	handle(name: string, handler: (input: unknown) => unknown | Promise<unknown>): () => void;
	/** Register a teaching- or practice-shaped session kind. Invalid or duplicate definitions throw.
	 * Unregister makes its saved sessions read-only until it is registered again. */
	registerSessionKind(definition: PluginSessionKindDefinition): () => void;
	/** Register a record kind whose coverage the host keeps under
	 * dataDirectory/records/<id>/ (reserved). Invalid or duplicate definitions throw;
	 * unregister pauses its extraction (retried later), not saved records. */
	registerRecordKind(definition: PluginRecordKindDefinition): () => void;
	/** Host calls on this plugin's record kinds. */
	records: PluginRecords;
	/** Live app hints and plugin-scoped notifications, not a durable event log. */
	events: {
		/** Observe supported app events until unsubscribe or activation cleanup.
		 * Listener failures are isolated. Re-read state when needed; turn-settled
		 * follows turn persistence, not completion of asynchronous extraction. */
		on(listener: (event: ServerEvent) => void): () => void;
		/** Notify this plugin's frontend listeners in connected windows with JSON data.
		 * Invalid topics throw while active; expired activations emit nothing. No
		 * persistence, replay or acknowledgement of frontend handling is supplied. */
		emit(topic: string, data?: unknown): void;
	};
}
export interface PluginBackendModule {
	/** Initialize server-scoped registrations/resources; optionally return cleanup.
	 * Activation failures mark this plugin as errored. Modules remain cached, so
	 * put activation side effects here rather than at module top level. */
	activate(context: PluginBackendContext): void | PluginCleanup | Promise<void | PluginCleanup>;
}
/** A plugin record's body on the home page. The plugin owns everything inside
 * the container; the host owns the frame (header, record switcher, composer). */
export interface PluginRecordView {
	/** Local id of a record kind this plugin registers in its backend. */
	recordKind: string;
	/** Mount the record body; the signal aborts on leaving the record, home or disable. */
	mount(container: HTMLElement, signal: AbortSignal): void | PluginCleanup | Promise<void | PluginCleanup>;
}
export interface PluginView {
	id: string;
	name: string;
	/** Mount only the view body; the host owns title/top bar/actions. Departure,
	 * replacement or disable aborts this mount signal. Return sync/async cleanup
	 * and scope child UI to this signal, not merely to the longer activation. */
	mount(container: HTMLElement, signal: AbortSignal): void | PluginCleanup | Promise<void | PluginCleanup>;
}
export type * from "./plugin-view-context.ts";
export type { PluginActionShortcut, PluginShortcutViewScope } from "./plugin-shortcuts.ts";
export type PluginPageActionContext =
	| { surface: "session"; sessionId: string; kind: PluginSessionShape;
		/** Exact session kind: "teach", "practice" or a plugin kind id. */
		sessionKindId: ChatKind; surfaceTarget: import("./plugin-ui.ts").PluginSurfaceTarget;
		/** Detached whole-session view, captured once before action invocation. */
		readonly view: import("./plugin-view-context.ts").PluginSessionViewContext }
	| { surface: "plugin-view"; pluginId: string; viewId: string }
	| { surface: "app"; pathname: string };
/** Fresh view identity and mount lifetime for a registered companion. Session
 * snapshots are detached at mount; do not retain the target after its expiry. */
export type PluginSidePanelContext = (Extract<PluginPageActionContext, { surface: "session" | "plugin-view" }> |
	{ surface: "home" } | { surface: "draft"; kind: PluginSessionShape }) & {
	readonly surfaceTarget: import("./plugin-ui.ts").PluginSurfaceTarget;
	readonly signal: AbortSignal;
};
export interface PluginRegisteredSidePanel {
	/** Stable, plugin-local ID. One opening per exact view; never encode drafts or content. */
	id: string;
	title: string;
	/** Fresh mount on view entry/restoration; never reuse departed DOM or callbacks.
	 * Return cleanup, and scope child UI/work to the supplied mount signal. */
	mount(container: HTMLElement, context: PluginSidePanelContext): void | PluginCleanup | Promise<void | PluginCleanup>;
}
export interface PluginSidePanelRegistration {
	/** Remember an opening in the exact live view, selecting it if already open.
	 * Without a target, capture the current view synchronously at this call.
	 * An expired explicit target throws. The returned handle closes/forgets
	 * only this opening; old or expired handles cannot affect later openings. */
	open(target?: import("./plugin-ui.ts").PluginSurfaceTarget): { dispose(): void };
	/** Unregister, abort mounts and forget this panel's saved openings. */
	dispose(): void;
}
/** Register a page-owned window factory, not a separate desktop window. */
export interface PluginRegisteredPageWindow {
	/** Stable, plugin-local ID. Never encode drafts or content. */
	id: string;
	title: string;
	/** Default undocked presentation, also used after Unpin. Defaults to floating. */
	presentation?: "floating" | "surface";
	/** Cover background before Pin and after Unpin when presentation is surface.
	 * Defaults to dimmed. Does not affect floating windows or pinned tabs. */
	background?: "dimmed" | "opaque";
	/** Offer host Pin in pages with an exact right panel. Off by default. */
	dockable?: boolean;
	/** Fresh content and signal on each page entry. Pin and Unpin keep this
	 * same live mount. Return cleanup and scope child UI to context.signal. */
	mount(container: HTMLElement, context: PluginSidePanelContext): void | PluginCleanup | Promise<void | PluginCleanup>;
}
export interface PluginPageWindowRegistration {
	/** Open once per registration and live page. An explicit open selects the
	 * tab of a pinned opening, including a restored pin, and requests that the
	 * right panel show, subject to narrow-width suppression. Without a saved
	 * page placement, use the last Pin/Unpin choice if docking is available.
	 * Omit the target to capture the current page synchronously. An expired
	 * explicit target throws. The handle closes this opening, not the choice. */
	open(target?: import("./plugin-ui.ts").PluginSurfaceTarget): { dispose(): void };
	/** Close and forget this registration's opening on the live page without
	 * selecting or revealing its tab, or changing the Pin/Unpin choice.
	 * No opening on that page is a no-op. Omit the target to capture the current
	 * page; an expired explicit target throws. */
	close(target?: import("./plugin-ui.ts").PluginSurfaceTarget): void;
	/** Unregister, abort live mounts and forget the openings on all pages. */
	dispose(): void;
}
export type PluginActionContext =
	| ({ placement: "top-bar" } & Exclude<PluginPageActionContext, { surface: "app" }>)
	| ({ placement: "keyboard" } & PluginPageActionContext)
	| { placement: "sidebar"; surface: "sidebar" }
	| { placement: "graph"; surface: "graph" };
export interface PluginAction {
	id: string;
	name: string;
	/** Trusted plugin SVG markup. If absent, the host uses the manifest icon or Puzzle. */
	icon?: string;
	/** Opt in without creating chrome. Scope/default are captured at registration. */
	readonly shortcut?: import("./plugin-shortcuts.ts").PluginActionShortcut;
	disabled?: boolean | ((context: PluginActionContext) => boolean);
	/** Execute for the actual invocation placement/page. The host prevents repeat
	 * invocation while busy and reports thrown/rejected errors. Session view data
	 * is captured once before invocation and remains detached across awaits. */
	run(context: PluginActionContext): void | Promise<void>;
}
/** Source of a selection in a native session transcript. */
export type PluginSelectionSource = { readonly kind: "message"; readonly messageId: string };
/** Detached tutor-text selection. No live DOM or browser range is exposed. */
export interface PluginSelection {
	/** The selected passage reconstructed as Markdown for an admitted run.
	 * Omitted from predicates and when conversion is uncertain; fall back to text.
	 * Atomic Markdown blocks are the same as in text. Prose links keep only labels.
	 * run may receive a different frozen object than the selection predicates. */
	readonly markdown?: string;
	/** Selected text as used by Ask and Cite: rendered prose and ordinary code,
	 * TeX formulas, GFM tables, and full Mermaid and plugin Markdown fences.
	 * A selection touching part of one of those rendered blocks includes it all. */
	readonly text: string;
	readonly source: PluginSelectionSource;
	/** UTF-16 offsets into the whitespace-normalized projected message text, with
	 * up to 32 normalized units of context on each side. */
	readonly selector: Readonly<{ start: number; end: number; prefix: string; suffix: string }>;
	readonly sessionId: string;
	/** The session's shape, for native and plugin session kinds alike. */
	readonly kind: "teaching" | "practice";
	/** Exact invocation page for page-owned surfaces and companion entries. */
	readonly surfaceTarget: import("./plugin-ui.ts").PluginSurfaceTarget;
	/** Expires on page departure, action unregister or plugin deactivation,
	 * not selection dismissal, action settlement or temporary page coverage. */
	readonly signal: AbortSignal;
}
/** A button alongside native Cite and Ask on selected tutor text. Offered in
 * native sessions and this plugin's own teaching and practice session kinds;
 * never in free sessions. */
export interface PluginSelectionAction {
	id: string;
	name: string;
	/** Defaults to name. */
	ariaLabel?: string;
	/** Trusted plugin SVG markup. If absent, the host uses the manifest icon or Puzzle. */
	icon?: string;
	/** Also offer this action in other plugins' teaching and practice session
	 * kinds. Defaults to false. Older hosts ignore it. */
	otherPluginSessions?: boolean;
	/** Pure synchronous availability predicate; defaults to true. */
	visible?: (selection: PluginSelection) => boolean;
	/** Pure synchronous predicate; a nonblank reason replaces the label and
	 * disables the button. A null or blank result leaves it enabled. */
	disabledLabel?: (selection: PluginSelection) => string | null;
	/** Admission rechecks the live selection and page. An accepted invocation
	 * dismisses the toolbar immediately and stays single-flight until settled.
	 * Thrown or rejected errors are reported by the host. */
	run(selection: PluginSelection): void | Promise<void>;
}
/** A learner-facing entry in the main session transcript, not a native message or DOM row. */
export interface PluginTranscriptEntry {
	/** Opaque entry identity scoped to the session. A provisional entry can be
	 * replaced on reconciliation; an ID alone never identifies a live view. */
	readonly id: string;
	readonly sessionId: string;
	readonly kind: "message" | "thinking" | "question" | "problem" | "plan" | "artifact" | "tool" | "notice" | "other";
	readonly author?: "tutor" | "learner";
	readonly streaming: boolean;
}
export interface PluginTranscriptEntryButton {
	/** Accessible name, tooltip and overflow label. Must not be blank. */
	readonly label: string;
	/** Host icon name, not SVG. If absent or unavailable the host uses a fallback. */
	readonly icon?: string;
	readonly disabled?: boolean;
}
export interface PluginTranscriptEntryActionContext {
	/** Fresh detached entry metadata at admission, unchanged across awaits. */
	readonly entry: PluginTranscriptEntry;
	/** Displayed text when available for this entry. No raw payload or hidden content. */
	readonly text?: string;
	/** Exact session page for page-owned surfaces and companion entries. */
	readonly surfaceTarget: import("./plugin-ui.ts").PluginSurfaceTarget;
	/** Expires on entry removal, page departure, disposal or plugin deactivation;
	 * not on overflow dismissal or run settlement. */
	readonly signal: AbortSignal;
}
export interface PluginTranscriptEntryAction {
	/** Route-safe ID, unique among this plugin's transcript entry actions. */
	id: string;
	/** Pure synchronous presentation for this entry, or null for no button.
	 * It receives only entry metadata. The host checks it again before each run. */
	button(entry: PluginTranscriptEntry): PluginTranscriptEntryButton | null;
	/** Runs only for an available entry button in its original page. One run per
	 * entry and page at a time; the host reports thrown and rejected errors. */
	run(context: PluginTranscriptEntryActionContext): void | Promise<void>;
}
export interface PluginTranscriptEntryActionRegistration {
	/** Re-evaluate this action's buttons, optionally for only the given entry ID. */
	refresh(entryId?: string): void;
	/** Idempotently remove this registration and expire its invocation signals. */
	dispose(): void;
}
export interface PluginTopBarMountContext {
	/** Expires on departure, unregistration, disable, or placement unmount. */
	readonly signal: AbortSignal;
	/** The exact page instance containing this mount. */
	readonly surfaceTarget: import("./plugin-ui.ts").PluginSurfaceTarget;
	/** Capture current context from this page, or undefined after expiry. Session
	 * snapshots are detached at read time, not captured when the item mounts. */
	readContext(): Extract<PluginActionContext, { placement: "top-bar" }> | undefined;
}
/** An explicitly placed compact top-bar control, not a registered action. */
export interface PluginTopBarItem {
	id: string;
	/** Accessible item name, also visible beside the control in overflow. */
	label: string;
	sessions?: PluginSessionShape[];
	/** IDs of this plugin's own views only. At least one target is required. */
	views?: string[];
	/** Reserved width in CSS pixels, positive and at most 192. Height is 36px. */
	width: number;
	/** Mount into the host-bounded slot; return optional sync/async cleanup.
	 * The same control can mount in the bar or in More, but never both. */
	mount(container: HTMLElement, context: PluginTopBarMountContext): void | PluginCleanup | Promise<void | PluginCleanup>;
}
/** Registration alone never creates chrome. Each placement is explicit. */
export type PluginActionPlacement =
	| { id: string; actionId: string; location: "sidebar" | "graph" }
	| { id: string; actionId: string; location: "top-bar"; sessions?: PluginSessionShape[]; views?: string[];
		/** Exact session kinds; a session matches if its shape OR its exact kind is targeted. */
		sessionKindIds?: ChatKind[];
		/** Hide the inline label only. The accessible name, tooltip and More menu still use the action name. Older hosts ignore this flag. */
		iconOnly?: boolean };
export type PluginSettingsRegistration = PluginView["mount"] | import("./plugin-ui.ts").PluginSettingsSchema;
export interface PluginCodeBlockProps {
	language: string;
	source: string;
	meta: string;
	incomplete: boolean;
	/** Aborted on replacement, unmount or plugin disable. */
	signal: AbortSignal;
}
export interface PluginCodeBlockRenderer {
	language: string;
	/** Render this fence into the supplied container; return sync/async cleanup.
	 * Replacement/unregister/disable aborts block.signal. Failed/missing renderers
	 * fall back to readable source; host-only mountMarkdown does not use this hook. */
	mount(container: HTMLElement, block: PluginCodeBlockProps): void | PluginCleanup | Promise<void | PluginCleanup>;
}
export interface PluginToolRenderProps {
	toolName: string;
	toolCallId: string;
	input: unknown;
	state: "input-streaming" | "input-available" | "output-available" | "output-error";
	/** Native result details, also used by existing app tool cards. */
	output?: unknown;
	errorText?: string;
	result?: Pick<ToolResultMessage, "content" | "details" | "isError">;
	/** Present on the separate later result card; the original call retains its ack. */
	background?: PluginBackgroundMeta;
	signal: AbortSignal;
}
export interface PluginToolRenderer {
	toolName: string;
	/** Later worker results collapse by default; rich results may opt into a card or unframed shell. */
	backgroundPresentation?: "collapsed" | "card" | "plain";
	/** Render native tool input/result state; return sync/async cleanup. Replacement,
	 * unregister or disable aborts tool.signal; errors fall back to readable results.
	 * Presentation alone does not create pending learner input or run a tool. */
	mount(container: HTMLElement, tool: PluginToolRenderProps): void | PluginCleanup | Promise<void | PluginCleanup>;
}
/** Host rendering scopes eligible for inline prose decoration.
 * Default registrations target only settled scopes so active questions and
 * practice problems do not receive spoiler highlights. */
export type PluginInlineDecoratorScope =
	| "teaching:settled"
	| "teaching:prompt"
	| "practice:settled"
	| "practice:prompt";
/** A matched UTF-16 character range within a single prose text node. */
export interface PluginInlineDecorationRange {
	/** Inclusive UTF-16 start offset within the text node. */
	start: number;
	/** Exclusive UTF-16 end offset within the text node. */
	end: number;
	/** Plugin-defined key written to the rendered span's `data-decorator-key`. */
	key: string;
}
/** Context passed to `PluginInlineDecorator.match`. */
export interface PluginInlineDecoratorMatchContext {
	readonly scope: PluginInlineDecoratorScope;
}
/** Event payload passed to inline decorator interaction callbacks. */
export interface PluginInlineDecoratorEvent {
	/** Live decorated `<span>` element; inspect `element.closest("[data-source-message-id]")` as needed. */
	readonly element: HTMLElement;
	/** Plugin-defined key from `PluginInlineDecorationRange.key`. */
	readonly key: string;
	/** Visible text content of the decorated span. */
	readonly matchedText: string;
	/** Rendering scope in which the span was emitted. */
	readonly scope: PluginInlineDecoratorScope;
	/** Enclosing settled tutor message ID, when inside a source passage. */
	readonly sourceMessageId?: string;
	/** Input modality that triggered the callback. */
	readonly inputType: "mouse" | "pen" | "touch" | "keyboard";
}
/** Inline prose decorator that wraps matched text ranges in plain, selectable spans. */
export interface PluginInlineDecorator {
	/** Route-safe identifier unique within this plugin (1–128 characters). */
	id: string;
	/** Scopes to decorate. Defaults to `["teaching:settled", "practice:settled"]`. */
	scopes?: readonly PluginInlineDecoratorScope[];
	/** Return matched character ranges for one prose text node. Must be synchronous;
	 * host validates bounds, caps ranges per node, resolves overlaps and isolates errors. */
	match(text: string, context: PluginInlineDecoratorMatchContext): readonly PluginInlineDecorationRange[];
	/** Invoked on pointer hover or keyboard `:focus-visible` entry (suppressed during drag-select). */
	onEnter?(event: PluginInlineDecoratorEvent): void;
	/** Invoked when pointer or focus leaves the decorated span. */
	onLeave?(event: PluginInlineDecoratorEvent): void;
	/** Invoked on collapsed click or Enter/Space keyboard activation. */
	onActivate?(event: PluginInlineDecoratorEvent): void;
}
/** Options for opening the current session's side conversation without auto-sending. */
export interface PluginOpenSideChatOptions {
	/** Optional settled message ID whose segment should open; defaults to the current segment. */
	sourceMessageId?: string;
	/** Optional passage quote attached to the next side question (trimmed and clamped to host limits). */
	quote?: string;
	/** Optional draft prefilled into the side question input (clamped to host limits; never auto-sent). */
	draft?: string;
	/** Optional live DOM element anchoring a floating popover; detached elements fall back to the composer. */
	anchor?: HTMLElement | null;
}
/** Frontend activation scope, once per enabled plugin per window. Registrations,
 * subscriptions and UI expire with this activation; backend work is server-owned. */
export interface PluginFrontendContext {
	readonly manifest: PluginManifest;
	/** Aborted when this window's activation ends. Use shorter per-mount signals
	 * for view widgets and cooperative async work. */
	readonly signal: AbortSignal;
	/** Register sync/async resource cleanup for deactivation; late registrations
	 * are still invoked. An activation may also return a cleanup function. */
	cleanup(dispose: PluginCleanup): void;
	/** Register a plugin-owned body view with host chrome. Invalid/duplicate IDs
	 * throw; returned unregister removes the view without deleting plugin data. */
	registerView(view: PluginView): () => void;
	/** Show one of this plugin's record kinds on home. Invalid or duplicate
	 * registrations throw; returned unregister removes it from home only. */
	registerRecordView(view: PluginRecordView): () => void;
	/** Activation-owned restorable companion. Registration alone never opens it.
	 * Invalid/duplicate IDs throw. Explicit open remembers layout, not content;
	 * ordinary ad hoc ui.openSidePanel calls remain ephemeral. */
	registerSidePanel(panel: PluginRegisteredSidePanel): PluginSidePanelRegistration;
	/** Register an activation-owned page window. Registration alone never
	 * opens anything. Layout, not content, is remembered; a cover only returns
	 * if pinned. Ad hoc surfaces and floating windows remain live-only. */
	registerPageWindow(window: PluginRegisteredPageWindow): PluginPageWindowRegistration;
	/** Register an invokable action and optional shortcut, but no button placement.
	 * Invalid/duplicate registrations throw. Returns unregister; shortcut scope and
	 * default are captured here, not changed by refreshActions. */
	registerAction(action: PluginAction): () => void;
	/** Place an already registered action in explicit host chrome. Invalid targets
	 * or duplicate placement IDs throw. Returns unregister for this placement only. */
	placeAction(placement: PluginActionPlacement): () => void;
	/** Place a compact custom mount on explicit top bars. Host owns the slot and
	 * overflow. Duplicate/invalid registrations throw; return unregister. */
	registerTopBarItem(item: PluginTopBarItem): () => void;
	/** Explicitly notify the host when dynamic action or selection-action
	 * availability changes. */
	refreshActions(): void;
	/** Add a selection-toolbar button for persisted tutor text in native teaching
	 * and practice transcripts. Registration is explicit placement here.
	 * Invalid/duplicate definitions throw; returns unregister. */
	registerSelectionAction(action: PluginSelectionAction): () => void;
	/** Contribute fixed-width, host-rendered buttons to main session transcript
	 * entries chosen by this plugin. Invalid or duplicate definitions throw. */
	registerTranscriptEntryAction(action: PluginTranscriptEntryAction): PluginTranscriptEntryActionRegistration;
	/** Register learner-input preparation under this plugin's identity. Invalid or
	 * duplicate definitions throw; returned unregister aborts its captured scope.
	 * Acceptance, retry and draft-retention rules remain host-owned. */
	registerSubmissionInterceptor(definition: PluginSubmissionInterceptor): () => void;
	/** Notify the host when plugin-owned pending submission input changes. */
	refreshSubmissions(): void;
	/** Register a lazy settings-body mount; returns unregister. Only one settings
	 * registration is allowed per activation. Mount signal scopes its child UI. */
	registerSettings(mount: PluginView["mount"]): () => void;
	/** Register controlled settings rows; returns a shallow-update/dispose handle.
	 * Invalid schemas or duplicate settings registrations throw. The plugin owns
	 * persistence and must publish accepted values after saves. */
	registerSettings(schema: import("./plugin-ui.ts").PluginSettingsSchema): import("./plugin-ui.ts").PluginWidgetHandle<import("./plugin-ui.ts").PluginSettingsSchema>;
	/** Register either a lazy custom mount (unregister function) or controlled schema
	 * (widget handle); neither form loads or saves plugin settings automatically. */
	registerSettings(settings: PluginSettingsRegistration): (() => void) | import("./plugin-ui.ts").PluginWidgetHandle<import("./plugin-ui.ts").PluginSettingsSchema>;
	/** Controlled host widgets/overlays; accessing an unavailable UI host throws. */
	readonly ui: import("./plugin-ui.ts").PluginUi;
	/** Register a fence-language renderer; reserved/duplicate claims throw. Returns
	 * unregister, which aborts existing renderer mounts as well as removing the hook. */
	registerCodeBlock(renderer: PluginCodeBlockRenderer): () => void;
	/** Register native tool-result presentation; reserved/duplicate claims throw.
	 * Returns unregister, which aborts existing mounts. Does not register a tool. */
	registerToolRenderer(renderer: PluginToolRenderer): () => void;
	/** Register owner-scoped slots inside the host question card. Contract versions
	 * must match saved/live questions; invalid/duplicate registrations throw.
	 * Returns unregister; host question identity/acceptance remains authoritative. */
	registerQuestionRenderer(renderer: PluginSelectedQuestionRenderer): () => void;
	registerQuestionRenderer(renderer: PluginQuestionRenderer): () => void;
	/** Register owner-scoped practice submission presentation for supported contract
	 * versions. Invalid/duplicate registrations throw. Returns unregister; does not
	 * pose, process or conclude a problem by rendering it. */
	registerProblemRenderer<Q = JsonValue, S = JsonValue>(renderer: PluginSelectedProblemRenderer<Q, S>): () => void;
	registerProblemRenderer(renderer: PluginProblemRenderer): () => void;
	/** Register presentation for canonically accepted conclusions of this owner's type. */
	registerConcludeRenderer<P = JsonValue, C = JsonValue>(renderer: PluginConcludeRenderer<P, C>): () => void;
	/** Register an inline prose decorator for settled (or opted-in prompt) Markdown scopes.
	 * Emits plain selectable `<span>` elements without altering copy/selection semantics.
	 * Invalid/duplicate registrations throw; returned unregister clears highlights immediately. */
	registerInlineDecorator(decorator: PluginInlineDecorator): () => void;
	/** Notify the host to re-run inline decorators on static rendered prose after plugin data updates. */
	refreshInlineDecorators(): void;
	/** Invoke this plugin's named backend operation with JSON-compatible input and
	 * resolve its result. Rejects on serialization, transport, backend or activation
	 * failure. T is a caller annotation, not runtime validation; no caller signal or
	 * arbitrary HTTP access is exposed. Disabling scopes the frontend request. */
	call<T = unknown>(operation: string, input?: unknown): Promise<T>;
	/** Pure, in-memory PDF/UTF-8 conversion; no learning/model/storage side effects.
	 * Automatically activation-scoped; caller cancellation is optional and cooperative. */
	readonly documents: {
		/** Convert a browser File to Markdown plus notices without saving it. PDF
		 * signature/suffix selects PDF conversion (no OCR); otherwise strict UTF-8.
		 * Busy, invalid, empty or over-limit input rejects with Error, never truncated
		 * success. Caller cancellation preserves signal.reason while activation is
		 * live; cancellation is cooperative, not a hard execution deadline. */
		toMarkdown(file: File, options?: { signal?: AbortSignal }): Promise<{ name: string; markdown: string; notices: string[] }>;
	};
	/** Observe this plugin's live-only notifications; returns unsubscribe and expires
	 * with activation. Re-read state on resync; no implied durable replay. */
	onNotification(listener: (event: PluginNotification) => void): () => void;
	/** Observe live supported app events, excluding plugin-message notifications.
	 * Returns unsubscribe; activation expiry also ends delivery. Events are hints,
	 * not durable replay or completion of asynchronous extraction. */
	onAppEvent(listener: (event: ServerEvent) => void): () => void;
	/** Re-read authoritative state after connection resync; missed events are not
	 * replayed. Returns unsubscribe and expires with this activation. */
	onResync(listener: () => void): () => void;
	/** Host navigation in this window; openView/openSettings target this plugin.
	 * Navigation methods are inert after activation expiry and do not await mounts. */
	app: {
		/** Read the current host pathname, not a captured invocation-page snapshot. */
		pathname(): string;
		/** Navigate to a native session by ID; does not create or run a session. */
		openSession(id: string): void;
		/** Navigate to the host home page. */
		openHome(): void;
		/** Navigate to this plugin's registered view ID, not another plugin's view. */
		openView(id: string): void;
		/** Open this plugin's dedicated Settings page, not package management. */
		openSettings(): void;
		/** Open the active session's side conversation without auto-sending.
		 * Returns true when an active, writable session handled the request; false outside
		 * a live session, when the session is read-only, when no matching settled segment
		 * exists, or after expiry. */
		openSideChat(options?: PluginOpenSideChatOptions): boolean;
	};
}
export interface PluginFrontendModule {
	/** Initialize window-scoped registrations/resources; optionally return cleanup.
	 * Thrown/rejected activation tears down this generation and reports an error.
	 * Module code remains cached; put side effects here, not at module top level. */
	activate(context: PluginFrontendContext): void | PluginCleanup | Promise<void | PluginCleanup>;
}

/** No loosely coercing malformed manifests or executing incompatible packages. */
export function parsePluginManifest(value: unknown, folder: string, appVersion: string): PluginManifest {
	return parsePluginManifestFields(value, folder, { appVersion });
}

/** Structural validation for catalog discovery, independent of app compatibility. */
export function parsePluginManifestStructure(value: unknown, folder: string): PluginManifest {
	return parsePluginManifestFields(value, folder, null);
}

function parsePluginManifestFields(value: unknown, folder: string, compatibility: { appVersion: string } | null): PluginManifest {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("manifest.json must be an object");
	const m = value as Record<string, unknown>;
	if (!PLUGIN_ID_PATTERN.test(folder) || m.id !== folder) throw new Error("Plugin id must match its lowercase-hyphen folder name");
	if (m.apiVersion !== PLUGIN_API_VERSION) throw new Error("Unsupported plugin apiVersion (expected 1)");
	for (const key of ["name", "version", "minAppVersion"] as const) {
		if (typeof m[key] !== "string" || !m[key].trim()) throw new Error(`Manifest ${key} is required`);
	}
	const version = (s: unknown): number[] => {
		if (typeof s !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(s)) throw new Error("Versions must have three numeric components (x.y.z)");
		return s.split(".").map(Number);
	};
	version(m.version);
	const required = version(m.minAppVersion);
	if (compatibility) {
		const actual = version(compatibility.appVersion);
		for (let i = 0; i < 3; i++) {
			if (actual[i]! > required[i]!) break;
			if (actual[i]! < required[i]!) throw new Error(`Requires LearnHarness ${m.minAppVersion} or newer`);
		}
	}
	for (const key of ["description", "author"] as const) {
		if (m[key] !== undefined && typeof m[key] !== "string") throw new Error(`Manifest ${key} must be a string`);
	}
	for (const [key, ext] of [["main", ".js"], ["backend", ".cjs"], ["styles", ".css"]] as const) {
		if (m[key] !== undefined && (typeof m[key] !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(m[key]) || !m[key].endsWith(ext))) throw new Error(`Manifest ${key} must name a root ${ext} file`);
	}
	if (!m.main && !m.backend) throw new Error("A plugin needs a main or backend entry");
	if (m.styles && !m.main) throw new Error("styles requires a frontend main entry");
	const icon = normalizePluginIcon(m.icon);
	return { apiVersion: 1, id: folder, name: m.name as string, version: m.version as string, minAppVersion: m.minAppVersion as string,
		...(m.description !== undefined ? { description: m.description as string } : {}), ...(m.author !== undefined ? { author: m.author as string } : {}), ...(icon ? { icon } : {}),
		...(m.main ? { main: m.main as string } : {}), ...(m.backend ? { backend: m.backend as string } : {}), ...(m.styles ? { styles: m.styles as string } : {}) };
}
