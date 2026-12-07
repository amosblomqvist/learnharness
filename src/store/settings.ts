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
import { writeFileAtomicSync } from "./atomic-write.ts";
import { parseFileAccessSettings, type FileAccessSettingsResult } from "../core/file-access.ts";
import {
	clearStorageIncident,
	quarantineCorruptFileSync,
	recordStorageIncident,
	recoverJsonFromBackupSync,
	writeRollingBackupSync,
} from "./storage-safety.ts";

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

function enforceFailClosedRecoveredSettings(parsed: unknown): { valid: true; value: UserSettings } | { valid: false } {
	const sanitized = sanitizeUserSettings(parsed);
	if (!sanitized) return { valid: false };
	const access = fileAccessFromRecord(parsed);
	if (!access.ok || !access.settings.restricted) {
		sanitized.agent = { ...sanitized.agent, fileAccess: { restricted: true, folders: [] } };
	}
	return { valid: true, value: sanitized };
}

/** The persisted record, or null when none exists (first boot). Runs the
 *  migration chain on every read — cheap: a no-op file check when current. */
export function readSettings(): UserSettings | null {
	const fileName = path.basename(SETTINGS_FILE);
	let raw: string;
	try {
		raw = fs.readFileSync(SETTINGS_FILE, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; // no settings.json yet — first boot
		recordStorageIncident({
			store: "settings",
			fileName,
			kind: "unreadable",
			message: `Could not read ${fileName}.`,
		});
		return null;
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		const record = sanitizeUserSettings(parsed);
		if (record) {
			if (!fileAccessFromRecord(parsed).ok) {
				// Unrelated section writes carry this safe placeholder, not a dropped
				// malformed policy that would silently restore unrestricted reads.
				record.agent = { ...record.agent, fileAccess: { restricted: true, folders: [] } };
			}
			clearStorageIncident("settings", fileName, ["quarantined", "unreadable"]);
			// Version chain (empty today): a future v2 migration slots in here —
			// `if (record.version > CURRENT_SETTINGS_VERSION) …`. Unknown NEWER
			// versions pass through untouched (the sanitizer preserved unknowns).
			return record;
		}
	} catch {
		// Fall through to backup recovery / quarantine.
	}

	const recovery = recoverJsonFromBackupSync(
		SETTINGS_FILE,
		raw,
		enforceFailClosedRecoveredSettings,
		{ store: "settings", allowInPlaceFallback: true },
	);
	return recovery.recovered ? recovery.value : null;
}

/** Persist the record (sanitized). Returns what was written. */
export function writeSettings(raw: unknown): UserSettings {
	const settings = sanitizeUserSettings(raw);
	if (!settings) throw new Error("settings record must be a JSON object");
	const accessResult = readFileAccessSettings();
	if (!accessResult.ok && settings.agent?.fileAccess === undefined) {
		// A whole-file corruption cannot be carried by readSettings (null).
		// Saving another preference repairs it into a BLOCKED policy unless
		// the write explicitly supplies a valid file-access preference.
		settings.agent = { ...settings.agent, fileAccess: { restricted: true, folders: [] } };
	}

	const stat = fs.lstatSync(/* turbopackIgnore: true */ SETTINGS_FILE, { throwIfNoEntry: false });
	if (stat && !stat.isSymbolicLink() && stat.isFile()) {
		try {
			const rawDisk = fs.readFileSync(SETTINGS_FILE, "utf-8");
			let parsedDisk: unknown;
			let validDisk = false;
			try {
				parsedDisk = JSON.parse(rawDisk);
				validDisk = sanitizeUserSettings(parsedDisk) !== null;
			} catch {
				validDisk = false;
			}
			if (!validDisk) {
				quarantineCorruptFileSync(SETTINGS_FILE, rawDisk, { move: false });
			} else if (accessResult.ok) {
				writeRollingBackupSync(SETTINGS_FILE, {
					validate: (parsed) => sanitizeUserSettings(parsed) !== null,
				});
			}
		} catch {
			// Let the atomic write attempt handle any underlying read failure.
		}
	}

	fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
	writeFileAtomicSync(SETTINGS_FILE, JSON.stringify(settings, null, "\t"), { allowInPlaceFallback: true });
	clearStorageIncident("settings", path.basename(SETTINGS_FILE), ["quarantined", "unreadable"]);
	return settings;
}

/** The typed adapter (core/ports.ts SettingsStore), for the composition root. */
export const settingsStore: SettingsStore = {
	readSettings,
	writeSettings,
};
