/**
 * Hanson's fork: a chat record's file bytes, without re-serialising its big messages on every save.
 *
 * A chat with pasted or read images holds megabytes of base64 in a handful of messages, and every
 * save rewrites the whole file. Measured on a 33 MB chat (25 image messages, 27 MB): 65 ms to turn
 * the record into JSON text and 50-70 ms to turn that text into bytes, against 12 ms of disk. So
 * the bytes of each big message are kept after its first save and reused while the message is
 * unchanged.
 *
 *   const out = serializeChat(record);        // undefined: nothing big, use JSON.stringify as before
 *   write(out.bytes);                         // exactly Buffer.from(JSON.stringify(record, null, "\t"))
 *   out.keep(cachedRecord.messages);          // the cached copies keep their bytes for the next save
 *
 * The file format does not change: the bytes are identical to the plain serialiser's, and under
 * NODE_ENV=test every call checks that and throws on a difference.
 *
 * Reuse is exact, not trusted: a message's kept bytes are used only when everything about it still
 * matches, its big strings by value (`===`, immediate for the same string) and the rest through a
 * small JSON of the message with those strings left out. A message changed in place is serialised
 * again, like any other.
 */
import { randomUUID } from "node:crypto";

const CHECK_PARITY = process.env.NODE_ENV === "test";
/** A message joins in when one of its content blocks carries at least this much base64. Under test
 *  every message with such a block does, so the whole suite's chats run through the parity check. */
const BIG_BLOCK_CHARS = CHECK_PARITY ? 1 : 64 * 1024;
/** Within such a message, strings this long are compared by value instead of being copied into its outline. */
const LONG_STRING_CHARS = CHECK_PARITY ? 8 : 4 * 1024;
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
/** Stands in for a big message while the rest is serialised. Never written: random per process. */
const PLACEHOLDER = `\u0000lh-big-message-${randomUUID()}-`;
const PLACEHOLDER_IN_JSON = JSON.stringify(PLACEHOLDER).slice(1, -1);

function isBig(message: unknown): message is Record<string, unknown> {
	if (message === null || typeof message !== "object" || Array.isArray(message)) return false;
	const content = (message as { content?: unknown }).content;
	if (!Array.isArray(content)) return false;
	for (const block of content) {
		const data = block !== null && typeof block === "object" ? (block as { data?: unknown }).data : undefined;
		if (typeof data === "string" && data.length >= BIG_BLOCK_CHARS) return true;
	}
	return false;
}

/** Everything about a message except its long strings, which are returned beside it in order. */
function outlineOf(message: object): { outline: string; longStrings: string[] } | undefined {
	const longStrings: string[] = [];
	const outline = JSON.stringify(message, (_key, value: unknown) => {
		if (typeof value !== "string" || value.length < LONG_STRING_CHARS) return value;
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

export interface SerializedChat {
	/** The record's file content: the bytes of JSON.stringify(record, null, "\t"). */
	bytes: Buffer;
	/** After the write: `messages` are the store's own copies of the record's messages (same order);
	 *  each big one keeps its bytes for the next save. */
	keep(messages: readonly unknown[]): void;
}

/** The record's bytes with its big messages' bytes reused, or undefined when it has no big message
 *  (the caller then serialises it the plain way). */
export function serializeChat(record: { messages?: unknown }): SerializedChat | undefined {
	const messages = record.messages;
	if (!Array.isArray(messages)) return undefined;
	const big = new Map<number, Kept>();
	for (let index = 0; index < messages.length; index++) {
		const message: unknown = messages[index];
		if (!isBig(message)) continue;
		const now = outlineOf(message);
		if (!now) return undefined;
		const before = kept.get(message);
		if (before && same(before, now)) {
			big.set(index, before);
			continue;
		}
		const text = JSON.stringify(message, null, INDENT);
		if (text === undefined) return undefined; // a toJSON that returns nothing: leave it to the plain serialiser
		big.set(index, { bytes: Buffer.from(text.replaceAll("\n", MESSAGE_INDENT), "utf-8"), ...now });
	}
	if (big.size === 0) return undefined;
	// Everything else is serialised the plain way, with a short string standing in for each big message.
	const rest = JSON.stringify({ ...record, messages: messages.map((message: unknown, index) => (big.has(index) ? `${PLACEHOLDER}${index}` : message)) }, null, INDENT);
	const parts: Buffer[] = [];
	const mark = `"${PLACEHOLDER_IN_JSON}`;
	let from = 0;
	let found = 0;
	for (let at = rest.indexOf(mark); at !== -1; at = rest.indexOf(mark, from)) {
		const end = rest.indexOf('"', at + mark.length);
		const index = Number(rest.slice(at + mark.length, end));
		const entry = big.get(index);
		// A stand-in that is not one of ours (a message's own text can't produce it: the name is random
		// per process and never stored): give up and let the plain serialiser write the record.
		if (end === -1 || !entry || !/^\d+$/.test(rest.slice(at + mark.length, end))) return undefined;
		parts.push(Buffer.from(rest.slice(from, at), "utf-8"), entry.bytes);
		from = end + 1;
		found++;
	}
	if (found !== big.size) return undefined;
	parts.push(Buffer.from(rest.slice(from), "utf-8"));
	const bytes = Buffer.concat(parts);
	if (CHECK_PARITY && !bytes.equals(Buffer.from(JSON.stringify(record, null, INDENT), "utf-8"))) {
		throw new Error("serializeChat: the bytes differ from JSON.stringify(record, null, \"\\t\")");
	}
	return {
		bytes,
		keep(owned) {
			for (const [index, entry] of big) {
				const message: unknown = owned[index];
				if (message !== null && typeof message === "object") kept.set(message, entry);
			}
		},
	};
}
