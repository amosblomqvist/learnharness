import { randomBytes } from "node:crypto";
import * as path from "node:path";
import { ANTIGRAVITY_PARK_IDLE_TIMEOUT_MS } from "./constants.ts";
import {
	listAntigravitySessionIds,
	readCrossProcessAntigravityOwnership,
	removeAntigravityActiveSessionMarker,
	removeAntigravityInFlightMarker,
	removeAntigravitySessionFiles,
	sweepUnassignedAntigravitySessionFiles,
	writeAntigravityActiveSessionMarker,
	writeAntigravityInFlightMarker,
} from "./profile.ts";

export interface LiveAntigravityProcessCleanupInfo {
	profileDir: string | null;
	acpSessionId: string | null;
	awaitingSessionNew: boolean;
}

export interface LiveAntigravityProcess {
	readonly owner: symbol;
	readonly sessionId: string | undefined;
	toolCallIds: string[];
	getCleanupSessionInfo?: () => LiveAntigravityProcessCleanupInfo;
	kill(): Promise<void>;
	forceCleanupSync(): void;
}

/** Parked ACP processes stay alive up to 10 minutes idle as an orphan-reap
 *  ceiling (agy 1.5.12 typically cancels held MCP calls around ~180s and hands
 *  off to cold-replay). */
export const LIVE_PROCESS_IDLE_TIMEOUT_MS = ANTIGRAVITY_PARK_IDLE_TIMEOUT_MS;

/** Test seam (mirrors src/agent/claude-code/live-processes.ts). */
export const antigravityIdleTimeoutMs = { current: LIVE_PROCESS_IDLE_TIMEOUT_MS };

const ACTIVE_KEY = Symbol.for("lh.antigravityActiveProcesses");
const PARKED_KEY = Symbol.for("lh.antigravityParkedProcesses");
const HOOKS_KEY = Symbol.for("lh.antigravityShutdownHooksState");
const UNASSIGNED_SESSION_NEW_KEY = Symbol.for("lh.antigravityUnassignedSessionNew");
const UNASSIGNED_RELEASE_NONCES_KEY = Symbol.for("lh.antigravityUnassignedReleaseNonces");
const ACTIVE_SESSION_IDS_KEY = Symbol.for("lh.antigravityActiveSessionIds");
const DEFERRED_UNASSIGNED_SWEEPS_KEY = Symbol.for("lh.antigravityDeferredUnassignedSweeps");

type UnassignedSessionNewEntry = {
	profileDir: string;
	nonce: string;
	release: () => void;
};

type ActiveSessionIdEntry = {
	count: number;
	nonce: string;
};

export interface DeferredUnassignedSweep {
	candidateIds: ReadonlySet<string>;
	expectedCwd?: string;
}

function unassignedSessionNewRegistry(): Set<UnassignedSessionNewEntry> {
	const g = globalThis as Record<symbol, Set<UnassignedSessionNewEntry> | undefined>;
	if (!g[UNASSIGNED_SESSION_NEW_KEY]) g[UNASSIGNED_SESSION_NEW_KEY] = new Set();
	return g[UNASSIGNED_SESSION_NEW_KEY];
}

function unassignedReleaseNoncesRegistry(): WeakMap<() => void, string> {
	const g = globalThis as Record<symbol, WeakMap<() => void, string> | undefined>;
	if (!g[UNASSIGNED_RELEASE_NONCES_KEY]) g[UNASSIGNED_RELEASE_NONCES_KEY] = new WeakMap();
	return g[UNASSIGNED_RELEASE_NONCES_KEY];
}

function activeSessionIdsRegistry(): Map<string, Map<string, ActiveSessionIdEntry>> {
	const g = globalThis as Record<symbol, Map<string, Map<string, ActiveSessionIdEntry>> | undefined>;
	if (!g[ACTIVE_SESSION_IDS_KEY]) g[ACTIVE_SESSION_IDS_KEY] = new Map();
	return g[ACTIVE_SESSION_IDS_KEY];
}

function deferredUnassignedSweepsRegistry(): Map<string, DeferredUnassignedSweep[]> {
	const g = globalThis as Record<symbol, Map<string, DeferredUnassignedSweep[]> | undefined>;
	if (!g[DEFERRED_UNASSIGNED_SWEEPS_KEY]) g[DEFERRED_UNASSIGNED_SWEEPS_KEY] = new Map();
	return g[DEFERRED_UNASSIGNED_SWEEPS_KEY];
}

function lookupExcludedInFlightNonce(excludeUnassignedRelease?: () => void): string | undefined {
	if (!excludeUnassignedRelease) return undefined;
	return unassignedReleaseNoncesRegistry().get(excludeUnassignedRelease);
}

/** Returns the number of concurrent `session/new` calls currently in-flight on `profileDir`
 *  across both this process and any live sibling LearnHarness processes sharing `profileDir`. */
export function getAntigravityInFlightSessionNewCount(
	profileDir: string,
	options?: { excludeProcess?: LiveAntigravityProcess; excludeUnassignedRelease?: () => void },
): number {
	const normalized = path.resolve(profileDir);
	const excludedNonce = lookupExcludedInFlightNonce(options?.excludeUnassignedRelease);
	const inFlightKeys = new Set<string>();
	for (const entry of unassignedSessionNewRegistry()) {
		if (entry.release === options?.excludeUnassignedRelease) continue;
		if (entry.profileDir === normalized) {
			inFlightKeys.add(`${process.pid}:${entry.nonce}`);
		}
	}
	const cross = readCrossProcessAntigravityOwnership(normalized, {
		excludeInFlightNonce: excludedNonce,
	});
	for (const key of cross.liveInFlightKeys) {
		inFlightKeys.add(key);
	}
	if (inFlightKeys.size > 0) return inFlightKeys.size;
	let fallbackCount = 0;
	for (const proc of new Set<LiveAntigravityProcess>([...activeRegistry(), ...parkedRegistry().keys()])) {
		if (proc === options?.excludeProcess) continue;
		const info = proc.getCleanupSessionInfo?.();
		if (!info?.profileDir) continue;
		if (path.resolve(info.profileDir) !== normalized) continue;
		if (!info.acpSessionId && info.awaitingSessionNew) {
			fallbackCount++;
		}
	}
	return fallbackCount;
}

/** Drains queued deferred unassigned-session snapshot sweeps for `profileDir` once no
 *  `session/new` calls remain in-flight on that profile, protecting every active session ID
 *  across this process and live sibling processes. */
export function drainDeferredAntigravityUnassignedSweeps(profileDir: string): void {
	const normalized = path.resolve(profileDir);
	const queueMap = deferredUnassignedSweepsRegistry();
	const pending = queueMap.get(normalized);
	if (!pending || pending.length === 0) return;

	const { ownedSessionIds, inFlightSessionNewCount, unsafeBoundary } = getAntigravityProfileSessionSnapshot(normalized);
	if (unsafeBoundary || inFlightSessionNewCount > 0) return;

	queueMap.delete(normalized);
	for (const entry of pending) {
		try {
			for (const id of entry.candidateIds) {
				if (!ownedSessionIds.has(id)) {
					removeAntigravitySessionFiles(normalized, id, { expectedCwd: entry.expectedCwd });
				}
			}
		} catch {
			// best-effort deferred cleanup
		}
	}
}

/** Sweeps unassigned Antigravity session artifacts for an operation that ended before
 *  `session/new` returned a `sessionId`.
 *  - Always runs `.meta` `cwd === expectedCwd` sweep immediately.
 *  - When other `session/new` calls are in-flight on `profileDir` (in this process or a live
 *    sibling process), defers the snapshot-diff sweep until in-flight count drops to 0.
 *  - Otherwise runs the snapshot-diff sweep immediately, protecting active session IDs across
 *    processes and `preExistingSessionIds`. */
export function sweepOrDeferUnassignedAntigravitySessionFiles(
	profileDir: string,
	options: {
		expectedCwd?: string;
		preExistingSessionIds?: ReadonlySet<string>;
		allowSnapshotDiff?: boolean;
		excludeProcess?: LiveAntigravityProcess;
		excludeUnassignedRelease?: () => void;
	} = {},
): void {
	const normalized = path.resolve(profileDir);
	const excludedNonce = lookupExcludedInFlightNonce(options.excludeUnassignedRelease);
	const { ownedSessionIds, inFlightSessionNewCount, unsafeBoundary } = getAntigravityProfileSessionSnapshot(
		normalized,
		{
			excludeProcess: options.excludeProcess,
			excludeUnassignedRelease: options.excludeUnassignedRelease,
		},
	);
	const canSnapshotDiff =
		options.allowSnapshotDiff !== false && options.preExistingSessionIds !== undefined && !unsafeBoundary;

	if (canSnapshotDiff && inFlightSessionNewCount === 0) {
		sweepUnassignedAntigravitySessionFiles(normalized, {
			expectedCwd: options.expectedCwd,
			preExistingSessionIds: options.preExistingSessionIds,
			protectedSessionIds: ownedSessionIds,
			allowNewSessionSweep: true,
			excludeInFlightNonce: excludedNonce,
		});
		return;
	}

	sweepUnassignedAntigravitySessionFiles(normalized, {
		expectedCwd: options.expectedCwd,
		protectedSessionIds: ownedSessionIds,
		allowNewSessionSweep: false,
	});

	if (canSnapshotDiff && options.preExistingSessionIds) {
		const candidateIds = Array.from(listAntigravitySessionIds(normalized)).filter(
			(id) => !options.preExistingSessionIds!.has(id) && !ownedSessionIds.has(id),
		);
		if (candidateIds.length === 0) return;
		const queueMap = deferredUnassignedSweepsRegistry();
		let pending = queueMap.get(normalized);
		if (!pending) {
			pending = [];
			queueMap.set(normalized, pending);
		}
		pending.push({
			candidateIds: new Set(candidateIds),
			expectedCwd: options.expectedCwd,
		});
	}
}

/** Registers an active `acpSessionId` on `profileDir` (in-memory + cross-process marker file)
 *  so overlapping unassigned sweeps never delete its live artifacts, and drains any deferred sweeps if safe. */
export function registerActiveAntigravitySessionId(profileDir: string, sessionId: string): void {
	const normalized = path.resolve(profileDir);
	const registry = activeSessionIdsRegistry();
	let sessions = registry.get(normalized);
	if (!sessions) {
		sessions = new Map();
		registry.set(normalized, sessions);
	}
	const existing = sessions.get(sessionId);
	const nonce = existing?.nonce ?? randomBytes(8).toString("hex");
	sessions.set(sessionId, { count: (existing?.count ?? 0) + 1, nonce });
	writeAntigravityActiveSessionMarker(normalized, sessionId, nonce);
	drainDeferredAntigravityUnassignedSweeps(normalized);
}

/** Unregisters an active `acpSessionId` on `profileDir` after its cleanup completes,
 *  removes its cross-process marker, and drains any deferred sweeps if no `session/new` is in-flight. */
export function unregisterActiveAntigravitySessionId(profileDir: string, sessionId: string): void {
	const normalized = path.resolve(profileDir);
	const registry = activeSessionIdsRegistry();
	const sessions = registry.get(normalized);
	if (sessions) {
		const existing = sessions.get(sessionId);
		if (existing) {
			const nextCount = existing.count - 1;
			if (nextCount <= 0) {
				sessions.delete(sessionId);
				removeAntigravityActiveSessionMarker(normalized, sessionId, existing.nonce);
			} else {
				sessions.set(sessionId, { count: nextCount, nonce: existing.nonce });
			}
		}
		if (sessions.size === 0) {
			registry.delete(normalized);
		}
	}
	drainDeferredAntigravityUnassignedSweeps(normalized);
}

/** Tracks an in-flight `session/new` (stream or model discovery) on `profileDir` both in-memory
 *  and via a cross-process marker under `antigravity-acp/cache/lh-inflight/`.
 *  On release, removes the marker and drains deferred unassigned sweeps once no `session/new` remains in-flight. */
export function trackUnassignedAntigravitySessionNew(profileDir: string): () => void {
	const normalized = path.resolve(profileDir);
	const registry = unassignedSessionNewRegistry();
	const nonce = randomBytes(8).toString("hex");
	writeAntigravityInFlightMarker(normalized, nonce);
	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		registry.delete(entry);
		removeAntigravityInFlightMarker(normalized, nonce);
		drainDeferredAntigravityUnassignedSweeps(normalized);
	};
	const entry: UnassignedSessionNewEntry = { profileDir: normalized, nonce, release };
	unassignedReleaseNoncesRegistry().set(release, nonce);
	registry.add(entry);
	return release;
}

/** Returns known active `acpSessionId`s on `profileDir` and the count of other
 *  concurrent processes/discovery calls awaiting `session/new` without an ID
 *  (combining in-process state and cross-process marker files). */
export function getAntigravityProfileSessionSnapshot(
	profileDir: string,
	options?: LiveAntigravityProcess | { excludeProcess?: LiveAntigravityProcess; excludeUnassignedRelease?: () => void },
): {
	ownedSessionIds: Set<string>;
	inFlightSessionNewCount: number;
	hasOtherUnassignedSessionNew: boolean;
	unsafeBoundary: boolean;
} {
	const excludeProcess = options && "owner" in options ? options : options?.excludeProcess;
	const excludeUnassignedRelease = options && !("owner" in options) ? options.excludeUnassignedRelease : undefined;
	const excludedNonce = lookupExcludedInFlightNonce(excludeUnassignedRelease);
	const normalizedProfileDir = path.resolve(profileDir);
	const ownedSessionIds = new Set<string>();

	const registeredSessions = activeSessionIdsRegistry().get(normalizedProfileDir);
	if (registeredSessions) {
		for (const sid of registeredSessions.keys()) {
			ownedSessionIds.add(sid);
		}
	}

	for (const proc of new Set<LiveAntigravityProcess>([...activeRegistry(), ...parkedRegistry().keys()])) {
		if (proc === excludeProcess) continue;
		const info = proc.getCleanupSessionInfo?.();
		if (!info?.profileDir) continue;
		if (path.resolve(info.profileDir) !== normalizedProfileDir) continue;
		if (info.acpSessionId) {
			ownedSessionIds.add(info.acpSessionId);
		}
	}

	const cross = readCrossProcessAntigravityOwnership(normalizedProfileDir, {
		excludeInFlightNonce: excludedNonce,
	});
	for (const sid of cross.liveActiveSessionIds) {
		ownedSessionIds.add(sid);
	}

	const inFlightKeys = new Set<string>();
	for (const entry of unassignedSessionNewRegistry()) {
		if (entry.release === excludeUnassignedRelease) continue;
		if (entry.profileDir === normalizedProfileDir) {
			inFlightKeys.add(`${process.pid}:${entry.nonce}`);
		}
	}
	for (const key of cross.liveInFlightKeys) {
		inFlightKeys.add(key);
	}

	let inFlightSessionNewCount = inFlightKeys.size;
	if (inFlightSessionNewCount === 0) {
		for (const proc of new Set<LiveAntigravityProcess>([...activeRegistry(), ...parkedRegistry().keys()])) {
			if (proc === excludeProcess) continue;
			const info = proc.getCleanupSessionInfo?.();
			if (!info?.profileDir) continue;
			if (path.resolve(info.profileDir) !== normalizedProfileDir) continue;
			if (!info.acpSessionId && info.awaitingSessionNew) {
				inFlightSessionNewCount++;
			}
		}
	}

	return {
		ownedSessionIds,
		inFlightSessionNewCount,
		hasOtherUnassignedSessionNew: inFlightSessionNewCount > 0,
		unsafeBoundary: cross.unsafeBoundary,
	};
}

type HookState = {
	attached: boolean;
	onExit: () => void;
	onSigInt: () => void;
	onSigTerm: () => void;
};

function activeRegistry(): Set<LiveAntigravityProcess> {
	const g = globalThis as Record<symbol, Set<LiveAntigravityProcess> | undefined>;
	if (!g[ACTIVE_KEY]) g[ACTIVE_KEY] = new Set();
	return g[ACTIVE_KEY];
}

function parkedRegistry(): Map<LiveAntigravityProcess, NodeJS.Timeout> {
	const g = globalThis as Record<symbol, Map<LiveAntigravityProcess, NodeJS.Timeout> | undefined>;
	if (!g[PARKED_KEY]) g[PARKED_KEY] = new Map();
	return g[PARKED_KEY];
}

function hookState(): HookState {
	const g = globalThis as Record<symbol, HookState | undefined>;
	if (!g[HOOKS_KEY]) {
		const state: HookState = {
			attached: false,
			onExit: () => {
				shutdownAntigravityProcessesSync();
			},
			onSigInt: () => handleShutdownSignal("SIGINT", 130),
			onSigTerm: () => handleShutdownSignal("SIGTERM", 143),
		};
		g[HOOKS_KEY] = state;
	}
	return g[HOOKS_KEY];
}

function handleShutdownSignal(signal: "SIGINT" | "SIGTERM", exitCode: number): void {
	detachShutdownHooks();
	const hasHostListeners = process.listenerCount(signal) > 0;
	if (hasHostListeners) {
		void shutdownAntigravityProcesses();
		return;
	}
	void shutdownAntigravityProcesses().finally(() => {
		process.exit(exitCode);
	});
}

function syncShutdownHooks(): void {
	const hasProcesses = activeRegistry().size > 0 || parkedRegistry().size > 0;
	const state = hookState();
	if (hasProcesses && !state.attached) {
		state.attached = true;
		process.once("exit", state.onExit);
		process.once("SIGINT", state.onSigInt);
		process.once("SIGTERM", state.onSigTerm);
	} else if (!hasProcesses && state.attached) {
		detachShutdownHooks();
	}
}

function detachShutdownHooks(): void {
	const state = hookState();
	if (!state.attached) return;
	state.attached = false;
	process.removeListener("exit", state.onExit);
	process.removeListener("SIGINT", state.onSigInt);
	process.removeListener("SIGTERM", state.onSigTerm);
}

function hasSameIds(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && new Set(b).size === b.length && a.every((id) => b.includes(id));
}

export function registerActiveAntigravityProcess(proc: LiveAntigravityProcess): void {
	activeRegistry().add(proc);
	syncShutdownHooks();
}

export function unregisterActiveAntigravityProcess(proc: LiveAntigravityProcess): void {
	activeRegistry().delete(proc);
	unparkAntigravityProcess(proc);
	syncShutdownHooks();
}

export function parkAntigravityProcess(proc: LiveAntigravityProcess): void {
	unparkAntigravityProcess(proc);
	const timer = setTimeout(() => {
		unparkAntigravityProcess(proc);
		void proc.kill();
	}, antigravityIdleTimeoutMs.current);
	timer.unref();
	parkedRegistry().set(proc, timer);
	syncShutdownHooks();
}

export function unparkAntigravityProcess(proc: LiveAntigravityProcess): void {
	const parked = parkedRegistry();
	const timer = parked.get(proc);
	if (timer !== undefined) {
		clearTimeout(timer);
		parked.delete(proc);
	}
	syncShutdownHooks();
}

export function findParkedAntigravityProcess(
	toolCallIds: readonly string[],
	owner: symbol,
	sessionId: string | undefined,
): LiveAntigravityProcess | null {
	if (!sessionId || toolCallIds.length === 0) return null;
	for (const proc of parkedRegistry().keys()) {
		if (proc.owner === owner && proc.sessionId === sessionId && hasSameIds(proc.toolCallIds, toolCallIds)) {
			return proc;
		}
	}
	return null;
}

export function getParkedAntigravityProcessCount(): number {
	return parkedRegistry().size;
}

export function getActiveAntigravityProcessCount(): number {
	return activeRegistry().size;
}

/** Releases and terminates any parked Antigravity ACP process belonging to a finished ephemeral session (e.g. subagents). */
export async function releaseParkedAntigravitySession(sessionId: string | undefined): Promise<void> {
	if (!sessionId) return;
	const matches: LiveAntigravityProcess[] = [];
	for (const proc of parkedRegistry().keys()) {
		if (proc.sessionId === sessionId) matches.push(proc);
	}
	if (matches.length === 0) return;
	for (const proc of matches) {
		unparkAntigravityProcess(proc);
	}
	await Promise.allSettled(matches.map((proc) => proc.kill()));
}

/** Closes and cleans up all active and parked Antigravity ACP processes. */
export async function shutdownAntigravityProcesses(): Promise<void> {
	const processes = new Set<LiveAntigravityProcess>([...activeRegistry(), ...parkedRegistry().keys()]);
	for (const proc of processes) {
		unparkAntigravityProcess(proc);
	}
	await Promise.allSettled([...processes].map((proc) => proc.kill()));
	syncShutdownHooks();
}

/** Synchronous best-effort cleanup for `process.on("exit")` shutdown paths. */
export function shutdownAntigravityProcessesSync(): void {
	const processes = new Set<LiveAntigravityProcess>([...activeRegistry(), ...parkedRegistry().keys()]);
	for (const proc of processes) {
		unparkAntigravityProcess(proc);
		try {
			proc.forceCleanupSync();
		} catch {
			// ignore exit-time cleanup errors
		}
	}
	syncShutdownHooks();
}
