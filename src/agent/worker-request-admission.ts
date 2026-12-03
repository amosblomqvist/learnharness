import type { AssistantMessage, AssistantMessageEvent, StreamFunction } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { markUnadmittedUsage } from "./subscription-request-cycle.ts";

const POOL_KEY = Symbol.for("lh.worker-request-admission.pool.v1");
const WRAPPED_KEY = Symbol.for("lh.worker-request-admission.wrapped.v1");
const DEFAULT_LIMIT = 8;
type Waiter = { state: "queued" | "active" | "cancelled"; grant: (release: () => void) => void; release?: () => void };
type Pool = { getLimit: () => number; limit: number; active: number; queue: Waiter[] };
const shared = globalThis as typeof globalThis & { [POOL_KEY]?: Pool };
// Shared across duplicated module copies.
function pool(): Pool {
	return shared[POOL_KEY] ??= { getLimit: () => DEFAULT_LIMIT, limit: DEFAULT_LIMIT, active: 0, queue: [] };
}
function validLimit(value: number): number {
	if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError("Worker request concurrency must be a positive whole integer");
	return value;
}
function drain(state: Pool): void {
	// Never call application getters while releasing a permit: a throwing refresh must not strand waiters.
	while (state.active < state.limit && state.queue.length) {
		const waiter = state.queue.shift()!;
		if (waiter.state !== "queued") continue;
		waiter.state = "active";
		state.active++;
		let released = false;
		const release = waiter.release = () => {
			if (released) return;
			released = true;
			waiter.state = "cancelled";
			state.active--;
			drain(state);
		};
		// Cancellation ownership is installed before transport setup starts.
		queueMicrotask(() => waiter.grant(release));
	}
}
function acquire(state: Pool, grant: Waiter["grant"]): () => void {
	const waiter: Waiter = { state: "queued", grant };
	state.queue.push(waiter);
	drain(state);
	return () => {
		if (waiter.state === "active") waiter.release!();
		else if (waiter.state === "queued") {
			waiter.state = "cancelled";
			state.queue.splice(state.queue.indexOf(waiter), 1);
		}
	};
}

// Injected so the agent layer never imports stores. An invalid limit keeps the previous one.
export function configureWorkerRequestAdmission(getLimit: () => number): void {
	const limit = validLimit(getLimit());
	const state = pool();
	state.getLimit = getLimit;
	state.limit = limit;
	drain(state);
}
// An increase drains immediately; a decrease never cancels admitted work.
export function refreshWorkerRequestAdmission(): void {
	const state = pool();
	const limit = validLimit(state.getLimit());
	state.limit = limit;
	drain(state);
}

type StreamArgs = Parameters<StreamFunction>;
type Terminal = Extract<AssistantMessageEvent, { type: "done" | "error" }>;
type Continuation = { message: AssistantMessage; handoff: (owner: AbortSignal) => (() => void) | undefined };
const CONTINUATIONS_KEY = Symbol.for("lh.worker-request-admission.continuations.v1");
const continuationGlobal = globalThis as typeof globalThis & { [CONTINUATIONS_KEY]?: WeakMap<AbortSignal, { offer?: Continuation }> };
const continuations = continuationGlobal[CONTINUATIONS_KEY] ??= new WeakMap();

// Keyed by the internal request signal so it survives pi's lazy stream forwarding. Only a real
// offer grants a handoff, never a provider id, stop reason, or transcript field.
export function offerWorkerContinuation(signal: AbortSignal | undefined, offer: Continuation): void {
	const request = signal && continuations.get(signal);
	if (request) request.offer = offer;
}

// One pull-through consumer with no copied event queue. The source result is observed apart from
// iteration, so a paused consumer cannot hold a completed request's permit.
class WorkerRequestStream extends AssistantMessageEventStream {
	private source?: AssistantMessageEventStream;
	private iterator?: AsyncIterator<AssistantMessageEvent>;
	private partial?: AssistantMessage;
	private final?: AssistantMessage;
	private syntheticTerminal?: Terminal;
	private invoked = false;
	private constructing = false;
	private claimed = false;
	private deliveredContinuation = false;
	private retireContinuation?: () => void;
	private cancelAdmission?: () => void;
	private readonly controller = new AbortController();
	private readonly ready: Promise<void>;
	private resolveReady!: () => void;
	private readonly signal?: AbortSignal;
	private readonly onAbort = () => this.cancel();

	constructor(private readonly streamFn: StreamFunction, private readonly args: StreamArgs, private readonly owner?: AbortSignal) {
		super();
		this.ready = new Promise((resolve) => { this.resolveReady = resolve; });
		this.signal = args[2]?.signal;
		this.signal?.addEventListener("abort", this.onAbort, { once: true });
		if (this.signal?.aborted) this.cancel();
		else this.cancelAdmission = acquire(pool(), (release) => {
			if (this.final) { release(); return; }
			void this.start();
		});
	}

	private failure(aborted: boolean, error?: unknown): AssistantMessage {
		const model = this.args[0];
		const message: AssistantMessage = {
			...(this.partial ?? { role: "assistant", api: model.api, provider: model.provider, model: model.id,
				content: [], timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }),
			stopReason: aborted ? "aborted" : "error",
			errorMessage: aborted ? "Worker model request cancelled" : error instanceof Error ? error.message : "Worker model request failed or ended without a terminal response",
		};
		// A failed invocation may still have been dispatched, so keep native usage when present.
		if (!this.invoked) markUnadmittedUsage(message.usage);
		return message;
	}
	private finish(message: AssistantMessage, synthetic = false): void {
		if (this.final) return;
		this.final = message;
		if (synthetic) this.syntheticTerminal = { type: "error", reason: message.stopReason === "aborted" ? "aborted" : "error", error: message };
		const signal = this.controller.signal;
		const offer = continuations.get(signal)?.offer;
		if (message.stopReason === "toolUse" && offer?.message === message && this.owner && !this.owner.aborted && !signal.aborted && !this.signal?.aborted) {
			this.retireContinuation = offer.handoff(this.owner);
		}
		continuations.delete(signal);
		this.signal?.removeEventListener("abort", this.onAbort);
		this.cancelAdmission?.();
		// Release before resolving the result or yielding any terminal event.
		super.end(message);
	}
	private stopSource(): void {
		this.controller.abort();
		// An uncooperative custom provider's network request cannot be forced shut; our waits are bounded.
		try { this.source?.end(this.final); } catch { /* cancellation is best effort */ }
		try { void Promise.resolve(this.iterator?.return?.()).catch(() => {}); } catch { /* likewise */ }
	}
	private cancel(): void {
		if (this.constructing && !this.final) {
			// A synchronous factory can abort before returning its source; let that source's own
			// result arrive before synthesizing a cancellation.
			this.controller.abort();
			return;
		}
		const complete = () => {
			if (!this.final) this.finish(this.failure(true), true);
			this.stopSource();
			this.resolveReady();
		};
		if (this.source && !this.final) {
			// Let a native abort handler's own result win, keeping its real usage.
			this.controller.abort();
			queueMicrotask(complete);
		} else complete();
	}
	private async start(): Promise<void> {
		try {
			if (this.final) return;
			this.invoked = true;
			const [model, context, options] = this.args;
			if (this.owner) continuations.set(this.controller.signal, {});
			// StreamFunction is synchronous, but custom setups sometimes return a thenable.
			let source: AssistantMessageEventStream;
			this.constructing = true;
			try { source = this.streamFn(model, context, { ...options, signal: this.controller.signal }); }
			finally { this.constructing = false; }
			const pendingSetup = typeof (source as unknown as { then?: unknown })?.then === "function";
			// Async setup may never settle, so don't defer cancellation waiting for it.
			if (pendingSetup && this.controller.signal.aborted) this.cancel();
			this.source = pendingSetup ? await source : source;
			if (this.final) { this.stopSource(); return; }
			// Claim the iterator first: a custom stream's result() may otherwise start a competing drain.
			this.iterator = this.source[Symbol.asyncIterator]();
			void Promise.resolve(this.source.result()).then(
				(message) => this.finish(message),
				(error: unknown) => { this.finish(this.failure(false, error), true); this.stopSource(); },
			).catch(() => {});
			if (this.controller.signal.aborted) this.cancel();
		} catch (error) {
			this.finish(this.failure(this.controller.signal.aborted, error), true);
			this.stopSource();
		} finally { this.resolveReady(); }
	}
	private async next(): Promise<IteratorResult<AssistantMessageEvent>> {
		const signal = this.controller.signal;
		const aborted = () => new DOMException("Worker model request cancelled", "AbortError");
		if (signal.aborted) throw aborted();
		let onAbort!: () => void;
		const cancelled = new Promise<never>((_resolve, reject) => {
			onAbort = () => reject(aborted());
			signal.addEventListener("abort", onAbort, { once: true });
		});
		try {
			// race attaches a rejection handler to next() even if it settles after cancellation.
			return await Promise.race([this.iterator!.next(), cancelled]);
		} finally { signal.removeEventListener("abort", onAbort); }
	}
	private async *events(): AsyncGenerator<AssistantMessageEvent> {
		let terminal = false;
		try {
			await this.ready;
			if (!this.iterator) {
				terminal = true;
				if (this.syntheticTerminal) yield this.syntheticTerminal;
				return;
			}
			while (true) {
				const next = await this.next();
				if (next.done) break;
				const event = next.value;
				if ("partial" in event) this.partial = event.partial;
				if (event.type === "done" || event.type === "error") {
					this.finish(event.type === "done" ? event.message : event.error);
					this.deliveredContinuation = event.type === "done" && event.message === this.final && !!this.retireContinuation;
					terminal = true;
				}
				yield event;
				if (terminal) return;
			}
			// end() without a message strands native result(), so never await it here.
			if (!this.final) this.finish(this.failure(false), true);
			terminal = true;
			if (this.syntheticTerminal) yield this.syntheticTerminal;
		} catch (error) {
			if (!this.final) this.finish(this.failure(this.controller.signal.aborted, error), true);
			terminal = true;
			if (this.syntheticTerminal) yield this.syntheticTerminal;
			else if (this.final?.stopReason === "error" || this.final?.stopReason === "aborted") {
				// A native abort result can win before next() unwinds; keep its real usage.
				yield { type: "error", reason: this.final.stopReason, error: this.final };
			}
		} finally {
			if (!this.deliveredContinuation) this.retireContinuation?.();
			if (!terminal) this.cancel();
			else this.stopSource();
		}
	}
	override [Symbol.asyncIterator](): AsyncGenerator<AssistantMessageEvent> {
		if (this.claimed) throw new Error("Worker request streams support one consumer");
		this.claimed = true;
		const iterator = this.events();
		// An unstarted generator's return() skips its finally block, and return would otherwise
		// queue behind a pending next().
		const originalReturn = iterator.return.bind(iterator);
		iterator.return = (value) => {
			// An early return abandons a continuation the caller has not seen yet.
			if (!this.deliveredContinuation) this.retireContinuation?.();
			this.cancel();
			return originalReturn(value);
		};
		return iterator;
	}
	// A custom stream may cancel by calling end(message), so it also cleans up ownership.
	override end(message?: AssistantMessage): void {
		if (!this.final) this.finish(message ?? this.failure(true), message === undefined);
		this.retireContinuation?.();
		this.stopSource();
		this.resolveReady();
	}
	override result(): Promise<AssistantMessage> {
		if (!this.claimed) void (async () => {
			for await (const _event of this) { /* bounded: discard, never retain */ }
		})().catch(() => {});
		return super.result();
	}
}

// Idempotent across duplicated Next.js module copies.
export function workerRequestStream(streamFn: StreamFunction, owner?: AbortSignal): StreamFunction {
	if ((streamFn as StreamFunction & { [WRAPPED_KEY]?: boolean })[WRAPPED_KEY]) return streamFn;
	const wrapped: StreamFunction = (...args) => new WorkerRequestStream(streamFn, args, owner);
	Object.defineProperty(wrapped, WRAPPED_KEY, { value: true });
	return wrapped;
}

// One owner per background run, not per request. Closing it also retires a parked child when the
// job exits on a tool turn.
export function createWorkerRequestScope(streamFn: StreamFunction, signal?: AbortSignal) {
	const scope = new AbortController();
	const owner = signal ? AbortSignal.any([signal, scope.signal]) : scope.signal;
	return { streamFn: workerRequestStream(streamFn, owner), close: () => scope.abort() };
}
