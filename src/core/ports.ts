/**
 * Storage ports (the hexagonal seams — vision §1 "storage stays swappable").
 *
 * One port per ENTITY, with domain operations — never one generic
 * key/value interface. Core and the service layer that orbits it code
 * against these types only; concrete adapters live in src/store/ (fs
 * JSON/JSONL today, SQLite drop-in later) and are wired exactly once, in
 * the composition root (src/server/stores.ts). Dependencies point one way:
 * adapters may import core; core NEVER imports an adapter.
 */

import type { LhMessage } from "./native-messages.ts";
import type { AntigravityResumeReference, StoredChatRecord, StoredPluginAgentRecord } from "./antigravity-resume.ts";
import type { PluginTaskRecord } from "./plugin-workers.ts";
import type { TeachingStyleFile } from "./teaching-styles.ts";
import type {
	ChatRecord,
	ImageSnapshot,
	ChatSettings,
	ChatSummary,
	SessionReference,
	GraphChain,
	GraphNode,
	JobKind,
	JobRecord,
	PluginJobMetadata,
	ExtractionRunUsage,
	PlanTree,
	Position,
	CoverageEntry,
	SessionCheckpoint,
	SideChatThread,
	TurnUsage,
	NotesSource,
} from "./contracts.ts";
import type { UserSettings } from "./settings.ts";
import type { Theme, ThemeFile } from "./themes.ts";
import type { OpenStudyTimers, StudyInterval } from "./contracts/study.ts";

// ─── Plugin sessions — plugin-owned data, separate from core chats ──────────

/** One writer per plugin directory. Failed atomic replacements must throw. */
export interface PluginAgentRecordStore {
	/** Stable host-owned plugin storage namespace; never exposed to plugins. */
	readonly resumeNamespace: string;
	list(): StoredPluginAgentRecord[];
	get(id: string): StoredPluginAgentRecord | null;
	save(record: StoredPluginAgentRecord): void;
	/** Remove one record; a missing record is not an error. */
	delete(id: string): void;
}

/** One writer per plugin task directory; accepted results require an atomic save. */
export interface PluginTaskRecordStore {
	list(): PluginTaskRecord[];
	get(id: string): PluginTaskRecord | null;
	save(record: PluginTaskRecord): void;
}

// ─── ChatStore — the session record's home (data/chats) ─────────────────────

export interface ChatStore {
	/** Create a session record (persisted immediately). */
	/** Create a session record; kind "practice" marks a practice session
	 *  (absent = teach, the default). */
	createChat(title: string, kind?: "practice", sourceDocuments?: import("./contracts.ts").SourceDocumentRef[], teachingStyle?: import("./contracts.ts").TeachingStyleRef): ChatRecord;
	/** The full record, or null if unknown id / corrupt file. */
	getChat(id: string): StoredChatRecord | null;
	/** Local provider resume cache; absent clears it without changing activity. */
	saveAntigravityResume(id: string, reference?: AntigravityResumeReference): void;
	/** All sessions, newest activity first (the sidebar's list view). */
	listChats(projectMessages?: (record: StoredChatRecord) => readonly LhMessage[]): ChatSummary[];
	/** Persist the full native message list (the record IS the agent
	 * state — Wave B, owner-approved 2026-09-26). */
	saveMessages(id: string, messages: LhMessage[]): void;
	/** Replace the history with a cut of it (edit/delete a message) in one write. */
	rewindChat(id: string, cut: import("./chat-cut.ts").ChatCut): void;
	/** A new session holding the source up to the cut. The source is unchanged;
	 *  usage logs are not copied. */
	branchChat(sourceId: string, title: string, cut: import("./chat-cut.ts").ChatCut): ChatRecord;
	/** Save a processed picture once, without changing conversation activity/order. */
	saveImageSnapshot(id: string, snapshotId: string, image: ImageSnapshot): void;
	/** One inline widget, or null when the chat or widget is unknown. */
	getWidget(chatId: string, id: import("./contracts.ts").WidgetId): import("./contracts.ts").WidgetRecord | null;
	/** Upsert by widget id; false when the chat is unknown. Silent, and not
	 *  conversation activity. */
	putWidget(chatId: string, widget: import("./contracts.ts").WidgetRecord): boolean;
	listWidgets(chatId: string): import("./contracts.ts").WidgetRecord[];
	/** Persist the session plan tree (plan tools call this in execute). */
	saveTree(id: string, tree: PlanTree): void;
	/** Append one usage entry to the record's turn log (the money channel,
	 * 2026-09): idempotent per turn id — each request carries its own, so
	 * a turn persisted twice appends once while continuation turns (which
	 * share a response message id) each keep their usage. */
	appendTurnUsage(id: string, entry: TurnUsage): void;
	/** Append one extraction-run usage entry — idempotent per startedAt. */
	appendExtractionUsage(id: string, entry: ExtractionRunUsage): void;
	/** Persist the per-chat model/thinking settings (the model control).
	 *  Replace-whole: the picker sends the complete settings object. */
	saveSettings(id: string, settings: ChatSettings): void;
	saveReferences(id: string, references: SessionReference[]): void;
	saveNotes(id: string, text: string): boolean;
	/** Rename a session (the header's click-to-edit title, 2026-09-17).
	 * Like saveSettings: a rename is NOT conversation activity — updatedAt
	 * stays put, so sidebar order never churns on a rename. */
	renameChat(id: string, title: string): ChatRecord;
	/** Delete the session record entirely (session-deletion wave 6, owner
	 *  2026-09-22). False when the id is unknown. The graph-ledger purge and
	 *  job cleanup are the caller's choreography (core/graph-deletion.ts +
	 *  the DELETE route), not the store's. */
	deleteChat(id: string): boolean;
	/** Read-modify-write the record's side-question threads (inline
	 *  clarification threads, 2026-11-02) in one synchronous section — the
	 *  same per-field discipline as the usage logs, so it never clobbers a
	 *  concurrent turn's messages. Returns the stored threads, or null when
	 *  the chat is unknown (deleted mid-answer is not an error). Silent: the
	 *  side-chat service announces its own changes. Not conversation
	 *  activity — updatedAt stays put. */
	updateSideChats(id: string, update: (threads: SideChatThread[]) => SideChatThread[]): SideChatThread[] | null;
	/** Internal cache access only: never included in a public thread. */
	getSideAntigravityResume(id: string, threadId: string): AntigravityResumeReference | undefined;
	/** Compare the canonical thread and current reference before atomic write. */
	saveSideAntigravityResume(id: string, thread: SideChatThread, expected: AntigravityResumeReference | undefined, reference?: AntigravityResumeReference, messages?: SideChatThread["messages"]): void;
}

// ─── GraphStore — the append-only evidence ledgers (data/graph) ──────────────
// Chains are the stored truth (owner, 2026-09-30): nodes + reasoning
// chains; edges are a DERIVED view (core/graph.ts) and never touch this
// seam. Reads return the raw append-order lines; merging chain assertions
// by (premises, conclusion) is DERIVED in core/graph.ts — the store never
// decides. The extraction pipeline is the sole writer; this read surface
// stays.

export interface GraphStore {
	/** Append one GraphNode (ids are unique — no merging needed). */
	appendNode(node: GraphNode): void;
	/** Raw node lines in append order. */
	readNodes(): GraphNode[];

	/** Append one chain ASSERTION (a second session asserting the same
	 *  (premises, conclusion) appends another line; readers merge). */
	appendChain(assertion: GraphChain): void;
	readChains(): GraphChain[];

	/** Append one emission checkpoint. */
	appendCheckpoint(checkpoint: SessionCheckpoint): void;
	readCheckpoints(): SessionCheckpoint[];
	/** Message-granular extraction coverage (vision-extraction-coverage.md):
	 *  append-only; one line per covered message. The chat-extraction
	 *  checkpoint — "uncovered" is derived from these, never tracked. */
	appendCoverage(entry: CoverageEntry): void;
	readCoverage(): CoverageEntry[];

	/** Append one cluster-naming run's usage (graph-global money channel) —
	 *  idempotent per startedAt. */

	/** Upsert one imported-notes source record (config.SOURCES_FILE — a
	 *  JSON map, not a ledger; an upsert keeps the existing usage log). */
	upsertSource(source: NotesSource): void;
	/** Every notes source record, by id order-insensitive. */
	readSources(): NotesSource[];
	/** Remove imported-source bookkeeping only; the service removes graph traces first. */
	deleteSources(ids: ReadonlySet<string>): number;
	/** Append one run's usage to a source record — idempotent per
	 *  startedAt, mirroring ChatRecord.extractions. */
	appendSourceUsage(id: string, entry: ExtractionRunUsage): void;

	/** The layout ledger (config.POSITIONS_FILE): nodeId → resting {x,y}.
	 *  WRITTEN ONLY by the incremental settle after a merge (core/layout.ts
	 *  settleGraphLayout) — read-only for everything else. */
	readPositions(): Record<string, Position>;
	/** Replace the whole ledger (the settle is a full-graph computation). */
	writePositions(positions: Record<string, Position>): void;

	/** THE DESTRUCTIVE SEAM (session-deletion wave 6, owner 2026-09-22 —
	 *  the first non-append operation on these ledgers): atomically
	 *  replace the full contents of any subset of the six rewritable
	 *  ledgers. Each provided array is written to a temp file and renamed
	 *  over the ledger (crash-safe: a torn write never replaces the
	 *  original); absent keys leave their ledger untouched. The pure
	 *  computation is core/graph-deletion.ts — the store only makes the
	 *  replacement atomic. */
	rewriteLedgers(next: {
		nodes?: GraphNode[];
		chains?: GraphChain[];
		coverage?: CoverageEntry[];
		checkpoints?: SessionCheckpoint[];
	}): void;
}

/** Separate from graph ledgers and source identity, for future shared views. */
export interface SourceOrganizationStore {
	read(): import("./source-organization.ts").SourceOrganization;
	write(state: import("./source-organization.ts").SourceOrganization): void;
}

/** Chat placement and archive metadata, separate from transcript records. */
export interface ChatOrganizationStore {
	read(): import("./chat-organization.ts").ChatOrganization;
	write(state: import("./chat-organization.ts").ChatOrganization): void;
}

/** host-owned workspace metadata, separate from chat transcripts and plugin state. */
export interface WorkspaceStore {
	list(): import("./workspaces.ts").WorkspaceDirectory;
	read(id: import("./workspaces.ts").WorkspaceId): import("./workspaces.ts").WorkspaceRecord | null;
	create(record: import("./workspaces.ts").WorkspaceRecord): void;
	update(record: import("./workspaces.ts").WorkspaceRecord): void;
	delete(id: import("./workspaces.ts").WorkspaceId): void;
	inspect(): import("./workspaces.ts").WorkspaceReconciliation;
	recoverOrphan(id: import("./workspaces.ts").WorkspaceId): void;
	removeMissingReference(id: import("./workspaces.ts").WorkspaceId): void;
	readDeletionJournal?(): import("./workspaces.ts").WorkspaceDeletionJournalEntry[];
	recordPendingDeletion?(entry: import("./workspaces.ts").WorkspaceDeletionJournalEntry): void;
	clearPendingDeletion?(id: import("./workspaces.ts").WorkspaceId): void;
}

/** Host-owned plugin page entries (one per plugin). Whole-file read and atomic replace. */
export interface PluginPageStore {
	read(): import("./plugin-pages.ts").PluginPageRecord[];
	write(pages: readonly import("./plugin-pages.ts").PluginPageRecord[]): void;
}

/** Plugin-owned JSON state scoped to one host workspace and plugin data root. */
export interface PluginWorkspaceState { get<T = unknown>(key: string): T | undefined; set(key: string, value: unknown): void; delete(key: string): void }
export interface PluginWorkspaceStateStore {
	open(pluginDataDirectory: string, workspaceId: import("./workspaces.ts").WorkspaceId): PluginWorkspaceState;
	remove(pluginDataDirectory: string, workspaceId: import("./workspaces.ts").WorkspaceId): void;
}

/** Semantic topic groupings (topics.json): LLM-assigned, user-correctable.
 *  Presentation metadata separate from graph ledgers — same pattern as
 *  source-organization.ts. */
export interface TopicOrganizationStore {
	read(): import("./topic-organization.ts").TopicOrganization;
	write(state: import("./topic-organization.ts").TopicOrganization): void;
}


export interface StudyStore {
	readIntervals(): StudyInterval[];
	appendIntervals(list: StudyInterval[]): void;
	readOpen(): OpenStudyTimers;
	writeOpen(open: OpenStudyTimers): void;
}


// ─── JobStore — background sub-agent jobs (data/jobs) ─────────────────────────

export interface CreateJobInit {
	kind: JobKind;
	chatId: string;
	toolCallId: string;
	/** First activity line (defaults to "starting"). */
	activity?: string;
	/** Host-owned plugin worker linkage, not model-selected routing. */
	plugin?: PluginJobMetadata;
	/** Saved on the job before its worker is spawned. */
	input?: unknown;
}

/** Mergeable fields — identity (id, kind, chatId, toolCallId, createdAt) is immutable. */
export type JobPatch = Partial<Omit<JobRecord, "id" | "kind" | "chatId" | "toolCallId" | "createdAt">>;

export interface JobStore {
	/** Create a running job (keyed by toolCallId for spawn dedup). */
	createJob(init: CreateJobInit): JobRecord;
	getJob(id: string): JobRecord | null;
	/** Merge a patch into the record; null if unknown id. */
	updateJob(id: string, patch: JobPatch): JobRecord | null;
	/** All jobs for a chat, newest activity first. */
	listJobs(chatId: string): JobRecord[];
	/** All jobs across every chat, newest activity first. */
	listAllJobs?(): JobRecord[];
	/** The job fulfilling a given tool part, if any (spawn-hook dedup). */
	findJobByToolCallId(chatId: string, toolCallId: string): JobRecord | null;
	/** Delete every job record for a chat — running or finished (session-
	 *  deletion wave 6). Returns how many files were removed. The deletion
	 *  route refuses while jobs are still running, so by the time this
	 *  fires every record is terminal. */
	deleteJobsForChat(chatId: string): number;
}

// ─── SettingsStore — THE user settings record (settings-storage wave, 2026-09-19) ──

/**
 * The one record for every non-secret product preference (core/settings.ts
 * UserSettings — delta semantics, see that module's doc). The store is
 * replace-whole on the RECORD; per-section scoping is a server-band concern
 * (single process, no stale-client hazard to defend against at this seam).
 * Schema-version lazy migration happens inside readSettings, never in
 * the callers. (The legacy default-settings.json fold died with the chat
 * section — per-session models, owner 2026-09-28.)
 */
export interface SettingsStore {
	/** The sanitized record, or null when none exists yet (first boot). */
	readSettings(): UserSettings | null;
	/** Persist the record (replace-whole). Callers pass a SANITIZED record. */
	writeSettings(settings: UserSettings): void;
}

// ─── ThemeStore — imported custom themes (theme wave, 2026-11-04) ──────────

/**
 * Custom themes as `<id>.json` files under config.THEMES_DIR, one per
 * imported theme (core/themes.ts ThemeFile shape). The store persists
 * what it is given; validation and id choice are the route's concern.
 * Unreadable or invalid files are skipped on list, never thrown.
 */
export interface ThemeStore {
	/** Every valid custom theme on disk, sorted by id. */
	listThemes(): Theme[];
	/** One custom theme, or null when the file is absent or invalid. */
	readTheme(id: string): Theme | null;
	/** Persist a theme file at `<id>.json` (creates the dir). */
	writeTheme(id: string, theme: ThemeFile): void;
	/** Remove `<id>.json`, if present. */
	deleteTheme(id: string): void;
}

// ─── PromptOverrideStore — per-segment system-prompt overrides (2026-09-19) ──

/**
 * User text overriding ONE source prompt segment (the shared base or one
 * numeric fragment), stored at the data-dir seam mirroring the source
 * layout (config.PROMPTS_OVERRIDE_DIR). File presence is NOT the override:
 * the settings record's agent.prompts switch is the explicit on/off, so a
 * user can keep a customized file on disk while running the source default.
 * The segment LIST is always derived from source at runtime — see the
 * adapter (src/store/prompt-overrides.ts) for the loader rules.
 */
export interface PromptOverrideStore {
	/** Every override path currently on disk ("system-prompt.md",
	 *  "teacher/20-teaching.md", ...), POSIX-relative, sorted. */
	listOverrides(): string[];
	/** The override text, or null when the path has no file. */
	readOverride(segmentPath: string): string | null;
	/** Persist override text for a segment path (creates parents). */
	writeOverride(segmentPath: string, text: string): void;
	/** Remove the override file, if present (switches are untouched — an
	 *  on-switch with no file composes the source default, inert). */
	deleteOverride(segmentPath: string): void;
}

// ─── AuthStore — BYOK provider keys (auth-keys wave, 2026-09-19) ────────────

/**
 * The long-standing flat {VAR: value} auth.json map (config.AUTH_FILE) —
 * the same file the Electron app has always hand-edited, now first-class
 * server-managed. Values are opaque strings: shape validation is a
 * server-band concern (core/auth-keys.ts validateKeyShape — the store
 * persists what it is given); env precedence is a server-band concern
 * too (src/server/keys.ts). Unknown vars ride along verbatim.
 */
export interface AuthStore {
	/** The whole map — absent or corrupt file = {} ("no keys yet", the
	 *  documented first-boot state). Never throws. */
	authVars(): Record<string, string>;
	/** Set one VAR (atomic write, mode 0600 always, other vars preserved). */
	setAuthVar(name: string, value: string): void;
	/** Remove one VAR if present (absent = no-op, still a silent success). */
	deleteAuthVar(name: string): void;
}

// ─── TeachingStyleStore — user-created teaching styles (<id>.md) ───────────

export interface UserTeachingStyle extends TeachingStyleFile {
	id: string;
}

export interface UserStyleListResult {
	styles: UserTeachingStyle[];
	invalidFiles: Array<{ file: string; error: string }>;
}

/**
 * User-created teaching styles as `<id>.md` files under config.PATHS.styles.
 * Unreadable or unparsable files are skipped and reported on list, never thrown.
 */
export interface TeachingStyleStore {
	/** Every valid user style on disk, sorted by name, plus any invalid files skipped. */
	listStyles(): UserStyleListResult;
	/** One user style, or null when absent, invalid id, or unparsable. */
	getStyle(id: string): UserTeachingStyle | null;
	/** Create a new user style with a server-generated `user-...` id (or an explicit valid id). */
	createStyle(file: TeachingStyleFile, id?: string): UserTeachingStyle;
	/** Replace an existing user style; returns null when missing or invalid id. */
	updateStyle(id: string, file: TeachingStyleFile): UserTeachingStyle | null;
	/** Remove `<id>.md`, if present. Returns true if removed, false if absent/invalid. */
	deleteStyle(id: string): boolean;
	/** Read an override file for a built-in style, or null when absent/invalid. */
	getBuiltinOverride(id: string): TeachingStyleFile | null;
	/** Save an override file for a built-in style. */
	saveBuiltinOverride(id: string, file: TeachingStyleFile): TeachingStyleFile;
	/** Remove a built-in style override file if present. Returns true if removed. */
	deleteBuiltinOverride(id: string): boolean;
}

