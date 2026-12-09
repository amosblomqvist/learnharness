import os from "node:os";
import { Worker } from "node:worker_threads";

interface PoolOptions {
	size?: number;
	idleMs?: number;
	/** Ignores messages that are not job replies (e.g. Node's own worker-channel messages). */
	isReply?: (message: unknown) => boolean;
}

interface RunOptions {
	transfer?: readonly ArrayBuffer[];
	signal?: AbortSignal;
}

interface Waiter {
	grant: (worker: Worker) => void;
	fail: (error: unknown) => void;
}

const DEFAULT_IDLE_MS = 30_000;

export function defaultPoolSize(): number {
	return Math.max(1, Math.min(2, os.availableParallelism() - 1));
}

/**
 * Lazily spawned workers that each serve one job at a time. Idle workers are
 * unref'd and terminated after `idleMs`; a worker that errors, exits or is
 * aborted mid-job is discarded and the next job gets a fresh one.
 */
export function createWorkerPool(workerPath: string, options: PoolOptions = {}) {
	const size = options.size ?? defaultPoolSize();
	const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
	const idle = new Map<Worker, NodeJS.Timeout>();
	const waiters: Waiter[] = [];
	let live = 0;

	function discard(worker: Worker) {
		clearTimeout(idle.get(worker));
		idle.delete(worker);
		live--;
		void worker.terminate().catch(() => undefined);
		const waiter = waiters.shift();
		if (waiter) acquire().then(waiter.grant, waiter.fail);
	}

	function release(worker: Worker) {
		const waiter = waiters.shift();
		if (waiter) return waiter.grant(worker);
		worker.unref();
		idle.set(worker, setTimeout(() => discard(worker), idleMs).unref());
	}

	async function acquire(): Promise<Worker> {
		const [worker] = idle.keys();
		if (worker) {
			clearTimeout(idle.get(worker));
			idle.delete(worker);
			worker.ref();
			return worker;
		}
		if (live < size) {
			live++;
			const worker = new Worker(workerPath);
			// An idle worker that dies must leave the pool without an unhandled 'error'.
			worker.on("error", () => undefined);
			worker.on("exit", () => { if (idle.has(worker)) discard(worker); });
			return worker;
		}
		return new Promise((grant, fail) => waiters.push({ grant, fail }));
	}

	async function run(message: unknown, { transfer = [], signal }: RunOptions = {}): Promise<unknown> {
		signal?.throwIfAborted();
		const worker = await acquire();
		return new Promise((resolve, reject) => {
			const finish = (settle: () => void, keep: boolean) => {
				worker.off("message", onMessage);
				worker.off("error", onError);
				worker.off("exit", onExit);
				signal?.removeEventListener("abort", onAbort);
				if (keep) release(worker);
				else discard(worker);
				settle();
			};
			const onMessage = (reply: unknown) => {
				if (options.isReply && !options.isReply(reply)) return;
				finish(() => resolve(reply), true);
			};
			const onError = (error: Error) => finish(() => reject(error), false);
			const onExit = (code: number) => finish(() => reject(new Error(`Image worker exited with code ${code}`)), false);
			const onAbort = () => finish(() => reject(signal?.reason ?? new Error("Operation aborted")), false);
			worker.on("message", onMessage);
			worker.once("error", onError);
			worker.once("exit", onExit);
			signal?.addEventListener("abort", onAbort, { once: true });
			if (signal?.aborted) return onAbort();
			worker.postMessage(message, transfer as ArrayBuffer[]);
		});
	}

	async function close() {
		for (const waiter of waiters.splice(0)) waiter.fail(new Error("Worker pool closed"));
		for (const worker of [...idle.keys()]) discard(worker);
	}

	return { run, close };
}

const pools = new Map<string, ReturnType<typeof createWorkerPool>>();

/** One shared pool per worker script path. */
export function sharedWorkerPool(workerPath: string, options?: PoolOptions) {
	let pool = pools.get(workerPath);
	if (!pool) pools.set(workerPath, (pool = createWorkerPool(workerPath, options)));
	return pool;
}
