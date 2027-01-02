/**
 * The AuthStore adapter (auth-keys wave, 2026-09-19): the flat {VAR: value}
 * auth.json map at config.AUTH_FILE — the SAME file the Electron app has
 * always hand-edited (owner decision: option A — same file, env-located,
 * zero migration). 0600, atomic writes, hand-edits keep working (stat-validated
 * cache with racy-stat guard in stat-cache.ts). Reserved endpoint-bound metadata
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
import { CUSTOM_AUTH_BINDING, parseCustomAuthBinding, type CustomAuthBinding } from "../core/custom-provider-auth.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { getGlobalMap, stampMatches, statFileSync, type FileStamp } from "./stat-cache.ts";

interface CachedAuthFile {
	stamp: FileStamp;
	raw: Record<string, unknown>;
	vars: Record<string, string>;
}
const authCache = getGlobalMap<CachedAuthFile>(Symbol.for("lh.cache.auth"));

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

/** Stat-validated read cache for read-only auth queries. Writes always call
 *  readStoredMap() uncached so unreadable/corrupt files are never overwritten. */
function readStoredMapCached(): CachedAuthFile | null {
	const live = statFileSync(AUTH_FILE);
	if (!live) {
		authCache.delete(AUTH_FILE);
		return null;
	}
	const cached = authCache.get(AUTH_FILE);
	if (cached && stampMatches(cached.stamp, live)) return cached;
	const raw = readStoredMap();
	const entry: CachedAuthFile = { stamp: live, raw, vars: stringVars(raw) };
	authCache.set(AUTH_FILE, entry);
	return entry;
}

/** The flat string→string map, or {} for absent/corrupt/non-object. */
function readMap(): Record<string, string> {
	try {
		const cached = readStoredMapCached();
		return cached ? { ...cached.vars } : stringVars(readStoredMap());
	} catch {
		return {}; // absent or corrupt — the documented state is "no keys yet"
	}
}

/** Presence only, on one strict read: malformed/unreadable storage is not
 * known absence. The forgiving env/admission read above stays unchanged. */
export function readStoredAuthPresence(ids: readonly string[]): boolean | null {
	try {
		const cached = readStoredMapCached();
		const vars = cached ? cached.vars : stringVars(readStoredMap());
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
		authCache.delete(AUTH_FILE);
	} catch (error) {
		authCache.delete(AUTH_FILE);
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
function validateCustomMap(map: Record<string, unknown>): Record<string, unknown> {
	if (Object.hasOwn(map, CUSTOM_AUTH_BINDING) && !parseCustomAuthBinding(map[CUSTOM_AUTH_BINDING])) throw new Error("Invalid custom authorization record");
	if (Object.hasOwn(map, CUSTOM_PROVIDER.envVar) && typeof map[CUSTOM_PROVIDER.envVar] !== "string") throw new Error("Invalid custom credential record");
	return map;
}
function readCustomMap(): Record<string, unknown> {
	return validateCustomMap(readStoredMap());
}
function assertOrdinaryVar(name: string): void {
	if (name === CUSTOM_AUTH_BINDING || name === CUSTOM_PROVIDER.envVar || name === CUSTOM_STT_AUTH) throw new Error("Use the custom endpoint editor");
}
/** One immutable file snapshot. Keyless callers never invoke fileKey(). */
export function readCustomAuth() {
	const cached = readStoredMapCached();
	const map = validateCustomMap(cached ? cached.raw : readStoredMap());
	return { binding: parseCustomAuthBinding(map[CUSTOM_AUTH_BINDING]), fileKey: () => map[CUSTOM_PROVIDER.envVar] as string | undefined };
}
/** Replace just the custom pair in ONE existing atomic record write. */
export function writeCustomAuth(binding: CustomAuthBinding | undefined, fileKey: string | undefined): void {
	const map = readCustomMap();
	if (binding && !parseCustomAuthBinding(JSON.stringify(binding))) throw new Error("Invalid custom authorization record");
	if (fileKey === undefined) delete map[CUSTOM_PROVIDER.envVar];
	else Object.defineProperty(map, CUSTOM_PROVIDER.envVar, { value: fileKey, enumerable: true, configurable: true, writable: true });
	if (binding === undefined) delete map[CUSTOM_AUTH_BINDING];
	else Object.defineProperty(map, CUSTOM_AUTH_BINDING, { value: JSON.stringify(binding), enumerable: true, configurable: true, writable: true });
	writeMap(map);
}

/** Read the bound credential from one snapshot; malformed/absent records are
 * unusable. Strict writes preserve unrelated entries in the auth file. */
export function readCustomSttAuth(): CustomSttAuth | undefined {
	try {
		const cached = readStoredMapCached();
		const raw = (cached ? cached.raw : readStoredMap())[CUSTOM_STT_AUTH];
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
