import { fork, type ChildProcess } from "node:child_process";
import path from "node:path";
import type { SessionEvidence, SessionGrepInput, SessionGrepResult, SessionQueryCoverage, SessionQueryResult } from "../../core/session-evidence.ts";

// Setup and batches are internal, not tool arguments. Both operations share
// one process slot with a single warm, idle-expiring, env-stripped standby child.
export interface SessionSqlSetup {
	schema: string;
	inserts: Readonly<Record<string, string>>;
}
export type SessionSqlBatch = Readonly<Record<string, readonly (readonly (string | number | null)[])[]>>;

export type SavedEvidence = SessionEvidence & { id: string; title: string; kind: "teach" | "practice"; createdAt: string; updatedAt: string };

export interface CorpusUpsert {
	id: string;
	sqlBatch: SessionSqlBatch;
	evidence: SavedEvidence;
}

export interface CorpusManifestEntry {
	id: string;
	kind: "valid" | "skipped";
}

export interface CorpusCacheEntry {
	stamp: string;
	kind: "valid" | "skipped";
	/** True when observed inside the coarse clock-tick window; never trust until re-observed past it. */
	unconfirmed: boolean;
}

type WorkerReply<Result> =
	| { type: "ready" | "limit" }
	| { type: "result"; result: Result; heapUsed?: number }
	| { type: "error"; error: string; recoverable?: boolean; heapUsed?: number };

type Initialize = { type: "initialize"; sql: string; setup: SessionSqlSetup } | { type: "initialize_grep"; input: SessionGrepInput };
type Request =
	| Initialize
	| { type: "load"; batch: SessionSqlBatch | SavedEvidence }
	| { type: "query"; coverage: SessionQueryCoverage; scanFinished: boolean }
	| { type: "corpus_sync"; reset: boolean; setup?: SessionSqlSetup; removedIds: string[]; upserts: CorpusUpsert[] }
	| { type: "corpus_sql"; sql: string; coverage: SessionQueryCoverage }
	| { type: "corpus_grep"; input: SessionGrepInput; manifest: CorpusManifestEntry[] };

const DEADLINE_MS = 5_000;
const STANDBY_IDLE_MS = 60_000;
const MAX_STANDBY_HEAP_BYTES = 64 * 1024 * 1024;

interface StandbyChild {
	child: ChildProcess;
	workerPath: string;
	closed: Promise<void>;
	idleTimer: ReturnType<typeof setTimeout> | null;
	corpusDir: string | null;
	corpusInitialized: boolean;
	corpusCache: Map<string, CorpusCacheEntry>;
}

interface SessionQueryRuntimeState {
	standby: StandbyChild | null;
	spawnCount: number;
}

// Next can load separate copies of the runtime in different route bundles.
// Share admission and standby child state within the server, keeping the slot
// until any killed child has been fully reaped.
const state = globalThis as typeof globalThis & {
	__lhSessionSqlBusy?: boolean;
	__lhSessionSqlRuntime?: SessionQueryRuntimeState;
};
const runtime: SessionQueryRuntimeState = state.__lhSessionSqlRuntime ??= {
	standby: null,
	spawnCount: 0,
};

function workerEnv(): NodeJS.ProcessEnv {
	const env: Record<string, string | undefined> = {};
	for (const name of ["ELECTRON_RUN_AS_NODE", "SystemRoot", "SYSTEMROOT"]) {
		if (process.env[name] !== undefined) env[name] = process.env[name];
	}
	return env as NodeJS.ProcessEnv;
}

function clearStandbyIdleTimer(standby: StandbyChild): void {
	if (standby.idleTimer) {
		clearTimeout(standby.idleTimer);
		standby.idleTimer = null;
	}
}

async function killAndReap(standby: StandbyChild): Promise<void> {
	clearStandbyIdleTimer(standby);
	if (runtime.standby === standby) runtime.standby = null;
	standby.corpusCache.clear();
	standby.corpusInitialized = false;
	standby.corpusDir = null;
	try { standby.child.kill("SIGKILL"); } catch { /* already exited */ }
	await standby.closed;
}

function scheduleStandbyIdle(standby: StandbyChild): void {
	clearStandbyIdleTimer(standby);
	standby.child.unref();
	const timer = setTimeout(() => {
		if (runtime.standby === standby && !state.__lhSessionSqlBusy) {
			void killAndReap(standby);
		}
	}, STANDBY_IDLE_MS);
	timer.unref();
	standby.idleTimer = timer;
}

function spawnStandby(workerPath: string): StandbyChild {
	const child = fork(/* turbopackIgnore: true */ workerPath, [], {
		env: workerEnv(),
		execArgv: ["--max-old-space-size=96"],
		stdio: ["ignore", "ignore", "ignore", "ipc"],
		serialization: "advanced",
	});
	runtime.spawnCount++;
	const closed = new Promise<void>(resolve => {
		child.once("close", () => {
			if (runtime.standby?.child === child) {
				clearStandbyIdleTimer(runtime.standby);
				runtime.standby = null;
			}
			resolve();
		});
	});
	const standby: StandbyChild = {
		child,
		workerPath,
		closed,
		idleTimer: null,
		corpusDir: null,
		corpusInitialized: false,
		corpusCache: new Map(),
	};
	runtime.standby = standby;
	return standby;
}

async function acquireStandby(workerPath: string): Promise<StandbyChild> {
	const existing = runtime.standby;
	if (existing) {
		if (existing.workerPath === workerPath && existing.child.connected && existing.child.exitCode === null) {
			clearStandbyIdleTimer(existing);
			existing.child.ref();
			return existing;
		}
		await killAndReap(existing);
	}
	return spawnStandby(workerPath);
}

/** Internal test/diagnostics helper: total forked session-query children. */
export function getSessionQueryWorkerSpawnCount(): number {
	return runtime.spawnCount;
}

export interface StandbySessionContext<Result> {
	standby: StandbyChild;
	bounded: AbortSignal;
	stopped: () => Error;
	crashed: () => Error;
	exchange: (request: Request) => Promise<WorkerReply<Result>>;
}

export async function runWithStandbyChild<Result>(
	operation: "Session query" | "Session search",
	signal: AbortSignal | undefined,
	deadlineMs: number | undefined,
	fn: (ctx: StandbySessionContext<Result>) => Promise<{ result: Result; heapUsed?: number }>,
): Promise<Result> {
	if (signal?.aborted) throw new Error(`${operation} cancelled`);
	if (state.__lhSessionSqlBusy) throw new Error("Another session query is already running");
	state.__lhSessionSqlBusy = true;
	const effectiveDeadline = deadlineMs ?? DEADLINE_MS;
	const deadline = AbortSignal.timeout(effectiveDeadline);
	const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
	const stopped = () => new Error(`${operation} ${deadline.aborted ? "timed out" : "cancelled"}`);
	const crashed = () => new Error(`${operation} process stopped unexpectedly`);
	let standby: StandbyChild | null = null;
	try {
		const workerPath = path.join(/* turbopackIgnore: true */ process.cwd(), "src/server/session-query/worker.cjs");
		standby = await acquireStandby(workerPath);
		const active = standby;
		const { child } = active;

		let pending: { resolve: (message: WorkerReply<Result>) => void; reject: (error: Error) => void } | undefined;
		let failure: Error | undefined;
		let keepWarm = false;
		let recoverableReply = false;
		let lastHeapUsed: number | undefined;

		const fail = (error: Error) => {
			failure ??= error;
			const waiter = pending;
			pending = undefined;
			waiter?.reject(failure);
		};
		const abort = () => {
			fail(stopped());
			try { child.kill("SIGKILL"); } catch { /* ignore */ }
		};
		const onMessage = (value: WorkerReply<Result>) => {
			const waiter = pending;
			if (!waiter) {
				fail(crashed());
				return;
			}
			pending = undefined;
			if (value.type === "error") {
				recoverableReply = Boolean(value.recoverable);
				lastHeapUsed = value.heapUsed;
				waiter.reject(new Error(value.error));
			} else {
				recoverableReply = false;
				if (value.type === "result") lastHeapUsed = value.heapUsed;
				waiter.resolve(value);
			}
		};
		const onError = () => fail(crashed());
		const onClose = () => fail(crashed());

		bounded.addEventListener("abort", abort, { once: true });
		child.on("message", onMessage);
		child.on("error", onError);
		child.once("close", onClose);

		const exchange = (request: Request): Promise<WorkerReply<Result>> => {
			if (bounded.aborted) return Promise.reject(stopped());
			if (failure) return Promise.reject(failure);
			return new Promise((resolve, reject) => {
				pending = { resolve, reject };
				try {
					child.send(request, error => { if (error) fail(crashed()); });
				} catch {
					fail(crashed());
				}
			});
		};

		const canReuse = (heapUsed: number | undefined) => {
			const heapOk = heapUsed === undefined || heapUsed <= MAX_STANDBY_HEAP_BYTES;
			return !bounded.aborted && !failure && heapOk && child.connected && child.exitCode === null;
		};

		try {
			const { result, heapUsed } = await fn({ standby: active, bounded, stopped, crashed, exchange });
			if (canReuse(heapUsed)) keepWarm = true;
			return result;
		} catch (error) {
			// Keep the warm standby child alive on clean user-input SQL/regex
			// rejections (worker stays in idle state and corpus remains intact).
			if (recoverableReply && canReuse(lastHeapUsed)) keepWarm = true;
			throw error;
		} finally {
			bounded.removeEventListener("abort", abort);
			child.off("message", onMessage);
			child.off("error", onError);
			child.off("close", onClose);
			if (keepWarm) {
				scheduleStandbyIdle(active);
			} else {
				// Neither SQLite steps nor V8 regex execution are cooperatively
				// interruptible. Kill and reap before admitting another request.
				await killAndReap(active);
			}
		}
	} finally {
		state.__lhSessionSqlBusy = false;
	}
}

export function runSessionSql(
	setup: SessionSqlSetup,
	read: (signal: AbortSignal) => AsyncIterable<SessionSqlBatch | null>,
	sql: string,
	signal?: AbortSignal,
	deadlineMs?: number,
): Promise<SessionQueryResult> {
	return runEvidenceWorker({ type: "initialize", setup, sql }, read, signal, deadlineMs);
}

export function runSessionGrep(
	read: (signal: AbortSignal) => AsyncIterable<SavedEvidence | null>,
	input: SessionGrepInput,
	signal?: AbortSignal,
	deadlineMs?: number,
): Promise<SessionGrepResult> {
	return runEvidenceWorker({ type: "initialize_grep", input }, read, signal, deadlineMs);
}

async function runEvidenceWorker<Result>(
	initialize: Initialize,
	read: (signal: AbortSignal) => AsyncIterable<SessionSqlBatch | SavedEvidence | null>,
	signal?: AbortSignal,
	deadlineMs = DEADLINE_MS,
): Promise<Result> {
	const operation = initialize.type === "initialize_grep" ? "Session search" : "Session query";
	return runWithStandbyChild<Result>(operation, signal, deadlineMs, async ({ exchange, bounded, stopped, crashed }) => {
		if ((await exchange(initialize)).type !== "ready") throw crashed();
		let sessions = 0;
		let skipped = 0;
		let scanFinished = true;
		try {
			for await (const batch of read(bounded)) {
				if (bounded.aborted) throw stopped();
				if (batch === null) skipped++;
				else {
					const reply = await exchange({ type: "load", batch });
					sessions++;
					if (reply.type === "limit") { scanFinished = false; break; }
					if (reply.type !== "ready") throw crashed();
				}
			}
		} catch (error) {
			if (bounded.aborted) throw stopped();
			throw new Error("Could not load saved session evidence", { cause: error });
		}
		const reply = await exchange({ type: "query", coverage: { sessions, skipped, complete: scanFinished && skipped === 0 }, scanFinished });
		if (reply.type !== "result") throw crashed();
		return { result: reply.result, heapUsed: reply.heapUsed };
	});
}
