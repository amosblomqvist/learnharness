/**
 * PROMPT EDITING (upstream issue #1636, "Edit a sent prompt and retry from
 * that point"): the pure half of the feature. The record is the model-facing
 * history, so an edit is a destructive truncate-and-rerun, never a branch:
 * replace the target prompt's text, drop everything after it, and let the
 * ordinary turn machinery run again.
 *
 * These helpers own only the record math. Callers own the rest, and MUST
 * reconcile what a truncation orphans outside `messages`:
 *   - side threads (`ChatRecord.sideChats`) anchor to assistant message/part
 *     ids (contracts/chat.ts SideChatAnchor) that may be discarded;
 *   - the usage log (`ChatRecord.turns`) keys entries to a response messageId;
 *   - image snapshots (`ChatRecord.imageSnapshots`) are referenced by
 *     surviving content only;
 *   - native resume references are invalidated by the store's saveMessages
 *     when the prefix changes (src/store/chats.ts).
 * Liveness gates (a running turn or compaction) and the agent turn itself are
 * also callers' business. Nothing here touches the filesystem or the network.
 *
 * Anti-guess notes (issue #1636 leaves these open; this module documents the
 * chosen pure semantics instead of deciding UX):
 *   - multiple text blocks in one user message are concatenated with "\n" for
 *     the editor; replacePromptText collapses them back to ONE text block, so
 *     the original block split is not preserved (the text itself is);
 *   - an image-only user message is editable with text "" (the editor may add
 *     text); the default replace still rejects an empty prompt.
 */

import type { ImageContent, TextContent, UserMessage } from "@earendil-works/pi-ai";
import type { LhMessage } from "./native-messages.ts";

/** The longest prompt an edit accepts, in UTF-16 code units. Generous for
 *  pasted documents while still bounding a request body; the composer's own
 *  limits are separate. */
export const PROMPT_EDIT_MAX_CHARS = 200_000;

/** A malformed or no-longer-applicable edit (the honest 400, mirroring
 *  ChatInputError's discipline). */
export class PromptEditError extends Error {}

/** Options for replacePromptText. */
export interface PromptEditOptions {
	/** Allow "" (or whitespace-only) text, e.g. to strip text and keep images.
	 *  Defaults to false: an edit must leave a non-blank prompt. */
	allowEmpty?: boolean;
	/** Override PROMPT_EDIT_MAX_CHARS (tests, or a future per-chat limit). */
	maxChars?: number;
}

/** What a client sends so the server can refuse a stale edit (compare-and-
 *  swap against the current record). Recomputed on both sides with the SAME
 *  function; any mismatch means the transcript moved and the edit must not
 *  be applied. Together the fields pin the target text and the exact tail:
 *  a changed target, an appended/truncated tail, a different final id AND an
 *  in-place tail edit (same length and last id, different inner content). */
export interface PromptEditFingerprint {
	/** The target prompt's text at fingerprint time (editablePromptText). */
	expectedText: string;
	/** Messages after the target; an edit discards exactly these. */
	tailLength: number;
	/** Id of the record's last message at fingerprint time. */
	lastMessageId: string;
	/** Stable hash of the tail's full content (see tailHashOf): catches an
	 *  in-place edit the length/last-id fields cannot. */
	tailHash: string;
}

/** The record after an edit was accepted: everything up to and INCLUDING
 *  the edited prompt. */
export interface PromptTruncation {
	messages: LhMessage[];
	/** How many messages the edit discards (tailLength at truncation time). */
	removedCount: number;
	/** The target prompt's index in the original record. */
	targetIndex: number;
}

/**
 * The ordinary learner message this prompt id names, or null. "Ordinary"
 * means a native user message: markers/custom messages, assistant and tool
 * results are never editable prompts. A user message with no text blocks is
 * still ordinary (its text is "").
 */
function ordinaryUserMessage(message: LhMessage): (LhMessage & UserMessage) | null {
	if ((message as { role?: string }).role !== "user") return null;
	return message as LhMessage & UserMessage;
}

/** The editable text of a learner prompt, or null when this message is not
 *  an ordinary user message. String content is returned as-is; array content
 *  concatenates its text blocks with "\n" (images and every other block are
 *  ignored here and preserved by replacePromptText). */
export function editablePromptText(message: LhMessage): string | null {
	const user = ordinaryUserMessage(message);
	if (!user) return null;
	if (typeof user.content === "string") return user.content;
	return user.content
		.filter((block): block is TextContent => block.type === "text")
		.map((block) => block.text)
		.join("\n");
}

function assertEditableText(text: string, options?: PromptEditOptions): void {
	if (typeof text !== "string") throw new PromptEditError("The edited prompt must be text.");
	const max = options?.maxChars ?? PROMPT_EDIT_MAX_CHARS;
	if (text.length > max) throw new PromptEditError(`The edited prompt is longer than ${max} characters.`);
	if (!options?.allowEmpty && text.trim().length === 0) throw new PromptEditError("The edited prompt cannot be empty.");
}

/**
 * Replace ONLY the text of a learner prompt, preserving id, role, timestamp,
 * every other message field and every non-text content block (images).
 *
 * String content becomes the new string. Array content keeps all non-text
 * blocks in order and exactly ONE text block at the position of the first
 * text block (when there was none, the text block is inserted first); any
 * additional text blocks are folded away. Callers should pass text derived
 * from editablePromptText so no learner text is lost in that fold.
 *
 * Returns a new message; the input is never mutated. Throws PromptEditError
 * for a non-user message or invalid text.
 */
export function replacePromptText(
	message: LhMessage,
	text: string,
	options?: PromptEditOptions,
): LhMessage & UserMessage {
	const user = ordinaryUserMessage(message);
	if (!user) throw new PromptEditError("Only an ordinary learner prompt can be edited.");
	assertEditableText(text, options);
	if (typeof user.content === "string") return { ...user, content: text };
	const firstTextIndex = user.content.findIndex((block) => block.type === "text");
	const firstText = firstTextIndex >= 0 ? user.content[firstTextIndex] as TextContent : undefined;
	const replacement: TextContent = firstText ? { ...firstText, text } : { type: "text", text };
	const blocks = user.content.filter((block) => block.type !== "text") as (TextContent | ImageContent)[];
	// Count only surviving blocks so the text lands where the first text block
	// sat relative to the images around it.
	const insertAt = firstTextIndex < 0 ? 0 : user.content.slice(0, firstTextIndex).filter((block) => block.type !== "text").length;
	blocks.splice(insertAt, 0, replacement);
	return { ...user, content: blocks };
}

/**
 * Keep the record up to and INCLUDING the target learner prompt and drop
 * everything after it (the edited prompt is then re-run). Validates that the
 * target exists and is an ordinary user message; throws PromptEditError
 * otherwise. Returns a new array (messages are shared, never mutated) plus
 * the removed count for the confirmation copy ("discard N later messages").
 *
 * The caller must still prune/reconcile side threads, usage entries and
 * snapshots that referenced the discarded tail (see the module header), and
 * must persist through the store's saveMessages.
 */
export function truncateAfterPrompt(messages: readonly LhMessage[], messageId: string): PromptTruncation {
	const targetIndex = messages.findIndex((message) => message.id === messageId);
	if (targetIndex < 0) throw new PromptEditError("The prompt to edit is no longer in this session.");
	if (!ordinaryUserMessage(messages[targetIndex]!)) throw new PromptEditError("Only an ordinary learner prompt can be edited.");
	return {
		messages: messages.slice(0, targetIndex + 1),
		removedCount: messages.length - targetIndex - 1,
		targetIndex,
	};
}

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/**
 * 32-bit FNV-1a over a string's UTF-16 code units, as 8 lowercase hex digits.
 * The exact choice, so client and server agree: offset basis 0x811c9dc5,
 * prime 0x01000193, `hash ^= charCodeAt(i)` then `hash *= prime` (mod 2^32)
 * for every index in order.
 *
 * Why this hash: dependency-free and synchronous on both sides (no WebCrypto
 * promise, no node:crypto in browser code), deterministic across runtimes,
 * and good enough for a compare-and-swap token because the fingerprint also
 * pins the tail's length and final id. It is not a security primitive.
 */
function fnv1a32(text: string): string {
	let hash = FNV_OFFSET_BASIS;
	for (let index = 0; index < text.length; index++) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, FNV_PRIME);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

/** The tail hash exactly as the fingerprint carries it: FNV-1a (above) over
 *  `JSON.stringify` of the messages AFTER the target, in record order, with
 *  no projection or normalization. Both sides must hash the SAME native
 *  messages they were given (no optimistic or live-only entries), which is
 *  what makes an unchanged record hash identically on client and server. */
function tailHashOf(tail: readonly LhMessage[]): string {
	return fnv1a32(JSON.stringify(tail));
}

/**
 * The compare-and-swap fingerprint for editing `messageId`, or null when the
 * id is unknown or not an ordinary learner prompt. Stable for an unchanged
 * record; any append/truncation in the tail changes tailLength and/or
 * lastMessageId, an in-place tail edit changes tailHash, and editing the
 * target's text changes expectedText.
 */
export function promptEditFingerprint(messages: readonly LhMessage[], messageId: string): PromptEditFingerprint | null {
	const targetIndex = messages.findIndex((message) => message.id === messageId);
	if (targetIndex < 0) return null;
	const expectedText = editablePromptText(messages[targetIndex]!);
	if (expectedText === null) return null;
	const tail = messages.slice(targetIndex + 1);
	return {
		expectedText,
		tailLength: tail.length,
		lastMessageId: messages[messages.length - 1]!.id,
		tailHash: tailHashOf(tail),
	};
}

/**
 * Every editable prompt's fingerprint, keyed by message id, in ONE backward
 * pass: the projectView hot path calls this on every model notification, and
 * fingerprinting each prompt separately there re-stringified the whole
 * suffix (base64 images included) for every learner message.
 *
 * tailHash is fnv1a32(JSON.stringify(tail)), brackets included, so the shared
 * suffix JSON is accumulated once and hashed with fnv1aArray (which feeds the
 * brackets without materializing them). Values are identical to
 * promptEditFingerprint(messages, id) for every editable message; a
 * duplicated id keeps its FIRST occurrence, like that function's findIndex
 * (backward iteration overwrites later copies).
 */
export function promptEditFingerprints(messages: readonly LhMessage[]): Map<string, PromptEditFingerprint> {
	const fingerprints = new Map<string, PromptEditFingerprint>();
	const lastMessageId = messages.length > 0 ? messages[messages.length - 1]!.id : "";
	// The JSON of the messages after the current index, NEWEST first (record
	// order is this list read backward). Kept as separate strings so hashing
	// never copies or flattens the growing suffix.
	const tailJson: string[] = [];
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index]!;
		const expectedText = editablePromptText(message);
		if (expectedText !== null) {
			fingerprints.set(message.id, {
				expectedText,
				tailLength: messages.length - 1 - index,
				lastMessageId,
				tailHash: fnv1aArray(tailJson),
			});
		}
		tailJson.push(JSON.stringify(message));
	}
	return fingerprints;
}

/** fnv1a32("[" + elements in record order, comma-joined + "]") without
 *  building the bracketed string; `tailJson` holds the elements newest
 *  first. */
function fnv1aArray(tailJson: readonly string[]): string {
	let hash = FNV_OFFSET_BASIS;
	hash ^= 0x5b; // "["
	hash = Math.imul(hash, FNV_PRIME);
	for (let index = tailJson.length - 1; index >= 0; index--) {
		if (index < tailJson.length - 1) {
			hash ^= 0x2c; // ","
			hash = Math.imul(hash, FNV_PRIME);
		}
		const json = tailJson[index]!;
		for (let position = 0; position < json.length; position++) {
			hash ^= json.charCodeAt(position);
			hash = Math.imul(hash, FNV_PRIME);
		}
	}
	hash ^= 0x5d; // "]"
	hash = Math.imul(hash, FNV_PRIME);
	return (hash >>> 0).toString(16).padStart(8, "0");
}
