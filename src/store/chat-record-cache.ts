/**
 * Fork: bounded LRU record cache for parsed chat JSON files.
 *
 * Keeps up to RECORD_CACHE_BYTES (128 MiB) of parsed ChatRecords keyed by chat
 * id and validated by file stat signature, plus zero-reparse cache refresh
 * (writtenRecord) after atomic writes. Callers always receive fresh top-level
 * objects and top-level arrays so they can replace fields and push/splice
 * freely; deeper objects are shared (and deep-frozen under NODE_ENV=test so
 * accidental deep mutations fail loudly).
 */

import type { ChatRecord } from "../core/contracts.ts";

// 128 MiB: a chat with many pasted images passes 32 MiB, and one that does not fit is parsed again on
// every read (measured: ~72 ms per read of a 33 MB chat, several reads per message; 0 ms once cached).
export const RECORD_CACHE_BYTES = 128 * 1024 * 1024;
const FREEZE_CACHED_RECORDS = process.env.NODE_ENV === "test";

function deepFreeze(value: unknown, seen = new WeakSet<object>()): void {
	if (!value || typeof value !== "object" || seen.has(value)) return;
	seen.add(value);
	Object.freeze(value);
	if (Array.isArray(value)) for (const item of value) deepFreeze(item, seen);
	else for (const item of Object.values(value)) deepFreeze(item, seen);
}

/** Shallow copy of the record and its top-level arrays so callers can mutate them freely. */
export function copyRecord(record: ChatRecord): ChatRecord {
	const copy: Record<string, unknown> = { ...record };
	for (const [key, value] of Object.entries(copy)) if (Array.isArray(value)) copy[key] = [...value];
	return copy as unknown as ChatRecord;
}

/** What a fresh parse of the file writeChat just wrote returns, without
 *  parsing it: values the previous cached record already holds are cache-
 *  owned and reused as they are; every other value goes through JSON, so
 *  the cache shares nothing the caller still holds and keeps nothing JSON
 *  drops or transforms (undefined, Dates). */
export function writtenRecord(stamped: ChatRecord, json: string, previous: ChatRecord | undefined): ChatRecord {
	if (!previous) return JSON.parse(json) as ChatRecord;
	const owned = new Set<unknown>();
	for (const value of Object.values(previous)) {
		if (Array.isArray(value)) for (const item of value) owned.add(item);
		else owned.add(value);
	}
	const viaJson = (value: unknown): unknown => {
		if (owned.has(value)) return value;
		const text = JSON.stringify(value);
		return text === undefined ? undefined : JSON.parse(text);
	};
	const record: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(stamped)) {
		const copy = Array.isArray(value) ? Array.from(value, (item) => viaJson(item) ?? null) : viaJson(value);
		if (copy !== undefined) record[key] = copy;
	}
	return record as unknown as ChatRecord;
}

export interface ChatRecordCache {
	/** Raw cached record (for serializeChat byte-reuse before forgetting). */
	peekRaw(id: string): ChatRecord | undefined;
	/** Read if signature matches; promotes to MRU unless `touch === false`. */
	get(id: string, signature: string, touch?: boolean): ChatRecord | undefined;
	remember(id: string, signature: string, bytes: number, record: ChatRecord): void;
	forget(id: string): void;
	clear(): void;
}

export function createChatRecordCache(maxBytes = RECORD_CACHE_BYTES): ChatRecordCache {
	const entries = new Map<string, { signature: string; bytes: number; record: ChatRecord }>();
	let totalBytes = 0;

	const forget = (id: string): void => {
		const cached = entries.get(id);
		if (!cached) return;
		entries.delete(id);
		totalBytes -= cached.bytes;
	};

	return {
		peekRaw(id) {
			return entries.get(id)?.record;
		},
		get(id, signature, touch = true) {
			const cached = entries.get(id);
			if (!cached || cached.signature !== signature) return undefined;
			if (touch) {
				entries.delete(id);
				entries.set(id, cached);
			}
			return copyRecord(cached.record);
		},
		remember(id, signature, bytes, record) {
			forget(id);
			if (bytes > maxBytes) return;
			if (FREEZE_CACHED_RECORDS) deepFreeze(record);
			while (totalBytes + bytes > maxBytes) {
				const oldest = entries.keys().next().value;
				if (oldest === undefined) break;
				forget(oldest);
			}
			entries.set(id, { signature, bytes, record });
			totalBytes += bytes;
		},
		forget,
		clear() {
			entries.clear();
			totalBytes = 0;
		},
	};
}
