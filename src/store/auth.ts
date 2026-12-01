/**
 * The AuthStore adapter (auth-keys wave, 2026-09-19): the flat {VAR: value}
 * auth.json map at config.AUTH_FILE — the SAME file the Electron app has
 * always hand-edited (owner decision: option A — same file, env-located,
 * zero migration). 0600, atomic writes, hand-edits keep working (the file
 * is re-read from disk on every access).
 *
 * The server (src/server/keys.ts) is the only intended writer: it applies
 * shape validation before setAuthVar and env precedence on top of
 * authVars(). Ordinary reads never throw (absent/corrupt file = {} =
 * "no keys yet"); custom-only pair reads/writes below are deliberately
 * strict so an unreadable private record is never overwritten as {}.
 * Ordinary writes preserve unknown string vars verbatim
 * (forward-compat: future entries — e.g. a plans-login token — ride along
 * untouched until a catalog entry adopts them).
 */

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { AUTH_FILE } from "../../config.ts";
import type { AuthStore } from "../core/ports.ts";
import { CUSTOM_PROVIDER, isReservedAuthWriteKey } from "../core/auth-keys.ts";
import { CUSTOM_AUTH_BINDING, parseCustomAuthBinding, type CustomAuthBinding } from "../core/custom-provider-auth.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/** The flat string→string map, or {} for absent/corrupt/non-object. */
function readMap(): Record<string, string> {
	try {
		const raw = JSON.parse(fs.readFileSync(AUTH_FILE, "utf-8"));
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
		return Object.fromEntries(
			Object.entries(raw).filter(([, v]) => typeof v === "string") as [string, string][],
		);
	} catch {
		return {}; // absent or corrupt — the documented state is "no keys yet"
	}
}

/** Write the map atomically at mode 0600: a partial write must never
 *  leave a 0644 file (secrets) or a truncated JSON (looks like "no keys").
 *  atomic-write.ts sets the mode on the temp file before the rename, so
 *  the mode never exists relaxed on the final path. */
function writeMap(map: Record<string, unknown>): void {
	fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
	writeFileAtomicSync(AUTH_FILE, `${JSON.stringify(map, null, "\t")}\n`, { mode: 0o600 });
}

export const authStore: AuthStore = {
	authVars() {
		return readMap();
	},
	setAuthVar(name, value) {
		assertOrdinaryVar(name);
		const map = readMap();
		map[name] = value;
		writeMap(map);
	},
	deleteAuthVar(name) {
		assertOrdinaryVar(name);
		const map = readMap();
		if (!(name in map)) return; // absent = silent success, idempotent
		delete map[name];
		writeMap(map);
	},
};

function readStrictAuthMap(unavailableMessage: string): Record<string, unknown> {
	let text: string;
	try { text = fs.readFileSync(AUTH_FILE, "utf8"); }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw new Error(unavailableMessage); }
	let raw: unknown;
	try { raw = JSON.parse(text); } catch { throw new Error(unavailableMessage); }
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(unavailableMessage);
	return raw as Record<string, unknown>;
}

/** Custom writes must never turn an unreadable/corrupt private file into {}.
 * Other providers retain their existing adapter semantics. Unknown JSON values
 * survive custom-only updates, not just the ordinary string projection. */
function readCustomMap(): Record<string, unknown> {
	const map = readStrictAuthMap("Custom authorization storage unavailable");
	if (Object.hasOwn(map, CUSTOM_AUTH_BINDING) && !parseCustomAuthBinding(map[CUSTOM_AUTH_BINDING])) throw new Error("Invalid custom authorization record");
	if (Object.hasOwn(map, CUSTOM_PROVIDER.envVar) && typeof map[CUSTOM_PROVIDER.envVar] !== "string") throw new Error("Invalid custom credential record");
	return map;
}
function assertOrdinaryVar(name: string): void {
	if (name === CUSTOM_AUTH_BINDING || name === CUSTOM_PROVIDER.envVar) throw new Error("Use the custom endpoint editor");
	if (isReservedAuthWriteKey(name)) throw new Error("Reserved authorization key");
}
/** One immutable file snapshot. Keyless callers never invoke fileKey(). */
export function readCustomAuth() {
	const map = readCustomMap();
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

export const SyncAuthRecordSchema = z.object({
	clientId: z.string().optional(),
	clientSecret: z.string().optional(),
	tokens: z.object({
		access_token: z.string().optional(),
		refresh_token: z.string().optional(),
		expiry_date: z.number().optional(),
		token_type: z.string().optional(),
		scope: z.string().optional(),
	}).optional(),
	accountEmail: z.string().optional(),
	accountName: z.string().optional(),
});

export type SyncAuthRecord = z.infer<typeof SyncAuthRecordSchema>;

export function syncAuthKey(providerId: string): string {
	return `SYNC_${providerId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_AUTH`;
}

export function readSyncAuth(providerId: string): SyncAuthRecord | undefined {
	const map = readStrictAuthMap("Sync authorization storage unavailable");
	const key = syncAuthKey(providerId);
	if (!Object.hasOwn(map, key) || map[key] === undefined) return undefined;
	let candidate: unknown = map[key];
	if (typeof candidate === "string") {
		try { candidate = JSON.parse(candidate); }
		catch { throw new Error("Invalid sync authorization record"); }
	}
	const parsed = SyncAuthRecordSchema.safeParse(candidate);
	if (!parsed.success) throw new Error("Invalid sync authorization record");
	return parsed.data;
}

export function writeSyncAuth(providerId: string, record: SyncAuthRecord): void {
	const parsed = SyncAuthRecordSchema.safeParse(record);
	if (!parsed.success) throw new Error("Invalid sync authorization record");
	const map = readStrictAuthMap("Sync authorization storage unavailable");
	const key = syncAuthKey(providerId);
	Object.defineProperty(map, key, {
		value: JSON.stringify(parsed.data),
		enumerable: true,
		configurable: true,
		writable: true,
	});
	writeMap(map);
}

export function deleteSyncAuth(providerId: string): void {
	const map = readStrictAuthMap("Sync authorization storage unavailable");
	const key = syncAuthKey(providerId);
	if (!Object.hasOwn(map, key)) return;
	delete map[key];
	writeMap(map);
}
