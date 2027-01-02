/**
 * Server-side persistence for THE user settings record (settings-storage
 * wave, 2026-09-19): data/settings.json (config.SETTINGS_FILE), under the
 * LH_DATA_DIR seam — read-modify-write, NOT a ledger. Non-secret product
 * preferences only; secrets stay in auth.json / .env.local.
 *
 * This adapter OWNS the lazy migrations:
 *  1. schema-version bumps (CURRENT_SETTINGS_VERSION) slot in here — the
 *     chain is empty today (v1 is the first shape); pure additions never
 *     bump, so an up-to-date file is always a no-op pass-through.
 *    (The legacy default-settings.json fold died with the chat section —
 *     per-session models, owner 2026-09-28.)
 *
 * Everything off disk is sanitized (core/settings.ts) before it reaches a
 * caller; everything written was already validated by the routes
 * (settings-body.ts) and is sanitized here again — the file can never hold
 * a value that would silently shift a knob.
 */

import fs from "node:fs";
import path from "node:path";
import { SETTINGS_FILE } from "../../config.ts";
import {
	sanitizeUserSettings,
	type UserSettings,
} from "../core/settings.ts";
import type { SettingsStore } from "../core/ports.ts";
import { isDictationEngineId } from "../core/dictation.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { parseFileAccessSettings, type FileAccessSettingsResult } from "../core/file-access.ts";
import { getGlobalMap, stampMatches, statFileSync, type FileStamp } from "./stat-cache.ts";

interface CachedSettingsFile {
	stamp: FileStamp;
	snapshot: { settings: UserSettings | null; dictationRoutingValid: boolean };
	fileAccess: FileAccessSettingsResult;
}
const settingsCache = getGlobalMap<CachedSettingsFile>(Symbol.for("lh.cache.settings"));

const FILE_ACCESS_ERROR = "File-access configuration cannot be read reliably. Learner-file access is blocked. Repair File access in Settings → Agent → Tools.";

/** Separate strict view: the ordinary settings API keeps its historical
 * null/default behavior, but source access must distinguish absent prefs
 * from existing corrupt/unreadable settings. Never expose raw JSON/errors. */
function fileAccessFromRecord(raw: unknown): FileAccessSettingsResult {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: FILE_ACCESS_ERROR };
	const agent = (raw as Record<string, unknown>).agent;
	if (agent === undefined) return { ok: true, settings: { restricted: false, folders: [] } };
	if (!agent || typeof agent !== "object" || Array.isArray(agent)) return { ok: false, error: FILE_ACCESS_ERROR };
	const value = (agent as Record<string, unknown>).fileAccess;
	if (value === undefined) return { ok: true, settings: { restricted: false, folders: [] } };
	const parsed = parseFileAccessSettings(value);
	if (!parsed.ok || parsed.settings.folders.some((folder) => folder !== "~" && !folder.startsWith("~/") && !path.isAbsolute(folder))) {
		return { ok: false, error: FILE_ACCESS_ERROR };
	}
	return parsed;
}

/** ENOENT from a dangling settings/ancestor symlink is NOT first boot.
 * Find the nearest existing entry and verify its directory is usable. */
function settingsAreAbsent(): boolean {
	let candidate = SETTINGS_FILE;
	for (;;) {
		try { fs.lstatSync(/* turbopackIgnore: true */ candidate); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
			const parent = path.dirname(candidate);
			if (parent === candidate) return false;
			candidate = parent;
			continue;
		}
		if (candidate === SETTINGS_FILE) return false;
		try {
			if (!fs.statSync(/* turbopackIgnore: true */ candidate).isDirectory()) return false;
			fs.accessSync(/* turbopackIgnore: true */ candidate, fs.constants.R_OK | fs.constants.X_OK);
			return true;
		} catch { return false; }
	}
}

function readSettingsFileUncached(): { snapshot: { settings: UserSettings | null; dictationRoutingValid: boolean }; fileAccess: FileAccessSettingsResult } {
	let raw: string;
	try {
		raw = fs.readFileSync(SETTINGS_FILE, "utf-8");
	} catch (error) {
		const absent = (error as NodeJS.ErrnoException).code === "ENOENT" && settingsAreAbsent();
		return {
			snapshot: { settings: null, dictationRoutingValid: absent },
			fileAccess: absent
				? { ok: true, settings: { restricted: false, folders: [] } }
				: { ok: false, error: FILE_ACCESS_ERROR },
		};
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return {
			snapshot: { settings: null, dictationRoutingValid: false },
			fileAccess: { ok: false, error: FILE_ACCESS_ERROR },
		};
	}
	const fileAccess = fileAccessFromRecord(parsed);
	const record = sanitizeUserSettings(parsed);
	if (!record) {
		return {
			snapshot: { settings: null, dictationRoutingValid: false },
			fileAccess,
		};
	}
	if (!fileAccess.ok) {
		// Unrelated section writes carry this safe placeholder, not a dropped
		// malformed policy that would silently restore unrestricted reads.
		record.agent = { ...record.agent, fileAccess: { restricted: true, folders: [] } };
	}
	// Version chain (empty today): a future v2 migration slots in here —
	// `if (record.version > CURRENT_SETTINGS_VERSION) …`. Unknown NEWER
	// versions pass through untouched (the sanitizer preserved unknowns).
	return {
		snapshot: { settings: record, dictationRoutingValid: dictationRoutingValid(parsed) },
		fileAccess,
	};
}

function readSettingsEntryCached(): CachedSettingsFile | null {
	const live = statFileSync(SETTINGS_FILE);
	if (!live) {
		settingsCache.delete(SETTINGS_FILE);
		return null;
	}
	const cached = settingsCache.get(SETTINGS_FILE);
	if (cached && stampMatches(cached.stamp, live)) return cached;
	const fresh = readSettingsFileUncached();
	const entry: CachedSettingsFile = {
		stamp: live,
		snapshot: fresh.snapshot,
		fileAccess: fresh.fileAccess,
	};
	settingsCache.set(SETTINGS_FILE, entry);
	return entry;
}

function readSettingsFileCached(): { snapshot: { settings: UserSettings | null; dictationRoutingValid: boolean }; fileAccess: FileAccessSettingsResult } {
	const entry = readSettingsEntryCached();
	if (!entry) return readSettingsFileUncached();
	return {
		snapshot: {
			settings: entry.snapshot.settings ? structuredClone(entry.snapshot.settings) : null,
			dictationRoutingValid: entry.snapshot.dictationRoutingValid,
		},
		fileAccess: structuredClone(entry.fileAccess),
	};
}

export function readFileAccessSettings(): FileAccessSettingsResult {
	return readSettingsFileCached().fileAccess;
}

/** Validate the unsanitized routing choice: a genuinely absent engine is
 * eligible for the legacy Deepgram default; a malformed explicit choice
 * must never be silently converted to that default. */
function dictationRoutingValid(raw: unknown): boolean {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
	const dictation = (raw as Record<string, unknown>).dictation;
	if (dictation === undefined) return true;
	if (!dictation || typeof dictation !== "object" || Array.isArray(dictation)) return false;
	const engine = (dictation as Record<string, unknown>).engine;
	return engine === undefined || isDictationEngineId(engine);
}

/** One disk snapshot. Keep the ordinary settings API's sanitized defaults,
 * but report whether the raw engine choice can safely determine audio routing. */
export function readSettingsSnapshot(): { settings: UserSettings | null; dictationRoutingValid: boolean } {
	return readSettingsFileCached().snapshot;
}

/** The persisted record, retaining its historical null/default semantics. */
export function readSettings(): UserSettings | null {
	return readSettingsSnapshot().settings;
}

type SettingsCommitObserver = (settings: UserSettings) => void;
const observerHost = globalThis as typeof globalThis & { __lhSettingsCommitObservers?: Set<SettingsCommitObserver> };
const commitObservers = observerHost.__lhSettingsCommitObservers ??= new Set<SettingsCommitObserver>();

/** Internal, live-only observers. Notify after the durable write but before
 * returning to the route; callbacks may latch a revocation, not run plugin code. */
export function observeSettingsCommits(observer: SettingsCommitObserver): () => void {
	commitObservers.add(observer);
	return () => { commitObservers.delete(observer); };
}

/** Persist the record (sanitized). Returns what was written. */
export function writeSettings(raw: unknown): UserSettings {
	const settings = sanitizeUserSettings(raw);
	if (!settings) throw new Error("settings record must be a JSON object");
	if (!readSettingsFileUncached().fileAccess.ok && settings.agent?.fileAccess === undefined) {
		// A whole-file corruption cannot be carried by readSettings (null).
		// Saving another preference repairs it into a BLOCKED policy unless
		// the write explicitly supplies a valid file-access preference.
		settings.agent = { ...settings.agent, fileAccess: { restricted: true, folders: [] } };
	}
	fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
	writeFileAtomicSync(SETTINGS_FILE, JSON.stringify(settings, null, "\t"), { allowInPlaceFallback: true });
	settingsCache.delete(SETTINGS_FILE);
	for (const observer of commitObservers) {
		try { observer(settings); } catch { /* Do not misreport an already-committed write. */ }
	}
	return settings;
}

/** The typed adapter (core/ports.ts SettingsStore), for the composition root. */
export const settingsStore: SettingsStore = {
	readSettings,
	writeSettings,
};
