// Ported from @earendil-works/pi-coding-agent 1.1.0, dist/utils/image-resize.js (MIT).
import path from "node:path";
import { Worker } from "node:worker_threads";
import {
	IMAGE_RESIZE_WORKER_RESPONSE_TYPE,
	resizeImageInProcess,
	type ResizeImageCoreOptions,
	type ResizeImageWorkerResponse,
} from "./resize-core.mjs";
import type { ModelImageResizeOptions, ResizedImage } from "./types.ts";

const WORKER_IDLE_MS = 60_000;

interface WarmPhotonPool {
	worker: Worker | null;
	workerPath: string | null;
	idleTimer: ReturnType<typeof setTimeout> | null;
	chain: Promise<unknown>;
	spawnCount: number;
}

const poolHost = globalThis as typeof globalThis & { __lhWarmPhotonPool?: WarmPhotonPool };
const pool: WarmPhotonPool = poolHost.__lhWarmPhotonPool ??= {
	worker: null,
	workerPath: null,
	idleTimer: null,
	chain: Promise.resolve(),
	spawnCount: 0,
};

function clearIdleTimer(): void {
	if (pool.idleTimer) {
		clearTimeout(pool.idleTimer);
		pool.idleTimer = null;
	}
}

function disposeWarmWorker(expected?: Worker): Promise<void> {
	if (expected && pool.worker !== expected) return Promise.resolve();
	clearIdleTimer();
	const current = pool.worker;
	pool.worker = null;
	pool.workerPath = null;
	if (!current) return Promise.resolve();
	return current.terminate().then(() => undefined, () => undefined);
}

function scheduleIdleDispose(worker: Worker): void {
	clearIdleTimer();
	worker.unref();
	const timer = setTimeout(() => {
		disposeWarmWorker(worker);
	}, WORKER_IDLE_MS);
	timer.unref();
	pool.idleTimer = timer;
}

function isResizeImageWorkerResponse(value: unknown): value is ResizeImageWorkerResponse {
	return value !== null && typeof value === "object" && "type" in value && value.type === IMAGE_RESIZE_WORKER_RESPONSE_TYPE;
}

function abortError(signal: AbortSignal): unknown {
	return signal.reason ?? Object.assign(new Error("Operation aborted"), { name: "AbortError" });
}

function acquireWarmWorker(workerPath: string): Worker {
	if (pool.worker && pool.workerPath === workerPath) {
		clearIdleTimer();
		pool.worker.ref();
		return pool.worker;
	}
	if (pool.worker) disposeWarmWorker();
	const worker = new Worker(workerPath);
	pool.worker = worker;
	pool.workerPath = workerPath;
	pool.spawnCount++;
	return worker;
}

async function runOnWarmWorker(
	workerPath: string,
	inputBytes: Uint8Array,
	mimeType: string,
	options?: ResizeImageCoreOptions,
	signal?: AbortSignal,
): Promise<ResizedImage | null> {
	signal?.throwIfAborted();
	let releaseQueue!: () => void;
	const myTurnDone = new Promise<void>((resolve) => { releaseQueue = resolve; });
	const prev = pool.chain;
	pool.chain = myTurnDone;

	// Wait for our turn in the FIFO queue, racing against AbortSignal so a
	// queued request rejects immediately without disturbing the active job.
	if (signal) {
		let cancelledWhileQueued = false;
		try {
			await new Promise<void>((resolve, reject) => {
				if (signal.aborted) {
					cancelledWhileQueued = true;
					reject(abortError(signal));
					return;
				}
				let settled = false;
				const onAbort = () => {
					if (settled) return;
					settled = true;
					cancelledWhileQueued = true;
					reject(abortError(signal));
				};
				signal.addEventListener("abort", onAbort, { once: true });
				void prev.finally(() => {
					if (settled) return;
					settled = true;
					signal.removeEventListener("abort", onAbort);
					resolve();
				});
			});
		} catch (error) {
			if (cancelledWhileQueued) {
				void prev.finally(releaseQueue);
			}
			throw error;
		}
	} else {
		await prev;
	}

	try {
		signal?.throwIfAborted();
		const worker = acquireWarmWorker(workerPath);
		// Transfer a worker-owned copy so the caller's bytes remain intact.
		const inputBytesForWorker = new Uint8Array(inputBytes);
		let workerAlive = true;
		try {
			return await new Promise<ResizedImage | null>((resolve, reject) => {
				let settled = false;
				const cleanup = () => {
					worker.off("message", onMessage);
					worker.off("error", onError);
					worker.off("exit", onExit);
					signal?.removeEventListener("abort", onAbort);
				};
				const settle = (value: ResizedImage | null) => {
					if (settled) return;
					settled = true;
					cleanup();
					resolve(value);
				};
				const fail = (error: unknown, killWorker: boolean) => {
					if (settled) return;
					settled = true;
					cleanup();
					if (killWorker) {
						workerAlive = false;
						void disposeWarmWorker(worker).finally(() => reject(error));
					} else {
						reject(error);
					}
				};
				const onMessage = (message: unknown) => {
					// Ignore Node's own worker-channel messages (e.g. node --watch).
					if (!isResizeImageWorkerResponse(message)) return;
					if ("error" in message) fail(new Error(message.error), false);
					else settle(message.result);
				};
				const onError = (error: Error) => fail(error, true);
				const onExit = (code: number) => fail(new Error(`Image resize worker exited with code ${code}`), true);
				const onAbort = () => fail(abortError(signal!), true);

				worker.on("message", onMessage);
				worker.once("error", onError);
				worker.once("exit", onExit);
				signal?.addEventListener("abort", onAbort, { once: true });
				if (signal?.aborted) {
					onAbort();
					return;
				}
				try {
					worker.postMessage({ inputBytes: inputBytesForWorker, mimeType, options }, [inputBytesForWorker.buffer]);
				} catch (error) {
					fail(error, true);
				}
			});
		} finally {
			if (workerAlive && pool.worker === worker) scheduleIdleDispose(worker);
		}
	} finally {
		releaseQueue();
	}
}

/** Off-thread strict Photon execution with NO main-thread fallback; aborts kill the worker immediately. */
export async function resizeImageInWorkerStrict(
	inputBytes: Uint8Array,
	mimeType: string,
	options?: ResizeImageCoreOptions,
	signal?: AbortSignal,
): Promise<ResizedImage | null> {
	const workerPath = path.join(process.cwd(), "src/agent/image-processing/resize-worker.mjs");
	return runOnWarmWorker(workerPath, inputBytes, mimeType, options, signal);
}

/** Internal test/diagnostics helper: number of warm Photon worker spawns in this process. */
export function getWarmPhotonWorkerSpawnCount(): number {
	return pool.spawnCount;
}

export async function resizeImage(inputBytes: Uint8Array, mimeType: string, options?: ModelImageResizeOptions): Promise<ResizedImage | null> {
	// Source-vs-runtime adaptation: Next bundles the TS orchestration, but traces
	// unbundled .mjs worker/core/EXIF/Photon resources at this cwd-relative path.
	// The packaged server's cwd is the standalone root. No Bun path is needed.
	const workerPath = path.join(process.cwd(), "src/agent/image-processing/resize-worker.mjs");
	try {
		return await runOnWarmWorker(workerPath, inputBytes, mimeType, options);
	} catch {
		return resizeImageInProcess(inputBytes, mimeType, options);
	}
}

export function formatDimensionNote(result: ResizedImage): string | undefined {
	if (!result.wasResized) return undefined;
	const scale = result.originalWidth / result.width;
	return `[Image: original ${result.originalWidth}x${result.originalHeight}, displayed at ${result.width}x${result.height}. Multiply coordinates by ${scale.toFixed(2)} to map to original image.]`;
}
