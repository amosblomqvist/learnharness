/**
 * THE NATIVE MESSAGE RECORD (Wave B, owner-approved 2026-09-26): chat
 * records store pi's own message shapes — the exact history the agent
 * loop builds — instead of AI-SDK UIMessages. Provider, model, usage,
 * stopReason, and thinking signatures are stamped by pi itself; replay is
 * `state.messages = record.messages` + `continue()` — the record IS the
 * agent state.
 *
 * WHY pi MESSAGES LACK OUR `id`: pi's session format gives every ENTRY an
 * id, never the message. This app needs a per-message id for client
 * identity (React keys, append-only adoption, the continuation seam), so
 * every record message carries ONE extra field — `id` — alongside the
 * native shape. `toLlmMessages` strips it at the wire: the provider never
 * sees it (verified single site, below).
 *
 * UI-ONLY CONTENT (owner ruling, fork 1 + the plan's custom-message
 * taxonomy): the probe→teach handoff, sub-agent steers,
 * and plan blocks are LhMarkerMessage — this app's declaration-merged
 * member of pi-agent-core's CustomAgentMessages extension point, shaped
 * exactly like pi's own CustomMessage ({role:"custom", customType,
 * content, display, details}). ONE seam — toLlmMessages, wired as the
 * agent's convertToLlm — owns every model-facing decision: markers
 * flatten to their canonical user text (single-sourced in
 * core/contracts), plan blocks are UI-only and filtered, and dangling
 * tool calls (an aborted turn) get the interrupted-result synthesis the
 * provider protocol demands.
 *
 * Answers (fork 1, owner 2026-09-26): the learner's answer IS the tool
 * call's ToolResultMessage — appended natively at answer time. The
 * synthetic "question posed" placeholder is an in-memory loop device
 * (Wave A's terminate) and is never persisted: the record ends at the
 * unanswered call in the pose→answer window, where no turn can run (the
 * question gate holds steers; a POST would 409).
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent, Message, TextContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import type { PluginSubmissionImages, PluginSubmissionOccurrence } from "./plugin-submissions.ts";
import { ImmutableReadCache } from "./immutable-data.ts";
import { QUESTION_TOOLS, type PendingQuestion } from "./pending.ts";
import { pluginProblemForCall, readPluginProblemSubmission, practiceResultOccurrence, type PluginSavedProblemSnapshot } from "./plugin-problems.ts";
import { selectedPracticeCloseForCall, selectedPracticeAttemptOf, type SelectedPracticeAttempt, type SelectedPracticeCloseAck, type SelectedPracticePoseAck } from "./plugin-practice.ts";
import { CLAUDE_CODE_PROVIDER } from "./contracts/claude-code.ts";
import { ANTIGRAVITY_PROVIDER, ANTIGRAVITY_POSE_UNSYNCHRONIZED, ANTIGRAVITY_POSE_METADATA_UNAVAILABLE, antigravityPoseErrorId } from "./contracts/antigravity.ts";
import {
	COMPACTED_HISTORY_HEADER,
	CONCLUDE_ACK_TEXT,
	HANDOFF_TEXT,
	NEXT_PROBLEM_TEXT,
	THINKING_LABEL,
} from "./contracts/chat.ts";
import { compactAnswerForModel, type QuestionAnswerData } from "./question-core.ts";
import { activeCompactionOf, keptIndexFor } from "./compaction.ts";
import { parseQuestionInput } from "./tool-parts.ts";
import { expandCitationsForModel } from "./citations.ts";
import { randomHex } from "./random-id.ts";
import { isRecordKindRef } from "./session-kinds.ts";
import { readPluginQuestionMessageAnnotation, readPluginQuestionAnswer, readPluginQuestionCancellation, samePluginQuestionOccurrence, type PluginQuestionAnnotationRead, type PluginQuestionOccurrence, type PluginQuestionOccurrenceMap, type PluginSavedQuestionSnapshot } from "./plugin-questions.ts";

/** The hard-invariant wording for an aborted turn's unanswered calls —
 *  carried over verbatim from the pre-native era so the model's view
 *  never drifted. */
export const INTERRUPTED_TEXT =
	"The question was interrupted — the learner never answered; continue without holding a result for it.";

// ─── The record's message type ───────────────────────────────────────────────

/**
 * The app's custom message (declaration-merged into pi-agent-core's
 * CustomAgentMessages below). Shaped like pi's own CustomMessage —
 * `content` is the MODEL-facing text (single-sourced in core/contracts,
 * never fake human speech), `details` is the UI payload (never
 * model-visible), `display` marks messages the UI renders (our projection
 * keys rendering on customType; the flag documents intent).
 */
export interface LhMarkerMessage {
	/** Record identity (pi messages carry no id — see the file header). */
	id: string;
	role: "custom";
	customType:
		| "graph-context"
		| "probe-handoff"
		| "subagent-steer"
		| "subagent-abort"
		| "plan-block"
		| "practice-thinking"
		| "plugin-problem-submission"
		| "practice-next"
		| "problem-dismissed"
		| "selected-practice-dismissed"
		| "compaction"
		| "side-question"
		| "side-question-told";
	/** The model-facing text ("" for plan blocks — UI-only). */
	content: string;
	display: boolean;
	/** Per-customType UI payload. Practice-thinking images also project to
	 * native model blocks; its content string remains the text authority. */
	details: unknown;
	timestamp: number;
}

declare module "@earendil-works/pi-agent-core" {
	interface CustomAgentMessages {
		lhMarker: LhMarkerMessage;
	}
}

/** Accepted identity on the clean result of an exact bound practice pose.
 * This is saved history, never permission to replay or resolve the pose. */
export interface PracticeTargetAnnotation {
	readonly occurrence: PluginSubmissionOccurrence;
	readonly recordKindId: string;
	readonly target?: readonly string[];
}

/** A record message: a native pi message (or our marker) plus the record id. */
export type LhMessage = (UserMessage | AssistantMessage | ToolResultMessage | LhMarkerMessage) & {
	id: string;
	/** CLI-reported effective context budget, not a catalog model maximum.
	 * App-only metadata: never transmitted as provider/model message content. */
	cliContextWindow?: number;
	/** Antigravity ACP usage_update.used: actual context occupancy, separate
	 * from cumulative prompt usage. App-only metadata; not model input. */
	cliContextUsed?: number;
	/** Host-owned occurrence annotations, never model input. */
	lhQuestions?: PluginQuestionOccurrenceMap;
	/** Exact binding for genuine plugin-question results (details stays public envelope). */
	lhQuestionOccurrence?: PluginQuestionOccurrence;
	/** Host-only accepted target identity, not tool output or model context. */
	lhPracticeTarget?: PracticeTargetAnnotation;
	/** Host-settled selected practice occurrences; none are model input. */
	lhPracticePose?: SelectedPracticePoseAck;
	lhPracticeClose?: SelectedPracticeCloseAck;
	lhPracticeAttempt?: PluginQuestionOccurrence;
	/** Visibility only: owner tool slots that must not fall through to raw arguments. */
	lhPracticePoseAttempts?: readonly number[];
	lhPracticeCloseAttempts?: readonly number[];
};

/** Latest response only: never borrow an older process/model's window when
 * a fresh response has no metadata. Compaction invalidates the old report. */
export function cliContextWindowOf(messages: readonly LhMessage[]): { model: string; tokens: number } | null {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!;
		if (message.role === "custom" && message.customType === "compaction") return null;
		if (message.role !== "assistant") continue;
		const tokens = message.cliContextWindow;
		return (message.provider === CLAUDE_CODE_PROVIDER || message.provider === ANTIGRAVITY_PROVIDER) && typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens > 0
			? { model: `${message.provider}:${message.model}`, tokens } : null;
	}
	return null;
}

/** A record message list is assignable to the agent's context — that IS
 *  the replay (ui-stream/chat-handler assign it to initialState.messages). */
export function asAgentMessages(messages: readonly LhMessage[]): AgentMessage[] {
	return messages as unknown as AgentMessage[];
}

/** Side-question markers (#16) never change what the record's tail
 *  means: a closed side thread leaves a dismissal pause, a Retry, a
 *  recovery, or an owed continuation exactly as it found them. */
export function isSideQuestionMarker(m: LhMessage | AgentMessage | undefined): boolean {
	if ((m as { role?: string } | undefined)?.role !== "custom") return false;
	const type = (m as LhMarkerMessage).customType;
	return type === "side-question" || type === "side-question-told";
}

/** Neutral record markers that never terminate or break a trailing tool-result
 *  batch: closed side threads, compaction dividers (which land between a posed
 *  question and its answer, or after a turn settles — #518), and UI-only plan
 *  blocks (which land after plan_init in a mixed plan_init + quiz batch). */
export function isNeutralTailMarker(m: LhMessage | AgentMessage | undefined): boolean {
	if ((m as { role?: string } | undefined)?.role !== "custom") return false;
	const type = (m as LhMarkerMessage).customType;
	return type === "side-question" || type === "side-question-told" || type === "compaction" || type === "plan-block";
}

function tailIgnoringNeutralMarkers<T>(messages: readonly T[]): readonly T[] {
	let end = messages.length;
	while (end > 0 && isNeutralTailMarker(messages[end - 1] as never)) end--;
	return end === messages.length ? messages : messages.slice(0, end);
}

// ─── explicit learner-facing output ─────────────────────────────────────────

export const SEND_TO_USER_TOOL = "send_to_user";

/** Read the output tool's message without changing the native call. Also
 * accepts partial arguments while streaming; malformed/empty inputs carry
 * no prose. This projection is independent of the currently selected model. */
export function sendToUserText(block: unknown): string | undefined {
	if (!block || typeof block !== "object") return undefined;
	const call = block as { type?: unknown; name?: unknown; arguments?: unknown };
	if (call.type !== "toolCall" || call.name !== SEND_TO_USER_TOOL) return undefined;
	if (!call.arguments || typeof call.arguments !== "object") return undefined;
	const message = (call.arguments as { message?: unknown }).message;
	return typeof message === "string" && message.trim() ? message : undefined;
}

/** Learner-facing prose, in content order. Only the explicit output tool
 * joins ordinary text here — thinking and all other tool inputs stay out.
 * Shared by coverage/extraction and Markdown; native history stays intact. */
export function userFacingTextOf(content: unknown, failedOutputCalls?: ReadonlySet<string>): string[] {
	if (typeof content === "string") return content.trim() ? [content] : [];
	if (!Array.isArray(content)) return [];
	const out: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		if (block.type === "toolCall" && failedOutputCalls?.has(block.id)) continue;
		const text = block.type === "text" ? block.text : sendToUserText(block);
		if (typeof text === "string" && text.trim()) out.push(text);
	}
	return out;
}

/** Failed output calls remain retry context, not delivered teaching.
 * Truncated calls can have valid-looking partial arguments. Failed/aborted
 * generations do not execute their calls at all, so may have no result. */
export function failedOutputCallIds(messages: readonly LhMessage[]): ReadonlySet<string> {
	const failed = new Set<string>();
	for (const message of messages) {
		if (message.role === "toolResult" && message.toolName === SEND_TO_USER_TOOL && message.isError) {
			failed.add(message.toolCallId);
		} else if (message.role === "assistant" && (message.stopReason === "error" || message.stopReason === "aborted")) {
			for (const block of message.content) {
				if (block.type === "toolCall" && block.name === SEND_TO_USER_TOOL) failed.add(block.id);
			}
		}
	}
	return failed;
}

// ─── id minting ──────────────────────────────────────────────────────────────

/** The app-wide message id shape (same as the UIMessage-era mint). */
export function newMessageId(): string {
	return `msg_${Date.now().toString(36)}_${randomHex(4)}`;
}

// ─── constructors (the input-event → native append mapping lives in
//     core/input-events.ts; steers in core/contracts/jobs.ts) ─────────────────

/** A learner-authored user message (text input, verdict note). */
/** Keep legacy text-only storage unchanged; explicit images become native blocks. */
export function nativeInlineImageContent(text: string, images?: readonly ImageContent[]): string | (TextContent | ImageContent)[] {
	return images?.length ? [...(text ? [{ type: "text" as const, text }] : []), ...images.map(image => ({ ...image }))] : text;
}

/** Compact answer text is the sole text authority; labels identify image channels. */
export function nativeAnswerContent(answerText: string, images?: PluginSubmissionImages): ToolResultMessage["content"] {
	const content: ToolResultMessage["content"] = [{ type: "text", text: answerText }];
	for (const [channel, label] of [["answer", "Answer images"], ["thinking", "Question thinking images"], ["readingThinking", "Reading thinking images"]] as const) {
		if (!images?.[channel]?.length) continue;
		content.push({ type: "text", text: `${label}:` }, ...images[channel]!.map(image => ({ ...image })));
	}
	return content;
}

export function newUserMessage(text: string, images?: readonly ImageContent[]): LhMessage & UserMessage {
	return {
		id: newMessageId(),
		role: "user",
		content: nativeInlineImageContent(text, images),
		timestamp: Date.now(),
	};
}

/** A steered user message (mid-turn composer steering, owner 2026-10-03):
 *  a plain user message with the CLIENT-minted steer id — the same object
 *  rides agent.steer(), the live stream's message events, and the settled
 *  record, so the optimistic queued indicator and the transcript card
 *  upsert by one identity. */
export function newUserSteer(text: string, id: string, images?: readonly ImageContent[]): LhMessage & UserMessage {
	return { id, role: "user", content: nativeInlineImageContent(text, images), timestamp: Date.now() };
}

/** The learner's answer — the question call's tool result (fork 1).
 *  TWO AUDIENCES (owner, tool-result diet 2026-10-02): the MODEL sees the
 *  compact learner-only record (compactAnswerForModel — the call's own
 *  arguments already carry the question/options/explanation/commitment;
 *  restating them doubled every answer's tokens), while `details` keeps
 *  the FULL graded QuestionAnswerData for the record and the UI. */
export function newAnswerResult(
	toolCallId: string,
	toolName: string,
	answer: unknown,
): LhMessage & ToolResultMessage {
	return {
		id: newMessageId(),
		role: "toolResult",
		toolCallId,
		toolName,
		content: nativeAnswerContent(JSON.stringify(compactAnswerForModel(answer as QuestionAnswerData)), (answer as QuestionAnswerData).images),
		// 0.87.1 narrowed ToolResultMessage.details to JsonRepresentation —
		// our payloads are JSON-safe answer structures, so the cast is honest.
		details: answer as ToolResultMessage["details"],
		isError: false,
		timestamp: Date.now(),
	};
}

/** The probe→teach handoff wake: scaffolding, not speech — the model reads
 *  HANDOFF_TEXT, the UI renders the quiet system line. */
export function newHandoffMessage(chatId: string): LhMarkerMessage {
	return {
		id: `steer_probe_${chatId}`,
		role: "custom",
		customType: "probe-handoff",
		content: HANDOFF_TEXT,
		display: true,
		details: { chatId },
		timestamp: Date.now(),
	};
}

/** The plan presentation block: pure UI history (a frozen snapshot), no
 *  model face — toLlmMessages filters it. `planCallId` keys idempotent
 *  emission (one block per successful plan_init call). */
export function newPlanBlockMessage(
	planCallId: string,
	block: unknown,
): LhMarkerMessage {
	return {
		id: `pb_${Date.now().toString(36)}_${randomHex(4)}`,
		role: "custom",
		customType: "plan-block",
		content: "",
		display: true,
		details: { planCallId, block },
		timestamp: Date.now(),
	};
}

// ─── practice sessions (owner, 2026-10-04) ───────────────────────────────────

/** The practice agent's three tools (the conclude-before-next-problem gate's
 *  vocabulary — the tool-execute layer owns the tools themselves). */
export const PRACTICE_PROBLEM_TOOL = "problem";
export const PRACTICE_CONCLUDE_TOOL = "conclude";
export const PRACTICE_AMEND_CONCLUDE_TOOL = "amend_conclude";

export interface ConcludeAmendment {
	outcome: "solved" | "solvedWithHints" | "movedOn" | "surrendered";
	verdict: string;
	rung: "R0" | "R1" | "R2" | "R3" | "R4" | "R5" | null;
	missClass: "cue" | "discrimination" | "execution" | "careless" | "structural" | null;
	retest: boolean;
	reason: string;
	amendCallId: string;
	targetConcludeCallId: string;
	timestamp: number;
	amendmentCount: number;
}

/** One picked proposition of the graph-context marker (the learner's map
 *  pick — name + statement as the learner SAW them at pick time). */
export interface GraphContextPick {
	id: string;
	name: string;
	statement: string;
}

/** The session's map context (owner, 2026-10-04): a SEPARATE custom
 *  message BEFORE the learner's first user message — the picked
 *  propositions plus the reasoning chains among them (pre-formatted
 *  lines, formatChainLine shape). The model reads `content` (flattened
 *  to a user message by toLlmMessages like every marker); `details`
 *  feeds the transcript's collapsible GraphContextCard. No more seed
 *  text glued into the first prompt. */
export function newGraphContextMessage(picks: readonly GraphContextPick[], chains: readonly string[]): LhMarkerMessage {
	// IDS FIRST (owner round 9, 2026-10-05 — the mastery-trace contract):
	// each proposition is introduced ONCE with its id, name, and statement;
	// the problem tool's `target` field takes these ids (names normalize to
	// ids at the seam). Chains below stay NAMES — they are comprehension
	// context, not tags; names read, ids reference.
	const lines = [
		// PREAMBLE LAW (owner, 2026-10-10): custom markers flatten to
		// USER-role messages on the wire (toLlmMessages) — this text arrives
		// in the learner's voice channel, so it must not read like a system
		// broadcast. The bracket convention (NEXT_PROBLEM_TEXT's kin) marks
		// it honestly as injected session context, not learner speech.
		"[Session context] — picked from the learner's knowledge map when starting this session:",
		"",
		"Propositions (id — name: statement; the problem tool's target field uses these ids):",
		...picks.map((p) => `- [${p.id}] ${p.name}: ${p.statement}`),
	];
	if (chains.length > 0) {
		lines.push("", "Reasoning chains among them (premises → conclusion):", ...chains.map((c) => `- ${c}`));
	}
	return {
		id: newMessageId(),
		role: "custom",
		customType: "graph-context",
		content: lines.join("\n"),
		display: true,
		details: { propositions: picks, chains },
		timestamp: Date.now(),
	};
}

/** The learner's thinking submission (ONE send lane, owner round
 *  2026-10-05): the register is no longer declared by a button — the
 *  model READS the text to tell working traces from claimed answers. The
 *  content label is the single "Your thinking"; `details` keeps the raw
 *  payload for the transcript card. One problem may carry many
 *  submissions. */
export function newThinkingMessage(problemCallId: string, text: string, images?: readonly ImageContent[]): LhMarkerMessage {
	return {
		id: newMessageId(),
		role: "custom",
		customType: "practice-thinking",
		content: `${THINKING_LABEL}:\n${text}`,
		display: true,
		details: { problemCallId, text, ...(images?.length ? { images: images.map(image => ({ ...image })) } : {}) },
		timestamp: Date.now(),
	};
}

/** The learner's explicit move-on signal (owner round 16): appended by
 *  the next input (the composer band's chip, or Enter on an empty
 *  composer during the between-problems pause). The content is the
 *  single-sourced NEXT_PROBLEM_TEXT — the model's unambiguous go-ahead;
 *  the transcript renders its own compact line off the marker (never
 *  the content). */
export function newNextMessage(): LhMarkerMessage {
	return {
		id: newMessageId(),
		role: "custom",
		customType: "practice-next",
		content: NEXT_PROBLEM_TEXT,
		display: true,
		details: {},
		timestamp: Date.now(),
	};
}

/** The problem-dismissal marker (ask-style discard, owner 2026-10-04):
 *  UI-ONLY — toLlmMessages filters it. The model's face arrives later, at
 *  the user's next input, as the synthesized conclude pair
 *  (concludedByDismissalPair below) — the agent sees the dismissal as a
 *  conclude call it "made" with outcome "dismissed", so the slot-freed
 *  state and the dismissal read through the one vocabulary it owns. */
export function newProblemDismissedMarker(problemCallId: string): LhMarkerMessage {
	return {
		id: newMessageId(),
		role: "custom",
		customType: "problem-dismissed",
		content: "",
		display: true,
		details: { problemCallId },
		timestamp: Date.now(),
	};
}

export function newSelectedPracticeDismissedMarker(problemId: string, occurrence: PluginQuestionOccurrence): LhMarkerMessage {
	return {
		id: newMessageId(), role: "custom", customType: "selected-practice-dismissed",
		content: "The learner dismissed the active practice problem without a conclusion.",
		display: true, details: { problemId, occurrence }, timestamp: Date.now(),
	};
}

const DISMISSAL_CONCLUDE_SOURCE = { api: "faux", provider: "synthetic", model: "synthetic-conclude" } as const;
const dismissalConcludeCallId = (problemCallId: string): string => `call_conc_${problemCallId}`;

/** The dismissal's deferred conclude (owner ruling 2026-10-04): the pair
 *  prepended to the user's NEXT input — a synthetic assistant message
 *  carrying a conclude call (outcome "dismissed") plus its ack result, so
 *  both the record and the model context read the problem as concluded
 *  by dismissal, slot freed. Pure; ids are deterministic off the problem
 *  call id (idempotent shape — the pending-dismissal gate guarantees the
 *  pair appends at most once per marker). */
export function concludedByDismissalPair(
	problemCallId: string,
): [LhMessage & AssistantMessage, LhMessage & ToolResultMessage] {
	const callId = dismissalConcludeCallId(problemCallId);
	const now = Date.now();
	// The stamps are placeholders by design: history serialization reads
	// ONLY the content blocks (verified in pi-ai's converters), and the
	// app's money channel is the parallel turns log, never message
	// objects — so "synthetic" never corrupts a wire view or a cost fold.
	const syntheticStamps = {
		...DISMISSAL_CONCLUDE_SOURCE,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "toolUse",
	} as const;
	return [
		{
			id: newMessageId(),
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: PRACTICE_CONCLUDE_TOOL, arguments: { outcome: "dismissed" } }],
			timestamp: now,
			...syntheticStamps,
		},
		{
			id: newMessageId(),
			role: "toolResult",
			toolCallId: callId,
			toolName: PRACTICE_CONCLUDE_TOOL,
			content: [{ type: "text", text: CONCLUDE_ACK_TEXT }],
			details: { outcome: "dismissed", problemCallId },
			isError: false,
			timestamp: now,
		},
	];
}

function isDismissalConcludeSource(message: AssistantMessage): boolean {
	return message.api === DISMISSAL_CONCLUDE_SOURCE.api && message.provider === DISMISSAL_CONCLUDE_SOURCE.provider && message.model === DISMISSAL_CONCLUDE_SOURCE.model;
}

/** Find the one host dismissal pair at the head of the new input, if proven.
 *  The dismissal marker may already be in the adopted prefix, or may have
 *  just landed. Preflight can append the active compaction before the pair;
 *  no fresh input or output can precede it in the same write-ahead batch.
 *  A steer left by an earlier wake is a separate attempt. If it is not
 *  already adopted, fail closed and let full reconciliation show the pair. */
export function writeAheadDismissalConcludeIndex(record: readonly LhMessage[], from: number): number {
	let index = from;
	while (index < record.length && record[index]!.role !== "assistant") index++;
	const conclude = record[index], ack = record[index + 1];
	if (conclude?.role !== "assistant" || !isDismissalConcludeSource(conclude) ||
		conclude.stopReason !== "toolUse" || !Array.isArray(conclude.content) || conclude.content.length !== 1 ||
		ack?.role !== "toolResult" || ack.toolName !== PRACTICE_CONCLUDE_TOOL || ack.isError !== false ||
		!conclude.id || !ack.id || conclude.id === ack.id) return -1;
	const call = conclude.content[0];
	const details = ack.details as { outcome?: unknown; problemCallId?: unknown } | null | undefined;
	if (call?.type !== "toolCall" || call.name !== PRACTICE_CONCLUDE_TOOL || call.arguments?.outcome !== "dismissed" ||
		details?.outcome !== "dismissed" || typeof details.problemCallId !== "string" || !details.problemCallId ||
		call.id !== dismissalConcludeCallId(details.problemCallId) || ack.toolCallId !== call.id) return -1;
	const before = record.slice(0, index);
	const marker = before.findLastIndex(message => message.role === "custom" && message.customType === "problem-dismissed");
	if (pendingProblemDismissalOf(before) !== details.problemCallId) return -1;
	const head = Math.max(from, marker + 1);
	if (index !== head) {
		if (index !== head + 1) return -1;
		const compaction = activeCompactionOf(record);
		const summaryHeader = `${COMPACTED_HISTORY_HEADER}\n\n`;
		if (!compaction || record[head] !== compaction || !compaction.id || compaction.display !== true ||
			typeof compaction.content !== "string" || !compaction.content.startsWith(summaryHeader) ||
			!compaction.content.slice(summaryHeader.length).trim() ||
			record.some((message, offset) => offset !== head && message.id === compaction.id)) return -1;
		const kept = keptIndexFor(before, compaction);
		if (kept <= 0 || kept >= head) return -1; // preflight kept a real tail before writing the marker
	}
	if (record.some((message, offset) => offset !== index && offset !== index + 1 && (
		message.id === conclude.id || message.id === ack.id || (offset >= from && message.role === "assistant" && isDismissalConcludeSource(message))
	))) return -1;
	return index;
}

/** The active-problem fold (the conclude-before-next-problem gate): the
 *  NEWEST problem tool call with nothing concluding after it — either a
 *  conclude call or a dismissal marker deactivates. The ack result at pose
 *  time does NOT (the problem stays on screen through nudges; the dock's
 *  subject is the call, not a dangling result). */
/** The ids of tool calls whose results are CLEAN (not errored) — the only
 *  calls that ever happened, per the honest-activation ruling. */
function cleanToolCallIds(messages: readonly LhMessage[]): Set<string> {
	const ids = new Set<string>();
	for (const m of messages) {
		if ((m as { role?: string }).role !== "toolResult") continue;
		const result = m as ToolResultMessage;
		if (!result.isError) ids.add(result.toolCallId);
	}
	return ids;
}

/** Undefined is legacy absence; a present but invalid annotation cannot
 * turn the original model spelling into accepted target identity. */
function readPracticeTarget(messages: readonly LhMessage[], ownerIndex: number, occurrence: PluginSubmissionOccurrence,
	pluginProblem?: PluginSavedProblemSnapshot): PracticeTargetAnnotation | null | undefined {
	const results: (LhMessage & ToolResultMessage)[] = [];
	for (let i = ownerIndex + 1; i < messages.length; i++) {
		const entry = messages[i]!;
		if (entry.role === "assistant" || entry.role === "user") break;
		if (entry.role === "toolResult" && entry.toolCallId === occurrence.toolCallId && entry.toolName === occurrence.toolName) results.push(entry);
	}
	if (!results.some(result => Object.hasOwn(result, "lhPracticeTarget"))) return undefined;
	const ack = results[0];
	const owner = messages[ownerIndex];
	if (results.length !== 1 || !ack || ack.isError !== false || owner?.role !== "assistant" ||
		owner.content.filter(call => call.type === "toolCall" && call.id === occurrence.toolCallId).length !== 1 ||
		messages.some((message, index) => index !== ownerIndex && message.id === occurrence.messageId)) return null;
	const stamp = ack.lhPracticeTarget;
	if (!stamp || typeof stamp !== "object" || !stamp.occurrence || !samePluginQuestionOccurrence(stamp.occurrence, occurrence) || !isRecordKindRef(stamp.recordKindId)) return null;
	const { target } = stamp;
	if (target !== undefined && (!Array.isArray(target) || !target.length || new Set(target).size !== target.length ||
		[...target].some(id => typeof id !== "string" || !id.trim()))) return null;
	// The custom snapshot is ordinary tool input, not a second copy of the
	// attestation. Its original spelling, order and multiplicity may differ.
	if (pluginProblem && !!target !== !!pluginProblem.input.target?.length) return null;
	return stamp;
}

/** Common practice pose recognition, independent of the currently enabled plugins. */
export function practiceProblemForCall(messages: readonly LhMessage[], occurrence: PluginSubmissionOccurrence): {
	input: unknown; pluginProblem?: PluginSavedProblemSnapshot; practiceTarget?: PracticeTargetAnnotation | null;
} | null {
	const ownerIndex = messages.findIndex(message => message.id === occurrence.messageId && message.role === "assistant");
	const owner = messages[ownerIndex];
	const call = owner?.role === "assistant" ? owner.content[occurrence.contentIndex] : undefined;
	if (call?.type !== "toolCall" || call.id !== occurrence.toolCallId || call.name !== occurrence.toolName) return null;
	if (call.name === PRACTICE_PROBLEM_TOOL) {
		const practiceTarget = readPracticeTarget(messages, ownerIndex, occurrence);
		if (practiceTarget === undefined) return { input: call.arguments };
		const { target: _raw, ...input } = call.arguments;
		return { input: practiceTarget?.target ? { ...input, target: practiceTarget.target } : input, practiceTarget };
	}
	const pluginProblem = pluginProblemForCall(messages, occurrence);
	if (!pluginProblem) return null;
	const practiceTarget = readPracticeTarget(messages, ownerIndex, occurrence, pluginProblem);
	return { input: pluginProblem.input, pluginProblem, ...(practiceTarget !== undefined ? { practiceTarget } : {}) };
}

/** The conclusion reveals the solution committed by the newest clean pose
 * BEFORE this physical conclude call, never a later pose in the same batch.
 * Legacy conclude-only solutionReveal fallback remains owned by the card. */
export function modelSolutionForConclude(
	messages: readonly LhMessage[],
	concludeCallId: string,
): string | undefined {
	const input = problemInputForConclude(messages, concludeCallId);
	return typeof input?.modelSolution === "string" ? input.modelSolution : undefined;
}

/** The full pose-side fold (owner round 17, 2026-10-06 — observability):
 * EVERYTHING the agent filled into the problem call — mode, target ids,
 * statement, the committed solution — joined onto the conclude part so
 * the card's collapsible "agent's data" drawer renders pure. Same walk
 * and refusal law as the reveal: a pose the record never acked (a
 * refused call) folds nothing. */
export function problemInputForConclude(
	messages: readonly LhMessage[],
	conclude: string | PluginSubmissionOccurrence,
): { statement?: unknown; mode?: unknown; target?: unknown; modelSolution?: unknown; practiceTarget?: PracticeTargetAnnotation | null } | undefined {
	let mi = messages.findIndex(m => m.role === "assistant" && (typeof conclude === "string"
		? m.content.some(block => block.type === "toolCall" && block.id === conclude)
		: m.id === conclude.messageId));
	const owner = messages[mi];
	if (owner?.role !== "assistant") return undefined;
	const concludeIndex = typeof conclude === "string"
		? owner.content.findIndex(block => block.type === "toolCall" && block.id === conclude) : conclude.contentIndex;
	const call = owner.content[concludeIndex];
	if (typeof conclude !== "string" && (call?.type !== "toolCall" || call.id !== conclude.toolCallId || call.name !== conclude.toolName || call.name !== PRACTICE_CONCLUDE_TOOL)) return undefined;
	const selected = selectedPracticeHistoryOf(messages);
	if (selected) {
		const closed = selected.nativeCloses.get(owner.id)?.get(concludeIndex);
		return closed ? publicLegacyProblemInput(closed.input, closed.practiceTarget) : undefined;
	}
	const concludeMessageIndex = mi;
	const clean = cleanToolCallIds(messages);
	for (; mi >= 0; mi--) {
		const m = messages[mi]!;
		if ((m as { role?: string }).role !== "assistant") continue;
		const assistant = m as AssistantMessage;
		const lastIndex = mi === concludeMessageIndex
			? concludeIndex - 1
			: assistant.content.length - 1;
		for (let bi = lastIndex; bi >= 0; bi--) {
			const block = assistant.content[bi]!;
			if (block.type !== "toolCall" || !clean.has(block.id)) continue;
			const problem = practiceProblemForCall(messages, { messageId: m.id, contentIndex: bi, toolCallId: block.id, toolName: block.name });
			if (!problem) continue;
			const input = block.name === PRACTICE_PROBLEM_TOOL ? block.arguments : problem.pluginProblem?.input;
			return publicLegacyProblemInput(input, problem.practiceTarget);
		}
	}
	return undefined;
}

function publicLegacyProblemInput(input: unknown, practiceTarget?: PracticeTargetAnnotation | null) {
	if (!input || typeof input !== "object") return undefined;
	const { practiceTarget: _untrusted, ...raw } = input as { statement?: unknown; mode?: unknown; target?: unknown; modelSolution?: unknown; practiceTarget?: unknown };
	return { ...raw, ...(practiceTarget !== undefined ? { practiceTarget } : {}) };
}

export function activeProblemOf(
	messages: readonly LhMessage[],
	/** Spoiler protection still considers an unresolved blocked pose private. */
	includeBlocked = false,
): { toolCallId: string; input: unknown; pluginProblem?: PluginSavedProblemSnapshot } | null {
	const active = activeProblemCallOf(messages, includeBlocked);
	return active ? { toolCallId: active.occurrence.toolCallId, input: active.input, ...(active.pluginProblem ? { pluginProblem: active.pluginProblem } : {}) } : null;
}

/** Exact source of the same clean activation selected by activeProblemOf. */
export function activeProblemOccurrenceOf(messages: readonly LhMessage[]): PluginSubmissionOccurrence | null {
	return activeProblemCallOf(messages)?.occurrence ?? null;
}

function activeProblemCallOf(messages: readonly LhMessage[], includeBlocked = false): { occurrence: PluginSubmissionOccurrence; input: unknown; pluginProblem?: PluginSavedProblemSnapshot } | null {
	const selected = selectedPracticeHistoryOf(messages);
	if (selected) {
		const active = selected.active;
		// A saved selected ACK is independent of native continuation. A
		// blocker on this assistant can still govern other poses in its batch.
		return active && (includeBlocked || active.pluginProblem?.protocolVersion === 2 || !nativePoseBlocked(messages[active.messageIndex]!, messages.slice(active.messageIndex + 1))) ? active : null;
	}
	// HONEST ACTIVATION (owner ruling, 2026-10-05 — the BKT incident):
	// calls count only through their RESULTS — a problem activates on its
	// clean ack, a conclude frees on its clean ack; errored and dangling
	// calls are skipped ("either it goes through or it doesn't").
	const cleanCallIds = cleanToolCallIds(messages);
	for (let mi = messages.length - 1; mi >= 0; mi--) {
		const m = messages[mi]!;
		const role = (m as { role?: string }).role;
		if (role === "custom") {
			const marker = m as LhMarkerMessage;
			if (marker.customType === "problem-dismissed") return null;
			continue;
		}
		if (role === "assistant") {
			const assistant = m as AssistantMessage & { id: string };
			for (let bi = assistant.content.length - 1; bi >= 0; bi--) {
				const block = assistant.content[bi]!;
				if (block.type !== "toolCall") continue;
				if (block.name === PRACTICE_CONCLUDE_TOOL) {
					if (cleanCallIds.has(block.id)) return null; // a CLEAN conclude frees
					continue; // errored/dangling conclude: the free never happened
				}
				const occurrence = { messageId: m.id, contentIndex: bi, toolCallId: block.id, toolName: block.name };
				const problem = practiceProblemForCall(messages, occurrence);
				if (problem && cleanCallIds.has(block.id)) return !includeBlocked && nativePoseBlocked(m, messages.slice(mi + 1)) ? null : { occurrence, ...problem };
				// errored/dangling pose — it did not go through; keep scanning
			}
			continue;
		}
	}
	return null;
}

/** One accepted selected pose, with what the fold has admitted for it so far. */
interface SelectedPracticeProblem {
	readonly pose: SelectedPracticePoseAck;
	readonly poseResultIndex: number;
	readonly attempts: readonly SelectedPracticeAttempt[];
	/** Null while the problem is open. */
	end: { readonly kind: "concluded"; readonly close: SelectedPracticeCloseAck; readonly messageIndex: number }
		| { readonly kind: "dismissed"; readonly messageIndex: number } | null;
}

type ActivePracticeOccurrence = NonNullable<ReturnType<typeof practiceProblemForCall>> & {
	occurrence: PluginQuestionOccurrence;
	messageIndex: number;
};

/** Mixed selected/native practice has one slot. Slow path only on transcripts
 * with selected authority; older sessions retain their exact historical fold. */
export function selectedPracticeHistoryOf(messages: readonly LhMessage[]) {
	if (!messages.some(message => message.lhPracticePose !== undefined)) return null;
	let active: ActivePracticeOccurrence | null = null;
	let attempts: SelectedPracticeAttempt[] = [];
	const accepted: { pose: SelectedPracticePoseAck; poseMessageIndex: number; close: SelectedPracticeCloseAck; resultMessageIndex: number; attempts: readonly SelectedPracticeAttempt[] }[] = [];
	const problems: SelectedPracticeProblem[] = [];
	const nativeCloses = new Map<string, Map<number, ActivePracticeOccurrence>>();
	const poses = new Map<number, Map<number, SelectedPracticePoseAck>>();
	const dismissals = new Set<number>();
	const publicResults = new Map<number, { kind: "Problem" | "Concluded"; statement: string }>();
	const admittedAttempts = new Map<number, SelectedPracticeAttempt>();
	const confirmedAdditiveSubmissions = new Set<LhMessage>();
	const selectedProblemIds = new Set<string>();
	const seen = new Set<string>();
	const ambiguous = new Set<string>();
	for (const message of messages) {
		const snapshot = message.lhPracticePose?.snapshot;
		if (snapshot?.protocolVersion === 2 && typeof snapshot.problemId === "string") selectedProblemIds.add(snapshot.problemId);
		if (typeof message.id !== "string" || !message.id) continue;
		if (seen.has(message.id)) ambiguous.add(message.id);
		seen.add(message.id);
	}
	const uniqueId = (message: LhMessage | undefined) => typeof message?.id === "string" && !!message.id && !ambiguous.has(message.id);
	for (const [messageIndex, message] of messages.entries()) {
		if (message.role === "custom") {
			if (!active) continue;
			if (active.pluginProblem?.protocolVersion !== 2) {
				if (message.customType === "problem-dismissed") active = null;
				else if (active.pluginProblem && message.customType === "plugin-problem-submission") {
					const problem = active.pluginProblem;
					const submission = readPluginProblemSubmission(message.details);
					if (submission?.problemId === problem.problemId && submission.pluginId === problem.pluginId &&
						submission.typeId === problem.typeId && submission.contractVersion === problem.contractVersion) confirmedAdditiveSubmissions.add(message);
				}
				continue;
			}
			const details = message.details as { problemId?: unknown; occurrence?: PluginQuestionOccurrence } | null;
			if (message.customType === "selected-practice-dismissed" && details?.problemId === active.pluginProblem.problemId &&
				details.occurrence && samePluginQuestionOccurrence(details.occurrence, active.occurrence) && uniqueId(message)) {
				dismissals.add(messageIndex);
				problems.at(-1)!.end = { kind: "dismissed", messageIndex };
				active = null; attempts = [];
				continue;
			}
			const attempt = selectedPracticeAttemptOf(message, messageIndex, { snapshot: active.pluginProblem, occurrence: active.occurrence });
			if (attempt && uniqueId(message)) { attempts.push(attempt); admittedAttempts.set(messageIndex, attempt); }
			continue;
		}
		if (message.role !== "assistant" || !uniqueId(message)) continue;
		for (const [contentIndex, call] of message.content.entries()) {
			if (call.type !== "toolCall") continue;
			const occurrence = { messageId: message.id, contentIndex, toolCallId: call.id, toolName: call.name };
			if (active?.pluginProblem?.protocolVersion === 2) {
				const pose = { snapshot: active.pluginProblem, occurrence: active.occurrence };
				const result = messageIndex > active.messageIndex ? selectedPracticeCloseForCall(messages, messageIndex, occurrence, pose, attempts) : null;
				if (result && uniqueId(messages[result.resultMessageIndex])) {
					accepted.push({ ...result, pose, poseMessageIndex: active.messageIndex, attempts });
					problems.at(-1)!.end = { kind: "concluded", close: result.close, messageIndex: result.resultMessageIndex };
					publicResults.set(result.resultMessageIndex, { kind: "Concluded", statement: result.close.input.statement });
					active = null; attempts = [];
				}
				continue; // Native closes and competing poses never release or replace this slot.
			}
			const result = practiceResultOccurrence(messages, messageIndex, occurrence);
			if (!result) continue;
			if (active && call.name === PRACTICE_CONCLUDE_TOOL) {
				const closes = nativeCloses.get(message.id) ?? new Map<number, ActivePracticeOccurrence>();
				closes.set(contentIndex, active); nativeCloses.set(message.id, closes);
				active = null;
			} else if (call.name !== PRACTICE_CONCLUDE_TOOL) {
				const problem = practiceProblemForCall(messages, occurrence);
				// A blocked legacy pose still owns the privacy slot until a
				// clean replacement arrives. A later blocker cannot retroactively
				// make an earlier competing pose valid. Selected poses never get here.
				if (problem && (!active || nativePoseBlocked(messages[active.messageIndex]!, messages.slice(active.messageIndex + 1, messageIndex)))) {
					if (problem.pluginProblem?.protocolVersion === 2 && !uniqueId(result.message)) continue;
					active = { ...problem, occurrence, messageIndex };
					if (problem.pluginProblem?.protocolVersion === 2) {
						const batch = poses.get(messageIndex) ?? new Map<number, SelectedPracticePoseAck>();
						batch.set(contentIndex, { occurrence, snapshot: problem.pluginProblem });
						poses.set(messageIndex, batch);
						// Later admitted attempts are pushed onto this same array.
						problems.push({ pose: { occurrence, snapshot: problem.pluginProblem }, poseResultIndex: result.index, attempts, end: null });
						publicResults.set(result.index, { kind: "Problem", statement: problem.pluginProblem.input.statement });
					}
				}
			}
		}
	}
	return { active, attempts, admittedAttempts, confirmedAdditiveSubmissions, selectedProblemIds, accepted, nativeCloses, poses, dismissals, publicResults, problems };
}

/** A selected attempt must never fall back to additive rendering, even if its
 * authority is missing. The ID is only a privacy hint; the fold admits it. */
export function isSelectedPracticeSubmission(message: LhMessage, history: ReturnType<typeof selectedPracticeHistoryOf>): boolean {
	if (message.role !== "custom" || message.customType !== "plugin-problem-submission") return false;
	if (Object.hasOwn(message, "lhPracticeAttempt")) return true;
	if (history?.confirmedAdditiveSubmissions.has(message)) return false;
	const problemId = (message.details as { problemId?: unknown } | null)?.problemId;
	return typeof problemId === "string" && history?.selectedProblemIds.has(problemId) === true;
}

const VALID_AMEND_OUTCOMES = new Set<ConcludeAmendment["outcome"]>([
	"solved",
	"solvedWithHints",
	"movedOn",
	"surrendered",
]);
const VALID_AMEND_RUNGS = new Set<Exclude<ConcludeAmendment["rung"], null>>([
	"R0",
	"R1",
	"R2",
	"R3",
	"R4",
	"R5",
]);
const VALID_AMEND_MISS_CLASSES = new Set<Exclude<ConcludeAmendment["missClass"], null>>([
	"cue",
	"discrimination",
	"execution",
	"careless",
	"structural",
]);

/** The immediately preceding clean, non-dismissed conclude call id that is
 *  still open for amendment during the between-problems pause (null if a
 *  problem is active, if the latest problem was dismissed or closed via a
 *  v2 selected plugin lifecycle, or if no clean non-dismissed conclude exists). */
export function amendableConcludeCallIdOf(messages: readonly LhMessage[]): string | null {
	const selected = selectedPracticeHistoryOf(messages);
	if (selected?.active) return null;
	const cleanCallIds = cleanToolCallIds(messages);
	for (let mi = messages.length - 1; mi >= 0; mi--) {
		const m = messages[mi]!;
		const role = (m as { role?: string }).role;
		if (role === "custom") {
			const marker = m as LhMarkerMessage;
			if (marker.customType === "problem-dismissed" || marker.customType === "selected-practice-dismissed") return null;
			continue;
		}
		if (role === "toolResult") {
			const result = m as ToolResultMessage & LhMessage;
			if (!result.isError && (result.lhPracticePose !== undefined || result.lhPracticeClose !== undefined)) {
				return null;
			}
			continue;
		}
		if (role === "assistant") {
			const assistant = m as AssistantMessage & { id: string };
			if (assistant.stopReason === "error" || assistant.stopReason === "aborted") continue;
			for (let bi = assistant.content.length - 1; bi >= 0; bi--) {
				const block = assistant.content[bi]!;
				if (block.type !== "toolCall") continue;
				if (block.name === PRACTICE_CONCLUDE_TOOL) {
					if (!cleanCallIds.has(block.id)) continue;
					const outcome = (block.arguments as { outcome?: unknown } | undefined)?.outcome;
					if (outcome === "dismissed") return null;
					if (typeof outcome !== "string" || !VALID_AMEND_OUTCOMES.has(outcome as ConcludeAmendment["outcome"])) {
						continue;
					}
					return block.id;
				}
				if (
					cleanCallIds.has(block.id) &&
					practiceProblemForCall(messages, {
						messageId: m.id,
						contentIndex: bi,
						toolCallId: block.id,
						toolName: block.name,
					}) !== null
				) {
					return null;
				}
			}
		}
	}
	return null;
}

/** Pure chronological fold of clean amend_conclude calls onto their targeted
 *  non-dismissed conclude call ids. Latest clean amendment wins; errored,
 *  dangling, aborted, invalid, dismissed-target, and orphan amendments are
 *  ignored (fail-closed). Optional liveExecutions folds mid-turn results
 *  before turn_end arrives. */
export function concludeAmendmentsOf(
	messages: readonly LhMessage[],
	liveExecutions?: ReadonlyMap<string, { isError: boolean; output?: unknown }>,
): Map<string, ConcludeAmendment> {
	const erroredConcludeIds = new Set<string>();
	const cleanConcludeIds = new Set<string>();
	const erroredAmendIds = new Set<string>();
	const cleanTargets = new Map<string, { targetConcludeCallId: string; timestamp?: number }>();

	for (const m of messages) {
		if ((m as { role?: string }).role !== "toolResult") continue;
		const result = m as ToolResultMessage;
		if (result.toolName === PRACTICE_CONCLUDE_TOOL) {
			if (result.isError === true) {
				erroredConcludeIds.add(result.toolCallId);
				cleanConcludeIds.delete(result.toolCallId);
			} else if (!erroredConcludeIds.has(result.toolCallId)) {
				cleanConcludeIds.add(result.toolCallId);
			}
		} else if (result.toolName === PRACTICE_AMEND_CONCLUDE_TOOL) {
			if (result.isError === true) {
				erroredAmendIds.add(result.toolCallId);
				cleanTargets.delete(result.toolCallId);
			} else if (!erroredAmendIds.has(result.toolCallId)) {
				const target = (result.details as { targetConcludeCallId?: unknown } | null | undefined)?.targetConcludeCallId;
				if (typeof target === "string" && target.trim().length > 0) {
					cleanTargets.set(result.toolCallId, {
						targetConcludeCallId: target.trim(),
						timestamp: result.timestamp,
					});
				}
			}
		}
	}

	if (liveExecutions) {
		for (const [toolCallId, exec] of liveExecutions) {
			if (exec.isError) continue;
			if (!erroredConcludeIds.has(toolCallId)) {
				cleanConcludeIds.add(toolCallId);
			}
			if (!erroredAmendIds.has(toolCallId) && !cleanTargets.has(toolCallId)) {
				const target = (exec.output as { targetConcludeCallId?: unknown } | null | undefined)?.targetConcludeCallId;
				if (typeof target === "string" && target.trim().length > 0) {
					cleanTargets.set(toolCallId, { targetConcludeCallId: target.trim() });
				}
			}
		}
	}

	// Pass 1b: valid non-dismissed clean conclude target allowlist.
	const validConcludeIds = new Set<string>();
	for (const m of messages) {
		if ((m as { role?: string }).role !== "assistant") continue;
		const assistant = m as AssistantMessage;
		if (assistant.stopReason === "error" || assistant.stopReason === "aborted") continue;
		for (const block of assistant.content) {
			if (block.type !== "toolCall" || block.name !== PRACTICE_CONCLUDE_TOOL) continue;
			if (!cleanConcludeIds.has(block.id)) continue;
			const outcome = (block.arguments as { outcome?: unknown } | undefined)?.outcome;
			if (typeof outcome !== "string" || outcome === "dismissed" || !VALID_AMEND_OUTCOMES.has(outcome as ConcludeAmendment["outcome"])) {
				continue;
			}
			validConcludeIds.add(block.id);
		}
	}

	// Pass 2: chronological forward fold — latest clean amendment wins.
	const amendments = new Map<string, ConcludeAmendment>();
	for (const m of messages) {
		if ((m as { role?: string }).role !== "assistant") continue;
		const assistant = m as AssistantMessage;
		if (assistant.stopReason === "error" || assistant.stopReason === "aborted") continue;
		for (const block of assistant.content) {
			if (block.type !== "toolCall" || block.name !== PRACTICE_AMEND_CONCLUDE_TOOL) continue;
			const clean = cleanTargets.get(block.id);
			if (!clean) continue;
			if (!validConcludeIds.has(clean.targetConcludeCallId)) continue;
			const rawArgs = block.arguments;
			if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) continue;
			const args = rawArgs as Record<string, unknown>;
			if (typeof args.outcome !== "string" || !VALID_AMEND_OUTCOMES.has(args.outcome as ConcludeAmendment["outcome"])) {
				continue;
			}
			const outcome = args.outcome as ConcludeAmendment["outcome"];
			const rawRung = typeof args.rung === "string" ? args.rung.trim() : null;
			const rung = rawRung && VALID_AMEND_RUNGS.has(rawRung as Exclude<ConcludeAmendment["rung"], null>)
				? (rawRung as Exclude<ConcludeAmendment["rung"], null>)
				: null;
			const rawMiss = typeof args.missClass === "string" ? args.missClass.trim() : null;
			const missClass = rawMiss && VALID_AMEND_MISS_CLASSES.has(rawMiss as Exclude<ConcludeAmendment["missClass"], null>)
				? (rawMiss as Exclude<ConcludeAmendment["missClass"], null>)
				: null;
			const retest = args.retest === true;
			const verdict = typeof args.verdict === "string" ? args.verdict : "";
			const reason = typeof args.reason === "string" ? args.reason.trim() : "";
			const prev = amendments.get(clean.targetConcludeCallId);
			amendments.set(clean.targetConcludeCallId, {
				outcome,
				verdict,
				rung,
				missClass,
				retest,
				reason,
				amendCallId: block.id,
				targetConcludeCallId: clean.targetConcludeCallId,
				timestamp: clean.timestamp ?? assistant.timestamp,
				amendmentCount: (prev?.amendmentCount ?? 0) + 1,
			});
		}
	}

	return amendments;
}

/** Is a problem-dismissal marker waiting for its conclude synthesis? The
 *  text/continue appends read this: the pair rides the user's next input
 *  (input-events). Newest-marker-wins scan: the first dismissal marker or
 *  conclude call from the end decides. */
export function pendingProblemDismissalOf(messages: readonly LhMessage[]): string | null {
	const cleanCallIds = cleanToolCallIds(messages);
	for (let mi = messages.length - 1; mi >= 0; mi--) {
		const m = messages[mi]!;
		const role = (m as { role?: string }).role;
		if (role === "custom") {
			const marker = m as LhMarkerMessage;
			if (marker.customType === "problem-dismissed") {
				return (marker.details as { problemCallId?: unknown }).problemCallId as string;
			}
			continue;
		}
		if (role === "assistant") {
			const assistant = m as AssistantMessage;
			for (let bi = assistant.content.length - 1; bi >= 0; bi--) {
				const block = assistant.content[bi]!;
				if (block.type !== "toolCall" && block.type !== "text") continue;
				if (block.type === "toolCall" && block.name === PRACTICE_CONCLUDE_TOOL) {
					if (cleanCallIds.has(block.id)) return null; // a CLEAN conclude settles it
					continue; // errored/dangling: it never happened
				}
				if (block.type === "toolCall" && cleanCallIds.has(block.id) && practiceProblemForCall(messages, {
					messageId: m.id, contentIndex: bi, toolCallId: block.id, toolName: block.name,
				})) return null; // any CLEAN native/plugin pose supersedes it
			}
			continue;
		}
	}
	return null;
}

// ─── the one model-facing seam (the agent's convertToLlm) ────────────────────

/** The ids of every toolResult in the tail (for the dangling-call scan). */
function resultIdsFrom(messages: readonly AgentMessage[]): Set<string> {
	const ids = new Set<string>();
	for (const m of messages) {
		if ((m as { role?: string }).role === "toolResult") {
			ids.add((m as ToolResultMessage).toolCallId);
		}
	}
	return ids;
}

function expandUserCitations(message: UserMessage): UserMessage {
	if (typeof message.content === "string") return { ...message, content: expandCitationsForModel(message.content) };
	return { ...message, content: message.content.map((block) => (block.type === "text" ? { ...block, text: expandCitationsForModel(block.text) } : block)) };
}

/**
 * AgentMessage[] → the provider wire (the agent's convertToLlm — required
 * by pi-agent-core's loop config, the ONE place model-facing decisions
 * live):
 *
 * - user / assistant / toolResult pass through VERBATIM — signatures,
 *   usage, provider stamps all native — minus our record-`id` field.
 * - markers flatten to a user message carrying their content (the
 *   canonical text single-sourced in core/contracts); plan blocks are
 *   UI-only and filtered.
 * - dangling calls from successfully generated assistant messages (for
 *   example, an unanswered question) get a synthesized interrupted result.
 *   Error/aborted generations do not: Pi drops those assistant messages,
 *   so manufacturing their results would leave orphan results on the wire.
 *
 * Contract (pi-agent-core): never throws — an unknown shape passes
 * through untouched rather than killing the loop.
 */
export function toLlmMessages(messages: readonly AgentMessage[]): Message[] {
	// THE COMPACTION CUT (owner round 14, 2026-10-05): the ACTIVE marker
	// (the newest — chained compactions rule last) names the first kept
	// message; everything before it is replaced by the marker's content
	// (header + summary) rendered ONCE, up top. All compaction markers
	// in the retained tail are then skipped, including older summaries
	// whose stored positions still lie after the cut. A cut naming a
	// missing id degrades honestly (everything renders — never throw).
	const lhMessages = messages as readonly LhMessage[];
	const active = activeCompactionOf(lhMessages);
	let start = 0;
	let head: Message | null = null;
	if (active) {
		const kept = keptIndexFor(lhMessages, active);
		if (kept > 0) {
			start = kept;
			head = {
				role: "user",
				content: [{ type: "text", text: active.content }],
				timestamp: active.timestamp,
			};
		}
	}
	// THE LEADING SYSTEM MESSAGE IS REQUEST CHROME, NEVER COMPACTABLE
	// PAYLOAD (the OpenRouter no-tools incident, owner 2026-10-05):
	// pi-agent-core's Agent seeds a SystemMessage carrying the system
	// prompt AND the tool declarations at state.messages[0]
	// (createInitialSystemMessage — "messages declare the provider-visible
	// loadout"). The record never persists it (ui-stream's settleWith
	// filters the role), so RECORD-path callers never see it — but the
	// Agent's convertToLlm DOES. The cut slices the RECORD's history;
	// when [0] is the chrome it must carry through AHEAD of the
	// compaction head, exactly as pi's own prepareRequest re-applies
	// context.systemPrompt + context.tools around its projection.
	const leading =
		(messages[0] as { role?: string } | undefined)?.role === "system" ? (messages[0] as Message) : null;
	const out: Message[] = [];
	if (leading) out.push(leading);
	if (head) out.push(head);
	for (let i = leading ? Math.max(start, 1) : start; i < messages.length; i++) {
		const m = messages[i]!;
		const role = (m as { role?: string }).role;
		if (role === "custom") {
			const marker = m as LhMarkerMessage;
			// UI-only markers: plan blocks, and problem dismissals (the
			// synthesized conclude pair carries the model's face). A selected
			// dismissal instead reaches the next request as its own plain event.
			// Empty side markers carry no model-facing exchange.
			if (marker.customType === "plan-block" || marker.customType === "problem-dismissed") continue;
			if (marker.customType === "side-question" && !marker.content) continue;
			// The head supersedes every compaction marker, not only its own
			// stored position. Without a resolved head, preserve the existing
			// full-history fallback, including the summary text.
			if (marker.customType === "compaction" && head !== null) continue;
			const problemSubmission = marker.customType === "plugin-problem-submission" ? readPluginProblemSubmission(marker.details) : null;
			out.push({
				role: "user",
				content: problemSubmission ? nativeAnswerContent(marker.content, { answer: problemSubmission.images?.submission, thinking: problemSubmission.images?.thinking })
					: [{ type: "text", text: marker.customType === "practice-thinking" || marker.customType === "side-question" ? expandCitationsForModel(marker.content) : marker.content }, ...(marker.customType === "practice-thinking"
						? (marker.details as { images?: ImageContent[] } | null)?.images ?? [] : [])],
				timestamp: marker.timestamp,
			});
			continue;
		}
		// Strip app-only id/CLI context metadata: the wire carries the native shape only.
		const { id: _id, cliContextWindow: _cliContextWindow, cliContextUsed: _cliContextUsed, lhQuestions: _lhQuestions, lhQuestionOccurrence: _lhQuestionOccurrence, lhPracticeTarget: _lhPracticeTarget, lhPracticePose: _lhPracticePose, lhPracticeClose: _lhPracticeClose,
			lhPracticeAttempt: _lhPracticeAttempt, lhPracticePoseAttempts: _lhPracticePoseAttempts, lhPracticeCloseAttempts: _lhPracticeCloseAttempts, ...native } = m as LhMessage;
		// Learner citations are links in the record; the wire carries them
		// expanded (core/citations.ts) — the one model-facing rewrite.
		out.push(role === "user" ? expandUserCitations(native as UserMessage) : (native as Message));
		// Repair unanswered calls from completed generations, not calls in
		// failed generations. Pi filters error/aborted assistants itself;
		// adding results for their unexecuted calls would leave orphans.
		if (role === "assistant") {
			const assistant = m as AssistantMessage;
			if (assistant.stopReason === "error" || assistant.stopReason === "aborted") continue;
			const calls = assistant.content.filter((b) => b.type === "toolCall");
			if (calls.length === 0) continue;
			const answered = resultIdsFrom(messages.slice(i + 1));
			for (const call of calls) {
				const contentIndex = assistant.content.indexOf(call);
				const annotation = readPluginQuestionMessageAnnotation(m, contentIndex);
				const occurrence = { messageId: (m as LhMessage).id, contentIndex, toolCallId: call.id, toolName: call.name };
				if (annotation.status === "absent" || annotation.status === "attempt" ? answered.has(call.id) : messages.slice(i + 1).some(result => pluginQuestionResultMatches(result as LhMessage, occurrence, annotation))) continue;
				out.push({
					role: "toolResult",
					toolCallId: call.id,
					toolName: call.name,
					content: [{ type: "text", text: INTERRUPTED_TEXT }],
					isError: false,
					timestamp: assistant.timestamp,
				});
			}
		}
	}
	return out;
}

// ─── native scans (the UIMessage-era pending/phase seams, natively) ──────────

/** Match host results to the exact occurrence. Neither a reused native id,
 * a temporary ack nor an arbitrary result grants answer authority. */
export function pluginQuestionResultMatches(
	message: LhMessage,
	occurrence: PluginQuestionOccurrence,
	annotation: PluginQuestionAnnotationRead,
): boolean {
	if (message.role !== "toolResult" || message.isError || message.toolCallId !== occurrence.toolCallId || message.toolName !== occurrence.toolName) return false;
	const cancellation = readPluginQuestionCancellation(message.details, annotation.status === "posed" ? annotation.snapshot : undefined);
	if (cancellation && samePluginQuestionOccurrence(cancellation.occurrence, occurrence)) {
		return annotation.status !== "unreadable" || !annotation.identity || cancellation.questionId === annotation.identity.questionId;
	}
	if (annotation.status !== "posed" || !message.lhQuestionOccurrence || !samePluginQuestionOccurrence(message.lhQuestionOccurrence, occurrence)) return false;
	return readPluginQuestionAnswer(message.details, annotation.snapshot) !== null;
}

export interface PluginQuestionCall {
	occurrence: PluginQuestionOccurrence;
	annotation: Exclude<PluginQuestionAnnotationRead, { status: "absent" }>;
	status: "answerable" | "unreadable" | "attempt" | "failed" | "streaming";
	/** Present only when canonical saved authority parsed successfully. */
	snapshot?: PluginSavedQuestionSnapshot;
}

/** Unresolved saved questions and visibility-only attempts, newest message
 * first and siblings in source order. Answered/cancelled occurrences are
 * omitted. Attempts (including failed ones) NEVER grant pending authority.
 * Unlike builtin history, saved plugin authority survives later assistants. */
const pluginQuestionHistory = new ImmutableReadCache<PluginQuestionCall[]>();
export function pluginQuestionCallsOf(messages: readonly LhMessage[]): PluginQuestionCall[] {
	return pluginQuestionHistory.read(messages, undefined, () => scanPluginQuestionCalls(messages));
}
function scanPluginQuestionCalls(messages: readonly LhMessage[]): PluginQuestionCall[] {
	const calls: PluginQuestionCall[] = [];
	for (let mi = messages.length - 1; mi >= 0; mi--) {
		const message = messages[mi]!;
		if (message.role !== "assistant") continue;
		for (const [contentIndex, block] of message.content.entries()) {
			if (block.type !== "toolCall") continue;
			const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
			if (annotation.status === "absent") continue;
			const occurrence = { messageId: message.id, contentIndex, toolCallId: block.id, toolName: block.name };
			if (messages.slice(mi + 1).some(result => pluginQuestionResultMatches(result, occurrence, annotation))) continue;
			const status = nativePoseBlocked(message, messages.slice(mi + 1)) ? "failed" : annotation.status === "posed" ? "answerable" : annotation.status === "unreadable" ? "unreadable"
				: message.stopReason === "error" || message.stopReason === "aborted" ? "failed"
				: message.stopReason === "pending" ? "streaming" : "attempt";
			calls.push({ occurrence, annotation, status, ...(annotation.status === "posed" ? { snapshot: annotation.snapshot } : {}) });
		}
	}
	return calls;
}

/** Saved authority only; no current registry/tool-name lookup or live ack. */
export function pendingPluginQuestionOf(messages: readonly LhMessage[]): PluginSavedQuestionSnapshot | undefined {
	return pluginQuestionCallsOf(messages).find(call => call.status === "answerable")?.snapshot;
}
export const danglingPluginQuestionOf = pendingPluginQuestionOf;

/** A host terminal error is bound to the exact AGY assistant occurrence,
 * never an arbitrary later assistant or an unrelated provider's question. */
function nativePoseErrorSnapshot(entry: LhMessage): boolean {
	return entry.role === "assistant" && entry.provider === ANTIGRAVITY_PROVIDER && entry.stopReason === "error" && (entry.errorMessage === ANTIGRAVITY_POSE_UNSYNCHRONIZED || entry.errorMessage === ANTIGRAVITY_POSE_METADATA_UNAVAILABLE);
}
export function nativePoseBlocked(message: LhMessage, tail: readonly LhMessage[]): boolean {
	return message.role === "assistant" && message.provider === ANTIGRAVITY_PROVIDER && tail.some(entry => nativePoseErrorSnapshot(entry) && entry.id === antigravityPoseErrorId(message.id));
}

/** Current learner-facing AGY poses that depend on native continuation.
 * Selected practice uses its saved acknowledgments instead of the native ref. */
export function nativePoseSources(messages: readonly LhMessage[]): (LhMessage & AssistantMessage)[] {
	if (!messages.some(message => message.role === "assistant" && message.provider === ANTIGRAVITY_PROVIDER)) return [];
	const problem = activeProblemCallOf(messages);
	const ids = new Set([
		...questionCallsOf(messages).filter(call => call.status === "answerable").map(call => call.messageId),
		...pluginQuestionCallsOf(messages).filter(call => call.status === "answerable" || call.status === "unreadable").map(call => call.occurrence.messageId),
		problem?.pluginProblem?.protocolVersion === 2 ? undefined : problem?.occurrence.messageId,
	]);
	return messages.filter((message): message is LhMessage & AssistantMessage => message.role === "assistant" && message.provider === ANTIGRAVITY_PROVIDER && ids.has(message.id));
}

/** The pending-question gate (findPendingToolCall's native twin): the
 *  NEWEST assistant message's FIRST answerable question-tool call with no
 *  result in the tail — never a failed generation or malformed fragment. */
export function danglingQuestionOf(
	messages: readonly LhMessage[],
): { toolCallId: string; tool: string; input: unknown } | null {
	const question = questionCallsOf(messages).find(call => call.status === "answerable");
	return question ? { toolCallId: question.toolCallId, tool: question.tool, input: question.input } : null;
}

/** Unique native call ids are stable even when a live message's local id is
 * replaced by its persisted stamp. Only colliding ids need an occurrence-
 * qualified draft/reset key; this never changes stored ids or the wire. */
export function nativeSubmissionDraftKey(messages: readonly LhMessage[], occurrence: Pick<PluginSubmissionOccurrence, "messageId" | "contentIndex" | "toolCallId">): string {
	let occurrences = 0;
	for (const message of messages) {
		// A streamed c_ assistant can temporarily coexist with its saved
		// copy during append-only adoption. New live calls are already
		// uniquified; only settled history establishes reuse.
		if (message.role !== "assistant" || message.id.startsWith("c_")) continue;
		for (const call of message.content) {
			if (call.type === "toolCall" && call.id === occurrence.toolCallId) occurrences++;
		}
	}
	return occurrences > 1 ? JSON.stringify([occurrence.messageId, occurrence.contentIndex, occurrence.toolCallId]) : occurrence.toolCallId;
}

/** The same authority, retaining native boundaries for the client dock. */
export function pendingQuestionOf(messages: readonly LhMessage[]): PendingQuestion | null {
	// turn_end includes the temporary questionResult acknowledgement. The
	// view ignores it too: it is NOT the learner's answer. Exclude it only
	// from client authority, leaving persisted/server result policy intact.
	const question = questionCallsOf(messages.filter(message => !isLiveQuestionPlaceholder(message))).find(call => call.status === "answerable");
	if (!question) return null;
	return {
		toolCallId: question.toolCallId, tool: question.tool, input: question.input,
		messageId: question.messageId, contentIndex: question.contentIndex,
		key: nativeSubmissionDraftKey(messages, question),
	};
}

/** Only the transient c_ result with the questionResult contract qualifies.
 * Real answers have details; errors/aborts remain resolving results. A saved
 * null result is not reinterpreted by this client-only compatibility seam. */
function isLiveQuestionPlaceholder(message: LhMessage): boolean {
	return message.role === "toolResult" && message.id.startsWith("c_") &&
		!message.isError && message.details === null &&
		(QUESTION_TOOLS as readonly string[]).includes(message.toolName);
}

export interface QuestionCall extends Omit<PendingQuestion, "key"> {
	status: "streaming" | "answerable" | "malformed" | "failed";
}

/** Newest native assistant only; siblings remain in call order. No result
 * alone is NOT proof of a posed question: failed generations never execute
 * their calls, and older records can contain truncated/unvalidated inputs. */
export function questionCallsOf(messages: readonly LhMessage[]): QuestionCall[] {
	for (let mi = messages.length - 1; mi >= 0; mi--) {
		const assistant = messages[mi]!;
		if (assistant.role !== "assistant") continue;
		// A host error closes only the historical native pose it names. It
		// must not suppress an unrelated newer assistant's question.
		if (nativePoseErrorSnapshot(assistant) && messages.slice(0, mi).some(owner => nativePoseBlocked(owner, [assistant]))) continue;
		const answered = resultIdsFrom(messages.slice(mi + 1));
		const calls: QuestionCall[] = [];
		for (const [contentIndex, block] of assistant.content.entries()) {
			if (block.type !== "toolCall" || !(QUESTION_TOOLS as readonly string[]).includes(block.name) || answered.has(block.id)) continue;
			if (readPluginQuestionMessageAnnotation(assistant, contentIndex).status !== "absent") continue;
			const status = nativePoseBlocked(assistant, messages.slice(mi + 1)) || assistant.stopReason === "error" || assistant.stopReason === "aborted" ? "failed"
				: assistant.stopReason === "pending" ? "streaming"
				: assistant.stopReason === "length" || block.argumentsError || !parseQuestionInput(block.name, block.arguments) ? "malformed"
				: "answerable";
			calls.push({ toolCallId: block.id, tool: block.name, input: block.arguments,
				messageId: assistant.id, contentIndex, status });
		}
		return calls; // never revive older calls, even when this message has none
	}
	return [];
}

/** Background wakes must still wait for an explicit learner action when a
 * question is unusable. Releasing the composer is not permission to retry. */
export function hasUnresolvedQuestion(messages: readonly LhMessage[]): boolean {
	return questionCallsOf(messages).length > 0 || pluginQuestionCallsOf(messages).some(call => call.status === "answerable" || call.status === "unreadable");
}

/** Client placeholders are loop acknowledgements, not learner answers. */
export function malformedQuestionsOf(messages: readonly LhMessage[]): QuestionCall[] {
	return questionCallsOf(messages.filter(message => !isLiveQuestionPlaceholder(message))).filter(call => call.status === "malformed");
}

/** Successful probe_done result MESSAGE ids, in transcript order. A call
 *  from a failed/aborted generation grants no completion authority. Its
 *  later result must match both call id and tool name, must not be an
 *  error, and must not explicitly refuse with details.ok:false. Older
 *  clean acknowledgments without ok:true still count. No history changes. */
export function probeDoneResultIds(messages: readonly LhMessage[]): Set<string> {
	const calls = new Set<string>();
	const results = new Set<string>();
	for (const m of messages) {
		if (m.role === "assistant") {
			if (m.stopReason === "error" || m.stopReason === "aborted") continue;
			for (const block of m.content) {
				if (block.type === "toolCall" && block.name === "probe_done") calls.add(block.id);
			}
		} else if (
			m.role === "toolResult" && m.toolName === "probe_done" &&
			calls.has(m.toolCallId) && !m.isError &&
			(m.details as { ok?: unknown } | null | undefined)?.ok !== false
		) {
			results.add(m.id);
		}
	}
	return results;
}

/** The probe→teach construction seam (chat-handler and the tool guard):
 *  only a concluded call plus a matching successful result means teach. */
export function hasProbeDone(messages: readonly LhMessage[]): boolean {
	return probeDoneResultIds(messages).size > 0;
}

/** Every toolResult id in the record — answer-event validation (the call
 *  must be a DANGLING question call, not an already-answered one). */
export function answeredCallIds(messages: readonly LhMessage[]): Set<string> {
	return resultIdsFrom(messages);
}

// ─── the continuation fold (Wave D: the SDK's
//     lastAssistantMessageIsCompleteWithToolCalls, natively) ──────────────────

/**
 * Does the record END on un-consumed tool results — a turn that stopped
 * after its tools ran (a job dispatch's ack, an aborted answer turn),
 * leaving the agent owing a continuation? This is the mount/sync
 * continuation seam's gate (chat.tsx): when true and nothing runs, the
 * client sends {type:"continue"} and the teacher picks up from the record.
 *
 * The pre-Wave-D client asked the SDK's
 * lastAssistantMessageIsCompleteWithToolCalls (last view message is
 * assistant; its last step's tool calls all output-available or
 * output-error; at least one). The native fold over the record: the last
 * message is a toolResult, and the results' OWNING assistant message has
 * at least one call, ALL of them answered (a dangling question — the
 * dock's domain — fails the all-answered rule and never fires a turn,
 * exactly as the SDK's every(output-available) did).
 */
/** Is this record message a user-dismissed question result? The full
 *  answer rides the toolResult's `details` (newAnswerResult) — the
 *  dismissal pause and the continuation fold both read it. */
function isDismissedResult(m: LhMessage): boolean {
	if ((m as { role?: string }).role !== "toolResult") return false;
	const details = (m as { details?: unknown }).details as { dismissed?: unknown } | undefined;
	return details?.dismissed === true || readPluginQuestionCancellation((m as ToolResultMessage).details) !== null;
}

/** The dismissal pause (owner design 2026-10-03, "A2"): the record ends
 *  in user dismissal — the session waits for the USER. While paused,
 *  nothing auto-wakes: the continuation fold demands nothing (below) and
 *  the wake pipeline holds job deliveries in the steer queue until the
 *  next send. Derived from the tail — no latch to persist or clear; any
 *  user message flips it off by changing the record. */
export function endsInDismissal(record: readonly LhMessage[]): boolean {
	const messages = tailIgnoringNeutralMarkers(record);
	const last = messages[messages.length - 1];
	return last !== undefined && (isDismissedResult(last) || (last.role === "custom" && last.customType === "selected-practice-dismissed" &&
		selectedPracticeHistoryOf(messages)?.dismissals.has(messages.length - 1) === true));
}

/** The recovery click authorizes its immediate replacement turn, not an
 * automatic restart if only the write-ahead error results survived. No new
 * stored latch: explicit input or replacement output changes this tail. */
export function endsInQuestionRecovery(record: readonly LhMessage[]): boolean {
	const messages = tailIgnoringNeutralMarkers(record);
	const last = messages[messages.length - 1];
	return last?.role === "toolResult" && last.isError &&
		(last.details as { questionRecovery?: unknown } | null)?.questionRecovery === true;
}

export type RequestCause = "foreground" | "background";
export type ReconstructedCause = RequestCause | "ambiguous";
export type NativeInputCause = "learner" | "automatic" | "neutral" | "unrecognizable";
/** Native causes only: flattened user roles, IDs' prefixes and prose confer no permission. */
export function nativeInputCause(message: AgentMessage, history: readonly AgentMessage[]): NativeInputCause {
	if (message.role === "user") return "learner";
	if (message.role === "system" || message.role === "assistant") return "neutral";
	if (message.role === "custom") {
		if (["probe-handoff", "subagent-steer", "subagent-abort"].includes(message.customType)) return "automatic";
		if (["practice-thinking", "plugin-problem-submission", "practice-next"].includes(message.customType)) return "learner";
		return ["graph-context", "plan-block", "problem-dismissed", "selected-practice-dismissed", "compaction", "side-question", "side-question-told"].includes(message.customType) ? "neutral" : "unrecognizable";
	}
	if (message.role === "toolResult") {
		const pluginAnswer = readPluginQuestionAnswer(message.details);
		if (pluginAnswer) {
			return pluginQuestionCallsOf(history as readonly LhMessage[]).some(call => call.annotation.status === "posed" && pluginQuestionResultMatches(message as LhMessage, call.occurrence, call.annotation)) ? "learner" : "unrecognizable";
		}
		if (readPluginQuestionCancellation(message.details)) return "neutral";
		if (message.isError && (message.details as { questionRecovery?: unknown } | null)?.questionRecovery === true) {
			return questionCallsOf(history as readonly LhMessage[]).some(call => call.status === "malformed" && call.toolCallId === message.toolCallId && call.tool === message.toolName) ? "learner" : "unrecognizable";
		}
		if (!(QUESTION_TOOLS as readonly string[]).includes(message.toolName) || message.isError || message.details == null || (message.details as { dismissed?: boolean }).dismissed) return "neutral";
		const details = message.details as Partial<QuestionAnswerData>;
		if (!["quiz", "ask", "explain"].includes(details.kind ?? "") || typeof details.questionText !== "string" || typeof details.dontKnow !== "boolean" || !Array.isArray(details.answers) || typeof details.answeredAt !== "string") return "unrecognizable";
		const calls = history.flatMap((m) => m.role === "assistant" ? m.content.filter((b) => b.type === "toolCall" && b.id === message.toolCallId) : []);
		return calls.length === 1 && calls[0]?.type === "toolCall" && calls[0].name === message.toolName ? "learner" : "unrecognizable";
	}
	return "unrecognizable";
}
/** Full persisted native record, including pre-compaction causes. Never guessed foreground. */
export function reconstructRequestCause(messages: readonly LhMessage[]): ReconstructedCause {
	let inherited: ReconstructedCause = "ambiguous";
	let triggers: NativeInputCause[] = [];
	const seen = new Map<string, string>();
	const history: AgentMessage[] = [];
	const resolve = (): ReconstructedCause => {
		if (triggers.includes("unrecognizable")) return "ambiguous";
		const lastLearner = triggers.lastIndexOf("learner"), lastAutomatic = triggers.lastIndexOf("automatic");
		if (lastLearner < 0 && lastAutomatic < 0) return inherited;
		if (lastAutomatic < 0) return "foreground";
		if (lastLearner < lastAutomatic) return "background";
		return "ambiguous";
	};
	for (const message of messages) {
		const cause = nativeInputCause(message, history);
		const id = (message as { id?: string }).id;
		if (id) {
			const value = JSON.stringify(message);
			if (seen.has(id)) { if (seen.get(id) !== value) triggers.push("unrecognizable"); continue; }
			seen.set(id, value);
		} else if (cause !== "neutral") triggers.push("unrecognizable");
		if (message.role === "assistant" && !(message.provider === "synthetic" && message.api === "faux" && message.model === "synthetic-conclude" && message.content.some((b) => b.type === "toolCall" && b.name === "conclude" && b.arguments?.outcome === "dismissed"))) {
			inherited = resolve(); triggers = [];
		} else if (cause !== "neutral") triggers.push(cause);
		history.push(message);
	}
	return resolve();
}

// The trailing results batch (contiguous modulo neutral record markers such as
// compaction dividers, UI-only plan blocks, and closed side-question notes).
function trailingToolResultStart(messages: readonly LhMessage[]): number | undefined {
	if (messages.at(-1)?.role !== "toolResult") return undefined;
	let start = messages.length - 1;
	while (start > 0 && (messages[start - 1]?.role === "toolResult" || isNeutralTailMarker(messages[start - 1]))) {
		start--;
	}
	return start;
}

/** A clean conclusion at the tail owes the server's handoff, not an
 * automatic client continuation. A later learner answer still owes its
 * reaction, and a delivered handoff or subsequent turn ends this tail. */
export function probeHandoffOwed(record: readonly LhMessage[]): boolean {
	const messages = tailIgnoringNeutralMarkers(record);
	const start = trailingToolResultStart(messages);
	if (start === undefined || messages[start - 1]?.role !== "assistant") return false;
	const concludedIds = probeDoneResultIds(messages.slice(start - 1));
	if (!concludedIds.size) return false;
	const concludedAt = messages.findLastIndex(message => concludedIds.has(message.id));
	return !messages.slice(concludedAt + 1).some((message, index) =>
		nativeInputCause(message, messages.slice(0, concludedAt + 1 + index)) === "learner");
}

export function needsContinuation(record: readonly LhMessage[]): boolean {
	const messages = tailIgnoringNeutralMarkers(record);
	if (pluginQuestionCallsOf(messages).some(call => call.status === "answerable" || call.status === "unreadable")) return false;
	const start = trailingToolResultStart(messages);
	if (start === undefined) return false;
	// The dismissal rule (A2 + owner ruling 2026-10-03, round-1 incident):
	// the batch's LAST resolution decides. Ending on a dismissal = the
	// user signaled STOP — no wake, no reaction owed now; the answers'
	// reactions ride the user's next plain message. Ending on a real
	// answer = the reaction is owed. One law with the pump's pause
	// (endsInDismissal reads the same last result), so continuation,
	// delivery-holding, and the pause can never disagree.
	if (isDismissedResult(messages[messages.length - 1]!) || endsInQuestionRecovery(messages)) {
		return false;
	}
	const owner = messages[start - 1];
	if (!owner || (owner as { role?: string }).role !== "assistant") return false;
	const content = (owner as { content?: unknown }).content;
	if (!Array.isArray(content)) return false;
	const results = messages.slice(start).filter((m): m is LhMessage & ToolResultMessage => m.role === "toolResult");
	if (probeHandoffOwed(messages)) return false;
	// PRACTICE (owner design, 2026-10-04): a batch acking a problem POSE
	// owes nothing — terminate:true ended that turn DELIBERATELY (the
	// learner's next thinking submission is the next turn), and unlike a
	// question's placeholder this ack PERSISTS (the model reads its own
	// "Problem posed" result later). Without this fold a reload after a
	// pose would wake a phantom continuation turn.
	const posedProblem = results.some(
		(m) => !m.isError && ((m.toolName === PRACTICE_PROBLEM_TOOL && m.details == null) ||
			(content as AssistantMessage["content"]).some((call, contentIndex) => call.type === "toolCall" && call.id === m.toolCallId && call.name === m.toolName &&
				!!pluginProblemForCall(messages, { messageId: owner.id, contentIndex, toolCallId: call.id, toolName: call.name }))),
	);
	if (posedProblem) return false;
	const answered = new Set(results.map((m) => m.toolCallId));
	const calls = (content as Array<{ type?: string; id?: string; name?: string }>).filter(
		(b) => b.type === "toolCall" && typeof b.id === "string",
	);
	return calls.length > 0 && calls.every((b) => {
		const contentIndex = content.indexOf(b);
		const annotation = readPluginQuestionMessageAnnotation(owner, contentIndex);
		return annotation.status === "absent" || annotation.status === "attempt" ? answered.has(b.id!) : results.some(result => pluginQuestionResultMatches(result as LhMessage, {
			messageId: owner.id, contentIndex, toolCallId: b.id!, toolName: b.name!,
		}, annotation));
	});
}
