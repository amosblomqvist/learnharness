import { AntigravityProfileBusyError } from "./process-gate.ts";
import { ANTIGRAVITY_PARK_IDLE_TIMEOUT_MS } from "./constants.ts";

export interface LiveAntigravityProcess {
	readonly owner: symbol;
	readonly sessionId: string | undefined;
	readonly nativeProfileKey?: string;
	toolCallIds: string[];
	kill(): Promise<void>;
	forceCleanupSync(): void;
}

/** Idle ceiling for ACP processes parked without conversation continuation. */
export const LIVE_PROCESS_IDLE_TIMEOUT_MS = ANTIGRAVITY_PARK_IDLE_TIMEOUT_MS;

// agy retries held MCP calls after three minutes. Cancel before that retry
// so the learner's subsequent answer can replay into a fresh ACP session.
export const ANTIGRAVITY_PARKED_TOOL_MAX_WAIT_MS = 150_000;
export const ANTIGRAVITY_MAX_PARKED_PROCESSES = 6;

/** Test seam (mirrors src/agent/claude-code/live-processes.ts). */
export const antigravityIdleTimeoutMs = { current: LIVE_PROCESS_IDLE_TIMEOUT_MS };
export const antigravityParkedToolMaxWaitMs = { current: ANTIGRAVITY_PARKED_TOOL_MAX_WAIT_MS };
export const antigravityMaxParkedProcesses = { current: ANTIGRAVITY_MAX_PARKED_PROCESSES };

const ACTIVE_KEY = Symbol.for("lh.antigravityActiveProcesses");
const PARKED_KEY = Symbol.for("lh.antigravityParkedProcesses");
const HOOKS_KEY = Symbol.for("lh.antigravityShutdownHooksState");
const DURABLE_PARKED_KEY = Symbol.for("lh.antigravityDurableParkedProcesses");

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

function parkedRegistry(): Map<LiveAntigravityProcess, NodeJS.Timeout | null> {
	const g = globalThis as Record<symbol, Map<LiveAntigravityProcess, NodeJS.Timeout | null> | undefined>;
	if (!g[PARKED_KEY]) g[PARKED_KEY] = new Map();
	return g[PARKED_KEY];
}

function durableParkedRegistry(): WeakSet<LiveAntigravityProcess> {
	const g = globalThis as Record<symbol, WeakSet<LiveAntigravityProcess> | undefined>;
	return g[DURABLE_PARKED_KEY] ??= new WeakSet();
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

export function parkAntigravityProcess(
	proc: LiveAntigravityProcess,
	timeoutMs: number | null = antigravityIdleTimeoutMs.current,
): void {
	unparkAntigravityProcess(proc);
	const parked = parkedRegistry();
	const max = Math.max(1, antigravityMaxParkedProcesses.current);
	while (parked.size >= max) {
		const oldest = parked.keys().next().value;
		if (!oldest) break;
		unparkAntigravityProcess(oldest);
		void oldest.kill();
	}
	const timer = timeoutMs === null ? null : setTimeout(() => {
		unparkAntigravityProcess(proc);
		void proc.kill();
	}, timeoutMs);
	timer?.unref();
	parked.set(proc, timer);
	syncShutdownHooks();
}

export function unparkAntigravityProcess(proc: LiveAntigravityProcess): void {
	const parked = parkedRegistry();
	const timer = parked.get(proc);
	if (timer) clearTimeout(timer);
	parked.delete(proc);
	durableParkedRegistry().delete(proc);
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

/** Called only after the actual tool-use assistant message was persisted. */
export function markAntigravityToolBatchDurable(sessionId: string, toolCallIds: readonly string[]): void {
	if (toolCallIds.length === 0) return;
	for (const proc of parkedRegistry().keys()) {
		if (proc.sessionId === sessionId && hasSameIds(proc.toolCallIds, toolCallIds)) {
			durableParkedRegistry().add(proc);
		}
	}
}

/** A new foreground turn may retire a replayable parked worker, never an
 * active generator or a tool batch whose host has not committed its transcript. */
export function yieldParkedAntigravityProfile(profileKey: string, allowReplay: boolean): void {
	for (const proc of parkedRegistry().keys()) {
		if (proc.nativeProfileKey !== profileKey) continue;
		if (!allowReplay || !durableParkedRegistry().has(proc)) throw new AntigravityProfileBusyError();
		// kill() un-parks synchronously, while the lease remains live until exit.
		void proc.kill();
		return;
	}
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
