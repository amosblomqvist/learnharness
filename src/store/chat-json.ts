/**
 * Hanson's fork: a chat record's file bytes, without re-serialising its big messages on every save.
 *
 * A chat with pasted or read images holds megabytes of base64 in a handful of messages, and every
 * save rewrites the whole file. Measured on a 33 MB chat (25 image messages, 27 MB): 65 ms to turn
 * the record into JSON text and 50-70 ms to turn that text into bytes, against 12 ms of disk. So
 * the bytes of each big message are kept after it is first serialised here and reused while the
 * message is unchanged.
 *
 *   const bytes = serializeChat(record, cached.messages);  // undefined: use JSON.stringify as before
 *   write(bytes);                                          // exactly Buffer.from(JSON.stringify(record, null, "\t"))
 *
 * The file format does not change: the bytes are identical to the plain serialiser's, and under
 * NODE_ENV=test every call checks that and throws on a difference.
 *
 * Only the store's own message objects take part: the ones in `owned`, which came out of JSON.parse
 * (a file read, or the store's copy of what it wrote), so they are plain data with no getters, no
 * toJSON and ordinary arrays. A message handed in from outside is serialised the plain way with the
 * rest of the record, whatever it is; so is everything when the record or its message list is
 * anything but an ordinary object and array, when one of the store's messages has had a toJSON
 * attached, when the list changes while the record is being serialised, or when anything in here
 * throws. Not covered, because no data can do it: an accessor that answers differently each time it
 * is read (the plain serialiser would read it once, this reads it twice).
 *
 * Reuse is exact, not trusted: a message's kept bytes are used only when everything about it still
 * matches, its long strings by value (`===`, immediate for the same string) and the rest through a
 * small JSON of the message with those strings left out. A message changed in place is serialised
 * again, like any other.
 */
import { randomUUID } from "node:crypto";

export interface ChatJsonLimits {
	/** A message takes part when one of its content blocks carries at least this much base64. */
	bigBlockChars: number;
	/** Within such a message, strings this long are compared by value instead of being copied into its outline. */
	longStringChars: number;
}
export const CHAT_JSON_LIMITS: ChatJsonLimits = { bigBlockChars: 64 * 1024, longStringChars: 4 * 1024 };
/** Under test every message with such a block takes part, so the whole suite's chats run through the parity check. */
const TEST_LIMITS: ChatJsonLimits = { bigBlockChars: 1, longStringChars: 8 };
const CHECK_PARITY = process.env.NODE_ENV === "test";
const INDENT = "\t";
/** Messages sit two levels deep: `{ "messages": [ <message> ] }`. */
const MESSAGE_INDENT = "\n\t\t";

interface Kept {
	/** The message's JSON at its place in the file. */
	bytes: Buffer;
	/** The message with its long strings left out (see outlineOf). */
	outline: string;
	longStrings: string[];
}

const kept = new WeakMap<object, Kept>();
/** Stands in for a big message while the rest is serialised. Never written and never handed to
 *  anything outside this module: random per process. */
const PLACEHOLDER = `\u0000lh-big-message-${randomUUID()}-`;
const PLACEHOLDER_IN_JSON = JSON.stringify(PLACEHOLDER).slice(1, -1);

/** `message` is one of the store's own (plain data): reading its fields runs no code. */
function isBig(message: unknown, limits: ChatJsonLimits): message is object {
	if (message === null || typeof message !== "object" || Array.isArray(message)) return false;
	const content = (message as { content?: unknown }).content;
	if (!Array.isArray(content)) return false;
	for (let i = 0; i < content.length; i++) {
		const block: unknown = content[i];
		const data = block !== null && typeof block === "object" ? (block as { data?: unknown }).data : undefined;
		if (typeof data === "string" && data.length >= limits.bigBlockChars) return true;
	}
	return false;
}

/** Everything about a message except its long strings, which are returned beside it in order. */
function outlineOf(message: object, limits: ChatJsonLimits): { outline: string; longStrings: string[] } | undefined {
	const longStrings: string[] = [];
	const outline = JSON.stringify(message, (_key, value: unknown) => {
		if (typeof value !== "string" || value.length < limits.longStringChars) return value;
		longStrings.push(value);
		return { [PLACEHOLDER]: value.length };
	});
	return outline === undefined ? undefined : { outline, longStrings };
}

function same(a: Kept, b: { outline: string; longStrings: string[] }): boolean {
	if (a.outline !== b.outline || a.longStrings.length !== b.longStrings.length) return false;
	for (let i = 0; i < b.longStrings.length; i++) if (a.longStrings[i] !== b.longStrings[i]) return false;
	return true;
}

/** An ordinary array: JSON.stringify walks its indexes and nothing else. */
function ordinaryArray(value: unknown): value is unknown[] {
	return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype && typeof (value as { toJSON?: unknown }).toJSON !== "function";
}

/**
 * The record's file content, the bytes of JSON.stringify(record, null, "\t"), with the bytes of
 * its big messages reused; or undefined when there is nothing to reuse or the record is not an
 * ordinary one (the caller then serialises it the plain way).
 *
 * `owned`: the store's own message objects for this chat (its cached record's `messages`). Only
 * these take part.
 */
export function serializeChat(record: object, owned: readonly unknown[], limits: ChatJsonLimits = CHECK_PARITY ? TEST_LIMITS : CHAT_JSON_LIMITS): Buffer | undefined {
	let bytes: Buffer | undefined;
	// Anything unexpected in here (it reads fields JSON.stringify might not) hands the record to the plain serialiser.
	try { bytes = reuseBytes(record, owned, limits); } catch { return undefined; }
	if (bytes && CHECK_PARITY && !bytes.equals(Buffer.from(JSON.stringify(record, null, INDENT), "utf-8"))) {
		throw new Error("serializeChat: the bytes differ from JSON.stringify(record, null, \"\\t\")");
	}
	return bytes;
}

function reuseBytes(record: object, owned: readonly unknown[], limits: ChatJsonLimits): Buffer | undefined {
	if (Object.getPrototypeOf(record) !== Object.prototype || typeof (record as { toJSON?: unknown }).toJSON === "function") return undefined;
	const slot = Object.getOwnPropertyDescriptor(record, "messages");
	// An own, enumerable, plain `messages` value: what JSON.stringify would read, read once.
	if (!slot || !slot.enumerable || !("value" in slot) || !ordinaryArray(slot.value)) return undefined;
	const messages = slot.value;
	const ownedBig = new Set<unknown>();
	for (let i = 0; i < owned.length; i++) if (isBig(owned[i], limits)) ownedBig.add(owned[i]);
	if (ownedBig.size === 0) return undefined;
	const big = new Map<number, Kept>();
	const standIns: unknown[] = new Array<unknown>(messages.length);
	for (let index = 0; index < messages.length; index++) {
		const message: unknown = messages[index];
		standIns[index] = message;
		// A serialiser someone attached to it would be told its place in the list: the plain way handles that.
		if (!ownedBig.has(message) || typeof (message as { toJSON?: unknown }).toJSON === "function") continue;
		const now = outlineOf(message as object, limits);
		if (!now) continue;
		let entry = kept.get(message as object);
		if (!entry || !same(entry, now)) {
			const text = JSON.stringify(message, null, INDENT);
			if (text === undefined) continue;
			entry = { bytes: Buffer.from(text.replaceAll("\n", MESSAGE_INDENT), "utf-8"), ...now };
			kept.set(message as object, entry);
		}
		big.set(index, entry);
		standIns[index] = `${PLACEHOLDER}${index}`;
	}
	if (big.size === 0) return undefined;
	// Everything else is serialised the plain way, with a short string standing in for each big message.
	const rest = JSON.stringify({ ...record, messages: standIns }, null, INDENT);
	// A serialiser inside the record that changed the list meanwhile: what was captured is not what JSON.stringify would write.
	if (messages.length !== standIns.length) return undefined;
	for (let index = 0; index < messages.length; index++) {
		if (big.has(index) ? !ownedBig.has(messages[index]) || kept.get(messages[index] as object) !== big.get(index) : messages[index] !== standIns[index]) return undefined;
	}
	const parts: Buffer[] = [];
	const mark = `"${PLACEHOLDER_IN_JSON}`;
	let from = 0;
	let found = 0;
	for (let at = rest.indexOf(mark); at !== -1; at = rest.indexOf(mark, from)) {
		const end = rest.indexOf('"', at + mark.length);
		const digits = end === -1 ? "" : rest.slice(at + mark.length, end);
		const entry = /^\d+$/.test(digits) ? big.get(Number(digits)) : undefined;
		// A stand-in sits alone on its line, as an element of `messages`. Anything else that looks like
		// one (it can't come from saved data: the name is random per process) ends the attempt.
		if (!entry || rest.slice(at - MESSAGE_INDENT.length, at) !== MESSAGE_INDENT || !/^[,\n]/.test(rest.slice(end + 1, end + 2))) return undefined;
		parts.push(Buffer.from(rest.slice(from, at), "utf-8"), entry.bytes);
		from = end + 1;
		found++;
	}
	if (found !== big.size) return undefined;
	parts.push(Buffer.from(rest.slice(from), "utf-8"));
	return Buffer.concat(parts);
}
