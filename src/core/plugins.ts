/** Plugin API v1. Browser-safe contracts; runtime code is trusted local code.
 * The portable SDK is type-only: use supplied context objects at runtime, not
 * runtime imports of these source helpers/constants or private host modules. */
import type { AssistantMessage, AssistantMessageEvent, Context, SimpleStreamOptions, ToolResultMessage } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Static, TSchema } from "typebox";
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
import type { PluginQuestionRenderer, PluginQuestionTypeDefinition } from "./plugin-questions.ts";
export type * from "./plugin-questions.ts";
import type { PluginProblemTypeDefinition, PluginProblemRenderer } from "./plugin-problems.ts";
export type * from "./plugin-problems.ts";
import type { PluginSubmissionInterceptor } from "./plugin-submissions.ts";
export type * from "./plugin-submissions.ts";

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
	/** The record it extracts into: "graph" or a full record kind id. */
	record: string;
	/** The lifecycle it runs. The host always sets it; read an absent value as "teaching". */
	shape?: PluginSessionShape;
	/** Trusted SVG markup, when the definition supplies one. */
	icon?: string;
	/** The sidebar group the kind sits in, when the definition supplies one. */
	group?: PluginSessionKindGroup;
	/** The short tag on this kind's sessions in the session list, when supplied. */
	badge?: string;
}
/** Where a session kind sits in the sidebar's collapsible group. Kinds of one
 * plugin with the same `id` form one group, drawn once its kinds span two or
 * more rows; with a single row its kinds stay plain doors. Kinds with the same
 * `row` share a row; kinds with the same `row` and `action` are variants of
 * that action. The group also replaces its kinds' filter tabs with one tab. */
export interface PluginSessionKindGroup {
	/** Local id (lowercase words joined by hyphens), unique within the plugin. */
	id: string;
	/** The group's name on its door and filter tab (the first kind's label wins). */
	label: string;
	/** The row this kind sits on, e.g. a language name. */
	row: string;
	/** The row action this kind starts, e.g. "Lesson". While the group is not drawn,
	 * it also names the kind's filter tab when the kind's label repeats the row. */
	action: string;
}
/** Host-derived summary of a registered record kind. */
export interface PluginRecordKindSummary extends PluginKindSummary {
	chunkTokens: number;
	/** Whether the record can remove one session's traces (offered on deletion). */
	purge: boolean;
	/** False when home draws no new-session composer on this record's page. Absent means it is drawn. */
	composer?: false;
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
	/** List saved session summaries with current busy/compacting flags; no model work. */
	listSessions(): ChatListItem[];
	/** Read a complete saved native session, or null when absent. Invalid IDs throw.
	 * Transcripts preserve learner answers/thinking not represented by the graph. */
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
export type PluginAgentKind = "prober" | "teacher" | "practice";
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
/** The host tools that pose a question or a practice problem. */
export type PluginFieldToolName = "quiz" | "probe" | "explain" | "recall" | "problem";
export interface PluginToolFieldContext extends PluginToolContext {
	/** The host tool being called. */
	readonly tool: PluginFieldToolName;
}
/** One extra argument on the host's question and problem tools. Always required. */
export interface PluginToolField<T extends TSchema = TSchema> {
	/** Argument name: a lowercase letter, then up to 31 letters, digits or underscores. */
	name: string;
	/** Set to true to take the place of a host argument with the same name on the tools
	 * that have one (today: `target` on `problem`). The host then never sees the value:
	 * its own handling and checks for that argument are skipped, as if it was left out.
	 * Without this flag, a name the tool already has omits this plugin's contribution. */
	replace?: boolean;
	/** Schema of the value, with a nonempty description. The description is what the
	 * model reads. Do not wrap it in Type.Optional: the field is always required. */
	schema: T;
	/** Runs when the model calls the tool, before the host poses anything.
	 * Return the problems to refuse the call; the model sees them and can call again
	 * in the same turn. Return an empty list to accept. If it throws, the call goes
	 * ahead and the plugin gets a warning. */
	validate?(value: Static<T>, context: PluginToolFieldContext): string[] | Promise<string[]>;
}
/** Adds a field to quiz, probe, explain, recall and problem, for the chats the plugin picks. */
export interface PluginToolFields {
	agents: PluginAgentKind[];
	/** Called once per turn with the frozen chat and agent. Return nothing for a chat
	 * the plugin doesn't care about: that chat's tools stay exactly as the host built them. */
	create(context: PluginToolContext): PluginToolField | null | undefined;
}
/** Per-phase native tool delta, in the shape of the user's tool toggles:
 * `false` removes that native tool; absent or `true` keeps it. A user's own
 * `false` still wins. probe_done (prober) and plan_init (teacher) are always kept. */
export type PluginSessionKindToolDelta = Record<string, boolean>;
/** A phase prompt: a string replaces the native phase fragments but keeps the
 * shared base and appendix. A nonempty ordered list defines the whole phase
 * prompt: nothing else is inherited. `{ segment }` names a shipped host
 * segment (e.g. `shared/15-accuracy.md`) and honors enabled learner overrides;
 * `{ text }` inserts literal plugin text. Unknown segment ids are rejected. */
export type PluginSessionKindPrompt = string | readonly PluginPromptPart[];
export type PluginPromptPart = { readonly text: string } | { readonly segment: string };

/** The lifecycle a session kind runs: "teaching" (prober → probe_done → teacher)
 * or "practice" (the practice agent from the first turn: problem + conclude). */
export type PluginSessionShape = "teaching" | "practice";
interface PluginSessionKindDefinitionBase {
	/** Local id (lowercase words joined by hyphens); the full id is "<pluginId>:<id>". */
	id: string;
	label: string;
	/** The record this kind extracts into: "graph" or any plugin's full record kind id. */
	record: string;
	/** Trusted SVG markup for the host's doors, mode switch and session rows. */
	icon?: string;
	/** Draws this kind inside a collapsible sidebar group; see PluginSessionKindGroup. */
	group?: PluginSessionKindGroup;
	/** A short tag (at most 4 characters, e.g. "ZH") the session list shows on this
	 * kind's sessions in place of the kind's icon. */
	badge?: string;
}
/** A teaching-shaped session kind (prober → probe_done → teacher); the default
 * when `shape` is absent. */
export interface PluginTeachingSessionKindDefinition extends PluginSessionKindDefinitionBase {
	shape?: "teaching";
	/** This kind's job and method for each phase. */
	prompts: { prober: PluginSessionKindPrompt; teacher: PluginSessionKindPrompt };
	tools?: { prober?: PluginSessionKindToolDelta; teacher?: PluginSessionKindToolDelta };
}
/** A practice-shaped session kind: one practice phase. `conclude` is always kept. */
export interface PluginPracticeSessionKindDefinition extends PluginSessionKindDefinitionBase {
	shape: "practice";
	/** This kind's job and method for the practice phase. */
	prompts: { practice: PluginSessionKindPrompt };
	tools?: { practice?: PluginSessionKindToolDelta };
}
/** Other plugins' matching instruction contributions still apply additively. */
export type PluginSessionKindDefinition = PluginTeachingSessionKindDefinition | PluginPracticeSessionKindDefinition;
/** One host-chunked batch of a session's raw saved transcript. */
export interface PluginRecordBatch {
	/** Full record kind id. */
	readonly recordKindId: string;
	readonly chatId: string;
	readonly sessionKindId: ChatKind;
	/** Deterministic for the same uncovered messages: redelivery repeats it. */
	readonly batchId: string;
	/** Every saved message of the batch, unfiltered (user, assistant including
	 * thinking and tool calls, tool results, markers). Filtering is the plugin's. */
	readonly messages: readonly LhMessage[];
	/** Aborted on cancellation, session deletion or plugin deactivation. */
	readonly signal: AbortSignal;
}
/** A plugin-owned record that sessions extract into. The host owns chunking,
 * triggering and coverage bookkeeping; the plugin owns extraction and storage. */
export interface PluginRecordKindDefinition {
	/** Local id; the full id is "<pluginId>:<id>". */
	id: string;
	label: string;
	/** Uncovered raw-transcript tokens that start extraction; default 4096, minimum 500. */
	chunkTokens?: number;
	/** False hides home's new-session composer on this record's page. Default true. */
	composer?: boolean;
	/** Fold one batch into the record. Resolving marks the batch covered; rejecting
	 * leaves it uncovered for a later retry. Delivery is at-least-once: make writes
	 * idempotent by batchId. The host runs extraction batches and purge hooks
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
	 * `re-entry`: called from inside this plugin's extract or purge, which hold the
	 * record's queue. `unavailable`: the chat's session kind or record is not
	 * registered right now. */
	| { status: "refused"; reason: "not-own-record" | "extraction-off" | "re-entry" | "unavailable" }
	/** A batch rejected or was cancelled; batches before it stay covered and the rest
	 * stays uncovered for a later run. */
	| { status: "failed" | "aborted"; batches: number; error: string };
/** Host calls on the plugin's own record kinds. */
export interface PluginRecords {
	/** Extract everything uncovered in one chat into this plugin's record now, below
	 * the record's chunkTokens too. Runs through the same queue, batching, coverage
	 * and at-least-once delivery as the turn trigger, and resolves when the run ends.
	 * Never await it from inside extract or purge (it refuses: `re-entry`).
	 * Invalid chat ids throw. */
	extractNow(chatId: string): Promise<PluginExtractNowResult>;
}
/** Backend activation scope, once per enabled plugin per server, not per window.
 * Trusted Node code must cooperate with cancellation; no forced process isolation. */
export interface PluginBackendContext {
	readonly manifest: PluginManifest;
	/** Absolute code directory: app core-plugins/<id> or community plugins/<id>/dist. */
	readonly directory: string;
	/** Writable records: core-plugin-data/<id> or community plugins/<id>/data. */
	readonly dataDirectory: string;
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
	/** Add a required argument to the host question and problem tools for selected agent
	 * kinds: teacher quiz and explain, prober probe and recall, practice problem. The field
	 * leads the argument order. Invalid registration throws; a per-turn factory or name
	 * error omits this plugin's contribution for that turn. Returned unregister affects
	 * future turns. Not applied to ask_user_question or to question and problem types
	 * registered by plugins. A field with `replace: true` takes the place of a host
	 * argument of the same name. */
	registerToolFields(contribution: PluginToolFields): () => void;
	/** Register a type in the host-owned native probe/teach lifecycle with optional
	 * plugin validation/grading. Invalid/duplicate definitions throw; returned
	 * unregister removes availability and aborts this definition's scope. */
	registerQuestionType<Q extends TSchema, A extends TSchema>(definition: PluginQuestionTypeDefinition<Q, A>): () => void;
	/** Register alternative practice poses sharing the native active-problem/conclude
	 * lifecycle. Invalid/duplicate definitions throw; returned unregister removes
	 * availability and aborts this definition's scope, not saved history. */
	registerProblemType<Q extends TSchema, S extends TSchema>(definition: PluginProblemTypeDefinition<Q, S>): () => void;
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
	| { surface: "session"; sessionId: string; kind: "teaching" | "practice";
		/** Exact session kind: "teach", "practice" or a plugin kind id. */
		sessionKindId: ChatKind; surfaceTarget: import("./plugin-ui.ts").PluginSurfaceTarget;
		/** Detached whole-session view, captured once before action invocation. */
		readonly view: import("./plugin-view-context.ts").PluginSessionViewContext }
	| { surface: "plugin-view"; pluginId: string; viewId: string }
	| { surface: "app"; pathname: string };
export type PluginActionContext =
	| ({ placement: "top-bar" } & Exclude<PluginPageActionContext, { surface: "app" }>)
	| ({ placement: "keyboard" } & PluginPageActionContext)
	| { placement: "sidebar"; surface: "sidebar" }
	| { placement: "graph"; surface: "graph" };
export interface PluginAction {
	id: string;
	name: string;
	/** Trusted plugin SVG markup. The host still renders the surrounding button. */
	icon?: string;
	/** Opt in without creating chrome. Scope/default are captured at registration. */
	readonly shortcut?: import("./plugin-shortcuts.ts").PluginActionShortcut;
	disabled?: boolean | ((context: PluginActionContext) => boolean);
	/** Execute for the actual invocation placement/page. The host prevents repeat
	 * invocation while busy and reports thrown/rejected errors. Session view data
	 * is captured once before invocation and remains detached across awaits. */
	run(context: PluginActionContext): void | Promise<void>;
}
/** Where a selection came from. Only tutor messages today; more kinds may be added. */
export type PluginSelectionSource = { kind: "message"; messageId: string };
/** Frozen copy of the learner's selected tutor text. Never contains page nodes. */
export interface PluginSelection {
	readonly text: string;
	readonly source: Readonly<PluginSelectionSource>;
	readonly selector: Readonly<{ start: number; end: number; prefix: string; suffix: string }>;
	readonly sessionId: string;
	readonly kind: "teaching" | "practice";
}
/** One plugin button on the selection toolbar over selected tutor text. */
export interface PluginSelectionAction {
	id: string;
	label: string;
	/** Defaults to `label`. */
	ariaLabel?: string;
	/** Trusted plugin SVG markup, like PluginAction.icon. Falls back to the puzzle icon. */
	icon?: string;
	/** Sync. Default: always shown. A throw hides the button. */
	visible?: (selection: PluginSelection) => boolean;
	/** Sync. A non-null string replaces the label and disables the button
	 * (e.g. "Shorten selection"). A throw hides the button. */
	disabledLabel?: (selection: PluginSelection) => string | null;
	/** Returning exactly `false` synchronously keeps the toolbar open (not handled).
	 * Anything else, including a promise, closes it at once. Throws and
	 * rejections are reported like action errors. */
	run(selection: PluginSelection): void | boolean | Promise<void>;
}
/** Registration alone never creates chrome. Each placement is explicit. */
export type PluginActionPlacement =
	| { id: string; actionId: string; location: "sidebar" | "graph" }
	| { id: string; actionId: string; location: "top-bar"; sessions?: ("teaching" | "practice")[];
		/** Exact session kinds; a session matches if its shape OR its exact kind is targeted. */
		sessionKindIds?: ChatKind[]; views?: string[] };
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
	/** Register an invokable action and optional shortcut, but no button placement.
	 * Invalid/duplicate registrations throw. Returns unregister; shortcut scope and
	 * default are captured here, not changed by refreshActions. */
	registerAction(action: PluginAction): () => void;
	/** Place an already registered action in explicit host chrome. Invalid targets
	 * or duplicate placement IDs throw. Returns unregister for this placement only. */
	placeAction(placement: PluginActionPlacement): () => void;
	/** Explicitly notify the host when dynamic action enabled state changes. */
	refreshActions(): void;
	/** Add a button to the selection toolbar over selected tutor text (teaching and
	 * practice transcripts). Invalid/duplicate IDs throw. Returns unregister. */
	registerSelectionAction(action: PluginSelectionAction): () => void;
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
	registerQuestionRenderer(renderer: PluginQuestionRenderer): () => void;
	/** Register owner-scoped practice submission presentation for supported contract
	 * versions. Invalid/duplicate registrations throw. Returns unregister; does not
	 * pose, process or conclude a problem by rendering it. */
	registerProblemRenderer(renderer: PluginProblemRenderer): () => void;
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
	const required = version(m.minAppVersion), actual = version(appVersion);
	for (let i = 0; i < 3; i++) {
		if (actual[i]! > required[i]!) break;
		if (actual[i]! < required[i]!) throw new Error(`Requires LearnHarness ${m.minAppVersion} or newer`);
	}
	for (const key of ["description", "author"] as const) {
		if (m[key] !== undefined && typeof m[key] !== "string") throw new Error(`Manifest ${key} must be a string`);
	}
	for (const [key, ext] of [["main", ".js"], ["backend", ".cjs"], ["styles", ".css"]] as const) {
		if (m[key] !== undefined && (typeof m[key] !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(m[key]) || !m[key].endsWith(ext))) throw new Error(`Manifest ${key} must name a root ${ext} file`);
	}
	if (!m.main && !m.backend) throw new Error("A plugin needs a main or backend entry");
	if (m.styles && !m.main) throw new Error("styles requires a frontend main entry");
	return { apiVersion: 1, id: folder, name: m.name as string, version: m.version as string, minAppVersion: m.minAppVersion as string,
		...(m.description !== undefined ? { description: m.description as string } : {}), ...(m.author !== undefined ? { author: m.author as string } : {}),
		...(m.main ? { main: m.main as string } : {}), ...(m.backend ? { backend: m.backend as string } : {}), ...(m.styles ? { styles: m.styles as string } : {}) };
}
