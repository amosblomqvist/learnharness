import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type {
	StorageHealthIncident,
	StorageHealthSnapshot,
	StorageIncidentKind,
	StorageStoreName,
} from "../core/storage-health.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

export class CorruptStoreError extends Error {
	readonly code = "CORRUPT_STORE";
	readonly store: StorageStoreName;
	readonly fileName: string;
	readonly quarantineFile?: string;

	constructor(store: StorageStoreName, fileName: string, message: string, quarantineFile?: string) {
		super(message);
		this.name = "CorruptStoreError";
		this.store = store;
		this.fileName = fileName;
		this.quarantineFile = quarantineFile;
	}
}

export class DataDirectoryLockError extends Error {
	readonly code = "DATA_DIR_LOCKED";
	readonly lockFile: string;
	readonly ownerPid: number;

	constructor(lockFile: string, ownerPid: number) {
		super(`Data directory is already locked by active server process PID ${ownerPid}.`);
		this.name = "DataDirectoryLockError";
		this.lockFile = lockFile;
		this.ownerPid = ownerPid;
	}
}

export interface DataDirectoryLockHandle {
	readonly lockFile: string;
	release: () => void;
}

interface StorageHealthRegistry {
	incidents: Map<string, StorageHealthIncident>;
	dismissed: Map<string, string>;
	lockHeld: boolean;
}

interface GlobalWithStorageHealth {
	__lhStorageHealth?: StorageHealthRegistry;
}

function registry(): StorageHealthRegistry {
	const g = globalThis as typeof globalThis & GlobalWithStorageHealth;
	return (g.__lhStorageHealth ??= {
		incidents: new Map<string, StorageHealthIncident>(),
		dismissed: new Map<string, string>(),
		lockHeld: false,
	});
}

function incidentKey(store: StorageStoreName, kind: StorageIncidentKind, fileName: string): string {
	return `${store}:${kind}:${fileName}`;
}

function incidentSignature(input: Omit<StorageHealthIncident, "id" | "recordedAt">): string {
	return `${input.quarantineFile ?? ""}|${input.corruptLineCount ?? ""}`;
}

export function recordStorageIncident(input: Omit<StorageHealthIncident, "id" | "recordedAt">): StorageHealthIncident {
	const reg = registry();
	const id = incidentKey(input.store, input.kind, input.fileName);
	const sig = incidentSignature(input);
	const existing = reg.incidents.get(id);
	const incident: StorageHealthIncident = {
		...input,
		id,
		recordedAt: new Date().toISOString(),
	};
	if (reg.dismissed.get(id) === sig) {
		return incident;
	}
	reg.dismissed.delete(id);
	reg.incidents.set(id, incident);
	if (!existing || existing.message !== incident.message || existing.corruptLineCount !== incident.corruptLineCount || existing.quarantineFile !== incident.quarantineFile) {
		emit("storage-health-changed", {});
	}
	return incident;
}

export function clearStorageIncident(
	store: StorageStoreName,
	fileName: string,
	kinds?: readonly StorageIncidentKind[],
): boolean {
	const reg = registry();
	let changed = false;
	const targetKinds = kinds ?? ["restored_from_backup", "quarantined", "unreadable", "corrupt_lines", "directory_error"];
	for (const kind of targetKinds) {
		const id = incidentKey(store, kind, fileName);
		reg.dismissed.delete(id);
		if (reg.incidents.delete(id)) changed = true;
	}
	if (changed) emit("storage-health-changed", {});
	return changed;
}

export function dismissStorageIncident(id?: string): boolean {
	const reg = registry();
	if (id) {
		const item = reg.incidents.get(id);
		if (!item) return false;
		reg.dismissed.set(id, incidentSignature(item));
		reg.incidents.delete(id);
		emit("storage-health-changed", {});
		return true;
	}
	if (reg.incidents.size === 0) return false;
	for (const [key, item] of reg.incidents) {
		reg.dismissed.set(key, incidentSignature(item));
	}
	reg.incidents.clear();
	emit("storage-health-changed", {});
	return true;
}

export function getStorageHealthSnapshot(): StorageHealthSnapshot {
	const reg = registry();
	return {
		incidents: [...reg.incidents.values()],
		lockHeld: reg.lockHeld,
	};
}

export function resetStorageHealthForTests(): void {
	const reg = registry();
	reg.incidents.clear();
	reg.dismissed.clear();
	reg.lockHeld = false;
}

export function backupPathFor(file: string): string {
	return `${file}.bak`;
}

/**
 * Snapshot the current on-disk JSON file to `<file>.bak` before overwriting.
 * Only valid regular JSON files (and never symlinks) overwrite an existing `.bak`.
 * Never uses `fs.renameSync` so existing atomic-rename fault tests remain isolated.
 */
export function writeRollingBackupSync(
	file: string,
	options?: { mode?: number; validate?: (parsed: unknown) => boolean },
): void {
	const stat = fs.lstatSync(/* turbopackIgnore: true */ file, { throwIfNoEntry: false });
	if (!stat || stat.isSymbolicLink() || !stat.isFile()) return;
	let raw: string;
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8");
	} catch {
		return;
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (options?.validate && !options.validate(parsed)) return;
	} catch {
		return;
	}

	const bak = backupPathFor(file);
	const bakStat = fs.lstatSync(/* turbopackIgnore: true */ bak, { throwIfNoEntry: false });
	if (bakStat?.isSymbolicLink()) fs.unlinkSync(/* turbopackIgnore: true */ bak);

	const fd = fs.openSync(/* turbopackIgnore: true */ bak, "w", options?.mode ?? 0o666);
	try {
		if (options?.mode !== undefined) fs.fchmodSync(fd, options.mode);
		fs.writeFileSync(fd, raw, "utf-8");
		fs.fsyncSync(fd);
	} finally {
		fs.closeSync(fd);
	}
}

export function removeBackupSync(file: string): void {
	try {
		fs.unlinkSync(/* turbopackIgnore: true */ backupPathFor(file));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

function quarantineTimestamp(): string {
	return new Date().toISOString().replace(/[:.]/g, "-");
}

function writePrivateExclusiveSync(dest: string, rawBytes: string, mode?: number): void {
	const fd = fs.openSync(/* turbopackIgnore: true */ dest, "wx", mode ?? 0o666);
	try {
		if (mode !== undefined) fs.fchmodSync(fd, mode);
		fs.writeFileSync(fd, rawBytes, "utf-8");
		fs.fsyncSync(fd);
	} finally {
		fs.closeSync(fd);
	}
}

/**
 * Preserve corrupt file contents under `<file>.corrupt-<timestamp>-<hash>`.
 * When `move` is false (unrecovered file), deduplicates by SHA-256 content so
 * repeated reads do not proliferate identical `.corrupt-*` copies.
 */
export function quarantineCorruptFileSync(
	file: string,
	rawBytes: string,
	options?: { mode?: number; move?: boolean },
): string | undefined {
	const dir = path.dirname(file);
	const base = path.basename(file);
	const prefix = `${base}.corrupt-`;
	const hash = createHash("sha256").update(rawBytes, "utf-8").digest("hex").slice(0, 8);

	if (!options?.move) {
		try {
			for (const entry of fs.readdirSync(/* turbopackIgnore: true */ dir)) {
				if (!entry.startsWith(prefix)) continue;
				const candidate = path.join(/* turbopackIgnore: true */ dir, entry);
				try {
					if (fs.readFileSync(/* turbopackIgnore: true */ candidate, "utf-8") === rawBytes) return candidate;
				} catch {
					// Ignore unreadable quarantine candidate and proceed.
				}
			}
		} catch {
			// Directory may not exist yet or be unreadable.
		}
	}

	fs.mkdirSync(dir, { recursive: true });
	const stamp = quarantineTimestamp();
	for (let attempt = 0; attempt < 5; attempt++) {
		const suffix = attempt === 0 ? `${stamp}-${hash}` : `${stamp}-${hash}-${attempt}`;
		const dest = path.join(/* turbopackIgnore: true */ dir, `${prefix}${suffix}`);
		if (options?.move) {
			try {
				fs.renameSync(/* turbopackIgnore: true */ file, /* turbopackIgnore: true */ dest);
				if (options.mode !== undefined && process.platform !== "win32") {
					fs.chmodSync(/* turbopackIgnore: true */ dest, options.mode);
				}
				return dest;
			} catch {
				// Fallback to exclusive copy if rename fails (e.g., Windows sharing hold).
			}
		}
		try {
			writePrivateExclusiveSync(dest, rawBytes, options?.mode);
			if (options?.move) {
				try {
					fs.unlinkSync(/* turbopackIgnore: true */ file);
				} catch {
					// Next atomic write will replace `file`.
				}
			}
			return dest;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
			return undefined;
		}
	}
	return undefined;
}

export type RecoveryResult<T> =
	| { recovered: true; value: T; quarantineFile?: string }
	| { recovered: false; quarantineFile?: string };

/**
 * Attempt to recover a corrupt JSON store file from its sibling `.bak`.
 * If `.bak` is valid, moves corrupt bytes to `.corrupt-*`, writes the restored
 * record atomically, and records `restored_from_backup`.
 * Otherwise writes a deduplicated `.corrupt-*` copy (keeping original bytes on
 * disk so later writes refuse overwrite) and records `quarantined`.
 */
export function recoverJsonFromBackupSync<T>(
	file: string,
	rawCorrupt: string,
	validate: (parsed: unknown) => { valid: true; value: T } | { valid: false },
	options: {
		store: StorageStoreName;
		mode?: number;
		allowInPlaceFallback?: boolean;
		serialize?: (value: NoInfer<T>) => string;
		trailingNewline?: boolean;
	},
): RecoveryResult<T> {
	const fileName = path.basename(file);
	const bak = backupPathFor(file);
	const bakStat = fs.lstatSync(/* turbopackIgnore: true */ bak, { throwIfNoEntry: false });
	if (bakStat && !bakStat.isSymbolicLink() && bakStat.isFile()) {
		try {
			const bakRaw = fs.readFileSync(/* turbopackIgnore: true */ bak, "utf-8");
			const bakParsed: unknown = JSON.parse(bakRaw);
			const check = validate(bakParsed);
			if (check.valid) {
				const quarantineFile = quarantineCorruptFileSync(file, rawCorrupt, {
					mode: options.mode,
					move: true,
				});
				const text = options.serialize
					? options.serialize(check.value)
					: JSON.stringify(check.value, null, "\t") + (options.trailingNewline ? "\n" : "");
				writeFileAtomicSync(file, text, {
					mode: options.mode,
					allowInPlaceFallback: options.allowInPlaceFallback,
				});
				const quarantineName = quarantineFile ? path.basename(quarantineFile) : undefined;
				clearStorageIncident(options.store, fileName, ["quarantined", "unreadable"]);
				recordStorageIncident({
					store: options.store,
					fileName,
					kind: "restored_from_backup",
					...(quarantineName ? { quarantineFile: quarantineName } : {}),
					message: quarantineName
						? `${fileName} was corrupt and restored from backup (corrupt copy saved as ${quarantineName}).`
						: `${fileName} was corrupt and restored from backup.`,
				});
				console.warn(
					quarantineName
						? `[store] Restored corrupt ${fileName} from backup; quarantined corrupt file as ${quarantineName}`
						: `[store] Restored corrupt ${fileName} from backup`,
				);
				return { recovered: true, value: check.value, quarantineFile };
			}
		} catch {
			// Invalid or unreadable .bak — fall through to unrecovered quarantine.
		}
	}

	const quarantineFile = quarantineCorruptFileSync(file, rawCorrupt, {
		mode: options.mode,
		move: false,
	});
	const quarantineName = quarantineFile ? path.basename(quarantineFile) : undefined;
	recordStorageIncident({
		store: options.store,
		fileName,
		kind: "quarantined",
		...(quarantineName ? { quarantineFile: quarantineName } : {}),
		message: quarantineName
			? `${fileName} is corrupt and could not be restored automatically (quarantined copy: ${quarantineName}). Writes are blocked to prevent data loss.`
			: `${fileName} is corrupt and could not be restored automatically. Writes are blocked to prevent data loss.`,
	});
	console.error(
		quarantineName
			? `[store] Corrupt ${fileName} without valid backup; quarantined copy at ${quarantineName}`
			: `[store] Corrupt ${fileName} without valid backup`,
	);
	return { recovered: false, quarantineFile };
}

function isPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

function readLockPid(lockFile: string): number | null {
	try {
		const raw = fs.readFileSync(/* turbopackIgnore: true */ lockFile, "utf-8");
		const parsed = JSON.parse(raw) as { pid?: unknown };
		return typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0
			? parsed.pid
			: null;
	} catch {
		return null;
	}
}

/**
 * Acquire an exclusive server owner lock at `<dataDir>/.lock`.
 * Skipped automatically under `NODE_ENV === "test"` unless `force` is true.
 */
export function acquireDataDirectoryLock(
	dataDir: string = PATHS.data,
	options?: { force?: boolean },
): DataDirectoryLockHandle | null {
	if (process.env.NODE_ENV === "test" && !options?.force) {
		return null;
	}
	fs.mkdirSync(dataDir, { recursive: true });
	const lockFile = path.join(/* turbopackIgnore: true */ dataDir, ".lock");

	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const fd = fs.openSync(/* turbopackIgnore: true */ lockFile, "wx");
			try {
				fs.writeFileSync(
					fd,
					JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }, null, "\t"),
					"utf-8",
				);
			} finally {
				fs.closeSync(fd);
			}
			registry().lockHeld = true;
			let released = false;
			const release = () => {
				if (released) return;
				released = true;
				if (readLockPid(lockFile) === process.pid) {
					try {
						fs.unlinkSync(/* turbopackIgnore: true */ lockFile);
					} catch {
						// Ignore if already removed.
					}
				}
				registry().lockHeld = false;
			};
			process.once("exit", release);
			return { lockFile, release };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			const ownerPid = readLockPid(lockFile);
			if (ownerPid === process.pid) {
				registry().lockHeld = true;
				return {
					lockFile,
					release: () => {
						if (readLockPid(lockFile) === process.pid) {
							try {
								fs.unlinkSync(lockFile);
							} catch {
								// Ignore if already removed.
							}
						}
						registry().lockHeld = false;
					},
				};
			}
			if (ownerPid !== null && isPidAlive(ownerPid)) {
				throw new DataDirectoryLockError(lockFile, ownerPid);
			}
			try {
				fs.unlinkSync(/* turbopackIgnore: true */ lockFile);
			} catch {
				// Ignore race on stale lock removal before retry.
			}
		}
	}

	const ownerPid = readLockPid(lockFile) ?? 0;
	throw new DataDirectoryLockError(lockFile, ownerPid);
}
