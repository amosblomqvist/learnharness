import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { officialAntigravityCliPath } from "./release.ts";

export const ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE = "AGY_CLI_DISABLE_AUTO_UPDATE";

export type AntigravityMaintenanceKind = "install" | "update";

/** Test seams for lease heartbeat and stale-PID expiry. */
export const antigravityLeaseHeartbeatMs = { current: 30_000 };
export const antigravityLeaseStaleMs = { current: 120_000 };

/** Removes all keys matching `keys`, matching case-insensitively on Windows. */
export function deleteEnvKeys(
	env: Record<string, string | undefined>,
	keys: readonly string[],
	platform: NodeJS.Platform = process.platform,
): void {
	if (platform === "win32") {
		const targets = new Set(keys.map((key) => key.toUpperCase()));
		for (const existingKey of Object.keys(env)) {
			if (targets.has(existingKey.toUpperCase())) {
				delete env[existingKey];
			}
		}
		return;
	}
	for (const key of keys) {
		delete env[key];
	}
}

/** Sets `key = value`, clearing case-variants on Windows first. */
export function setEnvKey(
	env: Record<string, string | undefined>,
	key: string,
	value: string,
	platform: NodeJS.Platform = process.platform,
): void {
	deleteEnvKeys(env, [key], platform);
	env[key] = value;
}

export class AntigravityUpdateInProgressError extends Error {
	constructor() {
		super("Antigravity CLI maintenance is in progress. Try again when it finishes.");
	}
}

export class AntigravityProfileBusyError extends Error {
	constructor() {
		super("Another Antigravity operation is using this profile. Wait for it to finish or answer its pending question, then retry.");
	}
}

export interface AntigravityProcessLease {
	track(child: ChildProcess, releaseOnClose?: boolean): void;
	release(): void;
}

const UNMANAGED_LEASE: AntigravityProcessLease = { track() {}, release() {} };

// The executable is shared by installed and development copies of LearnHarness.
export function antigravityCoordinationDir(homeDir: string = os.homedir()): string {
	return path.join(/* turbopackIgnore: true */ homeDir, ".learnharness", "antigravity");
}

function resolveDeepestRealpath(targetPath: string): string {
	const missing: string[] = [];
	let current = path.resolve(/* turbopackIgnore: true */ targetPath);
	for (;;) {
		try {
			const real = fs.realpathSync.native(current);
			return missing.length === 0 ? real : path.join(/* turbopackIgnore: true */ real, ...missing.reverse());
		} catch {
			const parent = path.dirname(current);
			if (parent === current) return path.resolve(/* turbopackIgnore: true */ targetPath);
			missing.push(path.basename(current));
			current = parent;
		}
	}
}

function executableIdentity(executablePath: string, platform: NodeJS.Platform = process.platform): string {
	const identity = resolveDeepestRealpath(executablePath);
	return platform === "win32" ? identity.toLowerCase() : identity;
}

function leaseDirectory(identity: string, coordinationDir: string): string {
	const key = createHash("sha256").update(identity).digest("hex");
	return path.join(/* turbopackIgnore: true */ coordinationDir, key);
}

function pidIsAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fff_ffff) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// A PID that we cannot inspect may still belong to a live process.
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

function directoryContents(directory: string): string[] {
	try {
		return fs.readdirSync(directory);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

type LeaseConflictMode = "all" | "maintenance" | "update" | "install";

interface LeaseRecord {
	schema: 1;
	kind: "use" | "install" | "update" | "profile";
	ownerPid: number;
	childPid?: number;
	createdAt: number;
	updatedAt: number;
}

const LEASE_FILENAME_PATTERN = /^(use|install|update|maintenance|profile)-(\d+)-[a-f\d-]+$/u;

function parseLeasePayload(raw: string, fallbackOwnerPid: number, fallbackMtimeMs: number): {
	ownerPid: number;
	childPid: number | undefined;
	updatedAt: number;
} {
	const trimmed = raw.trim();
	if (trimmed.startsWith("{")) {
		try {
			const parsed = JSON.parse(trimmed) as Partial<LeaseRecord>;
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				const ownerPid =
					typeof parsed.ownerPid === "number" && Number.isInteger(parsed.ownerPid) && parsed.ownerPid > 0
						? parsed.ownerPid
						: fallbackOwnerPid;
				const childPid =
					typeof parsed.childPid === "number" && Number.isInteger(parsed.childPid) && parsed.childPid > 0
						? parsed.childPid
						: undefined;
				const updatedAt =
					typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt) && parsed.updatedAt > 0
						? parsed.updatedAt
						: fallbackMtimeMs;
				return { ownerPid, childPid, updatedAt };
			}
		} catch {
			// Fall back to legacy/partial parsing below.
		}
	}
	const numericChild = /^\d+$/u.test(trimmed) ? Number(trimmed) : undefined;
	return {
		ownerPid: fallbackOwnerPid,
		childPid: numericChild,
		updatedAt: fallbackMtimeMs,
	};
}

function isIgnorableLeaseFsError(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException | undefined)?.code;
	return code === "ENOENT" || code === "EPERM" || code === "EBUSY" || code === "EISDIR";
}

function kindMatchesMode(prefix: string, mode: LeaseConflictMode): boolean {
	switch (mode) {
		case "all":
			return true;
		case "maintenance":
			return prefix === "install" || prefix === "update" || prefix === "maintenance";
		case "update":
			return prefix === "update" || prefix === "maintenance";
		case "install":
			return prefix === "install";
	}
}

function hasConflictingLease(directory: string, mode: LeaseConflictMode, own?: string): boolean {
	const now = Date.now();
	const staleMs = Math.max(0, antigravityLeaseStaleMs.current);
	for (const name of directoryContents(directory)) {
		if (name === own) continue;
		const match = LEASE_FILENAME_PATTERN.exec(name);
		if (!match || !kindMatchesMode(match[1]!, mode)) continue;
		const file = path.join(/* turbopackIgnore: true */ directory, name);
		const stat = fs.lstatSync(file, { throwIfNoEntry: false });
		if (!stat?.isFile()) continue;

		const filenamePid = Number(match[2]);
		let raw = "";
		try {
			raw = fs.readFileSync(file, "utf8");
		} catch (error) {
			if (isIgnorableLeaseFsError(error)) {
				// On Windows a locked/active lease can fail briefly on EBUSY/EPERM; treat as alive only if fresh & owner alive.
				if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "EISDIR") {
					continue;
				}
				if (match[1] === "profile" || (now - stat.mtimeMs <= staleMs && pidIsAlive(filenamePid))) return true;
				continue;
			}
			throw error;
		}

		const info = parseLeasePayload(raw, filenamePid, stat.mtimeMs);
		const fresh = now - info.updatedAt <= staleMs;
		const alive = pidIsAlive(info.ownerPid) || (info.childPid !== undefined && pidIsAlive(info.childPid));
		// A paused or crashed host can leave a live native ACP child behind. Do not
		// overlap it just because the host is no longer updating the lease.
		if (match[1] === "profile" && info.childPid !== undefined && pidIsAlive(info.childPid)) return true;
		if (fresh && alive) return true;

		try {
			fs.rmSync(file, { force: true });
		} catch (error) {
			if (!isIgnorableLeaseFsError(error)) throw error;
		}
	}
	return false;
}

function tryAcquireLease(directory: string, kind: LeaseRecord["kind"]): AntigravityProcessLease | null {
	fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
	const now = Date.now();
	const name = `${kind}-${process.pid}-${randomUUID()}`;
	const file = path.join(/* turbopackIgnore: true */ directory, name);
	const record: LeaseRecord = {
		schema: 1,
		kind,
		ownerPid: process.pid,
		createdAt: now,
		updatedAt: now,
	};
	const writeRecord = () => {
		record.updatedAt = Date.now();
		const payload = Buffer.from(JSON.stringify(record), "utf8");
		// Open with "r+" so a heartbeat never recreates a lease file after reaping or release.
		const fd = fs.openSync(file, "r+");
		try {
			fs.writeSync(fd, payload, 0, payload.length, 0);
			fs.ftruncateSync(fd, payload.length);
		} finally {
			fs.closeSync(fd);
		}
	};
	fs.writeFileSync(file, JSON.stringify(record), { flag: "wx", mode: 0o600 });

	let released = false;
	const openChildren = new Set<ChildProcess>();
	let releaseRequested = false;
	let heartbeat: ReturnType<typeof setInterval> | null = null;
	const stopHeartbeat = () => {
		if (heartbeat) {
			clearInterval(heartbeat);
			heartbeat = null;
		}
	};
	function release(): void {
		releaseRequested = true;
		if (openChildren.size > 0 || released) return;
		released = true;
		stopHeartbeat();
		try {
			fs.rmSync(file, { force: true });
		} catch {
			// A later process can reap the lease after this owner exits.
		}
	}
	try {
		// Publish before scanning. A reader and a writer cannot both scan before
		// the other is visible. Concurrent executable-use leases can proceed; shared-profile leases are exclusive.
		const conflictMode: LeaseConflictMode = kind === "use" ? "maintenance" : "all";
		if (hasConflictingLease(directory, conflictMode, name)) {
			release();
			return null;
		}
		const intervalMs = Math.max(10, antigravityLeaseHeartbeatMs.current);
		heartbeat = setInterval(() => {
			if (released) {
				stopHeartbeat();
				return;
			}
			try {
				writeRecord();
			} catch (error) {
				if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
					released = true;
					stopHeartbeat();
				}
				// Best effort heartbeat for transient errors; if file vanished, lease is gone.
			}
		}, intervalMs);
		heartbeat.unref();

		return {
			track(child, releaseOnClose = true) {
				openChildren.add(child);
				const finish = () => {
					if (!openChildren.delete(child)) return;
					if (releaseOnClose) releaseRequested = true;
					if (openChildren.size === 0 && releaseRequested) release();
				};
				child.once("close", finish);
				child.once("exit", finish);
				child.once("error", finish);
				if (child.pid !== undefined) {
					record.childPid = child.pid;
					try {
						writeRecord();
					} catch (error) {
						if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
							released = true;
							stopHeartbeat();
						}
					}
				}
			},
			release,
		};
	} catch (error) {
		release();
		throw error;
	}
}

/** MCP workers may have different GEMINI_HOME values but the same real native store. */
export function antigravityNativeProfileIdentity(profileDir: string, platform = process.platform): string {
	return executableIdentity(path.join(profileDir, "antigravity-acp"), platform);
}

export function tryAcquireAntigravityProfileLease(profileDir: string, platform = process.platform): AntigravityProcessLease | null {
	const nativeDir = resolveDeepestRealpath(path.join(profileDir, "antigravity-acp"));
	const identity = antigravityNativeProfileIdentity(profileDir, platform);
	const coord = path.join(/* turbopackIgnore: true */ path.dirname(nativeDir), ".learnharness-profile-leases");
	return tryAcquireLease(leaseDirectory(identity, coord), "profile");
}

export function acquireAntigravityProfileLease(profileDir: string, platform = process.platform): AntigravityProcessLease {
	const lease = tryAcquireAntigravityProfileLease(profileDir, platform);
	if (!lease) throw new AntigravityProfileBusyError();
	return lease;
}

export async function waitForAntigravityProfileLease(profileDir: string, options: {
	platform?: NodeJS.Platform;
	signal: AbortSignal;
	onBusy: () => void;
}): Promise<AntigravityProcessLease> {
	for (;;) {
		options.signal.throwIfAborted();
		const lease = tryAcquireAntigravityProfileLease(profileDir, options.platform);
		if (lease) return lease;
		options.onBusy();
		// Poll across installed/development server processes. Jitter prevents two
		// simultaneously published exclusive candidates retrying in lockstep.
		await delay(35 + Math.random() * 25, undefined, { signal: options.signal });
	}
}

export interface AntigravityLeaseEnvOptions {
	env?: Record<string, string | undefined>;
	homeDir?: string;
	platform?: NodeJS.Platform;
}

export function acquireAntigravityProcessLease(
	executablePath: string,
	coordinationDir?: string,
	options?: AntigravityLeaseEnvOptions,
): AntigravityProcessLease {
	const platform = options?.platform ?? process.platform;
	const homeDir = options?.homeDir ?? os.homedir();
	const env = options?.env ?? process.env;
	const identity = executableIdentity(executablePath, platform);
	if (coordinationDir === undefined) {
		const official = officialAntigravityCliPath(platform, homeDir, env);
		// Other executables are never replaced by LearnHarness's updater.
		if (official === null || identity !== executableIdentity(official, platform)) return UNMANAGED_LEASE;
	}
	const lease = tryAcquireLease(leaseDirectory(identity, coordinationDir ?? antigravityCoordinationDir(homeDir)), "use");
	if (!lease) throw new AntigravityUpdateInProgressError();
	return lease;
}

export function tryAcquireAntigravityMaintenanceLease(
	executablePath: string,
	coordinationDir = antigravityCoordinationDir(),
	kind: AntigravityMaintenanceKind = "update",
): AntigravityProcessLease | null {
	const directory = leaseDirectory(executableIdentity(executablePath), coordinationDir);
	if (hasConflictingLease(directory, "all")) return null;
	return tryAcquireLease(directory, kind);
}

export function isAntigravityMaintenanceInProgress(
	executablePath: string,
	coordinationDir = antigravityCoordinationDir(),
): boolean {
	return hasConflictingLease(leaseDirectory(executableIdentity(executablePath), coordinationDir), "maintenance");
}

export function isAntigravityUpdateInProgress(
	executablePath: string,
	coordinationDir = antigravityCoordinationDir(),
): boolean {
	return hasConflictingLease(leaseDirectory(executableIdentity(executablePath), coordinationDir), "update");
}

export function isAntigravityInstallInProgress(
	executablePath: string,
	coordinationDir = antigravityCoordinationDir(),
): boolean {
	return hasConflictingLease(leaseDirectory(executableIdentity(executablePath), coordinationDir), "install");
}

export function spawnAntigravityProcess(
	executablePath: string,
	args: readonly string[],
	options: SpawnOptions,
	spawnProcess: typeof spawn = spawn,
): ChildProcess {
	const lease = acquireAntigravityProcessLease(executablePath, undefined, { env: options.env });
	let child: ChildProcess | undefined;
	try {
		const env: Record<string, string | undefined> = { ...(options.env ?? process.env) };
		setEnvKey(env, ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE, "true");
		const spawned = spawnProcess(executablePath, args, {
			...options,
			env: env as NodeJS.ProcessEnv,
		});
		child = spawned;
		lease.track(spawned);
		return spawned;
	} catch (error) {
		if (child) {
			child.on("error", () => {});
			child.kill("SIGKILL");
		}
		lease.release();
		throw error;
	}
}
