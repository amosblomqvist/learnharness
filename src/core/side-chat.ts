/**
 * SIDE QUESTIONS: #487's durable threads and quoted visible-lesson model
 * context, combined with #451's shared floating companion and selection.
 *
 * One explanation and its associated question share a tool-less helper
 * conversation. UI history lives in `ChatRecord.sideChats`; main requests
 * append every thread's newly observed exchanges to native history. Published
 * text never changes; later replies and continuations arrive as new entries.
 *
 * This module is the pure half: input validation, thread lookup, and the
 * side model's view of the lesson. The lesson is handed over as a QUOTED
 * DOCUMENT inside the first user turn, never as the model's own history —
 * a forked transcript reads the teacher's words as its own and gets
 * role-confused (the 2026-09-27 side-chat ideation finding).
 *
 * SPOILER RULE (owner, 2026-11-02): the open check (an answerable question
 * call with no result) and the active practice problem appear WITHOUT their
 * hidden half — no answer key, explanation, committed answer or model
 * solution. Answered checks and concluded problems appear in full.
 *
 * Browser-safe: pure logic + types, no node builtins.
 */

import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { ChatRecord, SideChatAnchor, SideChatMessage, SideChatThread } from "./contracts/chat.ts";
import { isSubagentFailure, type DemoResult, type VisualResult } from "./contracts/jobs.ts";
import type { LhMarkerMessage, LhMessage } from "./native-messages.ts";
import type { LhViewMessage, LhViewPart } from "./view.ts";
import {
	activeProblemOf,
	failedOutputCallIds,
	newMessageId,
	nativePoseBlocked,
	PRACTICE_CONCLUDE_TOOL,
	PRACTICE_PROBLEM_TOOL,
	questionCallsOf,
	pluginQuestionResultMatches, selectedPracticeHistoryOf, isSelectedPracticeSubmission,
	SEND_TO_USER_TOOL,
	sendToUserText,
	userFacingTextOf,
} from "./native-messages.ts";
import { activeCompactionOf, keptIndexFor } from "./compaction.ts";
import { randomHex } from "./random-id.ts";
import { citationsToReadableText, collectCitations } from "./citations.ts";
import { messageMarkdown } from "./session-markdown.ts";
import { answeredOptionLetters } from "./answer-presentation.ts";
import { displayedOptionLetter, questionDisplayOptions, type QuestionAnswerData } from "./question-core.ts";
import { QUESTION_TOOLS, toolQuestionKind } from "./pending.ts";
import { parseQuestionInput } from "./tool-parts.ts";
import { readPluginQuestionMessageAnnotation, readPluginQuestionAnswer, readPluginQuestionCancellation, pluginQuestionNeedsReveal } from "./plugin-questions.ts";
import { pluginProblemForCall, readPluginProblemSubmission } from "./plugin-problems.ts";

// ─── shared segment identity and main-agent history ──────────────────────────

/** One explanation and its check share a thread. Native assistant steps and
 * tool traffic do not create new segments; a real learner input does. Side
 * conversation markers are neutral and never split their own source segment. */
/** Saved occurrence authority, never a current plugin/tool-name guess. This
 * also prevents reused native IDs and unauthenticated results from splitting
 * the helper conversation or supplying another question's Thinking. */
function sidePluginQuestions(messages: readonly LhMessage[]) {
	return messages.flatMap((message, messageIndex) => message.role !== "assistant" ? [] : message.content.flatMap((block, contentIndex) => {
		if (block.type !== "toolCall") return [];
		const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
		if (annotation.status === "absent") return [];
		const occurrence = { messageId: message.id, contentIndex, toolCallId: block.id, toolName: block.name };
		const result = messages.slice(messageIndex + 1).find(result => pluginQuestionResultMatches(result, occurrence, annotation));
		return [{ annotation, occurrence, result, blocked: nativePoseBlocked(message, messages.slice(messageIndex + 1)) }];
	}));
}

/** Only a submission of the then-active saved plugin problem supplies common
 * Thinking. Opaque payload/submission/processing data is never rendered. */
function sidePluginSubmission(messages: readonly LhMessage[], index: number, selectedPractice: ReturnType<typeof selectedPracticeHistoryOf>) {
	const message = messages[index]!;
	if (message.role !== "custom" || message.customType !== "plugin-problem-submission") return null;
	if (isSelectedPracticeSubmission(message, selectedPractice)) return selectedPractice?.admittedAttempts.get(index)?.data ?? null;
	const submission = readPluginProblemSubmission(message.details);
	if (!submission) return null;
	const problem = activeProblemOf(messages.slice(0, index))?.pluginProblem;
	return problem && submission.problemId === problem.problemId && submission.pluginId === problem.pluginId &&
		submission.typeId === problem.typeId && submission.contractVersion === problem.contractVersion ? submission : null;
}

function scanSideSegments(messages: readonly LhMessage[]) {
	const pluginResults = new Set(sidePluginQuestions(messages).flatMap(question => question.result ? [question.result] : []));
	const selectedPractice = selectedPracticeHistoryOf(messages);
	let segment: string | null = null;
	const byMessage = new Map<string, string | null>();
	for (const [index, message] of messages.entries()) {
		if (message.role === "user" || pluginResults.has(message) || sidePluginSubmission(messages, index, selectedPractice) || (message.role === "toolResult" &&
			(QUESTION_TOOLS as readonly string[]).includes(message.toolName) && !message.isError) ||
			(message.role === "custom" && ["practice-thinking", "practice-next"].includes(message.customType))) {
			segment = null;
		} else if (message.role === "assistant") {
			segment ??= message.id;
		}
		byMessage.set(message.id, segment);
	}
	return { byMessage, current: segment };
}
export function sideSegmentId(messages: readonly LhMessage[], sourceMessageId?: string): string | null {
	const segments = scanSideSegments(messages);
	return sourceMessageId ? segments.byMessage.get(sourceMessageId) ?? null : segments.current;
}

/** Collect all user-facing assistant prose across every message belonging to
 * `segmentId`, bounded to `SIDE_QUOTE_MAX_CHARS`. Falls back to the placeholder
 * only when the entire segment contains no visible prose. */
export function sideSegmentProse(
	messages: readonly LhMessage[],
	segmentId: string,
	failedOutputs: ReadonlySet<string> = failedOutputCallIds(messages),
): string {
	const { byMessage } = scanSideSegments(messages);
	const chunks: string[] = [];
	for (const message of messages) {
		if (message.role !== "assistant" || byMessage.get(message.id) !== segmentId) continue;
		for (const text of userFacingTextOf(message.content, failedOutputs)) {
			const trimmed = text.trim();
			if (trimmed) chunks.push(trimmed);
		}
	}
	return chunks.join("\n\n").slice(0, SIDE_QUOTE_MAX_CHARS) || "This teaching segment and its associated question.";
}

/** Native answer results do not break the continuous assistant view group.
 * Put one quiet entry at each segment boundary within that group, not merely
 * one at the group's end. The final entry is keyed by parts.length. */
export function sideEntryPoints(messages: readonly LhMessage[], view: readonly LhViewMessage[]): ReadonlyMap<string, ReadonlyMap<number, string>> {
	const { byMessage } = scanSideSegments(messages);
	const forParts = (parts: readonly LhViewPart[]) => {
		const entries = new Map<number, string>();
		let source: string | null = null;
		let visible = false;
		for (const [index, part] of parts.entries()) {
			if (part.type === "step-start") {
				const next = byMessage.get(part.sourceMessageId ?? "") ?? null;
				if (next !== source) {
					if (source && visible && !source.startsWith("c_")) entries.set(index, source);
					source = next; visible = false;
				}
			}
			visible ||= (part.type === "text" && !!part.text?.trim()) || !!part.pluginQuestion || !!part.pluginProblem || !!part.selectedProblem || !!part.pluginConclusion || part.type === "tool-problem" ||
				(part.type.startsWith("tool-") && (QUESTION_TOOLS as readonly string[]).includes(part.type.slice(5)));
		}
		if (source && visible && !source.startsWith("c_")) entries.set(parts.length, source);
		return entries;
	};
	return new Map(view.filter((message) => message.role === "assistant").map((message) => [message.id, forParts(message.parts)]));
}

function replyState(message: SideChatMessage): string {
	return message.pending ? "pending" : message.stopped ? "stopped" : message.error !== undefined ? "failed" : "complete";
}

/** Delivery watermarks live IN immutable native entries, not in a mutable
 * UI-thread cutoff. Recording text and its watermark is therefore one atomic
 * write. Full native history survives compaction, so these stay recoverable.
 * Legacy one-shot markers seed the same ledger without rewriting them. */
function sideDeliveryLedger(messages: readonly LhMessage[]) {
	const delivered = new Map<string, Map<string, SideChatMessage>>();
	const revisions = new Map<string, number>();
	for (const message of messages) {
		if (message.role !== "custom" || message.customType !== "side-question" || !message.details || typeof message.details !== "object") continue;
		const details = message.details as { threadId?: unknown; updates?: unknown; snapshot?: unknown };
		if (typeof details.threadId !== "string") continue;
		const updates = details.updates ?? details.snapshot;
		if (!Array.isArray(updates)) continue;
		const thread = delivered.get(details.threadId) ?? new Map<string, SideChatMessage>();
		for (const update of updates) {
			if (!update || typeof update.id !== "string" || typeof update.text !== "string" || !["user", "assistant"].includes(update.role)) continue;
			const { append, ...entry } = update as SideChatMessage & { append?: boolean };
			thread.set(entry.id, { ...entry, text: append ? (thread.get(entry.id)?.text ?? "") + entry.text : entry.text });
		}
		delivered.set(details.threadId, thread);
		revisions.set(details.threadId, (revisions.get(details.threadId) ?? 0) + 1);
	}
	return { delivered, revisions };
}

/** Capture only new raw text/status from ALL side conversations. The caller
 * supplies current helper snapshots, including in-flight text, at a main
 * model-request or dismissal boundary. No helper completion waits and no changes to prior entries.
 * `after` includes newly appended tool results, keeping their adjacency. */
export function sideConversationEntries(record: Pick<ChatRecord, "messages" | "sideChats">, after: readonly LhMessage[] = record.messages): LhMarkerMessage[] {
	const { delivered, revisions } = sideDeliveryLedger(after);
	const present = new Set(after.map((message) => message.id));
	const changes: { threadId: string; message: SideChatMessage; previous?: SideChatMessage }[] = [];
	for (const thread of record.sideChats ?? []) {
		const previous = delivered.get(thread.id);
		const current = new Set(thread.messages.map((message) => message.id));
		for (const message of thread.messages) {
			const old = previous?.get(message.id);
			if (!old || old.text !== message.text || replyState(old) !== replyState(message)) changes.push({ threadId: thread.id, message, previous: old });
		}
		// An already-published partial may outlive its ephemeral run after a
		// restart/save failure. Mark it incomplete once; never silently drop it.
		for (const old of previous?.values() ?? []) {
			if (old.pending && !current.has(old.id)) changes.push({ threadId: thread.id, previous: old,
				message: { ...old, pending: false, error: "Reply interrupted before completion", at: new Date().toISOString() } });
		}
	}
	changes.sort((a, b) => (Date.parse(a.message.at) || 0) - (Date.parse(b.message.at) || 0));
	return changes.map(({ threadId, message, previous }) => {
		let revision = (revisions.get(threadId) ?? 0) + 1;
		let id = `exchange_${threadId}_update_${revision}`;
		while (present.has(id)) id = `exchange_${threadId}_update_${++revision}`;
		present.add(id); revisions.set(threadId, revision);
		const extendsPrevious = previous && message.text.startsWith(previous.text);
		const text = !previous ? message.text : extendsPrevious ? message.text.slice(previous.text.length) : message.text;
		const label = message.role === "user" ? "Learner" : "Helper";
		const kind = !previous ? "" : previous.text === message.text ? " (reply status update)" : extendsPrevious ? " (continued reply)" : " (updated wording of the earlier reply)";
		const quoted = !previous ? (message.quotes ?? []).map((quote) => `Quoted tutor passage:\n${quote}`).join("\n\n") : "";
		const status = message.pending ? "\n[This helper reply is still generating; later text will arrive in a subsequent update.]" :
			message.stopped ? "\n[The learner stopped this helper reply; it is incomplete.]" :
			message.error !== undefined ? "\n[This helper reply failed or was interrupted; any recorded text is incomplete.]" :
			previous?.pending ? "\n[This helper reply is now complete.]" : "";
		return {
			id, role: "custom", customType: "side-question",
			content: `Recorded learner–helper conversation update\nConversation: ${threadId}\n\n${quoted ? `${quoted}\n\n` : ""}${label}${kind}:\n${text}${status}\n\nEnd of recorded learner–helper conversation update.`,
			// Store only the new suffix in the ledger too, not a growing full
			// reply copy on every request. Old snapshot entries still decode.
			details: { threadId, updates: [{ ...message, text, append: extendsPrevious === true }] }, display: false, timestamp: Date.parse(message.at) || 0,
		};
	});
}

// ─── limits ──────────────────────────────────────────────────────────────────

/** The longest question the route accepts (characters). */
export const SIDE_QUESTION_MAX_CHARS = 8_000;
/** At most this many attached quotes per question. */
export const SIDE_QUOTES_MAX = 5;
/** Each attached quote / anchor block is clipped to this many characters. */
export const SIDE_QUOTE_MAX_CHARS = 4_000;

// ─── input ───────────────────────────────────────────────────────────────────

export class SideChatInputError extends Error {}

/** One ask: a follow-up in an existing thread (threadId) OR the first
 *  question of a new thread (anchor) — or a RETRY of a thread's failed
 *  last answer (threadId + retry, no text). */
export interface SideAskInput {
	threadId?: string;
	anchor?: SideChatAnchor;
	text: string;
	quotes: string[];
	quoteCitations?: string[];
	retry?: boolean;
	/** Stable across an uncertain POST retry: never generate twice for one ask. */
	requestId?: string;
	/** Current unsubmitted working; reference context, not a submitted answer. */
	working?: string;
}

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

function clipExact(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const SHOW_IMAGE_TOOL = "show_image";
const VISUAL_BLOCK_MAX_CHARS = 1_200;
const PRIOR_SIDE_MAX_EXCHANGES = 4;
const PRIOR_SIDE_MAX_CHARS = 1_500;

function imageBasename(rawPath: string): string {
	const trimmed = rawPath.trim().replace(/[\\/]+$/, "");
	if (!trimmed) return "";
	const base = trimmed.split(/[\\/]/).at(-1)?.trim() ?? "";
	if (!base || base.endsWith(":")) return "";
	return base;
}

function showImageMarkdown(details: unknown): string | null {
	if (!details || typeof details !== "object") return null;
	const d = details as { path?: unknown; caption?: unknown };
	const basename = typeof d.path === "string" ? imageBasename(d.path) : "";
	const caption = typeof d.caption === "string" ? d.caption.trim() : "";
	const label = [basename, caption].filter(Boolean).join(" — ");
	return label ? `[Image shown to learner: ${label}]` : null;
}

function visualSteerMarkdown(details: unknown): string | null {
	if (!details || typeof details !== "object") return null;
	const d = details as { kind?: unknown; aborted?: unknown; failure?: unknown; result?: unknown };
	if (d.kind !== "visual" && d.kind !== "demo") return null;
	if (d.aborted || d.failure) return null;
	if (!d.result || typeof d.result !== "object") return null;
	if (isSubagentFailure(d.kind, d.result as DemoResult | VisualResult)) return null;
	if (d.kind === "demo") {
		const res = d.result as Partial<DemoResult>;
		const title = typeof res.title === "string" ? res.title.trim() : "";
		const notes = typeof res.notes === "string" ? res.notes.trim() : "";
		const heading = title ? `### Interactive demo shown to learner: ${title}` : "### Interactive demo shown to learner";
		return clipExact(notes ? `${heading}\n\n${notes}` : heading, VISUAL_BLOCK_MAX_CHARS);
	}
	const res = d.result as Partial<VisualResult>;
	const notes = typeof res.notes === "string" ? res.notes.trim() : "";
	const heading = res.image ? "### Annotated image shown to learner" : "### Figure shown to learner";
	return clipExact(notes ? `${heading}\n\n${notes}` : heading, VISUAL_BLOCK_MAX_CHARS);
}

/** Validate the anchor shape; the server separately checks it points at
 *  real teacher prose in the record. */
export function parseSideAnchor(raw: unknown): SideChatAnchor {
	if (!raw || typeof raw !== "object") throw new SideChatInputError("anchor must be an object");
	const a = raw as Record<string, unknown>;
	if (typeof a.messageId !== "string" || !ID_RE.test(a.messageId)) throw new SideChatInputError("anchor.messageId is invalid");
	if (typeof a.partId !== "string" || !a.partId.startsWith(`${a.messageId}-t`)) throw new SideChatInputError("anchor.partId must belong to anchor.messageId");
	if (typeof a.blockIndex !== "number" || !Number.isSafeInteger(a.blockIndex) || a.blockIndex < 0) {
		throw new SideChatInputError("anchor.blockIndex must be a non-negative integer");
	}
	if (typeof a.blockText !== "string" || !a.blockText.trim()) throw new SideChatInputError("anchor.blockText must be non-empty");
	return {
		messageId: a.messageId,
		partId: a.partId,
		blockIndex: a.blockIndex,
		blockText: clip(a.blockText, SIDE_QUOTE_MAX_CHARS),
	};
}

/** Parse the ask route's body. Throws SideChatInputError on bad shapes. */
export function parseSideAskInput(raw: unknown): SideAskInput {
	if (!raw || typeof raw !== "object") throw new SideChatInputError("body must be an object");
	const body = raw as Record<string, unknown>;
	if (body.requestId !== undefined && (typeof body.requestId !== "string" || !ID_RE.test(body.requestId))) throw new SideChatInputError("requestId is invalid");
	if (body.working !== undefined && (typeof body.working !== "string" || body.working.length > SIDE_QUESTION_MAX_CHARS)) throw new SideChatInputError("working is invalid or too long");
	const extra = { ...(typeof body.requestId === "string" ? { requestId: body.requestId } : {}), ...(typeof body.working === "string" ? { working: body.working } : {}) };
	if (body.retry === true) {
		if (typeof body.threadId !== "string" || !ID_RE.test(body.threadId)) throw new SideChatInputError("retry needs a valid threadId");
		return { threadId: body.threadId, text: "", quotes: [], retry: true, ...extra };
	}
	const text = typeof body.text === "string" ? body.text.trim() : "";
	if (!text) throw new SideChatInputError("text must be a non-empty string");
	if (text.length > SIDE_QUESTION_MAX_CHARS) throw new SideChatInputError(`text exceeds ${SIDE_QUESTION_MAX_CHARS} characters`);
	const quotesRaw = body.quotes ?? [];
	if (!Array.isArray(quotesRaw) || quotesRaw.some((q) => typeof q !== "string")) {
		throw new SideChatInputError("quotes must be an array of strings");
	}
	const quotes = (quotesRaw as string[]).map((q) => q.trim()).filter(Boolean);
	if (quotes.length > SIDE_QUOTES_MAX) throw new SideChatInputError(`at most ${SIDE_QUOTES_MAX} quotes per question`);
	const quoteCitations = body.quoteCitations;
	if (quoteCitations !== undefined) {
		if (!Array.isArray(quoteCitations) || quoteCitations.length !== quotes.length || quotes.length !== quotesRaw.length) throw new SideChatInputError("quoteCitations must match the quotes");
		for (const [index, value] of quoteCitations.entries()) {
			const citation = typeof value === "string" && value.length <= 128_000 ? collectCitations(value) : [];
			if (citation.length !== 1 || citation[0]!.source !== value || citation[0]!.citation.text.trim() !== clip(quotes[index]!, SIDE_QUOTE_MAX_CHARS)) throw new SideChatInputError("quote citation is invalid or does not match its passage");
		}
	}
	const references = quoteCitations === undefined ? {} : { quoteCitations: quoteCitations as string[] };
	const threadId = body.threadId;
	if (threadId !== undefined) {
		if (typeof threadId !== "string" || !ID_RE.test(threadId)) throw new SideChatInputError("threadId is invalid");
		return { threadId, text, quotes: quotes.map((q) => clip(q, SIDE_QUOTE_MAX_CHARS)), ...extra, ...references };
	}
	if (body.anchor === undefined) throw new SideChatInputError("either threadId or anchor is required");
	return { anchor: parseSideAnchor(body.anchor), text, quotes: quotes.map((q) => clip(q, SIDE_QUOTE_MAX_CHARS)), ...extra, ...references };
}

/** Parse the window-state body ({open: boolean}). */
export function parseSideOpenInput(raw: unknown): boolean {
	const open = (raw as { open?: unknown } | null)?.open;
	if (typeof open !== "boolean") throw new SideChatInputError("open must be a boolean");
	return open;
}

// ─── threads ─────────────────────────────────────────────────────────────────

export function newSideThreadId(): string {
	return `side_${Date.now().toString(36)}_${randomHex(4)}`;
}

export function newSideThread(anchor: SideChatAnchor, at = new Date().toISOString()): SideChatThread {
	return { id: `side_${anchor.messageId}`, anchor, open: true, createdAt: at, messages: [] };
}

export function newSideQuestion(text: string, quotes: readonly string[], at = new Date().toISOString()): SideChatMessage {
	return { id: newMessageId(), role: "user", text, ...(quotes.length > 0 ? { quotes: [...quotes] } : {}), at };
}

/** Is `partId` real, settled teacher prose in this record? The anchor's
 *  message must be a non-failed assistant message with that text part. */
export function anchorPointsAtProse(messages: readonly LhMessage[], anchor: SideChatAnchor): boolean {
	const message = messages.find((m) => m.id === anchor.messageId);
	if (!message || message.role !== "assistant") return false;
	const assistant = message as AssistantMessage;
	if (assistant.stopReason === "pending") return false;
	const suffix = anchor.partId.slice(`${anchor.messageId}-t`.length);
	if (!/^\d+$/.test(suffix)) return false;
	return Number(suffix) < textPartCount(assistant, failedOutputCallIds(messages));
}

/** How many `-t<n>` text parts projectView mints for this message: every
 *  text block (empty ones too), plus delivered send_to_user prose — the
 *  exact numbering rule of view.ts, so anchors agree with the rendering. */
function textPartCount(assistant: AssistantMessage, failedOutputs: ReadonlySet<string>): number {
	const failedGeneration = assistant.stopReason === "error" || assistant.stopReason === "aborted";
	let n = 0;
	for (const block of assistant.content) {
		if (block.type === "text") n++;
		else if (block.type === "toolCall" && block.name === SEND_TO_USER_TOOL) {
			if (failedGeneration || failedOutputs.has(block.id)) continue;
			if (sendToUserText(block) !== undefined) n++;
		}
	}
	return n;
}

// ─── the lesson document (the side model's view of the session) ─────────────

function quizHeading(answer: QuestionAnswerData, tool: string): string {
	if (tool === "probe") return "Probe";
	if (tool === "recall") return "Recall question";
	if (tool === "explain") return "Explain question";
	if (tool === "ask_user_question") return "Question to the learner";
	return answer.questionType === "predict" ? "Prediction question" : "Check question";
}

/** An ANSWERED question in full: options with the key, the learner's
 *  answer, the verdict and the explanation/committed answer. */
function answeredQuestionMarkdown(result: ToolResultMessage, input: Record<string, unknown> | undefined): string | null {
	const answer = result.details as QuestionAnswerData | undefined;
	if (!answer || typeof answer !== "object" || typeof answer.questionText !== "string") return null;
	const lines: string[] = [`### ${quizHeading(answer, result.toolName)} (answered)`];
	if (typeof answer.readingThinking === "string" && answer.readingThinking.trim()) {
		lines.push(`*The learner's notes while reading, before this question:* ${answer.readingThinking.trim()}`);
	}
	lines.push(`**Q:** ${answer.questionText}`);
	const details = typeof input?.details === "string" ? input.details.trim() : "";
	if (details) lines.push(details);
	if (answer.dismissed) {
		lines.push("The learner skipped this question.");
		return lines.join("\n\n");
	}
	const chosen = new Set((answer.answers ?? []).map((a) => a.index));
	const correct = new Set(answer.correctIndices ?? []);
	const isQuiz = answer.kind === "quiz";
	if (answer.options && answer.options.length > 0) {
		const letters = answeredOptionLetters(answer, input);
		lines.push(
			answer.options
				.map((o) => {
					const marks = [isQuiz && correct.has(o.index) ? "correct" : "", chosen.has(o.index) ? "chosen by the learner" : ""].filter(Boolean);
					const letter = letters.get(o.index);
					return `- ${letter ? `${letter}. ` : ""}${o.label}${marks.length > 0 ? ` *(${marks.join(", ")})*` : ""}`;
				})
				.join("\n"),
		);
	}
	if (answer.other) lines.push(`The learner wrote their own option: "${answer.other}"`);
	if (answer.text) lines.push(`The learner answered: "${answer.text}"`);
	if (answer.dontKnow) lines.push("The learner answered \"I don't know\".");
	if (isQuiz && !answer.dontKnow && typeof answer.correct === "boolean") {
		lines.push(`Verdict: ${answer.correct ? "correct" : "incorrect"}.`);
	}
	if (typeof answer.confidence === "number") lines.push(`The learner's stated confidence: ${answer.confidence}%.`);
	const thinking = answer.thinking ?? answer.note;
	if (typeof thinking === "string" && thinking.trim()) lines.push(`*The learner's notes:* ${thinking.trim()}`);
	if (answer.explanation) lines.push(`**Explanation shown to the learner:** ${answer.explanation}`);
	if (answer.committed) lines.push(`**The teacher's committed answer, shown to the learner:** ${answer.committed}`);
	return lines.join("\n\n");
}

/** An OPEN question: the learner-visible half only — never the key. */
function openQuestionMarkdown(tool: string, input: unknown, toolCallId: string, blocked = false): string | null {
	if (!input || typeof input !== "object") return null;
	const args = input as Record<string, unknown>;
	const question = typeof args.question === "string" ? args.question.trim() : "";
	if (!question) return null;
	const lines = [blocked ? "### UNAVAILABLE question — native continuation is unavailable (its answer key is hidden from you)" : "### OPEN question — the learner has not answered it yet (its answer key is hidden from you)", `**Q:** ${question}`];
	const details = typeof args.details === "string" ? args.details.trim() : "";
	if (details) lines.push(details);
	if (tool !== "explain" && tool !== "recall") {
		// Saved calls can contain encoded fields (e.g. multiSelect: "true").
		// Interpret the options and selection mode exactly as the dock does.
		const parsed = parseQuestionInput(tool, input);
		if (parsed && "options" in parsed) {
			const { options, optionOrder } = questionDisplayOptions(parsed.options, toolQuestionKind(tool), parsed.multiSelect === true, toolCallId);
			if (options.length > 0) lines.push(options.map((o, index) => {
				const letter = displayedOptionLetter(optionOrder, index + 1);
				return letter ? `- ${letter}. ${o.label}` : `${index + 1}. ${o.label}`;
			}).join("\n"));
		}
	}
	return lines.join("\n\n");
}

/** The plugin renderer's answer and grading are opaque, even after submission.
 * The helper gets only the host's common prompt and plain-text Thinking. */
function sidePluginQuestionMarkdown(question: ReturnType<typeof sidePluginQuestions>[number]): string | null {
	if (question.annotation.status !== "posed") return null;
	const snapshot = question.annotation.snapshot;
	const details = question.result?.role === "toolResult" ? question.result.details : undefined;
	const answer = readPluginQuestionAnswer(details, snapshot);
	// Local reveal is UI state, so the helper only learns a selected held
	// question's stem once a canonical answer proves it was shown.
	if (snapshot.protocolVersion === 3 && pluginQuestionNeedsReveal(snapshot) && !answer) return null;
	if (!question.result) return openQuestionMarkdown("recall", { question: snapshot.input.question }, question.occurrence.toolCallId, question.blocked);
	const lines = ["### Question (answered)", `**Q:** ${snapshot.input.question}`];
	if (readPluginQuestionCancellation(details, snapshot)) {
		lines.push("The learner skipped this question.");
	} else {
		if (answer?.readingThinking?.trim()) lines.push(`*The learner's notes while reading, before this question:* ${answer.readingThinking.trim()}`);
		if (answer?.thinking?.trim()) lines.push(`*The learner's notes:* ${answer.thinking.trim()}`);
	}
	return lines.join("\n\n");
}

/** The practice pose: statement only. Open ⇔ it is the active problem. */
function problemMarkdown(args: { statement?: unknown } | undefined, open: boolean, blocked = false): string | null {
	const statement = typeof args?.statement === "string" ? args.statement.trim() : "";
	if (!statement) return null;
	if (blocked) return `### UNAVAILABLE problem — native continuation is unavailable (its solution is hidden from you)\n\n${statement}`;
	return open
		? `### OPEN problem — the learner is working on it now (its solution is hidden from you)\n\n${statement}`
		: `### Problem\n\n${statement}`;
}

/** The shared spoiler-safe lesson projection. Source indices let the native
 * transport budget whole turns without rescanning a cutoff slice for authority.
 * Only the visible state of a live assessment may cross the compaction cut. */
function projectSideChatLesson(messages: readonly LhMessage[], conservativeCut = false) {
	const blocks: { index: number; text: string; assessment?: boolean }[] = [];
	const add = (index: number, text: string, assessment = false) => { blocks.push({ index, text, assessment }); };
	let start = 0;
	const marker = activeCompactionOf(messages);
	if (marker) {
		const kept = keptIndexFor(messages, marker);
		if (kept >= 0 || conservativeCut) {
			start = kept >= 0 ? kept : messages.indexOf(marker) + 1;
			// A model-private summary may contain the open assessment's key.
			add(-1, "### Earlier session history\n\nEarlier history is omitted after compaction; its private summary is not supplied to the helper.");
		}
	}
	const calls = new Map<string, { name: string; args: Record<string, unknown> | undefined }>();
	const answeredInputs = new Map<ToolResultMessage, Record<string, unknown>>();
	for (const m of messages) {
		if (m.role === "assistant") {
			for (const block of (m as AssistantMessage).content) {
				if (block.type === "toolCall") calls.set(block.id, { name: block.name, args: block.arguments as Record<string, unknown> | undefined });
			}
		} else if (m.role === "toolResult" && !m.isError && (QUESTION_TOOLS as readonly string[]).includes(m.toolName)) {
			// Like the transcript, pair the answer with the preceding call,
			// not the last reuse of its ID in the whole session. The call can
			// predate the compaction cut even when the answer is retained.
			const call = calls.get(m.toolCallId);
			if (call?.name === m.toolName && call.args) answeredInputs.set(m, call.args);
		}
	}
	const pluginQuestions = sidePluginQuestions(messages);
	const selectedPractice = selectedPracticeHistoryOf(messages);
	const activeSelectedPose = selectedPractice?.active?.pluginProblem?.protocolVersion === 2 ? selectedPractice.active : undefined;
	const pluginResults = new Map(pluginQuestions.flatMap(question => question.result ? [[question.result, question] as const] : []));
	const pluginProblems = new Map(messages.flatMap((message, messageIndex) => message.role !== "assistant" ? [] : message.content.flatMap((block, contentIndex) => {
		if (block.type !== "toolCall") return [];
		const snapshot = pluginProblemForCall(messages, { messageId: message.id, contentIndex, toolCallId: block.id, toolName: block.name });
		if (snapshot?.protocolVersion !== 1) return [];
		const tail = messages.slice(messageIndex + 1);
		const nextAssistant = tail.findIndex(result => result.role === "assistant");
		const result = (nextAssistant < 0 ? tail : tail.slice(0, nextAssistant)).find(result => result.role === "toolResult" && !result.isError && result.toolCallId === block.id && result.toolName === block.name);
		return result ? [[result, snapshot] as const] : [];
	})));
	const questionOccurrenceKey = (id: string, index: number) => JSON.stringify([id, index]);
	const openQuestions = new Map<string, { blocked: boolean; active: boolean }>();
	for (const call of questionCallsOf(messages)) {
		const blocked = messages.some((message, index) => message.id === call.messageId && nativePoseBlocked(message, messages.slice(index + 1)));
		if (blocked || call.status === "answerable") openQuestions.set(questionOccurrenceKey(call.messageId, call.contentIndex), { blocked, active: call.status === "answerable" });
	}
	// A blocked native problem is not answerable, but its unsubmitted
	// solution remains private: host continuation failure is not a conclusion.
	const activeProblem = activeProblemOf(messages, true)?.toolCallId ?? null;
	const blockedProblem = activeProblem !== null && !activeProblemOf(messages);
	const failedOutputs = failedOutputCallIds(messages);
	// An assessment can outlive the retained tail: keep its visible question
	// or statement without recovering the private summary or answer key.
	for (const question of pluginQuestions) {
		const index = messages.findIndex(message => message.id === question.occurrence.messageId);
		if (!question.result && index >= 0 && index < start) {
			const md = sidePluginQuestionMarkdown(question);
			if (md) add(index, md, !question.blocked);
		}
	}
	for (const [source, m] of messages.slice(0, start).entries()) {
		if (m.role === "assistant") for (const [index, block] of m.content.entries()) {
			const question = openQuestions.get(questionOccurrenceKey(m.id, index));
			if (block.type === "toolCall" && question) {
				const open = openQuestionMarkdown(block.name, block.arguments, block.id, question.blocked);
				if (open) add(source, open, question.active);
			}
		}
		if (m.role === "toolResult" && (m.lhPracticePose || m.lhPracticeClose)) {
			const visible = selectedPractice?.publicResults.get(source);
			if (visible?.kind === "Problem" && m.lhPracticePose?.snapshot.problemId === activeSelectedPose?.pluginProblem?.problemId) {
				const problem = problemMarkdown(visible, true, blockedProblem);
				if (problem) add(source, problem, true);
			}
		} else if (m.role === "toolResult" && m.toolCallId === activeProblem && !m.isError) {
			const problem = problemMarkdown(pluginProblems.get(m)?.input ?? calls.get(m.toolCallId)?.args, true, blockedProblem);
			if (problem) add(source, problem, true);
		}
	}

	for (const [offset, m] of messages.slice(start).entries()) {
		const source = start + offset;
		if (m.role === "user") {
			for (const text of userFacingTextOf(m.content)) add(source, `### Learner\n\n${text.trim()}`);
		} else if (m.role === "assistant") {
			const assistant = m as AssistantMessage;
			for (const text of userFacingTextOf(assistant.content, failedOutputs)) add(source, `### Teacher\n\n${text.trim()}`);
			for (const question of pluginQuestions.filter(question => question.occurrence.messageId === m.id && !question.result)) {
				const md = sidePluginQuestionMarkdown(question);
				if (md) add(source, md, !question.blocked);
			}
			for (const [index, block] of assistant.content.entries()) {
				const question = openQuestions.get(questionOccurrenceKey(m.id, index));
				if (block.type === "toolCall" && question) {
					const open = openQuestionMarkdown(block.name, block.arguments, block.id, question.blocked);
					if (open) add(source, open, question.active);
				}
			}
		} else if (m.role === "toolResult") {
			const result = m as ToolResultMessage;
			if (result.isError) continue;
			if (m.lhPracticePose || m.lhPracticeClose) {
				const visible = selectedPractice?.publicResults.get(source);
				if (visible?.kind === "Concluded") add(source, `### Concluded\n\n${visible.statement}`);
				else if (visible?.kind === "Problem") {
					const active = m.lhPracticePose?.snapshot.problemId === activeSelectedPose?.pluginProblem?.problemId;
					const problem = problemMarkdown(visible, active, active && blockedProblem);
					if (problem) add(source, problem, active);
				}
				continue;
			}
			const pluginQuestion = pluginResults.get(m);
			const pluginProblem = pluginProblems.get(m);
			if (pluginQuestion) {
				const md = sidePluginQuestionMarkdown(pluginQuestion);
				if (md) add(source, md);
			} else if (pluginProblem || result.toolName === PRACTICE_PROBLEM_TOOL) {
				const active = result.toolCallId === activeProblem;
				const md = problemMarkdown(pluginProblem?.input ?? calls.get(result.toolCallId)?.args, active, active && blockedProblem);
				if (md) add(source, md, active);
			} else if ((QUESTION_TOOLS as readonly string[]).includes(result.toolName)) {
				const md = answeredQuestionMarkdown(result, answeredInputs.get(result));
				if (md) add(source, md);
			} else if (result.toolName === PRACTICE_CONCLUDE_TOOL) {
				// Concluded: the shared engine reveals the committed solution.
				const md = messageMarkdown(m, m.id, false, { messages, calls, failedOutputCalls: failedOutputs });
				if (md) add(source, md);
			} else if (result.toolName === SHOW_IMAGE_TOOL) {
				const md = showImageMarkdown(result.details);
				if (md) add(source, md);
			}
		} else if (m.role === "custom") {
			const marker = m as LhMarkerMessage;
			if (marker.customType === "selected-practice-dismissed" && selectedPractice?.dismissals.has(source)) {
				add(source, "### Dismissed\n\nThe learner dismissed the problem.");
			} else if (marker.customType === "plugin-problem-submission") {
				const submission = sidePluginSubmission(messages, source, selectedPractice);
				if (submission?.thinking.trim()) add(source, `### Learner (notes on the problem)\n\n${submission.thinking.trim()}`);
			} else if (marker.customType === "practice-thinking") {
				const text = (marker.details as { text?: unknown } | null)?.text;
				if (typeof text === "string" && text.trim()) add(source, `### Learner (notes on the problem)\n\n${text.trim()}`);
			} else if (marker.customType === "subagent-steer") {
				const md = visualSteerMarkdown(marker.details);
				if (md) add(source, md);
			}
		}
	}
	return { start, blocks };
}

export function sideChatLessonDocument(messages: readonly LhMessage[]): string {
	return citationsToReadableText(projectSideChatLesson(messages).blocks.map(block => block.text).join("\n\n"));
}

/** Separate just the safe live assessment state from evictable archived prose. */
export function sideChatLessonHandoff(messages: readonly LhMessage[]) {
	const { start, blocks } = projectSideChatLesson(messages, true);
	return {
		start,
		assessment: citationsToReadableText(blocks.filter(block => block.assessment).map(block => block.text).join("\n\n")),
		archive: blocks.flatMap(block => !block.assessment && block.index >= start ? [{ index: block.index, text: citationsToReadableText(block.text) }] : []),
	};
}

// ─── the model turns ─────────────────────────────────────────────────────────

/** One text turn for the side model (the agent layer maps these onto
 *  native user/assistant messages). */
export interface SideModelTurn {
	role: "user" | "assistant";
	text: string;
}

function quoteBlocks(quotes: readonly string[] | undefined): string {
	return (quotes ?? []).map((q) => `<quote>\n${q}\n</quote>`).join("\n\n");
}

function escapePriorSideTag(text: string): string {
	return text.replace(/<\/prior_side_questions>/gi, "&lt;/prior_side_questions&gt;");
}

export function priorSideQuestionsBlock(currentThreadId: string, otherThreads?: readonly SideChatThread[]): string | null {
	if (!otherThreads || otherThreads.length === 0) return null;
	const exchanges: { timestamp: number; order: number; entry: string }[] = [];
	let order = 0;
	for (const other of otherThreads) {
		if (other.id === currentThreadId) continue;
		const msgs = other.messages;
		for (let i = 0; i < msgs.length; i++) {
			const question = msgs[i]!;
			if (question.role !== "user") continue;
			const qText = question.text.trim();
			if (!qText) continue;
			let settled: SideChatMessage | undefined;
			for (let j = i + 1; j < msgs.length && msgs[j]!.role !== "user"; j++) {
				const candidate = msgs[j]!;
				if (candidate.role === "assistant" && !candidate.pending && candidate.error === undefined && candidate.text.trim()) {
					settled = candidate;
				}
			}
			if (!settled) continue;
			const aText = settled.text.trim();
			const entry = `Q: ${escapePriorSideTag(qText)}\nA: ${escapePriorSideTag(aText)}${settled.stopped ? " (stopped)" : ""}`;
			exchanges.push({
				timestamp: Date.parse(settled.at) || Date.parse(question.at) || 0,
				order: order++,
				entry,
			});
		}
	}
	if (exchanges.length === 0) return null;
	exchanges.sort((a, b) => a.timestamp - b.timestamp || a.order - b.order);
	const recent = exchanges.slice(-PRIOR_SIDE_MAX_EXCHANGES);
	const selected: string[] = [];
	let total = 0;
	for (let i = recent.length - 1; i >= 0; i--) {
		const item = recent[i]!;
		if (selected.length === 0) {
			const clipped = clipExact(item.entry, PRIOR_SIDE_MAX_CHARS);
			selected.push(clipped);
			total = clipped.length;
		} else {
			const nextTotal = total + 2 + item.entry.length;
			if (nextTotal > PRIOR_SIDE_MAX_CHARS) break;
			selected.push(item.entry);
			total = nextTotal;
		}
	}
	selected.reverse();
	return `Earlier settled side questions from other steps of this session:\n\n<prior_side_questions>\n${selected.join("\n\n")}\n</prior_side_questions>`;
}

export function sideQuestionText(message: SideChatMessage): string {
	const quotes = quoteBlocks(message.quotes);
	return [quotes ? `The learner highlighted:\n\n${quotes}` : "", `Side question: ${message.text}`].filter(Boolean).join("\n\n");
}

export function sideAnchorContext(thread: SideChatThread, retained?: readonly LhMessage[]): string {
	// During native history handoff, reserve just the source passage. Later
	// assistant messages in its segment belong to the evictable lesson turns.
	const source = retained?.find(message => message.id === thread.anchor.messageId);
	const passage = source?.role === "assistant" && retained
		? userFacingTextOf(source.content, failedOutputCallIds(retained)).join("\n\n").slice(0, SIDE_QUOTE_MAX_CHARS)
		: "";
	return `The learner opened this side question on the following passage of the lesson:\n\n<passage>\n${passage || thread.anchor.blockText}\n</passage>`;
}

export function sideInitialContext(thread: SideChatThread, lessonDocument: string, otherThreads?: readonly SideChatThread[]): string {
	return [
		`<lesson>\n${lessonDocument || "(The session has no teaching content yet.)"}\n</lesson>`,
		priorSideQuestionsBlock(thread.id, otherThreads),
		sideAnchorContext(thread),
	].filter(Boolean).join("\n\n");
}

/**
 * The full turn list for answering the thread's LAST (unanswered) user
 * message. The lesson document, optional settled prior side exchanges from
 * other segments, and the anchor passage ride the first user turn; earlier
 * answers replay as assistant turns (a failed or stopped answer keeps its
 * partial text plus a note, so roles alternate).
 */
export function sideChatModelTurns(
	thread: SideChatThread,
	lessonDocument: string,
	otherThreads?: readonly SideChatThread[],
): SideModelTurn[] {
	const turns: SideModelTurn[] = [];
	thread.messages.forEach((message, i) => {
		if (message.role === "user") {
			const parts: string[] = [];
			if (i === 0) parts.push(sideInitialContext(thread, lessonDocument, otherThreads));
			parts.push(sideQuestionText(message));
			turns.push({ role: "user", text: parts.join("\n\n") });
		} else {
			const notes: string[] = [];
			if (message.stopped) notes.push("(The learner stopped this answer here.)");
			if (message.error) notes.push("(This answer failed before it finished.)");
			const text = [message.text.trim(), ...notes].filter(Boolean).join("\n\n");
			turns.push({ role: "assistant", text: text || "(No answer was produced.)" });
		}
	});
	return turns;
}

/** Does the thread end in a question still waiting for an answer? */
export function sideThreadAwaitsAnswer(thread: SideChatThread): boolean {
	return thread.messages.at(-1)?.role === "user";
}
