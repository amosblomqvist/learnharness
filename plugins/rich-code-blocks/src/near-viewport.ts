import { TEX_NEAR_VIEWPORT_MARGIN } from "./contract.ts";

/** Starts watching; `onChange` hears each change, the first one included,
 * never before `watch` returns. The returned function stops it. */
export type WatchNear = (onChange: (near: boolean) => void) => () => void;

/** Tells whether elements are within reach of the viewport. One shared
 * observer; where the platform has none, every element counts as near. */
export class NearViewport {
  private observer?: IntersectionObserver;
  private readonly listeners = new Map<Element, (near: boolean) => void>();
  constructor(private readonly Observer: typeof IntersectionObserver | undefined = globalThis.IntersectionObserver) {}

  watch(element: Element, onChange: (near: boolean) => void): () => void {
    if (!this.Observer) {
      let watching = true;
      queueMicrotask(() => { if (watching) onChange(true); });
      return () => { watching = false; };
    }
    // rootMargin widens the window's own viewport, scrollMargin the scrolling
    // panes inside it (the transcript scrolls in one).
    this.observer ??= new this.Observer(entries => {
      for (const entry of entries) this.listeners.get(entry.target)?.(entry.isIntersecting);
    }, { rootMargin: TEX_NEAR_VIEWPORT_MARGIN, scrollMargin: TEX_NEAR_VIEWPORT_MARGIN } as IntersectionObserverInit);
    this.listeners.set(element, onChange);
    this.observer.observe(element);
    return () => {
      if (this.listeners.get(element) !== onChange) return;
      this.listeners.delete(element);
      this.observer?.unobserve(element);
    };
  }

  dispose(): void {
    this.observer?.disconnect();
    this.observer = undefined;
    this.listeners.clear();
  }
}

/** Runs `attempt` while the watched element is near the viewport. An attempt
 * gets a signal that aborts when the element leaves; an attempt that ends with
 * an AbortError after that is run again when the element comes back, so work
 * that had not started is given up and work that had started is kept. */
export function whenNear<T>(watch: WatchNear, signal: AbortSignal, attempt: (left: AbortSignal) => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    let running: AbortController | undefined;
    let stop = () => {};
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true; stop(); signal.removeEventListener("abort", cancel);
    };
    const cancel = () => { end(); reject(new DOMException("Rendering cancelled.", "AbortError")); };
    if (signal.aborted) { cancel(); return; }
    signal.addEventListener("abort", cancel, { once: true });
    stop = watch(near => {
      if (!near) { running?.abort(); return; }
      if (running && !running.signal.aborted) return;
      const mine = running = new AbortController();
      attempt(mine.signal).then(value => { end(); resolve(value); }, (error: unknown) => {
        if (running === mine) running = undefined;
        if (mine.signal.aborted && !signal.aborted && error instanceof Error && error.name === "AbortError") return;
        end(); reject(error);
      });
    });
  });
}
