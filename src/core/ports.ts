// Core never imports a storage adapter; adapters import core.

import type { LhMessage } from "./native-messages.ts";
import type {
	ChatRecord,
	ImageSnapshot,
	ChatSettings,
	ChatSummary,
	GraphChain,
	GraphNode,
	JobKind,
	JobRecord,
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

export interface ChatStore {
	/** Persisted immediately. Absent kind = teach. */
	createChat(title: string, kind?: "practice"): ChatRecord;
	/** Null if the id is unknown or the file is corrupt. */
	getChat(id: string): ChatRecord | null;
	/** Newest activity first. */
	listChats(): ChatSummary[];
	saveMessages(id: string, messages: LhMessage[]): void;
	/** Does not change conversation activity or order. */
	saveImageSnapshot(id: string, snapshotId: string, image: ImageSnapshot): void;
	saveTree(id: string, tree: PlanTree): void;
	/** Idempotent per turn id, so a turn persisted twice appends once while continuation
	 * turns (which share a response message id) each keep their usage. */
	appendTurnUsage(id: string, entry: TurnUsage): void;
	/** Idempotent per startedAt. */
	appendExtractionUsage(id: string, entry: ExtractionRunUsage): void;
	/** Replace-whole. */
	saveSettings(id: string, settings: ChatSettings): void;
	/** Not conversation activity: updatedAt stays put so sidebar order doesn't churn. */
	renameChat(id: string, title: string): ChatRecord;
	/** False when the id is unknown. Graph-ledger purge and job cleanup are the caller's job. */
	deleteChat(id: string): boolean;
	/** Read-modify-write in one synchronous section so it never clobbers a concurrent turn's
	 *  messages. Null when the chat is unknown (deleted mid-answer is not an error).
	 *  Emits no event and leaves updatedAt alone. */
	updateSideChats(id: string, update: (threads: SideChatThread[]) => SideChatThread[]): SideChatThread[] | null;
}

// Chains are the stored truth; edges are derived in core/graph.ts. Reads return raw
// append-order lines and merging is derived there, never in the store.

export interface GraphStore {
	appendNode(node: GraphNode): void;
	readNodes(): GraphNode[];

	/** A second session asserting the same (premises, conclusion) appends another line; readers merge. */
	appendChain(assertion: GraphChain): void;
	readChains(): GraphChain[];

	appendCheckpoint(checkpoint: SessionCheckpoint): void;
	readCheckpoints(): SessionCheckpoint[];
	/** One line per covered message; "uncovered" is derived from these, never tracked. */
	appendCoverage(entry: CoverageEntry): void;
	readCoverage(): CoverageEntry[];

	/** A JSON map, not a ledger; an upsert keeps the existing usage log. */
	upsertSource(source: NotesSource): void;
	readSources(): NotesSource[];
	/** Bookkeeping only; the service removes graph traces first. */
	deleteSources(ids: ReadonlySet<string>): number;
	/** Idempotent per startedAt. */
	appendSourceUsage(id: string, entry: ExtractionRunUsage): void;

	/** nodeId → resting {x,y}. Written only by the settle after a merge. */
	readPositions(): Record<string, Position>;
	writePositions(positions: Record<string, Position>): void;

	/** Atomically replaces any subset of the ledgers (temp file + rename, so a torn
	 *  write never replaces the original); absent keys leave their ledger untouched. */
	rewriteLedgers(next: {
		nodes?: GraphNode[];
		chains?: GraphChain[];
		coverage?: CoverageEntry[];
		checkpoints?: SessionCheckpoint[];
	}): void;
}

export interface SourceOrganizationStore {
	read(): import("./source-organization.ts").SourceOrganization;
	write(state: import("./source-organization.ts").SourceOrganization): void;
}

export interface CreateJobInit {
	kind: JobKind;
	chatId: string;
	toolCallId: string;
	/** Defaults to "starting". */
	activity?: string;
	/** Saved before the worker is spawned. */
	input: unknown;
}

// Identity fields are immutable.
export type JobPatch = Partial<Omit<JobRecord, "id" | "kind" | "chatId" | "toolCallId" | "createdAt">>;

export interface JobStore {
	/** Keyed by toolCallId for spawn dedup. */
	createJob(init: CreateJobInit): JobRecord;
	getJob(id: string): JobRecord | null;
	/** Null if the id is unknown. */
	updateJob(id: string, patch: JobPatch): JobRecord | null;
	/** Newest activity first. */
	listJobs(chatId: string): JobRecord[];
	findJobByToolCallId(chatId: string, toolCallId: string): JobRecord | null;
	/** Returns how many files were removed. The deletion route refuses while jobs run,
	 *  so every record here is terminal. */
	deleteJobsForChat(chatId: string): number;
}

export interface SettingsStore {
	/** Null when none exists yet (first boot). */
	readSettings(): UserSettings | null;
	/** Replace-whole; callers pass a sanitized record. */
	writeSettings(settings: UserSettings): void;
}

/** File presence is not the override: the agent.prompts switch is the on/off, so a
 *  customized file can stay on disk while the source default runs. */
export interface PromptOverrideStore {
	/** POSIX-relative, sorted. */
	listOverrides(): string[];
	/** Null when the path has no file. */
	readOverride(segmentPath: string): string | null;
	/** Creates parent directories. */
	writeOverride(segmentPath: string, text: string): void;
	/** Switches are untouched; an on-switch with no file composes the source default. */
	deleteOverride(segmentPath: string): void;
}

/** The flat {VAR: value} auth.json map. Values are opaque: shape validation and env
 *  precedence happen in the server. Unknown vars are kept verbatim. */
export interface AuthStore {
	/** {} for an absent or corrupt file. Never throws. */
	authVars(): Record<string, string>;
	/** Atomic write, mode 0600, other vars preserved. */
	setAuthVar(name: string, value: string): void;
	/** Absent is a silent no-op. */
	deleteAuthVar(name: string): void;
}

