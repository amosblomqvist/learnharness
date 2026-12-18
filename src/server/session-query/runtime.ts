import { fork } from "node:child_process";
import path from "node:path";
import type { SessionEvidence, SessionGrepInput, SessionGrepResult, SessionQueryCoverage, SessionQueryResult } from "../../core/session-evidence.ts";

// Setup and batches are internal, not tool arguments. Both operations share
// one process slot; neither needs a persistent database or worker pool.
export interface SessionSqlSetup {
	schema: string;
	inserts: Readonly<Record<string, string>>;
}
export type SessionSqlBatch = Readonly<Record<string, readonly (readonly (string | number | null)[])[]>>;

export type SavedEvidence = SessionEvidence & {
	id: string;
	title: string;
	kind: "teach" | "practice";
	createdAt: string;
	updatedAt: string;
	folderId?: string | null;
	folderPath?: string | null;
};

type WorkerReply<Result> = { type: "ready" | "limit" } | { type: "result"; result: Result } | { type: "error"; error: string };
type Initialize = { type: "initialize"; sql: string; setup: SessionSqlSetup } | { type: "initialize_grep"; input: SessionGrepInput };
type Request = Initialize | { type: "load"; batch: SessionSqlBatch | SavedEvidence } | { type: "query"; coverage: SessionQueryCoverage; scanFinished: boolean };
const DEADLINE_MS = 5_000;

// Next can load separate copies of the runtime in different route bundles.
// Share admission within the server and keep the slot until the child exits.
const state = globalThis as typeof globalThis & { __lhSessionSqlBusy?: boolean };

function workerEnv(): NodeJS.ProcessEnv {
	const env: Record<string, string | undefined> = {};
	for (const name of ["ELECTRON_RUN_AS_NODE", "SystemRoot", "SYSTEMROOT"]) {
		if (process.env[name] !== undefined) env[name] = process.env[name];
	}
	return env as NodeJS.ProcessEnv;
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
	if (signal?.aborted) throw new Error(`${operation} cancelled`);
	if (state.__lhSessionSqlBusy) throw new Error("Another session query is already running");
	state.__lhSessionSqlBusy = true;
	const deadline = AbortSignal.timeout(deadlineMs);
	const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
	const stopped = () => new Error(`${operation} ${deadline.aborted ? "timed out" : "cancelled"}`);
	const crashed = () => new Error(`${operation} process stopped unexpectedly`);
	try {
		const workerPath = path.join(/* turbopackIgnore: true */ process.cwd(), "src/server/session-query/worker.cjs");
		const child = fork(/* turbopackIgnore: true */ workerPath, [], {
			env: workerEnv(), execArgv: ["--max-old-space-size=96"], stdio: ["ignore", "ignore", "ignore", "ipc"],
			serialization: "advanced",
		});
		let pending: { resolve: (message: WorkerReply<Result>) => void; reject: (error: Error) => void } | undefined;
		let failure: Error | undefined;
		const fail = (error: Error) => {
			failure ??= error;
			const waiter = pending;
			pending = undefined;
			waiter?.reject(failure);
		};
		const abort = () => { fail(stopped()); child.kill("SIGKILL"); };
		bounded.addEventListener("abort", abort, { once: true });
		child.on("message", (value: WorkerReply<Result>) => {
			const waiter = pending;
			if (!waiter) return;
			pending = undefined;
			if (value.type === "error") waiter.reject(new Error(value.error));
			else waiter.resolve(value);
		});
		child.on("error", () => fail(crashed()));
		const closed = new Promise<void>(resolve => child.once("close", () => { fail(crashed()); resolve(); }));
		const exchange = (request: Request): Promise<WorkerReply<Result>> => {
			if (bounded.aborted) return Promise.reject(stopped());
			if (failure) return Promise.reject(failure);
			return new Promise((resolve, reject) => {
				pending = { resolve, reject };
				try { child.send(request, error => { if (error) fail(crashed()); }); }
				catch { fail(crashed()); }
			});
		};
		try {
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
			return reply.result;
		} finally {
			bounded.removeEventListener("abort", abort);
			// Neither SQLite steps nor V8 regex execution are cooperatively
			// interruptible here. Kill and reap before admitting another request.
			child.kill("SIGKILL");
			await closed;
		}
	} finally {
		state.__lhSessionSqlBusy = false;
	}
}
