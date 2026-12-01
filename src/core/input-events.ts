/**
 * THE INPUT-EVENTS CONTRACT (Wave B, owner ruling 2026-09-26: "input
 * events now, in the same pass"): POST /api/chat carries `{chatId, input}`
 * — ONE explicit event, never a client transcript. The server owns the
 * record; a send tells it what HAPPENED, not what the client's list looks
 * like. The 409 merge-retry died with the full-list body (an input event
 * retries idempotently: nothing was appended when a POST is refused).
 *
 * The four events (the complete client-originated input taxonomy):
 *   text    — a learner-authored user message (composer send, initial
 *             topic, the demo error-fix loop)
 *   answer  — the pending question's graded result (QuestionAnswerData,
 *             built client-side exactly as today; a dismissal is an answer
 *             carrying its flag). Server-side this becomes the call's
 *             native tool result — fork 1's normal agent history.
 *   continue — run the next turn on the current record (mount
 *             continuations, job-settle re-syncs: the record ends at an
 *             answered question with no teacher reaction yet).
 *   retry   — retry a failed model response (issue #110), without new
 *             input. Failed attempts stay in the record; only the retry's
 *             temporary agent history omits the trailing failures.
 *
 * (The plan verdict input died 2026-09-26 with the verdict itself — the
 * learner's post-plan reply is a natural text message.)
 *
 * Server-originated delivery (the wake pipeline's steers) is NOT a client
 * input — the handler accepts it on the same path (TurnInput) so every
 * turn rides one composition.
 */

import type { QuestionAnswerData } from "./question-core.ts";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { LhMessage, SubmissionOccurrence } from "./native-messages.ts";
import {
	activeProblemOf,
	activeProblemOccurrenceOf,
	concludedByDismissalPair,
	isSideQuestionMarker,
	danglingQuestionOf,
	newAnswerResult,
	newNextMessage,
	newProblemDismissedMarker,
	newThinkingMessage,
	newUserMessage,
	newMessageId,
	questionCallsOf,
	pendingProblemDismissalOf,
} from "./native-messages.ts";
import { QUESTION_TOOLS, toolQuestionKind } from "./pending.ts";

/** One client-originated input event (the POST body's `input`). */
export type ChatInput =
	| { type: "text"; text: string; images?: ImageContent[] }
	| { type: "answer"; toolCallId: string; answer: QuestionAnswerData; occurrence?: SubmissionOccurrence }
	| { type: "continue" }
	/** The failed-turn retry (issue #110): the banner's Retry button. */
	| { type: "retry" }
	/** Explicit replacement of the current malformed question batch. */
	| { type: "retry-question"; messageId: string; contentIndex: number; toolCallId: string }
	/** The practice dock's two buttons (owner, 2026-10-04): the learner's
	 *  thinking on the ACTIVE problem — one lane (owner 2026-10-05):
	 *  whether it claims an answer is read from the text. One
	 *  problem may carry many submissions; each is its own turn. */
	| { type: "thinking"; problemCallId: string; text: string; occurrence?: SubmissionOccurrence }
	/** The practice move-on signal (owner round 16): the learner's
	 *  explicit go-ahead during the between-problems pause — the Next
	 *  chip or Enter on an empty composer. Practice sessions only, and
	 *  only with nothing active (mid-problem input rides the dock). */
	| { type: "next" };

/** A wake-pipeline steer delivery — same turn composition, server-origin.
 *  Wave C (2026-09-26): the idle wake carries EVERY queued marker as its
 *  input appends — with claimSteers deleted, the pump's wake is the only
 *  steer appender left (the in-run path hands markers to pi's own
 *  follow-up queue instead, so it never builds an input event). */
export type SteerInput = { type: "steers"; steers: LhMessage[] };

/** Every input the turn composition accepts. */
export type TurnInput = ChatInput | SteerInput;

/** The dismissal event (owner design 2026-10-03, "A2"): NEVER composes a
 *  turn — the silent route appends + persists and wakes nothing. The
 *  answer rides the event (mirroring the answer event) but must actually
 *  BE a dismissal: the silent path must never inject a live answer
 *  wake-free. Parallel question calls each get their own dismiss event;
 *  results reference their calls by id, so the appends stay independent. */
export type DismissInput =
	| { type: "dismiss"; toolCallId: string; answer: QuestionAnswerData }
	/** The problem discard (practice, owner 2026-10-04): ask-style — the
	 *  silent route appends the UI-only marker and wakes nothing; the
	 *  conclude pair rides the user's NEXT input (inputAppends). */
	| { type: "dismiss-problem"; problemCallId: string };

/** Parse and validate a dismissal event off a request body. */
export function parseDismissInput(input: unknown): DismissInput {
	if (typeof input !== "object" || input === null) throw new ChatInputError("input must be an object");
	const i = input as Record<string, unknown>;
	if (i.type === "dismiss-problem") {
		if (typeof i.problemCallId !== "string" || i.problemCallId.length === 0) {
			throw new ChatInputError("dismiss-problem input requires problemCallId");
		}
		return { type: "dismiss-problem", problemCallId: i.problemCallId };
	}
	if (i.type !== "dismiss") throw new ChatInputError(`unknown input type: ${String(i.type)}`);
	if (typeof i.toolCallId !== "string" || i.toolCallId.length === 0) {
		throw new ChatInputError("dismiss input requires toolCallId");
	}
	const answer = i.answer as QuestionAnswerData | undefined;
	if (typeof answer !== "object" || answer === null) {
		throw new ChatInputError("dismiss input requires the dismissal answer object");
	}
	if (answer.dismissed !== true) {
		throw new ChatInputError("dismiss input's answer must be a dismissal (dismissed: true)");
	}
	return { type: "dismiss", toolCallId: i.toolCallId, answer };
}

/** A mid-turn steer (owner arc 2026-10-03): the learner's composer message
 *  for a RUNNING turn — queued on pi's steering rail (agent.steer, drained
 *  at the next response boundary INSIDE the same run). NOT a follow-up:
 *  it never extends an ended run, and it never composes a turn of its own
 *  (a send with no live turn is a plain text send, which already exists).
 *  The id is client-minted (steer_<localid>): the queued indicator keys on
 *  it, and the drain's message events upsert the real card by the same id. */
export type UserSteerInput = { type: "steer"; id: string; text: string };

/** Parse and validate a steer event off a request body. */
export function parseUserSteerInput(input: unknown): UserSteerInput {
	if (typeof input !== "object" || input === null) throw new ChatInputError("input must be an object");
	const i = input as Record<string, unknown>;
	if (i.type !== "steer") throw new ChatInputError(`unknown input type: ${String(i.type)}`);
	if (typeof i.id !== "string" || i.id.length === 0) {
		throw new ChatInputError("steer input requires a client-minted id");
	}
	if (typeof i.text !== "string" || !i.text.trim()) {
		throw new ChatInputError("steer input requires non-empty text");
	}
	return { type: "steer", id: i.id, text: i.text };
}

/** The native appends a dismissal makes (pure — same orphan discipline
 *  as answers: the call must be a DANGLING question call, or — the
 *  practice variant — the ACTIVE problem). */
export function dismissAppends(record: { messages: LhMessage[] }, input: DismissInput): LhMessage[] {
	if (input.type === "dismiss-problem") {
		const active = activeProblemOf(record.messages);
		if (!active || active.toolCallId !== input.problemCallId) {
			throw new ChatInputError("dismiss-problem input targets no active problem");
		}
		return [newProblemDismissedMarker(input.problemCallId)];
	}
	const pending = danglingQuestionOf(record.messages);
	if (!pending || pending.toolCallId !== input.toolCallId) {
		throw new ChatInputError("dismiss input targets no pending question call");
	}
	if (input.answer.kind !== toolQuestionKind(pending.tool)) {
		throw new ChatInputError("dismiss input's answer kind does not match the question");
	}
	return [newAnswerResult(input.toolCallId, pending.tool, input.answer)];
}

/** A malformed input event (the honest 400 — the orphan-trap discipline). */
export class ChatInputError extends Error {}

function parseOccurrence(value: unknown): SubmissionOccurrence {
	if (!value || typeof value !== "object") throw new ChatInputError("Submission input requires an exact occurrence");
	const o = value as Record<string, unknown>;
	if (typeof o.messageId !== "string" || !o.messageId || typeof o.toolCallId !== "string" || !o.toolCallId || typeof o.toolName !== "string" || !o.toolName || typeof o.contentIndex !== "number" || !Number.isSafeInteger(o.contentIndex) || o.contentIndex < 0) throw new ChatInputError("Submission input requires an exact occurrence");
	return { messageId: o.messageId, contentIndex: o.contentIndex, toolCallId: o.toolCallId, toolName: o.toolName };
}

const IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Structural validation of explicit native image blocks, returned as
 * detached copies. Byte sniffing/normalization belongs to server admission. */
export function validateSubmissionImageArray(value: unknown): ImageContent[] {
	if (!Array.isArray(value)) throw new Error("Submission images must be an array");
	return value.map((item: unknown): ImageContent => {
		if (item === null || typeof item !== "object" || Array.isArray(item)) throw new Error("Submission must contain objects");
		const image = item as Record<string, unknown>;
		const keys = Object.keys(image);
		if (keys.length !== 3 || !["type", "data", "mimeType"].every(key => Object.hasOwn(image, key))) throw new Error("Unexpected or missing submission fields");
		const { data, mimeType } = image;
		if (image.type !== "image" || typeof mimeType !== "string" || !IMAGE_MIME_TYPES.has(mimeType) || typeof data !== "string" || !data.length || !BASE64.test(data)) throw new Error("Submission images require PNG, JPEG, WebP or GIF native base64 image blocks");
		// Padding bits must be zero; a permissive decoder's truncated input is not native base64.
		if ((data.endsWith("==") && (BASE64_ALPHABET.indexOf(data.at(-3)!) & 15) !== 0) || (data.endsWith("=") && !data.endsWith("==") && (BASE64_ALPHABET.indexOf(data.at(-2)!) & 3) !== 0)) throw new Error("Submission image data must be canonical base64");
		return { type: "image", data, mimeType };
	});
}

function parseImages(value: unknown): ImageContent[] | undefined {
	if (value === undefined) return undefined;
	try {
		const images = validateSubmissionImageArray(value);
		return images.length ? images : undefined;
	} catch (error) { throw new ChatInputError(error instanceof Error ? error.message : "Invalid submission images"); }
}

/** Parse and validate an input event off a request body. */
export function parseChatInput(input: unknown): ChatInput {
	if (typeof input !== "object" || input === null) throw new ChatInputError("input must be an object");
	const i = input as Record<string, unknown>;
	switch (i.type) {
		case "text": {
			const images = parseImages(i.images);
			if (typeof i.text !== "string" || (!i.text.trim() && !images)) {
				throw new ChatInputError("text input requires non-empty text or images");
			}
			return { type: "text", text: i.text, ...(images ? { images } : {}) };
		}
		case "answer": {
			if (typeof i.toolCallId !== "string" || i.toolCallId.length === 0) {
				throw new ChatInputError("answer input requires toolCallId");
			}
			if (typeof i.answer !== "object" || i.answer === null) {
				throw new ChatInputError("answer input requires the graded answer object");
			}
			// Answers carry no images; a stray images field is dropped.
			const { images: _images, ...answer } = i.answer as QuestionAnswerData;
			const occurrence = i.occurrence === undefined ? undefined : parseOccurrence(i.occurrence);
			return { type: "answer", toolCallId: i.toolCallId, answer, ...(occurrence ? { occurrence } : {}) };
		}
		case "continue":
			return { type: "continue" };
		case "retry":
			return { type: "retry" };
		case "retry-question":
			if (typeof i.messageId !== "string" || !i.messageId || typeof i.toolCallId !== "string" || !i.toolCallId ||
				typeof i.contentIndex !== "number" || !Number.isSafeInteger(i.contentIndex) || i.contentIndex < 0) {
				throw new ChatInputError("retry-question input requires an exact question occurrence");
			}
			return { type: "retry-question", messageId: i.messageId, contentIndex: i.contentIndex, toolCallId: i.toolCallId };
		case "thinking": {
			if (typeof i.problemCallId !== "string" || i.problemCallId.length === 0) {
				throw new ChatInputError("thinking input requires problemCallId");
			}
			const occurrence = i.occurrence === undefined ? undefined : parseOccurrence(i.occurrence);
			if (typeof i.text !== "string" || !i.text.trim()) {
				throw new ChatInputError("thinking input requires non-empty text");
			}
			return { type: "thinking", problemCallId: i.problemCallId, text: i.text, ...(occurrence ? { occurrence } : {}) };
		}
		case "next":
			return { type: "next" };
		default:
			throw new ChatInputError(`unknown input type: ${String(i.type)}`);
	}
}

/**
 * The native appends an input event makes to the record (pure). The caller
 * persists them write-ahead; the agent's context is the record plus these.
 *
 * Answer validation is the orphan-400 discipline: the call must be a
 * DANGLING QUESTION call in the record (posed, never answered) — anything
 * else 400s honestly instead of silently interrupting a question or
 * double-answering.
 */
export function inputAppends(
	record: { messages: LhMessage[]; kind?: string },
	input: ChatInput,
): LhMessage[] {
	assertNativeSubmissionTarget(record.messages, input);
	switch (input.type) {
		case "text":
			return [...dismissalConclusion(record), newUserMessage(input.text, input.images)];
		case "answer": {
			const pending = danglingQuestionOf(record.messages);
			if (!pending || pending.toolCallId !== input.toolCallId) {
				throw new ChatInputError("answer input targets no pending question call");
			}
			return [newAnswerResult(input.toolCallId, pending.tool, input.answer)];
		}
		case "continue":
			return dismissalConclusion(record);
		case "retry":
			// The input already landed write-ahead. retryDrops affects only
			// the temporary agent history — nothing new appends here.
			return [];
		case "retry-question":
			return questionRecoveryAppends(record.messages, input);
		case "thinking": {
			const active = activeProblemOf(record.messages);
			if (!active || active.toolCallId !== input.problemCallId) {
				throw new ChatInputError("thinking input targets no active problem");
			}
			return [...dismissalConclusion(record), newThinkingMessage(input.problemCallId, input.text)];
		}
		case "next": {
			// Honest 400s, the thinking gate's discipline: the signal is a
			// between-problems affordance — practice sessions only, nothing
			// active (mid-problem input rides the dock), and the client gates
			// make violations unreachable in practice anyway.
			if (record.kind !== "practice") {
				throw new ChatInputError("next input is a practice-session affordance");
			}
			if (activeProblemOf(record.messages)) {
				throw new ChatInputError("next input requires no active problem");
			}
			return [...dismissalConclusion(record), newNextMessage()];
		}
	}
}

/** Reusable post-await guard against canonical saved truth. Callers without
 * an occurrence retain their existing ID-based contract. */
export function assertNativeSubmissionTarget(messages: readonly LhMessage[], input: ChatInput): void {
	if (input.type !== "answer" && input.type !== "thinking") return;
	if (!input.occurrence) return;
	let occurrence: SubmissionOccurrence | undefined;
	if (input.type === "answer") {
		const pending = questionCallsOf(messages).find(call => call.status === "answerable");
		if (pending && pending.toolCallId === input.toolCallId) occurrence = {
			messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool,
		};
	} else {
		const active = activeProblemOccurrenceOf(messages);
		if (active?.toolCallId === input.problemCallId) occurrence = active;
	}
	if (!occurrence || occurrence.messageId !== input.occurrence.messageId || occurrence.contentIndex !== input.occurrence.contentIndex || occurrence.toolCallId !== input.occurrence.toolCallId || occurrence.toolName !== input.occurrence.toolName) {
		throw new ChatInputError("Submission target is no longer active. Refresh the session.");
	}
}

/** Validate before any turn effects, then again against current saved truth.
 * Never accepts a failed/aborted generation (the existing Retry/new-message
 * paths own those), a stale occurrence, or an answerable sibling. */
export function questionRecoveryAppends(
	messages: readonly LhMessage[],
	input: Extract<ChatInput, { type: "retry-question" }>,
): LhMessage[] {
	const calls = questionCallsOf(messages);
	const target = calls.find(call => call.messageId === input.messageId && call.contentIndex === input.contentIndex && call.toolCallId === input.toolCallId);
	if (!target || target.status !== "malformed") throw new ChatInputError("This malformed question is no longer available to retry. Refresh the session.");
	if (calls.some(call => call.status === "answerable")) throw new ChatInputError("Answer or discard the remaining question before retrying this one.");
	return calls.filter(call => call.status === "malformed").map(call => ({
		id: newMessageId(), role: "toolResult", toolCallId: call.toolCallId, toolName: call.tool,
		content: [{ type: "text", text: `Tool call "${call.tool}" could not be displayed as a complete question. The learner requested a replacement, not an answer. Re-issue the question with complete, valid arguments.` }],
		details: { questionRecovery: true }, isError: true, timestamp: Date.now(),
	}));
}

/** The failure owning the ephemeral banner. Plan presentation and
 * compaction do not resolve an error; substantive later input/output does.
 * This is deliberately broader than Retry eligibility below. */
export function failedResponseAtEnd(messages: readonly LhMessage[]): Extract<LhMessage, { role: "assistant" }> | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role === "custom" && (m.customType === "plan-block" || m.customType === "compaction" || isSideQuestionMarker(m))) continue;
		return m.role === "assistant" && m.stopReason === "error" ? m : undefined;
	}
	return undefined;
}

/** Does the record end in a failure with input that can be retried?
 * Aborts are deliberate stops; compaction after a failure requires new
 * learner input rather than a retry using a changed context. */
export function endsInFailedTurn(messages: readonly LhMessage[]): boolean {
	const { ids, before } = failedTail(messages);
	return ids.size > 0 && before !== undefined && before.role !== "assistant";
}

/** The ids omitted ONLY from the retry's temporary agent history.
 * Failed attempts (including partial text and their ids) stay on disk.
 * Pi's provider conversion already skips error/aborted responses, but
 * continue() rejects an assistant tail BEFORE conversion. Omitting the
 * trailing failures lets that continuation start from the saved input or
 * completed tool results without replaying tools or resubmitting input.
 * Plan blocks may follow the failure and stay; later compaction blocks
 * Retry without changing compaction itself. */
export function retryDrops(messages: readonly LhMessage[]): Set<string> {
	const { ids, before } = failedTail(messages);
	if (ids.size === 0) {
		const failure = failedResponseAtEnd(messages);
		if (failure) {
			throw new ChatInputError(`${failure.errorMessage ?? "An error occurred."}\n\nThis response cannot be retried after compaction. Send a new message to continue.`);
		}
		throw new ChatInputError("retry input requires a failed turn to retry");
	}
	if (!before || before.role === "assistant") throw new ChatInputError("retry input leaves no input to continue from");
	return ids;
}

/** Walk back over failed assistants and UI-only plan blocks. A compaction
 * is a boundary, not a marker Retry may cross. A failure AFTER a compaction
 * can still retry: that compacted context was already its starting state. */
function failedTail(messages: readonly LhMessage[]): { ids: Set<string>; before: LhMessage | undefined } {
	const ids = new Set<string>();
	let i = messages.length - 1;
	for (; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role === "assistant" && m.stopReason === "error") ids.add(m.id);
		else if (!(m.role === "custom" && (m.customType === "plan-block" || isSideQuestionMarker(m)))) break;
	}
	return { ids, before: messages[i] };
}

/** The deferred conclude synthesis (owner ruling, 2026-10-04): a
 *  problem-dismissal marker waits for the user's next input — the pair
 *  (synthetic conclude call + ack) rides ahead of it, so the agent reads
 *  the dismissal through its own vocabulary and the slot frees. Pure;
 *  empty when nothing dismissals pend. */
function dismissalConclusion(record: { messages: LhMessage[] }): LhMessage[] {
	const problemCallId = pendingProblemDismissalOf(record.messages);
	return problemCallId ? concludedByDismissalPair(problemCallId) : [];
}

/** Is this tool name a question tool (dock-owned, answer-gated)? */
export function isQuestionTool(name: string): boolean {
	return (QUESTION_TOOLS as readonly string[]).includes(name);
}
