/**
 * Server-side persistence for THE user settings record (settings-storage
 * wave, 2026-09-19): data/settings.json (config.SETTINGS_FILE), under the
 * LH_DATA_DIR seam — read-modify-write, NOT a ledger. Non-secret product
 * preferences only; secrets stay in auth.json / .env.local.
 *
 * This adapter OWNS the lazy migrations:
 *  1. schema-version bumps (CURRENT_SETTINGS_VERSION) run here, on the raw
 *     JSON before sanitizing; pure additions never bump, so an up-to-date
 *     file is always a no-op pass-through.
 *     v1 → v2 (theme wave, phase 2): the appearance look overrides fold
 *     into a "<Active> (custom)" theme (core/theme-migration.ts). A record
 *     with none reads as v2 without a write. Otherwise the theme file is
 *     written first, then the record with version 2; a
 *     crash in between leaves an identical file the next run reuses.
 *     When either write cannot happen (restore in progress, unwritable
 *     dir), nothing is written: the migrated record and its theme are
 *     served from memory and the next read retries. A save in that state
 *     keeps the v1 look keys on disk (keepPendingLook).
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
	CURRENT_SETTINGS_VERSION,
	sanitizeUserSettings,
	type UserSettings,
} from "../core/settings.ts";
import { isThemeId, resolveTheme } from "../core/themes.ts";
import { LEGACY_LOOK_KEYS, migrateAppearanceV1, type MigratedTheme } from "../core/theme-migration.ts";
import { tryEnterAdmittedWrite } from "../core/restore-gate.ts";
import { listThemesOnDisk, setPendingMigrationTheme, themeStore } from "./themes.ts";
import type { SettingsStore } from "../core/ports.ts";
import { isDictationEngineId } from "../core/dictation.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { parseFileAccessSettings, type FileAccessSettingsResult } from "../core/file-access.ts";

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
export function settingsAreAbsent(): boolean {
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

export function readFileAccessSettings(): FileAccessSettingsResult {
	let raw: string;
	try { raw = fs.readFileSync(SETTINGS_FILE, "utf-8"); }
	catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" && settingsAreAbsent()
			? { ok: true, settings: { restricted: false, folders: [] } }
			: { ok: false, error: FILE_ACCESS_ERROR };
	}
	try { return fileAccessFromRecord(JSON.parse(raw)); }
	catch { return { ok: false, error: FILE_ACCESS_ERROR }; }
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

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The raw schema version; a record without a valid one is v1. */
function rawVersion(record: Record<string, unknown>): number {
	const v = record.version;
	return typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : 1;
}

/** The v2 form of a raw v1 record and the theme copy it selects. */
function planV2(record: Record<string, unknown>): { record: Record<string, unknown>; copy: MigratedTheme | null } {
	const customs = listThemesOnDisk();
	const raw = record.appearance;
	const active = resolveTheme(isRecord(raw) && isThemeId(raw.theme) ? raw.theme : undefined, customs);
	const { appearance, copy } = migrateAppearanceV1(raw, active, customs);
	const next: Record<string, unknown> = { ...record, version: CURRENT_SETTINGS_VERSION };
	if (raw !== undefined) next.appearance = appearance;
	return { record: next, copy };
}

function writeRecordFile(record: unknown): void {
	fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
	writeFileAtomicSync(SETTINGS_FILE, JSON.stringify(record, null, "\t"), { allowInPlaceFallback: true });
}

/** Warn once per distinct failure, not on every read. */
let lastMigrationFailure: string | null = null;

/** Bring a raw record to CURRENT_SETTINGS_VERSION, persisting the result
 *  when it can (see the header). Returns the raw record to sanitize. */
function migrate(parsed: unknown): unknown {
	if (!isRecord(parsed) || rawVersion(parsed) >= CURRENT_SETTINGS_VERSION) {
		setPendingMigrationTheme(null);
		return parsed;
	}
	const { record, copy } = planV2(parsed);
	// Nothing to fold: the v2 view needs no write (readers stay read-only);
	// the next save stamps version 2.
	if (!copy) {
		setPendingMigrationTheme(null);
		return record;
	}
	const release = tryEnterAdmittedWrite();
	let error: unknown = release ? null : new Error("restore in progress");
	if (release) {
		try {
			if (!copy.onDisk) themeStore.writeTheme(copy.id, copy.theme);
			// The raw record, not a sanitized one: only `version` and the
			// look keys change, so a malformed policy stays malformed.
			writeRecordFile(record);
		} catch (e) {
			error = e;
		} finally {
			release();
		}
	}
	const pending = !listThemesOnDisk().some((t) => t.id === copy.id) ? { ...copy.theme, id: copy.id, builtin: false } : null;
	const reason = error ? (error instanceof Error ? error.message : String(error)) : null;
	if (reason && reason !== lastMigrationFailure) console.warn(`[settings] v2 migration not saved yet, will retry: ${reason}`);
	lastMigrationFailure = reason;
	setPendingMigrationTheme(pending);
	return record;
}

/** A save while the disk record is still v1 (its migration could not be
 *  written): write the copy now, or else keep the v1 look keys and theme
 *  id so the next read folds them again and nothing is lost. */
function keepPendingLook(settings: UserSettings): UserSettings {
	let disk: unknown;
	try {
		disk = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8"));
	} catch {
		return settings;
	}
	if (!isRecord(disk) || rawVersion(disk) >= CURRENT_SETTINGS_VERSION) return settings;
	const { copy } = planV2(disk);
	if (!copy || copy.onDisk) return settings;
	try {
		themeStore.writeTheme(copy.id, copy.theme);
		return settings;
	} catch {
		const old = isRecord(disk.appearance) ? disk.appearance : {};
		const appearance: Record<string, unknown> = { ...settings.appearance };
		for (const key of LEGACY_LOOK_KEYS) {
			if (old[key] !== undefined && appearance[key] === undefined) appearance[key] = old[key];
		}
		if (appearance.theme === copy.id) {
			if (old.theme === undefined) delete appearance.theme;
			else appearance.theme = old.theme;
		}
		return sanitizeUserSettings({ ...settings, version: rawVersion(disk), appearance }) ?? settings;
	}
}

/** One disk snapshot. Keep the ordinary settings API's sanitized defaults,
 * but report whether the raw engine choice can safely determine audio routing. */
export function readSettingsSnapshot(): { settings: UserSettings | null; dictationRoutingValid: boolean } {
	let raw: string;
	try {
		raw = fs.readFileSync(SETTINGS_FILE, "utf-8");
	} catch (error) {
		return { settings: null, dictationRoutingValid: (error as NodeJS.ErrnoException).code === "ENOENT" && settingsAreAbsent() };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return { settings: null, dictationRoutingValid: false };
	}
	const record = sanitizeUserSettings(migrate(parsed));
	if (!record) return { settings: null, dictationRoutingValid: false };
	if (!fileAccessFromRecord(parsed).ok) {
		// Unrelated section writes carry this safe placeholder, not a dropped
		// malformed policy that would silently restore unrestricted reads.
		record.agent = { ...record.agent, fileAccess: { restricted: true, folders: [] } };
	}
	// Unknown NEWER versions pass through untouched (migrate skips them,
	// the sanitizer preserves unknowns).
	return { settings: record, dictationRoutingValid: dictationRoutingValid(parsed) };
}

/** The persisted record, retaining its historical null/default semantics. */
export function readSettings(): UserSettings | null {
	return readSettingsSnapshot().settings;
}

/** Persist the record (sanitized). Returns what was written. */
export function writeSettings(raw: unknown): UserSettings {
	const sanitized = sanitizeUserSettings(raw);
	if (!sanitized) throw new Error("settings record must be a JSON object");
	const settings = keepPendingLook(sanitized);
	if (!readFileAccessSettings().ok && settings.agent?.fileAccess === undefined) {
		// A whole-file corruption cannot be carried by readSettings (null).
		// Saving another preference repairs it into a BLOCKED policy unless
		// the write explicitly supplies a valid file-access preference.
		settings.agent = { ...settings.agent, fileAccess: { restricted: true, folders: [] } };
	}
	writeRecordFile(settings);
	return settings;
}

/** The typed adapter (core/ports.ts SettingsStore), for the composition root. */
export const settingsStore: SettingsStore = {
	readSettings,
	writeSettings,
};
