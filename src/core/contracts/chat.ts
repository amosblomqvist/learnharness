/**
 * Chat-session contracts — records, summaries, UI extension points
 *
 * Part of the domain-split contracts (src/core/contracts/): each domain file
 * is owned outright by its stream — cross-domain schema changes go through
 * master. Pure types + protocol docs + tiny pure helpers. See docs/archive/vision.md.
 */
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { LhMessage } from "../native-messages.ts";
import type { Phase3 } from "../phases.ts";
import type { PlanNodeStatus, PlanTree } from "./plan.ts";
import type { EmissionStats } from "./graph.ts";
import type { ProjectInstructionsSnapshot } from "./projects.ts";
import type { QuestionAttachmentRecords } from "../question-attachments.ts";

// ─── Chat records (the session store's on-disk format) ───────────────────────

/** Session kind: teach is the default when a saved record omits kind.
 * Practice uses the adaptive-practice agent without teaching extraction or
 * graph writes. Intake is the personal-memory interview: its own agent, no
 * extraction, no memory snapshot (it reads memory live and writes it).
 * Reading an absent kind does not require a record migration. */
export type ChatKind = "teach" | "practice" | "intake";

/** Where a session's title came from.
 * - `"prompt"`: the learner's first message, set at creation. The title model
 *   may still replace it.
 * - `"generated"`: written by the title model (after the first turn, or by
 *   Regenerate title). Never replaced automatically again.
 * - `"user"`: renamed by hand. Never replaced automatically.
 * A record without the field predates it: it is never titled automatically,
 * and Regenerate title still works on it. */
export type ChatTitleSource = "prompt" | "generated" | "user";

/** One persisted native session under data/chats/<id>.json. Messages retain
 * native agent history; transcript rendering groups them into a separate view.
 * Usage, images, plan state and side conversations are session-owned records. */
export interface ChatRecord {
	id: string;
	title: string;
	/** Who set `title`; see `ChatTitleSource`. Absent on older records. */
	titleSource?: ChatTitleSource;
	createdAt: string;
	updatedAt: string;
	messages: LhMessage[];
	/** Session-local processed pictures; artifact records carry references only. */
	imageSnapshots?: Record<string, ImageSnapshot>;
	/** The session's kind; an absent field reads as teach. */
	kind?: ChatKind;
	/** The session's plan tree, written by the native plan tools. */
	tree?: PlanTree;
	/** Append-only usage log, separate from message history: one entry per billed
	 * turn, deduplicated by request identity. messageId associates usage with the
	 * transcript; token/cost aggregates are computed from the log at read time. */
	turns?: TurnUsage[];
	/** Append-only background-extraction usage for this chat, separate from
	 * messages. Finished runs include failed runs with usage; appends are
	 * idempotent by startedAt. */
	extractions?: ExtractionRunUsage[];
	/** Per-chat model/thinking overrides for the conversation agents. */
	settings?: ChatSettings;
	/** The learner-memory index this session was born with (the Profile and
	 * the topic index, core/memory.ts). Stamped once at creation and never
	 * rewritten, so the system prompt it composes into stays byte-stable for
	 * the session's life. Absent on sessions created with memory off or
	 * empty, and on intake sessions, which read memory live. */
	memorySnapshot?: MemorySnapshot;
	/** The project this session belongs to (contracts/projects.ts); absent
	 * means the default project. */
	projectId?: string;
	/** The project's instructions frozen at creation (re-stamped only on a
	 * move); absent when the project had none. */
	projectInstructions?: ProjectInstructionsSnapshot;
	/** Durable clarification threads. Each explanation and associated check
	 * shares one thread. Every main request appends new raw exchanges across
	 * all threads; already-recorded teacher history is never rewritten. */
	sideChats?: SideChatThread[];
	/** Calls made by the question helper while the learner works on a
	 * question (hints, and checks of submitted answers). Only successful calls
	 * are saved. Hints used on a question and a challenge's earlier attempts
	 * travel to the teacher with the learner's answer. */
	questionAssists?: QuestionAssistEntry[];
	/** Question attachments the server resolved (image/pdf snapshots and
	 * background crop state), by question toolCallId. */
	questionAttachments?: QuestionAttachmentRecords;
	/** What the teaching assistant found when it checked a teacher turn after
	 * it settled. Only checks that found something are saved. */
	assistantChecks?: AssistantCheck[];
	/** Schema version. Absence denotes version 1; writes stamp the current
	 * supported version. Reads refuse records stamped newer than this build
	 * so a downgraded app cannot rewrite an unsupported record. */
	version?: number;
}

/** The learner-memory index a tutoring session is born with: the Profile in
 * full and one line per topic (core/memory.ts builds it). Defined here, with
 * the record that carries it, so the record's contract does not pull the
 * memory module's own types along. */
export interface MemorySnapshot {
	/** When the snapshot was taken (ISO). */
	at: string;
	/** The text appended to the session's system prompt, unchanged for its whole life. */
	text: string;
}

/** The chat record format this build writes and understands. */
export const CURRENT_CHAT_VERSION = 2;

/** Per-session model and thinking choices for native conversation agents.
 * Each absent field falls back independently to the strong model slot; no
 * configured model means conversation work is unavailable. Choices resolve
 * when composing a turn, not midway through an active request. Background
 * worker roles use their own model resolution. */
export interface ChatSettings {
	/** Explicit provider-qualified model coordinates from the host catalog. */
	model?: { provider: string; id: string };
	/** pi thinking level — must be in the chosen model's supported list
	 *  (getSupportedThinkingLevels; enforced by the settings route). */
	thinkingLevel?: ThinkingLevel;
	/** Claude Code fast mode (`--fast-mode on`). Stored as picked; it only
	 *  takes effect on models whose catalog entry has fastMode: true. */
	fastMode?: boolean;
}


// ─── Background-extraction usage (the money channel, extraction side) ────────

/** One pipeline stage's model usage — the stage's model + every step it
 *  billed (CallUsage per agent step). Steps, not a sum: cost and context
 *  folds happen at read time (core/prices.ts). */
export interface ExtractionStageUsage {
	/** The model that ran this stage, provider-qualified ("provider:id")
	 * for key-independent Pi catalog lookup at read time. */
	model: string;
	steps: CallUsage[];
}

/** One finished (or failed mid-flight) extraction run's usage record.
 *  Appended to the chat's `extractions` log when the run ends — success or
 *  failure, because money was spent either way; `stats` is present only
 *  when the merger actually ran. */
export interface ExtractionRunUsage {
	/** The run's registry startedAt (ms) — the idempotency key. */
	startedAt: number;
	at: string;
	durationMs: number;
	/** What the run merged into the graph; absent when it failed first. */
	stats?: EmissionStats;
	/** Model usage per stage, in pipeline order (merger is deterministic —
	 *  no model call, no entry). */
	stages: {
		extractor: ExtractionStageUsage;
		auditor: ExtractionStageUsage;
	};
}

// ─── Usage accounting (the money channel) ─────────────────────────────────────

// ─── Side questions (inline clarification threads, 2026-11-02) ──────────────

/** Where a side thread sits in the transcript: after one paragraph-level
 *  block (Streamdown's markdown block split) of one teacher prose part.
 *  Settled teacher prose never changes, so (partId, blockIndex) is stable. */
export interface SideChatAnchor {
	/** The native assistant message carrying the prose. */
	messageId: string;
	/** projectView's text-part identity (`<messageId>-t<n>`). */
	partId: string;
	/** 0-based block index inside that part's rendered markdown. */
	blockIndex: number;
	/** The block's markdown source when the thread was opened — the
	 *  default quote, and the anchor's text if the record is ever re-split. */
	blockText: string;
}

/** One message in a side thread. Plain text, never native pi history: the
 *  thread is replayed to the side model as user/assistant text turns. */
export interface SideChatMessage {
	id: string;
	role: "user" | "assistant";
	/** The learner's question, or the side answer (markdown). */
	text: string;
	/** user only: the passages the learner attached to this question. */
	quotes?: string[];
	/** Matching canonical Tutor quote links retain each passage's actual
	 * native source and exact-text selector, independent of segment identity.
	 * Legacy string-only quotes remain readable without a guessed target. */
	quoteCitations?: string[];
	/** ISO time the message was saved. */
	at: string;
	/** assistant only: provider-qualified model ("provider:id"). */
	model?: string;
	/** Idempotency identity of the ask/retry producing this reply. */
	requestId?: string;
	/** assistant only: the learner stopped the answer; `text` is partial. */
	stopped?: boolean;
	/** Delivery snapshot only: this reply was still generating at capture. */
	pending?: boolean;
	/** assistant only: the call failed; `text` is whatever arrived. */
	error?: string;
}

/** One side thread per explanation and associated question, displayed in
 * the shared floating/docked companion rather than inline windows. */
export interface SideChatThread {
	id: string;
	anchor: SideChatAnchor;
	/** Saved open/closed state for this thread. */
	open: boolean;
	createdAt: string;
	messages: SideChatMessage[];
	/** Compatibility snapshot retained when reading records that use a one-shot
	 * context cutoff. Current delivery uses immutable native update entries. */
	contextSnapshot?: SideChatMessage[];
}

/** One saved call of the question helper: a model that sees the open
 * question and its hidden answer and helps the learner without revealing it. */
export interface QuestionAssistEntry {
	/** `qa_<base36 time>_<8 hex>`. Also the `id` and `messageId` of the call's `TurnUsage`. */
	id: string;
	/** Client-minted idempotency key: a repeated request returns this entry. */
	requestId: string;
	/** The open question call the helper was asked about. */
	toolCallId: string;
	/** The assistant message that posed the call; call ids can repeat across messages. */
	messageId?: string;
	tool: "quiz" | "probe" | "explain" | "recall";
	/** `hint`: a hint he asked for. `grade`: a submitted answer checked
	 * (a numeric answer, or any answer to a challenge problem). */
	op: "hint" | "grade";
	/** ISO time. */
	at: string;
	/** Provider-qualified model that answered ("provider:id"). Absent when no
	 * model was called: a multiple-choice challenge answer is checked against
	 * the key, and one that gets no hint involves no model. */
	model?: string;
	/** Hint: what the learner wrote with the request. */
	request?: string;
	/** Hint: the part of the question the learner highlighted. */
	focus?: { text: string; part: "question" | "context" | "option" };
	/** The hint he was shown: one he asked for (`op: "hint"`), or the one that
	 * followed a wrong challenge answer (`op: "grade"`). */
	hint?: string;
	/** `op: "grade"`: the answer that was checked. */
	answer?: QuestionAssistAnswer;
	/** `op: "grade"`: the verdict. `feedback` is the grader's one sentence on
	 * a typed answer (empty for a multiple-choice answer). */
	grade?: { correct: boolean; feedback: string };
	/** Challenge only: `answer` was wrong and the challenge went on, so this is
	 * one of his earlier attempts. Absent on the answer that ended it. */
	attempt?: true;
}

/** A learner's answer as the question helper checked it. */
export interface QuestionAssistAnswer {
	/** Multiple choice: the options he picked, in display order. */
	answers?: { index: number; label: string; value: string }[];
	/** Multiple choice: he chose "I don't know". */
	dontKnow?: true;
	/** A typed answer (free answer or numeric). */
	text?: string;
	/** Multiple choice: his stated confidence (0-100). */
	confidence?: number;
	/** His reasoning when he submitted it. */
	thinking?: string;
}

/** One earlier wrong attempt at a challenge problem, as it travels with his
 * final answer (or his dismissal). */
export interface ChallengeAttempt {
	answer: QuestionAssistAnswer;
	/** The grader's one sentence on a typed answer. */
	feedback?: string;
	/** The hint he was shown after it; absent when no hint was left. */
	hint?: string;
	/** ISO time. */
	at: string;
}

/** What the question helper contributed to an answer, stamped by the server
 * from the saved calls when the answer or dismissal is recorded. */
export interface AnswerAssist {
	/** Challenge: his earlier wrong attempts, oldest first. */
	attempts?: ChallengeAttempt[];
	/** Challenge: he ended it with Show answer. */
	gaveUp?: true;
	/** A typed answer graded by the helper (numeric, or a free-answer
	 * challenge), or `error` when it went ungraded and the teacher grades it. */
	grade?: { correct: boolean; feedback: string; model?: string } | { error: string };
}

/** A hint the learner used on a question, as it travels with his answer. */
export interface QuestionHintSnapshot {
	text: string;
	/** What he asked for with the hint. */
	request?: string;
	/** The part of the question he highlighted. */
	focus?: string;
	/** ISO time. */
	at: string;
}

/** Persisted token accounting for one model call. Undefined means the
 * provider did not report that field; absence must not be interpreted as zero. */
export interface CallUsage {
	/** Pi-normalized fresh input tokens; cache buckets are disjoint. */
	inputTokens: number | undefined;
	outputTokens: number | undefined;
	/** Cached input tokens READ (billed at the cache-read rate, if any). */
	cacheReadTokens: number | undefined;
	/** Input tokens written to the cache this call; undefined when not reported. */
	cacheWriteTokens: number | undefined;
	/** Subset of cacheWriteTokens written with one-hour retention. Missing
	 * on older logs; new native captures explicitly record zero if absent. */
	cacheWrite1hTokens?: number;
	/** The reasoning portion of the output tokens. */
	reasoningTokens: number | undefined;
	/** The model that served this call, provider-qualified like `TurnUsage.model`. Set only when it
	 * differs from the turn's model (the provider's server-side fallback answered instead); the
	 * call is priced with it. Absent means the turn's model. */
	model?: string;
	/** Marks an extra step that records an attempt the provider ran on a model that then declined
	 * (a server-side fallback cut it off) and billed anyway. Its `model` is the declined model. The
	 * served call is a separate step; both count toward cost and cache ratios. */
	fallbackDeclined?: true;
}

/** One problem the teaching assistant found in a teacher turn. */
export interface AssistantFinding {
	/** `render`: a block (diagram, formula, code block) the app failed to
	 * render, so the learner saw an error and the raw source.
	 * `presentation`: something shows broken although nothing reported an error.
	 * `content`: the teaching itself is wrong. */
	category: "render" | "presentation" | "content";
	/** One sentence. Written by the assistant in the learner's language; a
	 * render failure the assistant gave no diagnosis for carries the app's own wording. */
	summary: string;
	/** What is wrong, the text it is in, and how to fix it. */
	detail: string;
}

/** One saved check by the teaching assistant: a model that reads each
 * teacher turn after it settles, with the render failures the app recorded
 * for it. Render and presentation findings go to the teacher automatically
 * (`repair`); content findings wait on the card for the learner to send. */
export interface AssistantCheck {
	/** `ac_<base36 time>_<8 hex>`. */
	id: string;
	/** The last assistant message of the checked turn: where the card shows. */
	messageId: string;
	/** ISO time. */
	at: string;
	findings: AssistantFinding[];
	/** The render failures this check covered, each as
	 * `<block fingerprint>@<id of the message that shows it>`, so the same
	 * block reported again (a reload renders it again) is not handled twice,
	 * while the same source written again in a later message is. */
	failureKeys?: string[];
	/** The note to the teacher carrying the render and presentation findings.
	 * `steerId` is the id of the `assistant-check` marker it becomes in
	 * `messages` once delivered; until then `content` is kept so a restart
	 * can queue it again. */
	repair?: { steerId: string; content: string };
	/** Set when render or presentation findings were not sent automatically:
	 * `limit` after two automatic repairs in a row, `background-off` when the
	 * conversation's connection does not allow automatic turns. */
	manual?: "limit" | "background-off";
	/** When the learner sent the card's findings to the teacher (ISO). */
	sentAt?: string;
	/** When the learner dismissed the card (ISO). The entry stays for `failureKeys`. */
	dismissedAt?: string;
}

/** What produced a `TurnUsage` entry other than a conversation turn.
 * - `"keep-warm"`: one prompt-cache keep-warm ping. While the session waits
 *   for the learner, the app replays the last conversation request with a
 *   one-token output cap so the provider's cached prompt does not expire.
 *   `messageId` is the assistant message that request produced, and the
 *   steps hold the ping's single call.
 * - `"title"`: one session-title model call (the automatic title after the
 *   first turn, or Regenerate title). `messageId` is the last transcript
 *   message the title model was shown.
 * - `"hint"`: one question-helper hint the learner asked for on an open
 *   question. `id` and `messageId` are the helper call's entry id.
 * - `"grade"`: one question-helper check of a submitted answer (a numeric
 *   answer, or an answer to a challenge problem), including the hint a wrong
 *   challenge answer gets. `id` and `messageId` are the entry id.
 * - `"assistant-check"`: one teaching-assistant check of a settled teacher
 *   turn. `messageId` is the last assistant message of the checked turn.
 *
 * Open-ended: later versions add values. Read an entry with an unrecognized
 * kind as a non-conversation call: its cost still counts toward the session,
 * but it is not one of the session's turns. */
export type TurnUsageKind = "keep-warm" | "title" | "hint" | "grade" | "assistant-check" | (string & {});

/** Usage for one native conversation-handler invocation, including user and
 * wake turns. A tool-using turn may span several separately billed model calls.
 * Accounting is captured when the turn persists; cost is estimated from the
 * recorded calls and model catalog at read time. Compaction summaries and
 * side-chat answers are recorded here too, without a kind. */
export interface TurnUsage {
	/** Request identity for one handler invocation and the append-only log's
	 * idempotency key. Distinct from the transcript association in messageId. */
	id: string;
	/** Absent for conversation turns (and for compaction summaries and side-chat
	 * answers). Set for the other model calls the session pays for; see
	 * `TurnUsageKind`. */
	kind?: TurnUsageKind;
	/** The assistant message the turn produced — provenance, keys this
	 *  entry to the transcript (the block this turn "belongs" to). */
	messageId: string;
	at: string;
	/** The model that ran the turn, provider-qualified ("provider:id")
	 * for key-independent Pi catalog lookup at read time. */
	model: string;
	/** One entry per agent step (model call) in this turn. */
	steps: CallUsage[];
}

// ─── Plan blocks (the plan lives in the chat) ────────────────────────────────

/** Payload of the persisted `data-plan-block` UI part (2026-09 design): a
 * SNAPSHOT of the plan at the moment it changed, rendered as a block in the
 * chat flow. Attached to the assistant message that carries the plan_init
 * tool call (kind "full") or the answered check quiz part (kind
 * "neighborhood"). Data parts never reach the model (convertToModelMessages
 * drops them) — the block is pure UI history, reappearing identically on
 * reload because it lives in the record.
 *
 * Rendering contract: a "full" block renders the whole DAG borderless,
 * horizontally filling the chat column, natural height; a "neighborhood"
 * block renders current node + direct parents + direct children in its own
 * small container, the current node glowing — clearly a fragment, not the
 * whole plan. Clicking either opens the full plan in a popup. */

/** The model-facing text of the probe→teach handoff wake (the custom-message
 *  scheme): the wake message carries only the data-probe-handoff part, and
 *  the adapter flattens it to THIS. Single-sourced so the prober's seam, the
 *  tests, and reality can't drift apart.
 *
 *  REASONING-FIRST PACING (owner, 2026-09-26): the wake is the one per-turn
 *  cue on the launch turn — the old one-liner read as a dispatch order
 *  ("author now") and the teacher skipped the deliberation the planning
 *  fragment asks for. So the wake paces it: reason out the optimal way to
 *  teach THIS person THIS thing BEFORE plan_init. Honest to the machinery
 *  — plan_init is still the first tool, the plan map still the first
 *  artifact, and presenting still ends the turn (the verdict death,
 *  2026-09-26: the learner's next message is a natural reply — a change
 *  request or the go-ahead). */
export const HANDOFF_TEXT =
	"Next: plan the full teaching arc from my current understanding to the goal understanding. " +
	"Apply the teaching methodology in your system prompt, and find the optimal way to teach me this. " +
	"Find the unconditional truths, plan the motivated derivations/discoveries, so every reasoning step has to land as obviously true. " +
	"Take your time here and really think this through. " +
	"When it's genuinely reasoned out, call plan_init and present the plan; I'll accept it or ask for changes.";

// ─── Practice sessions (owner, 2026-10-04) — marker + ack texts ──────────────
// Single-sourced here per the marker law: the model-facing text of every
// custom marker lives in core/contracts, never in the flattening seam.

/** The model-facing register of a thinking submission (newThinkingMessage
 *  prefixes the learner's text with this label). Hints and commits ride
 *  one channel — the label is the ONLY difference the model sees. */
/** The single submission label (owner round, 2026-10-05): one send
 *  lane — whether a submission claims an answer is read from the text,
 *  not declared by a button. */
export const THINKING_LABEL = "Your thinking";

/** The conclude tool's ack — shared by the executed call (agent layer) and
 *  the dismissal-synthesized pair (input-events), so a concluded problem
 *  reads identically to the model however it concluded. Owner round 16:
 *  the turn ENDS after concluding (a system-prompt law, no tool-level
 *  terminate — the model may speak its closing words first, then must
 *  stop calling tools); the next problem waits for the learner's
 *  explicit go-ahead. */
export const CONCLUDE_ACK_TEXT =
	"Problem concluded. Say your closing words about the learner's work if useful, then END YOUR TURN — no further tool calls. The next problem is NEVER posed here: it waits for the learner's explicit go-ahead (a *Next problem* message, or their own words asking for the next one). Between problems, answer their questions about the concluded one.";

/** The learner's explicit move-on signal (owner round 16, 2026-10-06):
 *  the model-facing text of the practice-next marker — single-sourced
 *  like THINKING_LABEL. The button/Enter-on-empty path appends the
 *  marker; the model reads this and poses (or wraps) per the doctrine. */
export const NEXT_PROBLEM_TEXT =
	"[NEXT PROBLEM] — the learner's explicit go-ahead: pose the next problem now per the selection rules, or wrap the session in text if the arc is complete.";

/** The compaction marker's model-facing header (owner round 14,
 *  2026-10-05). The marker's content is this header + the summary — the
 *  single text the provider sees in place of the dropped span. Wording
 *  law: it must tell the model (a) a cut happened and is routine, (b) the
 *  summary replaces everything before it, (c) what follows is verbatim
 *  recent transcript — so the model neither re-asks covered ground nor
 *  distrusts the seam. */
export const COMPACTED_HISTORY_HEADER =
	"[SESSION HISTORY COMPACTED] The transcript before this point was summarized to fit the context window; the summary below replaces it. Everything after this message is the verbatim recent transcript.";


export interface PlanBlockData {
	/** Only "full" survives (the 2026-09-11 pivot): the plan renders IN
	 *  FLOW once, at authoring. The neighborhood fragments are retired —
	 *  position derives live from the transcript (the persistent DAG
	 *  window is the successor). */
	kind: "full";
	at: string;
	/** The current node at snapshot time (the glow target; null = none). */
	current: string | null;
	/** All nodes of the authored tree. Statuses are the snapshot's,
	 * derived at emission time — the block never re-derives at render. */
	nodes: Array<{ id: string; title: string; status: PlanNodeStatus }>;
	edges: Array<{ from: string; to: string }>;
}

/** Saved-session summary with a message count instead of full history.
 * Phase and pending-input flags derive from native transcript events.
 * Live turn/compaction state is added separately in ChatListItem, not
 * inferred from the saved record. */
export interface ChatSummary {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
	/** Normalized kind (absent record field reads as teach). */
	kind: ChatKind;
	/** Normalized project (an absent record field reads as the default
	 * project, contracts/projects.ts). */
	projectId: string;
	messageCount: number;
	/** Transcript-derived phase: probe ends at successful probe_done completion;
	 * plan ends at the first node-tagged teaching question call, not its answer. */
	phase: Phase3;
	/** An unanswered quiz/ask question is waiting for the learner. */
	pendingQuestion: boolean;
	/** A practice problem is posed but not concluded. False on teaching sessions. */
	pendingProblem: boolean;
	/** Saved per-session model/thinking choices included in the list payload. */
	settings?: ChatSettings;
}

/** Session-list row combining a saved summary with live server state.
 * busy means a native conversation turn is in flight; detached background
 * jobs do not make the session busy. These flags are not persisted status. */
export interface ChatListItem extends ChatSummary {
	busy: boolean;
	/** True while background context compaction holds the chat's model gate.
	 * Supplied by the live compaction registry, not by saved compaction markers. */
	compacting: boolean;
}

// ─── Learner images in the lesson (issue #363) ──────────────────────────────

/** One upright, metadata-free picture, stored once per session. */
export interface ImageSnapshot {
	mimeType: "image/png" | "image/jpeg";
	data: string;
	width: number;
	height: number;
}

/** The show_image record payload. Its session-owned snapshot is never model-facing. */
export interface ShowImageDetails {
	/** The absolute path the image was read from. */
	path: string;
	caption?: string;
	mimeType: "image/png" | "image/jpeg";
	/** SHA-256 identity in ChatRecord.imageSnapshots. */
	snapshotId: string;
	width: number;
	height: number;
}

// ─── Artifact renderer registry (client extension point) ────────────────────

/**
 * components/chat.tsx renders any tool part it doesn't specially handle via
 * components/artifacts/index.ts's registry, keyed by tool name ("research",
 * "demo", "visual", …). Workers add renderers there — chat.tsx is off-limits
 * to artifact work. Renderer receives the raw tool part; it typically renders
 * an activity card while state is input-available (poll /api/jobs) and the
 * artifact (iframe / svg) when output-available.
 */
export interface ArtifactPartProps {
	part: {
		type: string;
		state: string;
		toolCallId: string;
		input?: unknown;
		output?: unknown;
		/** The pose-side fold (owner round 17): the whole problem-call
		 * arguments joined onto the conclude part by projectView — the
		 * observability drawer's data. */
		problemInput?: unknown;
		/** The view-seam join for conclude cards (owner round, 2026-10-05):
		 *  the modelSolution committed at POSE time, folded onto the part by
		 *  projectView — the reveal is never re-authored. */
		reveal?: unknown;
	};
}
