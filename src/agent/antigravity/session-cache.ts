import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { writeFileAtomicSync } from "../../fs/atomic-write.ts";

export interface AntigravityCheckpoint {
	schema: 1;
	acpSessionId: string;
	configurationHash: string;
	prefixHash: string;
	prefixLength: number;
	runDir: string;
	contextWindow?: number;
	hasContextStore?: boolean;
}

export interface AntigravityCheckpointStore {
	schema: 2;
	entries: AntigravityCheckpoint[];
}

const MAX_CHECKPOINTS = 4;
const HASH_PATTERN = /^[a-f0-9]{64}$/;

function canonicalizeJson(value: unknown): unknown {
	if (value === null || typeof value !== "object") return value;
	if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
		return canonicalizeJson((value as { toJSON: () => unknown }).toJSON());
	}
	if (Array.isArray(value)) {
		return value.map((item) => (item === undefined ? null : canonicalizeJson(item)));
	}
	const record = value as Record<string, unknown>;
	const sorted: Record<string, unknown> = {};
	for (const key of Object.keys(record).sort()) {
		const entry = record[key];
		if (entry !== undefined) sorted[key] = canonicalizeJson(entry);
	}
	return sorted;
}

export function antigravityStateHash(value: unknown): string {
	return createHash("sha256").update(JSON.stringify(canonicalizeJson(value))).digest("hex");
}

export function legacyAntigravityStateHash(value: unknown): string {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function pathKey(value: string, platform: NodeJS.Platform = process.platform): string {
	const resolved = path.resolve(value);
	return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
	return pathKey(a, platform) === pathKey(b, platform);
}

/** Isolated Antigravity ACP checkpoint namespace for one side-question thread,
 *  guaranteed disjoint from main chat IDs so side threads never touch or reuse
 *  the main lesson's parked ACP worker or private teacher checkpoints. */
export function antigravitySideSessionId(chatId: string, threadId: string): string {
	return `side\u0000${chatId}\u0000${threadId}`;
}

function sessionDirectory(profileDir: string, sessionId: string, create = false): string {
	const cacheDir = path.resolve(profileDir, "lh-sessions");
	const chatHash = createHash("sha256").update(sessionId).digest("hex");
	const directory = path.join(cacheDir, chatHash);
	for (const part of [cacheDir, directory]) {
		if (create) fs.mkdirSync(part, { recursive: true, mode: 0o700 });
		// lstat rejects links and junctions below the selected profile.
		if (!fs.lstatSync(part).isDirectory()) throw new Error("Invalid Antigravity session cache directory");
	}
	return directory;
}

function validatedCheckpoint(
	value: unknown,
	directory: string,
	platform: NodeJS.Platform = process.platform,
): AntigravityCheckpoint | null {
	if (value === null || typeof value !== "object") return null;
	const { schema, acpSessionId, configurationHash, prefixHash, prefixLength, runDir, contextWindow, hasContextStore } =
		value as Partial<AntigravityCheckpoint>;
	if (typeof runDir !== "string" || !path.isAbsolute(runDir)) return null;
	const resolvedRunDir = path.resolve(runDir);
	const canonicalForm =
		platform === "win32"
			? runDir.toLowerCase() === resolvedRunDir.toLowerCase()
			: runDir === resolvedRunDir;
	if (
		schema !== 1 || typeof acpSessionId !== "string" || !acpSessionId ||
		typeof configurationHash !== "string" || !HASH_PATTERN.test(configurationHash) ||
		typeof prefixHash !== "string" || !HASH_PATTERN.test(prefixHash) ||
		typeof prefixLength !== "number" || !Number.isSafeInteger(prefixLength) || prefixLength < 1 ||
		!canonicalForm || !samePath(path.dirname(resolvedRunDir), directory, platform) ||
		!path.basename(resolvedRunDir).startsWith("run-") ||
		(contextWindow !== undefined && (!Number.isSafeInteger(contextWindow) || contextWindow < 1)) ||
		(hasContextStore !== undefined && typeof hasContextStore !== "boolean")
	) return null;
	for (const part of [resolvedRunDir, path.join(resolvedRunDir, "cwd"), path.join(resolvedRunDir, "tmp")]) {
		if (!fs.lstatSync(part, { throwIfNoEntry: false })?.isDirectory()) return null;
	}
	return {
		schema, acpSessionId, configurationHash, prefixHash, prefixLength, runDir: resolvedRunDir,
		...(contextWindow === undefined ? {} : { contextWindow }),
		...(hasContextStore ? { hasContextStore: true } : {}),
	};
}

function readCheckpointEntries(directory: string): AntigravityCheckpoint[] {
	const file = path.join(directory, "state.json");
	if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return [];
	try {
		const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
		if (parsed !== null && typeof parsed === "object" && (parsed as Partial<AntigravityCheckpointStore>).schema === 2) {
			const rawEntries = (parsed as Partial<AntigravityCheckpointStore>).entries;
			if (!Array.isArray(rawEntries)) return [];
			return rawEntries
				.map((entry) => validatedCheckpoint(entry, directory))
				.filter((entry): entry is AntigravityCheckpoint => entry !== null);
		}
		const single = validatedCheckpoint(parsed, directory);
		return single ? [single] : [];
	} catch (error) {
		if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

function writeCheckpointRing(directory: string, entries: readonly AntigravityCheckpoint[]): void {
	const file = path.join(directory, "state.json");
	if (entries.length === 0) {
		try {
			fs.unlinkSync(file);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		return;
	}
	const store: AntigravityCheckpointStore = { schema: 2, entries: [...entries] };
	writeFileAtomicSync(file, JSON.stringify(store), { mode: 0o600 });
}

function removeUnreferencedRunDirs(
	candidates: readonly string[],
	remaining: readonly AntigravityCheckpoint[],
	keepRunDirs?: readonly string[],
): void {
	const referenced = new Set(remaining.map((entry) => pathKey(entry.runDir)));
	for (const runDir of keepRunDirs ?? []) referenced.add(pathKey(runDir));
	const seen = new Set<string>();
	for (const runDir of candidates) {
		const key = pathKey(runDir);
		if (seen.has(key)) continue;
		seen.add(key);
		if (referenced.has(key)) continue;
		try {
			fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
		} catch (error) {
			console.warn("Could not remove obsolete Antigravity session run directory:", error);
		}
	}
}

export function readAntigravityCheckpoints(profileDir: string, sessionId: string): AntigravityCheckpoint[] {
	try {
		return readCheckpointEntries(sessionDirectory(profileDir, sessionId));
	} catch {
		return [];
	}
}

export function readAntigravityCheckpoint(profileDir: string, sessionId: string): AntigravityCheckpoint | null {
	const entries = readAntigravityCheckpoints(profileDir, sessionId);
	return entries.at(-1) ?? null;
}

export function isAntigravityRunDirReferenced(profileDir: string, sessionId: string, runDir: string): boolean {
	return readAntigravityCheckpoints(profileDir, sessionId).some((entry) => samePath(entry.runDir, runDir));
}

export function writeAntigravityCheckpoint(profileDir: string, sessionId: string, checkpoint: AntigravityCheckpoint): void {
	const directory = sessionDirectory(profileDir, sessionId);
	const valid = validatedCheckpoint(checkpoint, directory);
	if (!valid) throw new Error("Invalid Antigravity session checkpoint");
	const existing = readCheckpointEntries(directory);
	writeFileAtomicSync(path.join(directory, "state.json"), JSON.stringify(valid), { mode: 0o600 });
	removeUnreferencedRunDirs(existing.map((entry) => entry.runDir), [valid]);
}

export function recordAntigravityCheckpoint(profileDir: string, sessionId: string, checkpoint: AntigravityCheckpoint): void {
	const directory = sessionDirectory(profileDir, sessionId);
	const valid = validatedCheckpoint(checkpoint, directory);
	if (!valid) throw new Error("Invalid Antigravity session checkpoint");
	const existing = readCheckpointEntries(directory);
	const filtered = existing.filter(
		(entry) =>
			entry.acpSessionId !== valid.acpSessionId &&
			!(
				entry.configurationHash === valid.configurationHash &&
				entry.prefixLength === valid.prefixLength &&
				entry.prefixHash === valid.prefixHash
			),
	);
	const combined = [...filtered, valid];
	const overflow = combined.length > MAX_CHECKPOINTS ? combined.length - MAX_CHECKPOINTS : 0;
	const retained = overflow > 0 ? combined.slice(overflow) : combined;
	const evictedDirs = existing
		.filter((entry) => !retained.some((kept) => kept.acpSessionId === entry.acpSessionId && samePath(kept.runDir, entry.runDir)))
		.map((entry) => entry.runDir);
	writeCheckpointRing(directory, retained);
	removeUnreferencedRunDirs(evictedDirs, retained);
}

export function pruneAntigravityCheckpoint(
	profileDir: string,
	sessionId: string,
	target: AntigravityCheckpoint,
	options?: { keepRunDir?: string },
): void {
	let directory: string;
	try {
		directory = sessionDirectory(profileDir, sessionId);
	} catch {
		return;
	}
	const existing = readCheckpointEntries(directory);
	const remaining = existing.filter(
		(entry) => entry.acpSessionId !== target.acpSessionId && !isDeepStrictEqual(entry, target),
	);
	if (remaining.length === existing.length) return;
	writeCheckpointRing(directory, remaining);
	removeUnreferencedRunDirs([target.runDir], remaining, options?.keepRunDir ? [options.keepRunDir] : undefined);
}

/** Claim a checkpoint synchronously before dispatch. The desktop has one writer per chat. */
export function consumeAntigravityCheckpoint(profileDir: string, sessionId: string, expected: AntigravityCheckpoint): boolean {
	let directory: string;
	try {
		directory = sessionDirectory(profileDir, sessionId);
	} catch {
		return false;
	}
	const current = readCheckpointEntries(directory);
	const index = current.findIndex((entry) => isDeepStrictEqual(entry, expected));
	if (index < 0) return false;
	const remaining = current.filter((_, i) => i !== index);
	try {
		writeCheckpointRing(directory, remaining);
		return true;
	} catch {
		return false;
	}
}

/** Discard owned resume pointers when the account can change. Keep the
 * provider's history and every work directory intact. */
export function forgetAllAntigravityCheckpoints(profileDir: string): void {
	const cacheDir = path.resolve(profileDir, "lh-sessions");
	if (!fs.lstatSync(cacheDir, { throwIfNoEntry: false })?.isDirectory()) return;
	for (const entry of fs.readdirSync(cacheDir, { withFileTypes: true })) {
		if (!entry.isDirectory() || !HASH_PATTERN.test(entry.name)) continue;
		const directory = path.join(cacheDir, entry.name);
		if (readCheckpointEntries(directory).length === 0) continue;
		try {
			fs.unlinkSync(path.join(directory, "state.json"));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
}

export function deleteAntigravityChatSession(profileDir: string, sessionId: string): void {
	const cacheDir = path.resolve(profileDir, "lh-sessions");
	if (!fs.lstatSync(cacheDir, { throwIfNoEntry: false })?.isDirectory()) return;
	const chatHash = createHash("sha256").update(sessionId).digest("hex");
	const directory = path.join(cacheDir, chatHash);
	if (!fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return;
	fs.rmSync(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
}

export function createAntigravitySessionRunDir(profileDir: string, sessionId: string): string {
	const directory = sessionDirectory(profileDir, sessionId, true);
	const runDir = fs.mkdtempSync(path.join(directory, "run-"));
	try {
		fs.mkdirSync(path.join(runDir, "cwd"), { mode: 0o700 });
		fs.mkdirSync(path.join(runDir, "tmp"), { mode: 0o700 });
		return runDir;
	} catch (error) {
		fs.rmSync(runDir, { recursive: true, force: true });
		throw error;
	}
}
