import type { ChildProcess } from "node:child_process";

type Tracked = () => boolean;
interface UsageOperation { retired: boolean; waiters: Set<() => void>; controller: AbortController }
interface Activity {
	operations: number;
	processes: Set<Tracked>;
	usage?: UsageOperation;
}
const KEY = Symbol.for("lh.antigravity.activity");
const shared = globalThis as typeof globalThis & { [KEY]?: Activity };
const activity = () => shared[KEY] ??= { operations: 0, processes: new Set() };
const BUSY = "Antigravity is still finishing a usage check. Try again when it is idle.";

/** An explicit usage read is exclusive against known LearnHarness AGY work,
 * including its preparation. Ordinary AGY operations are not serialized
 * against each other; one that arrives later still waits for the usage
 * child to close, even when a foreground action cancels it. */
export function beginAntigravityOperation() {
	const state = activity();
	state.operations++;
	let released = false;
	return {
		wait: state.usage,
		release() {
			if (!released) { released = true; state.operations--; }
		},
	};
}

/** A foreground native action may interrupt only the optional usage reader.
 * The wait and exclusive reservation remain in force until its real close. */
export function interruptAntigravityUsage({ wait = activity().usage, when }: { wait?: UsageOperation; when?: () => boolean } = {}): void {
	if (wait && !wait.retired && (!when || when())) wait.controller.abort();
}

export async function awaitAntigravityUsage(wait: UsageOperation, signal?: AbortSignal): Promise<void> {
	const deadline = AbortSignal.timeout(10_000);
	const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
	stop.throwIfAborted();
	if (wait.retired) return;
	await new Promise<void>((resolve, reject) => {
		const cleanup = () => {
			stop.removeEventListener("abort", abort);
			wait.waiters.delete(finish);
		};
		const abort = () => { cleanup(); reject(signal?.aborted ? signal.reason : new Error(BUSY)); };
		const finish = () => { cleanup(); resolve(); };
		stop.addEventListener("abort", abort, { once: true });
		wait.waiters.add(finish);
	});
}

/** Track launched children beyond the host operation if retirement fails.
 * An owned POSIX process group can outlive its ACP supervisor. */
export function trackAntigravityChild<T extends ChildProcess>(child: T, ownsGroup = false): T {
	const children = activity().processes;
	const group = ownsGroup && process.platform !== "win32" ? child.pid : undefined;
	let closed = false;
	const retired = () => {
		if (!closed) return false;
		if (group === undefined) return true;
		try { process.kill(-group, 0); }
		catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
		return false;
	};
	const close = () => { closed = true; if (retired()) children.delete(retired); };
	children.add(retired);
	child.once("close", close);
	child.once("error", () => { if (child.pid === undefined) close(); });
	return child;
}

export function reserveAntigravityUsage(): { signal: AbortSignal; release: () => void } | undefined {
	const state = activity();
	if (state.operations || state.usage) return;
	for (const retired of state.processes) {
		if (!retired()) return;
		state.processes.delete(retired);
	}
	const wait: UsageOperation = { retired: false, waiters: new Set(), controller: new AbortController() };
	state.usage = wait;
	return {
		signal: wait.controller.signal,
		release() {
			if (state.usage !== wait) return;
			delete state.usage;
			wait.retired = true;
			for (const finish of wait.waiters) finish();
		},
	};
}
