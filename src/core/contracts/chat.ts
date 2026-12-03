import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { LhMessage } from "../native-messages.ts";
import type { Phase3 } from "../phases.ts";
import type { PlanNodeStatus, PlanTree } from "./plan.ts";
import type { EmissionStats } from "./graph.ts";

/** Practice sessions never extract or write to the graph. */
export type ChatKind = "teach" | "practice";

export interface ChatRecord {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
	messages: LhMessage[];
	/** Artifact records carry references into this, never the picture itself. */
	imageSnapshots?: Record<string, ImageSnapshot>;
	/** Absent reads as teach. */
	kind?: ChatKind;
	tree?: PlanTree;
	/** Append-only, one entry per billed turn, deduplicated by request id. */
	turns?: TurnUsage[];
	/** Append-only, including failed runs; idempotent by startedAt. */
	extractions?: ExtractionRunUsage[];
	settings?: ChatSettings;
	/** Main requests append new exchanges; already-recorded teacher history is never rewritten. */
	sideChats?: SideChatThread[];
	/** Absent means 1. Reads refuse newer versions so a downgraded app cannot rewrite them. */
	version?: number;
}

export const CURRENT_CHAT_VERSION = 2;

/** Each absent field falls back to the strong slot. Resolved when a turn is composed, not mid-request. */
export interface ChatSettings {
	model?: { provider: string; id: string };
	/** Must be supported by the chosen model; the settings route enforces it. */
	thinkingLevel?: ThinkingLevel;
}

/** Steps, not a sum: cost is computed at read time. */
export interface ExtractionStageUsage {
	/** "provider:id". */
	model: string;
	steps: CallUsage[];
}

/** Recorded on failure too, because money was spent either way. */
export interface ExtractionRunUsage {
	/** Epoch ms; the idempotency key. */
	startedAt: number;
	at: string;
	durationMs: number;
	/** Absent when the run failed before merging. */
	stats?: EmissionStats;
	stages: {
		extractor: ExtractionStageUsage;
		auditor: ExtractionStageUsage;
	};
}

/** Settled teacher prose never changes, so (partId, blockIndex) is a stable anchor. */
export interface SideChatAnchor {
	messageId: string;
	/** `<messageId>-t<n>`. */
	partId: string;
	/** 0-based markdown block index within the part. */
	blockIndex: number;
	/** The block's markdown when the thread was opened. */
	blockText: string;
}

/** Plain text, never native history: replayed to the side model as text turns. */
export interface SideChatMessage {
	id: string;
	role: "user" | "assistant";
	/** Markdown. */
	text: string;
	/** User messages only. */
	quotes?: string[];
	/** One link per entry in quotes; absent on older records. */
	quoteCitations?: string[];
	/** ISO. */
	at: string;
	/** Assistant only: "provider:id". */
	model?: string;
	/** Idempotency key of the ask/retry that produced this reply. */
	requestId?: string;
	/** The learner stopped the answer; `text` is partial. */
	stopped?: boolean;
	/** Delivery snapshots only: still generating at capture. */
	pending?: boolean;
	/** The call failed; `text` is whatever arrived. */
	error?: string;
}

/** One thread per explanation and its question. */
export interface SideChatThread {
	id: string;
	anchor: SideChatAnchor;
	open: boolean;
	createdAt: string;
	messages: SideChatMessage[];
	/** Only on older records; read for compatibility. */
	contextSnapshot?: SideChatMessage[];
}

/** Undefined means the provider did not report the field; never read it as zero. */
export interface CallUsage {
	/** Fresh input only; cache buckets are disjoint. */
	inputTokens: number | undefined;
	outputTokens: number | undefined;
	cacheReadTokens: number | undefined;
	cacheWriteTokens: number | undefined;
	/** Subset of cacheWriteTokens with one-hour retention. Missing on older logs. */
	cacheWrite1hTokens?: number;
	/** Part of outputTokens. */
	reasoningTokens: number | undefined;
}

/** Cost is estimated from the recorded calls at read time. */
export interface TurnUsage {
	/** Request id; the log's idempotency key. */
	id: string;
	/** The assistant message the turn produced. */
	messageId: string;
	at: string;
	/** "provider:id". */
	model: string;
	/** One per model call. */
	steps: CallUsage[];
}

// Model-facing text of the probe→teach handoff wake; it asks the teacher to reason before calling plan_init.
export const HANDOFF_TEXT =
	"Next: plan the full teaching arc from my current understanding to the goal understanding. " +
	"Apply the teaching methodology in your system prompt, and find the optimal way to teach me this. " +
	"Find the unconditional truths, plan the motivated derivations/discoveries, so every reasoning step has to land as obviously true. " +
	"Take your time here and really think this through. " +
	"When it's genuinely reasoned out, call plan_init and present the plan; I'll accept it or ask for changes.";

// One submission lane: whether a submission claims an answer is read from the text, not a button.
export const THINKING_LABEL = "Your thinking";

// Shared by the executed conclude call and the dismissal path, so a concluded problem reads the same to the model.
export const CONCLUDE_ACK_TEXT =
	"Problem concluded. Say your closing words about the learner's work if useful, then END YOUR TURN — no further tool calls. The next problem is NEVER posed here: it waits for the learner's explicit go-ahead (a *Next problem* message, or their own words asking for the next one). Between problems, answer their questions about the concluded one.";

export const NEXT_PROBLEM_TEXT =
	"[NEXT PROBLEM] — the learner's explicit go-ahead: pose the next problem now per the selection rules, or wrap the session in text if the arc is complete.";

// Followed by the summary. Must say the cut is routine, the summary replaces what came before, and what follows is verbatim.
export const COMPACTED_HISTORY_HEADER =
	"[SESSION HISTORY COMPACTED] The transcript before this point was summarized to fit the context window; the summary below replaces it. Everything after this message is the verbatim recent transcript.";

export interface PlanBlockData {
	kind: "full";
	at: string;
	/** At snapshot time; null when none. */
	current: string | null;
	/** Statuses are frozen at snapshot time, never re-derived at render. */
	nodes: Array<{ id: string; title: string; status: PlanNodeStatus }>;
	edges: Array<{ from: string; to: string }>;
}

export interface ChatSummary {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
	kind: ChatKind;
	messageCount: number;
	/** Probe ends at a successful probe_done; plan ends at the first node-tagged question call, not its answer. */
	phase: Phase3;
	pendingQuestion: boolean;
	/** A practice problem is posed but not concluded. */
	pendingProblem: boolean;
	settings?: ChatSettings;
}

// Live server state, never persisted.
export interface ChatListItem extends ChatSummary {
	/** A conversation turn is in flight; detached background jobs don't count. */
	busy: boolean;
	/** Background compaction holds the chat's model gate. */
	compacting: boolean;
}

/** Upright and metadata-free. */
export interface ImageSnapshot {
	mimeType: "image/png" | "image/jpeg";
	data: string;
	width: number;
	height: number;
}

/** The snapshot is never shown to the model. */
export interface ShowImageDetails {
	/** Absolute. */
	path: string;
	caption?: string;
	mimeType: "image/png" | "image/jpeg";
	/** SHA-256 key into ChatRecord.imageSnapshots. */
	snapshotId: string;
	width: number;
	height: number;
}

export interface ArtifactPartProps {
	part: {
		type: string;
		state: string;
		toolCallId: string;
		input?: unknown;
		output?: unknown;
		/** Conclude parts only: the problem call's arguments. */
		problemInput?: unknown;
		/** Conclude parts only: the model solution committed when the problem was posed. */
		reveal?: unknown;
	};
}
