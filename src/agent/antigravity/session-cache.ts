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
}

const HASH_PATTERN = /^[a-f0-9]{64}$/;

export function antigravityStateHash(value: unknown): string {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex");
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

function validatedCheckpoint(value: unknown, directory: string): AntigravityCheckpoint | null {
	if (value === null || typeof value !== "object") return null;
	const { schema, acpSessionId, configurationHash, prefixHash, prefixLength, runDir, contextWindow } = value as Partial<AntigravityCheckpoint>;
	if (
		schema !== 1 || typeof acpSessionId !== "string" || !acpSessionId ||
		typeof configurationHash !== "string" || !HASH_PATTERN.test(configurationHash) ||
		typeof prefixHash !== "string" || !HASH_PATTERN.test(prefixHash) ||
		typeof prefixLength !== "number" || !Number.isSafeInteger(prefixLength) || prefixLength < 1 ||
		typeof runDir !== "string" || runDir !== path.resolve(runDir) ||
		path.dirname(runDir) !== directory || !path.basename(runDir).startsWith("run-") ||
		(contextWindow !== undefined && (!Number.isSafeInteger(contextWindow) || contextWindow < 1))
	) return null;
	for (const part of [runDir, path.join(runDir, "cwd"), path.join(runDir, "tmp")]) {
		if (!fs.lstatSync(part, { throwIfNoEntry: false })?.isDirectory()) return null;
	}
	return {
		schema, acpSessionId, configurationHash, prefixHash, prefixLength, runDir,
		...(contextWindow === undefined ? {} : { contextWindow }),
	};
}

export function readAntigravityCheckpoint(profileDir: string, sessionId: string): AntigravityCheckpoint | null {
	try {
		return readCheckpointFile(sessionDirectory(profileDir, sessionId));
	} catch {
		return null;
	}
}

function readCheckpointFile(directory: string): AntigravityCheckpoint | null {
	const file = path.join(directory, "state.json");
	if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
	try {
		return validatedCheckpoint(JSON.parse(fs.readFileSync(file, "utf8")), directory);
	} catch (error) {
		if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

export function writeAntigravityCheckpoint(profileDir: string, sessionId: string, checkpoint: AntigravityCheckpoint): void {
	const directory = sessionDirectory(profileDir, sessionId);
	const valid = validatedCheckpoint(checkpoint, directory);
	if (!valid) throw new Error("Invalid Antigravity session checkpoint");
	writeFileAtomicSync(path.join(directory, "state.json"), JSON.stringify(valid), { mode: 0o600 });
}

/** Claim a checkpoint synchronously before dispatch. The desktop has one writer per chat. */
export function consumeAntigravityCheckpoint(profileDir: string, sessionId: string, expected: AntigravityCheckpoint): boolean {
	const current = readAntigravityCheckpoint(profileDir, sessionId);
	if (!current || !isDeepStrictEqual(current, expected)) return false;
	try {
		fs.unlinkSync(path.join(sessionDirectory(profileDir, sessionId), "state.json"));
		return true;
	} catch {
		return false;
	}
}

export function forgetAntigravityCheckpoint(profileDir: string, sessionId: string): void {
	try {
		fs.unlinkSync(path.join(sessionDirectory(profileDir, sessionId), "state.json"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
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
		if (!readCheckpointFile(directory)) continue;
		try {
			fs.unlinkSync(path.join(directory, "state.json"));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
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
