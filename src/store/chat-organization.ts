/**
 * Hanson's fork: <DATA_ROOT>/chat-organization.json, where a chat's pin,
 * archive and project live, so changing one rewrites this small file and
 * never the chat's (possibly very large) record.
 *
 *   { "version": 1, "chats": { "<chat id>": { "pinned"?: boolean, "archived"?: boolean, "projectId"?: string | null } } }
 *
 * An entry's fields override the same fields of the chat record on every
 * read (src/store/chats.ts); `projectId: null` means "in no project". A chat
 * without an entry keeps the flags its record holds, so nothing migrates.
 * Record writes copy the current flags into the record too, so an older
 * build that ignores this file still sees nearly current flags.
 *
 * Reads re-stat the file every time and re-parse only when its signature
 * changes, so a second server process on the same data folder sees changes
 * at once. Everything read is sanitized; a missing, corrupt or foreign file
 * means "no overrides" and the next write replaces it. Writes are atomic.
 * No locking: two processes changing organization at the same instant race,
 * and the last write wins.
 */
import fs from "node:fs";
import path from "node:path";

import { PATHS } from "../../config.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { fileStatSignature } from "./stat-signature.ts";

export interface ChatOrganization {
	pinned?: boolean;
	archived?: boolean;
	/** null: explicitly in no project, whatever the record says. */
	projectId?: string | null;
}

/** The organization fields a chat record or list row carries. */
interface Organized {
	pinned?: boolean;
	archived?: boolean;
	projectId?: string;
}

const CHAT_ID = /^[A-Za-z0-9_-]+$/;

function sanitizeEntry(raw: unknown): ChatOrganization | undefined {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
	const value = raw as Record<string, unknown>;
	const entry: ChatOrganization = {};
	if (typeof value.pinned === "boolean") entry.pinned = value.pinned;
	if (typeof value.archived === "boolean") entry.archived = value.archived;
	if (value.projectId === null || (typeof value.projectId === "string" && value.projectId !== "")) entry.projectId = value.projectId;
	return Object.keys(entry).length > 0 ? Object.freeze(entry) : undefined;
}

/** The file's entries; anything not of the documented shape is dropped. */
export function sanitizeChatOrganization(raw: unknown): Map<string, ChatOrganization> {
	const entries = new Map<string, ChatOrganization>();
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return entries;
	const file = raw as Record<string, unknown>;
	if (file.version !== 1 || typeof file.chats !== "object" || file.chats === null || Array.isArray(file.chats)) return entries;
	for (const [id, value] of Object.entries(file.chats)) {
		if (!CHAT_ID.test(id)) continue;
		const entry = sanitizeEntry(value);
		if (entry) entries.set(id, entry);
	}
	return entries;
}

/** `row` with `entry` applied, as a shallow copy; `row` itself when there is no entry. */
export function withOrganization<T extends Organized>(row: T, entry: ChatOrganization | undefined): T {
	if (!entry) return row;
	const copy: T = { ...row };
	if (entry.pinned !== undefined) copy.pinned = entry.pinned;
	if (entry.archived !== undefined) copy.archived = entry.archived;
	if (entry.projectId === null) delete copy.projectId;
	else if (entry.projectId !== undefined) copy.projectId = entry.projectId;
	return copy;
}

export interface ChatOrganizationStore {
	/** The chat's overrides, or undefined when it has none (or the file is unreadable). */
	entry(id: string): ChatOrganization | undefined;
	/** Every chat's overrides, for one listing (one stat instead of one per chat). */
	entries(): ReadonlyMap<string, ChatOrganization>;
	/** Merge `updates` into the chat's entry; undefined fields are left as they are. */
	update(id: string, updates: ChatOrganization): void;
	/** Drop the chat's entry (a deleted chat). */
	remove(id: string): void;
}

export function createChatOrganizationStore(file: string): ChatOrganizationStore {
	let cache: { signature: string; entries: Map<string, ChatOrganization> } | undefined;
	const read = (): Map<string, ChatOrganization> => {
		let stat: fs.Stats | undefined;
		try {
			stat = fs.statSync(/* turbopackIgnore: true */ file, { throwIfNoEntry: false });
		} catch {
			stat = undefined;
		}
		if (!stat) {
			cache = undefined;
			return new Map();
		}
		const signature = fileStatSignature(stat);
		if (cache?.signature === signature) return cache.entries;
		let entries: Map<string, ChatOrganization>;
		try {
			entries = sanitizeChatOrganization(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8")));
		} catch {
			entries = new Map();
		}
		cache = { signature, entries };
		return entries;
	};
	const write = (entries: Map<string, ChatOrganization>): void => {
		const chats: Record<string, ChatOrganization> = {};
		for (const [id, entry] of entries)
			Object.defineProperty(chats, id, { value: entry, enumerable: true, configurable: true, writable: true });
		fs.mkdirSync(path.dirname(file), { recursive: true });
		writeFileAtomicSync(file, JSON.stringify({ version: 1, chats }, null, "\t"));
		cache = undefined; // the next read re-stats and takes what landed
	};
	return {
		entry(id) {
			return read().get(id);
		},
		entries: read,
		update(id, updates) {
			if (!CHAT_ID.test(id)) throw new Error(`Invalid chat id: ${id}`);
			const entries = new Map(read());
			const merged = sanitizeEntry({
				...entries.get(id),
				...Object.fromEntries(Object.entries(updates).filter(([, value]) => value !== undefined)),
			});
			if (merged) entries.set(id, merged);
			else entries.delete(id);
			write(entries);
		},
		remove(id) {
			const entries = read();
			if (!entries.has(id)) return;
			const rest = new Map(entries);
			rest.delete(id);
			write(rest);
		},
	};
}

export const CHAT_ORGANIZATION_FILE = path.join(/* turbopackIgnore: true */ PATHS.data, "chat-organization.json");
