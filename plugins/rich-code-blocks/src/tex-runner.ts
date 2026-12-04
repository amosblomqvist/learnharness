import { checkSource, checkSvgSize, TEX_QUEUE_LIMIT, TEX_TIMEOUT_MS } from "./contract.ts";
import { boundTexError } from "./tex-diagnostics.ts";

/** One caller of a job. Blocks with the same source share the job. */
interface Waiter {
  signal: AbortSignal;
  waiting?: AbortSignal;
  resolve(svg: string): void;
  reject(error: Error): void;
  /** `signal` aborted: leave the job, compiling or not. */
  abort(): void;
  /** `waiting` aborted: leave the job only while it has not started. */
  withdraw(): void;
}
interface Job {
  id: number;
  source: string;
  waiters: Set<Waiter>;
}
export type WorkerLike = Pick<Worker, "postMessage" | "terminate" | "onmessage" | "onerror" | "onmessageerror">;
const cancelled = () => new DOMException("Rendering cancelled.", "AbortError");

/** One lazy, serial, forcibly terminable TeX engine per plugin/window activation. */
export class TexRunner {
  private worker?: WorkerLike;
  private queue: Job[] = [];
  private current?: Job;
  private timer?: ReturnType<typeof setTimeout>;
  private nextId = 0;
  private disposed = false;
  constructor(
    private readonly workerUrl: URL,
    private readonly resourcesUrl: URL,
    private readonly createWorker: (url: URL) => WorkerLike = url => new Worker(url, { type: "module" }),
    private readonly timeoutMs = TEX_TIMEOUT_MS,
  ) {}

  /** A source that is already compiling or waiting is joined, not queued again.
   * Aborting `signal` always leaves the job; aborting `waiting` gives the place
   * in line up only while the job has not started. Either rejects with an
   * AbortError. A job stops once nobody is left on it. */
  render(source: string, signal: AbortSignal, waiting?: AbortSignal): Promise<string> {
    if (this.disposed || signal.aborted || waiting?.aborted) return Promise.reject(cancelled());
    try { checkSource("tikz", source); } catch (error) { return Promise.reject(error); }
    let job = this.current?.source === source ? this.current : this.queue.find(queued => queued.source === source);
    if (!job) {
      if (this.queue.length >= TEX_QUEUE_LIMIT) return Promise.reject(new Error(`The TeX render queue is full (${TEX_QUEUE_LIMIT} waiting jobs).`));
      job = { id: ++this.nextId, source, waiters: new Set() };
      this.queue.push(job);
    }
    const joined = job;
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        signal, waiting, resolve, reject,
        abort: () => this.leave(joined, waiter),
        withdraw: () => { if (this.current !== joined) this.leave(joined, waiter); },
      };
      joined.waiters.add(waiter);
      signal.addEventListener("abort", waiter.abort, { once: true });
      waiting?.addEventListener("abort", waiter.withdraw, { once: true });
      this.pump();
    });
  }

  private release(waiter: Waiter): void {
    waiter.signal.removeEventListener("abort", waiter.abort);
    waiter.waiting?.removeEventListener("abort", waiter.withdraw);
  }

  private leave(job: Job, waiter: Waiter): void {
    if (!job.waiters.delete(waiter)) return;
    this.release(waiter);
    waiter.reject(cancelled());
    if (job.waiters.size) return;
    if (this.current === job) this.finish(undefined, cancelled(), true);
    else {
      const index = this.queue.indexOf(job);
      if (index >= 0) this.queue.splice(index, 1);
    }
  }

  private pump(): void {
    if (this.disposed || this.current) return;
    const job = this.queue.shift();
    if (!job) return;
    this.current = job;
    this.timer = setTimeout(() => this.finish(undefined, new Error(`TeX rendering exceeded ${this.timeoutMs / 1000} seconds.`), true), this.timeoutMs);
    try {
      if (!this.worker) {
        const worker = this.createWorker(this.workerUrl);
        this.worker = worker;
        worker.onmessage = event => {
          if (this.worker !== worker || !this.current || event.data?.id !== this.current.id) return;
          if (typeof event.data.svg === "string") {
            try { checkSvgSize(event.data.svg); this.finish(event.data.svg); }
            catch (error) { this.finish(undefined, error as Error, true); }
          } else this.finish(undefined, new Error(typeof event.data.error === "string" ? boundTexError(event.data.error) : "Invalid TeX worker result."), true);
        };
        worker.onerror = event => { event.preventDefault(); if (this.worker === worker) this.finish(undefined, new Error("The TeX worker failed."), true); };
        worker.onmessageerror = () => { if (this.worker === worker) this.finish(undefined, new Error("The TeX worker returned an unreadable result."), true); };
      }
      this.worker.postMessage({ id: job.id, source: job.source, resourcesUrl: this.resourcesUrl.href });
    } catch (error) { this.finish(undefined, error instanceof Error ? error : new Error("Could not start TeX rendering."), true); }
  }

  private settle(job: Job, svg?: string, error?: Error): void {
    for (const waiter of job.waiters) {
      this.release(waiter);
      if (error) waiter.reject(error); else waiter.resolve(svg!);
    }
    job.waiters.clear();
  }

  private finish(svg?: string, error?: Error, terminate = false): void {
    const job = this.current;
    if (!job) return;
    this.current = undefined;
    clearTimeout(this.timer); this.timer = undefined;
    if (terminate) this.stopWorker();
    this.settle(job, svg, error);
    this.pump();
  }

  private stopWorker(): void {
    const worker = this.worker;
    this.worker = undefined;
    if (worker) { worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null; worker.terminate(); }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.current) this.finish(undefined, cancelled(), true);
    for (const job of this.queue.splice(0)) this.settle(job, undefined, cancelled());
    this.stopWorker();
  }
}
