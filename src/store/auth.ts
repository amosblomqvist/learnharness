/**
 * The AuthStore adapter (auth-keys wave, 2026-09-19): the flat {VAR: value}
 * auth.json map at config.AUTH_FILE — the SAME file the Electron app has
 * always hand-edited (owner decision: option A — same file, env-located,
 * zero migration). 0600, atomic writes, hand-edits keep working (the file
 * is re-read from disk on every access). Reserved endpoint-bound metadata
 * is kept in the same record but excluded from ordinary env-key projection.
 *
 * The server applies shape validation before ordinary key writes and env
 * precedence on top of authVars(). Endpoint-bound custom credentials use
 * their dedicated atomic writers below. Ordinary reads never throw
 * (absent/corrupt file = {} =
 * "no keys yet"); every write reads strictly (only an absent file is {})
 * so an unreadable or corrupt record is never overwritten as {}.
 * All writes preserve unrelated JSON values, including entries not yet
 * understood by this version. Only the ordinary read projection filters
 * out non-string values.
 */

import fs from "node:fs";
import path from "node:path";
import { AUTH_FILE } from "../../config.ts";
import type { AuthStore } from "../core/ports.ts";
import { CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import { CUSTOM_AUTH_BINDING, CUSTOM_AUTH_ENTRIES, isCustomAuthRecord, parseCustomAuthBinding, type CustomAuthBinding } from "../core/custom-provider-auth.ts";
import { CUSTOM_PROVIDER_ID, isCustomProviderId } from "../core/settings.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/** Custom transcription credentials are private to their one API base URL.
 * Never project the record into the ordinary key inventory or environment. */
const CUSTOM_STT_AUTH = "LH_CUSTOM_STT_AUTH";
export interface CustomSttAuth { baseUrl: string; key: string }

/** Storage failures happen before the atomic replacement commits. The
 * HTTP adapter may report that no changes were saved without disclosing
 * file contents, locations or filesystem errors. */
export class AuthStorageError extends Error {
	constructor(readonly code?: string) { super("Authorization storage unavailable"); }
}

/** ENOENT can also mean a dangling symlink in the file or its ancestors.
 * Confirm that the nearest existing parent is a usable directory, as for
 * the strict settings reader. */
function authFileIsAbsent(): boolean {
	let candidate = AUTH_FILE;
	for (;;) {
		try { fs.lstatSync(/* turbopackIgnore: true */ candidate); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
			const parent = path.dirname(candidate);
			if (parent === candidate) return false;
			candidate = parent;
			continue;
		}
		if (candidate === AUTH_FILE) return false;
		try {
			if (!fs.statSync(/* turbopackIgnore: true */ candidate).isDirectory()) return false;
			fs.accessSync(/* turbopackIgnore: true */ candidate, fs.constants.R_OK | fs.constants.X_OK);
			return true;
		} catch { return false; }
	}
}

/** The strict read behind every write: only an absent file is {}. An
 * unreadable, corrupt or non-object file throws, so a hand-edit typo is
 * never rewritten as a one-key file (issue #523). */
function readStoredMap(): Record<string, unknown> {
	let text: string;
	try {
		text = fs.readFileSync(AUTH_FILE, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT" && authFileIsAbsent()) return {};
		throw new AuthStorageError();
	}
	let raw: unknown;
	try { raw = JSON.parse(text); } catch { throw new AuthStorageError(); }
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new AuthStorageError();
	return raw as Record<string, unknown>;
}

/** The ordinary string projection: non-string values drop. */
function stringVars(raw: Record<string, unknown>): Record<string, string> {
	return Object.fromEntries(
		Object.entries(raw).filter(([name, v]) => name !== CUSTOM_STT_AUTH && typeof v === "string") as [string, string][],
	);
}

/** The flat string→string map, or {} for absent/corrupt/non-object. */
function readMap(): Record<string, string> {
	try {
		return stringVars(readStoredMap());
	} catch {
		return {}; // absent or corrupt — the documented state is "no keys yet"
	}
}

/** Presence only, on one strict read: malformed/unreadable storage is not
 * known absence. The forgiving env/admission read above stays unchanged. */
export function readStoredAuthPresence(ids: readonly string[]): boolean | null {
	try {
		const vars = stringVars(readStoredMap());
		return ids.some(id => Object.hasOwn(vars, id));
	} catch {
		return null;
	}
}

/** Write the map atomically at mode 0600: a partial write must never
 *  leave a 0644 file (secrets) or a truncated JSON (looks like "no keys").
 *  atomic-write.ts sets the mode on the temp file before the rename, so
 *  the mode never exists relaxed on the final path. */
function writeMap(map: Record<string, unknown>): void {
	try {
		fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
		writeFileAtomicSync(AUTH_FILE, `${JSON.stringify(map, null, "\t")}\n`, { mode: 0o600 });
	} catch (error) {
		throw new AuthStorageError((error as NodeJS.ErrnoException).code);
	}
}

export const authStore: AuthStore = {
	authVars() {
		return readMap();
	},
	setAuthVar(name, value) {
		assertOrdinaryVar(name);
		const map = readStoredMap();
		Object.defineProperty(map, name, { value, enumerable: true, configurable: true, writable: true });
		writeMap(map);
	},
	deleteAuthVar(name) {
		assertOrdinaryVar(name);
		const map = readStoredMap();
		if (!Object.hasOwn(map, name)) return; // absent = silent success, idempotent
		delete map[name];
		writeMap(map);
	},
};

/** Custom reads/writes additionally validate the reserved credential pair. */
function readCustomMap(): Record<string, unknown> {
	const map = readStoredMap();
	if (Object.hasOwn(map, CUSTOM_AUTH_BINDING) && !parseCustomAuthBinding(map[CUSTOM_AUTH_BINDING])) throw new Error("Invalid custom authorization record");
	if (Object.hasOwn(map, CUSTOM_AUTH_ENTRIES) && !parseCustomEntries(map[CUSTOM_AUTH_ENTRIES])) throw new Error("Invalid custom authorization record");
	if (Object.hasOwn(map, CUSTOM_PROVIDER.envVar) && typeof map[CUSTOM_PROVIDER.envVar] !== "string") throw new Error("Invalid custom credential record");
	return map;
}
function assertOrdinaryVar(name: string): void {
	if (isCustomAuthRecord(name) || name === CUSTOM_PROVIDER.envVar || name === CUSTOM_STT_AUTH) throw new Error("Use the custom endpoint editor");
}
/** One endpoint's stored authorization: its binding plus its key, both read
 *  from ONE snapshot so they can never drift apart. */
export interface StoredCustomAuth {
	binding?: CustomAuthBinding;
	fileKey: () => string | undefined;
}
/** The per-endpoint record, validated: `{version:1, entries:{[id]:{binding,key}}}`.
 *  A malformed record fails closed (never rewritten into an empty one). */
function parseCustomEntries(value: unknown): Record<string, { binding?: unknown; key?: unknown }> | undefined {
	if (value === undefined) return {};
	try {
		const raw = typeof value === "string" ? JSON.parse(value) : undefined;
		if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.version !== 1) return;
		const entries = (raw as Record<string, unknown>).entries;
		if (!entries || typeof entries !== "object" || Array.isArray(entries)) return;
		const out: Record<string, { binding?: unknown; key?: unknown }> = {};
		for (const [id, entry] of Object.entries(entries as Record<string, unknown>)) {
			if (!isCustomProviderId(id)) return;
			if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
			const rec = entry as Record<string, unknown>;
			if (rec.binding !== undefined && !parseCustomAuthBinding(rec.binding)) return;
			if (rec.key !== undefined && typeof rec.key !== "string") return;
			out[id] = { binding: rec.binding, key: rec.key };
		}
		return out;
	} catch { return; }
}
/** THE custom-file record holding every endpoint's pair. Reads the legacy
 *  single pair as the `custom` entry so the upgrade never asks for the key
 *  again; writes keep that legacy pair mirrored for a downgrade. */
export function readCustomAuth(providerId: string): StoredCustomAuth {
	const map = readCustomMap();
	const entries = parseCustomEntries(map[CUSTOM_AUTH_ENTRIES]);
	if (!entries) throw new Error("Invalid custom authorization record");
	const entry = entries[providerId];
	if (entry) return { binding: parseCustomAuthBinding(entry.binding), fileKey: () => entry.key as string | undefined };
	if (providerId !== CUSTOM_PROVIDER_ID) return { fileKey: () => undefined };
	return { binding: parseCustomAuthBinding(map[CUSTOM_AUTH_BINDING]), fileKey: () => map[CUSTOM_PROVIDER.envVar] as string | undefined };
}
/** Replace ONE endpoint's pair in a single atomic record write. Undefined
 *  binding+key forgets the endpoint. */
export function writeCustomAuth(providerId: string, binding: CustomAuthBinding | undefined, fileKey: string | undefined): void {
	if (!isCustomProviderId(providerId)) throw new Error("Invalid custom provider id");
	if (binding && (!parseCustomAuthBinding(JSON.stringify(binding)) || binding.providerId !== providerId)) throw new Error("Invalid custom authorization record");
	const map = readCustomMap();
	const entries = parseCustomEntries(map[CUSTOM_AUTH_ENTRIES]);
	if (!entries) throw new Error("Invalid custom authorization record");
	if (binding === undefined && fileKey === undefined) delete entries[providerId];
	else entries[providerId] = { ...(binding !== undefined ? { binding: JSON.stringify(binding) } : {}), ...(fileKey !== undefined ? { key: fileKey } : {}) };
	Object.defineProperty(map, CUSTOM_AUTH_ENTRIES, { value: JSON.stringify({ version: 1, entries }), enumerable: true, configurable: true, writable: true });
	// The `custom` endpoint mirrors the single-endpoint-era pair verbatim, so
	// an older build still finds the key and its authorization.
	if (providerId === CUSTOM_PROVIDER_ID) {
		if (fileKey === undefined) delete map[CUSTOM_PROVIDER.envVar];
		else Object.defineProperty(map, CUSTOM_PROVIDER.envVar, { value: fileKey, enumerable: true, configurable: true, writable: true });
		if (binding === undefined) delete map[CUSTOM_AUTH_BINDING];
		else Object.defineProperty(map, CUSTOM_AUTH_BINDING, { value: JSON.stringify(binding), enumerable: true, configurable: true, writable: true });
	}
	writeMap(map);
}

/** Read the bound credential from one snapshot; malformed/absent records are
 * unusable. Strict writes preserve unrelated entries in the auth file. */
export function readCustomSttAuth(): CustomSttAuth | undefined {
	try {
		const raw = readStoredMap()[CUSTOM_STT_AUTH];
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
		const { baseUrl, key } = raw as Record<string, unknown>;
		if (typeof baseUrl !== "string" || typeof key !== "string" || !/^[!-~]{1,8192}$/.test(key)) return undefined;
		return { baseUrl, key };
	} catch { return undefined; }
}

export function writeCustomSttAuth(credential: CustomSttAuth | undefined): void {
	const map = readStoredMap();
	if (credential) map[CUSTOM_STT_AUTH] = credential;
	else {
		if (!Object.hasOwn(map, CUSTOM_STT_AUTH)) return;
		delete map[CUSTOM_STT_AUTH];
	}
	writeMap(map);
}
