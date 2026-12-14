import { fork } from "node:child_process";
import path from "node:path";
import type { SessionQueryCoverage, SessionQueryResult } from "../../core/session-evidence.ts";

// Setup and batches are internal, never tool arguments. Only the bounded SQL
// statement is model-controlled. No persistent database or worker pool.
export interface SessionSqlSetup {
	schema: string;
	inserts: Readonly<Record<string, string>>;
}
export type SessionSqlBatch = Readonly<Record<string, readonly (readonly (string | number | null)[])[]>>;

type WorkerReply = { type: "ready" } | { type: "result"; result: SessionQueryResult } | { type: "error"; error: string };
type Request = { type: "initialize"; sql: string; setup: SessionSqlSetup } | { type: "load"; batch: SessionSqlBatch } | { type: "query"; coverage: SessionQueryCoverage };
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

export async function runSessionSql(
	setup: SessionSqlSetup,
	read: (signal: AbortSignal) => AsyncIterable<SessionSqlBatch | null>,
	sql: string,
	signal?: AbortSignal,
	deadlineMs = DEADLINE_MS,
): Promise<SessionQueryResult> {
	if (signal?.aborted) throw new Error("Session query cancelled");
	if (state.__lhSessionSqlBusy) throw new Error("Another session query is already running");
	state.__lhSessionSqlBusy = true;
	const deadline = AbortSignal.timeout(deadlineMs);
	const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
	const stopped = () => new Error(deadline.aborted ? "Session query timed out" : "Session query cancelled");
	const crashed = () => new Error("The session query process stopped unexpectedly");
	try {
		const workerPath = path.join(/* turbopackIgnore: true */ process.cwd(), "src/server/session-query/worker.cjs");
		const child = fork(/* turbopackIgnore: true */ workerPath, [], {
			env: workerEnv(), execArgv: ["--max-old-space-size=96"], stdio: ["ignore", "ignore", "ignore", "ipc"],
			serialization: "advanced",
		});
		let pending: { resolve: (message: WorkerReply) => void; reject: (error: Error) => void } | undefined;
		let failure: Error | undefined;
		const fail = (error: Error) => {
			failure ??= error;
			const waiter = pending;
			pending = undefined;
			waiter?.reject(failure);
		};
		const abort = () => { fail(stopped()); child.kill("SIGKILL"); };
		bounded.addEventListener("abort", abort, { once: true });
		child.on("message", (value: WorkerReply) => {
			const waiter = pending;
			if (!waiter) return;
			pending = undefined;
			if (value.type === "error") waiter.reject(new Error(value.error));
			else waiter.resolve(value);
		});
		child.on("error", () => fail(crashed()));
		const closed = new Promise<void>(resolve => child.once("close", () => { fail(crashed()); resolve(); }));
		const exchange = (request: Request): Promise<WorkerReply> => {
			if (bounded.aborted) return Promise.reject(stopped());
			if (failure) return Promise.reject(failure);
			return new Promise((resolve, reject) => {
				pending = { resolve, reject };
				try { child.send(request, error => { if (error) fail(crashed()); }); }
				catch { fail(crashed()); }
			});
		};
		try {
			if ((await exchange({ type: "initialize", setup, sql })).type !== "ready") throw crashed();
			let sessions = 0;
			let skipped = 0;
			try {
				for await (const batch of read(bounded)) {
					if (bounded.aborted) throw stopped();
					if (batch === null) skipped++;
					else {
						if ((await exchange({ type: "load", batch })).type !== "ready") throw crashed();
						sessions++;
					}
				}
			} catch (error) {
				if (bounded.aborted) throw stopped();
				throw new Error("Could not load saved session evidence", { cause: error });
			}
			const reply = await exchange({ type: "query", coverage: { sessions, skipped, complete: skipped === 0 } });
			if (reply.type !== "result") throw crashed();
			return reply.result;
		} finally {
			bounded.removeEventListener("abort", abort);
			// A synchronous SQLite step is not cooperatively interruptible in
			// Node's binding. Kill and reap before admitting another request.
			child.kill("SIGKILL");
			await closed;
		}
	} finally {
		state.__lhSessionSqlBusy = false;
	}
}
