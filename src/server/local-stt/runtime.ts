/** Native inference lives in a disposable child, never in the server process. */
import { fork, type ChildProcess, type ForkOptions } from "node:child_process";
import path from "node:path";
import { LOCAL_STT_MAX_BYTES, type LivePiece, type LiveText } from "../../core/local-stt.ts";

export const LOCAL_STT_IDLE_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 5 * 60_000;
const STOP_TIMEOUT_MS = 10_000;
export const LOCAL_STT_CRASHED = "On-device dictation stopped unexpectedly";

/** No provider keys, credential paths or desktop API secret. */
export function transcriberEnv(env: Record<string, string | undefined>): NodeJS.ProcessEnv {
	const out: Record<string, string | undefined> = {};
	for (const name of ["ELECTRON_RUN_AS_NODE", "PATH", "Path", "SystemRoot", "TMPDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "NODE_ENV"]) {
		if (env[name] !== undefined) out[name] = env[name];
	}
	return out as NodeJS.ProcessEnv;
}

type Reply = { id?: number; error?: string } & Partial<LiveText>;
interface Clip { dir: string; pcm: Uint8Array; language?: string; live?: LivePiece }
interface Worker {
	proc: ChildProcess;
	closed: Promise<void>;
	stopping: boolean;
	pending?: { id: number; live: boolean; resolve: (result: LiveText) => void; reject: (error: Error) => void };
}

export interface LocalTranscriberOptions {
	workerPath?: string;
	idleMs?: number;
	timeoutMs?: number;
	stopTimeoutMs?: number;
	forkImpl?: (modulePath: string, args: readonly string[], options: ForkOptions) => ChildProcess;
}

function waitForClose(worker: Worker, signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	return new Promise<void>((resolve, reject) => {
		const abort = () => reject(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
		worker.closed.then(() => {
			signal.removeEventListener("abort", abort);
			resolve();
		});
	});
}

export function createLocalTranscriber(options: LocalTranscriberOptions = {}) {
	const workerPath = options.workerPath ?? path.join(/* turbopackIgnore: true */ process.cwd(), "src/server/local-stt/worker.cjs");
	const spawn = options.forkImpl ?? fork;
	let worker: Worker | null = null;
	let nextId = 1;
	let busy = false;
	let operation: AbortController | null = null;
	let using: string | null = null;
	let stopping = false;
	let idleTimer: ReturnType<typeof setTimeout> | undefined;

	function clearIdle() {
		clearTimeout(idleTimer);
		idleTimer = undefined;
	}

	function terminate(current: Worker, error: Error) {
		if (current.stopping) return;
		current.stopping = true;
		current.pending?.reject(error);
		current.pending = undefined;
		// A synchronous native decode may not handle SIGTERM or IPC promptly.
		// Do not clear the worker until its close event confirms termination.
		current.proc.kill("SIGKILL");
	}

	function start(): Worker {
		const proc = spawn(/* turbopackIgnore: true */ workerPath, [], {
			env: transcriberEnv(process.env), execArgv: [], serialization: "advanced",
			stdio: ["ignore", "ignore", "ignore", "ipc"],
		});
		let close!: () => void;
		const current: Worker = { proc, stopping: false, closed: new Promise<void>((resolve) => { close = resolve; }) };
		proc.on("message", (message: Reply) => {
			const waiter = current.pending;
			if (current.stopping || !waiter || message?.id !== waiter.id) return;
			current.pending = undefined;
			if (typeof message.error === "string") waiter.reject(new Error(message.error.slice(0, 300)));
			else if (typeof message.text === "string" && !waiter.live) waiter.resolve({ text: message.text, settled: message.text.length, until: 0 });
			else if (typeof message.text === "string" && typeof message.settled === "number" && typeof message.until === "number") waiter.resolve({ text: message.text, settled: message.settled, until: message.until });
			else waiter.reject(new Error("Invalid on-device transcription response"));
		});
		proc.on("error", () => terminate(current, new Error(LOCAL_STT_CRASHED)));
		proc.on("exit", () => {
			current.stopping = true;
			current.pending?.reject(new Error(LOCAL_STT_CRASHED));
			current.pending = undefined;
		});
		// close also fires after failed spawn, when there is no exit event.
		proc.once("close", () => {
			current.stopping = true;
			current.pending?.reject(new Error(LOCAL_STT_CRASHED));
			current.pending = undefined;
			if (worker === current) worker = null;
			close();
		});
		worker = current;
		return current;
	}

	async function run(clip: Clip, signal: AbortSignal): Promise<LiveText> {
		if (worker?.stopping) await waitForClose(worker, signal);
		signal.throwIfAborted();
		if (stopping) throw new Error("On-device dictation is stopping");
		const current = worker ?? start();
		const id = nextId++;
		const abort = () => terminate(current, new Error("On-device transcription cancelled or timed out"));
		signal.addEventListener("abort", abort, { once: true });
		try {
			return await new Promise<LiveText>((resolve, reject) => {
				current.pending = { id, live: !!clip.live, resolve, reject };
				try {
					current.proc.send({ id, type: "transcribe", ...clip }, (error) => {
						if (error && current.pending?.id === id) terminate(current, new Error(LOCAL_STT_CRASHED));
					});
				} catch {
					terminate(current, new Error(LOCAL_STT_CRASHED));
				}
			});
		} finally {
			signal.removeEventListener("abort", abort);
		}
	}

	/** Bounded admission: one clip in flight, no unbounded queue of PCM. */
	async function admit(clip: Clip, signal: AbortSignal): Promise<LiveText> {
		signal.throwIfAborted();
		if (clip.pcm.byteLength > LOCAL_STT_MAX_BYTES || clip.pcm.byteLength % 2) throw new Error("Invalid on-device audio size");
		if (busy || stopping) throw new Error("On-device dictation is already busy");
		if (!clip.pcm.byteLength && !clip.live) return { text: "", settled: 0, until: 0 };
		busy = true;
		clearIdle();
		operation = new AbortController();
		using = clip.dir;
		const deadline = AbortSignal.any([signal, operation.signal, AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS)]);
		try {
			return await run(clip, deadline);
		} finally {
			busy = false;
			operation = null;
			if (worker && !worker.stopping) {
				const current = worker;
				idleTimer = setTimeout(() => terminate(current, new Error("On-device dictation idle")), options.idleMs ?? LOCAL_STT_IDLE_MS);
				idleTimer.unref?.();
			}
		}
	}

	return {
		transcribe: async (dir: string, pcm: Uint8Array, signal: AbortSignal, language?: string): Promise<string> =>
			(await admit({ dir, pcm, language }, signal)).text,
		live: (dir: string, pcm: Uint8Array, signal: AbortSignal, language: string, live: LivePiece): Promise<LiveText> =>
			admit({ dir, pcm, language, live }, signal),
		/** Abort current inference and wait for the child's files to close. Given
		 * the model being removed, refuse rather than lose another model's clip. */
		async stop(removing?: string | null): Promise<void> {
			if (removing !== undefined && operation && using !== removing) throw new Error("On-device dictation is using another model");
			clearIdle();
			stopping = true;
			operation?.abort(new Error("On-device dictation stopped"));
			try {
				const current = worker;
				if (!current) return;
				terminate(current, new Error("On-device dictation stopped"));
				await waitForClose(current, AbortSignal.timeout(options.stopTimeoutMs ?? STOP_TIMEOUT_MS));
			} finally {
				stopping = false;
			}
		},
	};
}

export type LocalTranscriber = ReturnType<typeof createLocalTranscriber>;
