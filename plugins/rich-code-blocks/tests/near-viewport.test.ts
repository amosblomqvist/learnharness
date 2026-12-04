import test from "node:test";
import assert from "node:assert/strict";
import { NearViewport, whenNear } from "../src/near-viewport.ts";
import { TexRunner, type WorkerLike } from "../src/tex-runner.ts";
import { TEX_NEAR_VIEWPORT_MARGIN, TEX_QUEUE_LIMIT } from "../src/contract.ts";

const flush = () => new Promise(resolve => setImmediate(resolve));
const aborted = () => new DOMException("Rendering cancelled.", "AbortError");

/** A block's place on screen, moved by hand. */
function block() {
  let listener: ((near: boolean) => void) | undefined;
  let stopped = 0;
  return {
    watch: (onChange: (near: boolean) => void) => { listener = onChange; return () => { listener = undefined; stopped++; }; },
    move(near: boolean) { listener?.(near); },
    get watching() { return !!listener; },
    get stopped() { return stopped; },
  };
}

test("an attempt starts only once the block is near the viewport", async () => {
  const place = block(); let attempts = 0;
  const result = whenNear(place.watch, new AbortController().signal, async () => { attempts++; return "svg"; });
  await flush(); assert.equal(attempts, 0);
  place.move(false); await flush(); assert.equal(attempts, 0);
  place.move(true); assert.equal(await result, "svg");
  assert.equal(attempts, 1); assert.equal(place.watching, false);
});

test("leaving before the turn comes gives the attempt up; coming back starts another", async () => {
  const place = block(); const attempts: { left: AbortSignal; resolve(value: string): void; reject(error: Error): void }[] = [];
  const result = whenNear(place.watch, new AbortController().signal, left => new Promise<string>((resolve, reject) => { attempts.push({ left, resolve, reject }); }));
  place.move(true); place.move(true); assert.equal(attempts.length, 1, "Still near: no second attempt.");
  place.move(false); assert.equal(attempts[0]!.left.aborted, true);
  attempts[0]!.reject(aborted()); await flush();
  assert.equal(place.watching, true, "A withdrawn attempt is not a failure.");
  place.move(true); assert.equal(attempts.length, 2); assert.equal(attempts[1]!.left.aborted, false);
  attempts[1]!.resolve("svg"); assert.equal(await result, "svg");
});

test("work that had started is kept when the block leaves, and its errors are real", async () => {
  const place = block(); let finish!: (value: string) => void;
  const kept = whenNear(place.watch, new AbortController().signal, () => new Promise<string>(resolve => { finish = resolve; }));
  place.move(true); place.move(false); finish("svg"); assert.equal(await kept, "svg");
  const other = block(); let fail!: (error: Error) => void;
  const failed = assert.rejects(whenNear(other.watch, new AbortController().signal, () => new Promise<string>((_, reject) => { fail = reject; })), /bad TeX/);
  other.move(true); other.move(false); fail(new Error("bad TeX")); await failed;
  assert.equal(other.watching, false);
});

test("cancelling ends the wait, on or off screen", async () => {
  const place = block(); const controller = new AbortController();
  const waiting = assert.rejects(whenNear(place.watch, controller.signal, async () => "svg"), { name: "AbortError" });
  controller.abort(); await waiting; assert.equal(place.watching, false);
  const already = block();
  await assert.rejects(whenNear(already.watch, controller.signal, async () => "svg"), { name: "AbortError" });
  assert.equal(already.watching, false);
  const running = block(); const second = new AbortController();
  const during = assert.rejects(whenNear(running.watch, second.signal, () => new Promise<string>((_, reject) => { second.signal.addEventListener("abort", () => reject(aborted())); })), { name: "AbortError" });
  running.move(true); second.abort(); await during; assert.equal(running.stopped, 1);
});

test("without an observer every block counts as near; with one, blocks share it and its margins", async () => {
  const seen: boolean[] = [];
  const plain = new NearViewport(undefined);
  const stop = plain.watch({} as Element, near => seen.push(near));
  assert.equal(seen.length, 0, "Never before watch returns."); await flush(); assert.equal(seen.join(), "true");
  plain.watch({} as Element, near => seen.push(near))(); await flush(); assert.equal(seen.join(), "true", "A stopped watch stays silent.");
  stop(); plain.dispose();

  const observers: FakeObserver[] = [];
  class FakeObserver {
    observed = new Set<Element>(); disconnected = false;
    constructor(readonly callback: (entries: { target: Element; isIntersecting: boolean }[]) => void, readonly options: Record<string, unknown>) { observers.push(this); }
    observe(element: Element) { this.observed.add(element); }
    unobserve(element: Element) { this.observed.delete(element); }
    disconnect() { this.disconnected = true; this.observed.clear(); }
  }
  const viewport = new NearViewport(FakeObserver as unknown as typeof IntersectionObserver);
  const a = {} as Element, b = {} as Element; const heard: string[] = [];
  const stopA = viewport.watch(a, near => heard.push(`a ${near}`));
  viewport.watch(b, near => heard.push(`b ${near}`));
  assert.equal(observers.length, 1);
  assert.deepEqual(observers[0]!.options, { rootMargin: TEX_NEAR_VIEWPORT_MARGIN, scrollMargin: TEX_NEAR_VIEWPORT_MARGIN });
  observers[0]!.callback([{ target: a, isIntersecting: false }, { target: b, isIntersecting: true }]);
  assert.deepEqual(heard, ["a false", "b true"]);
  stopA(); assert.deepEqual([...observers[0]!.observed], [b]);
  observers[0]!.callback([{ target: a, isIntersecting: true }]); assert.deepEqual(heard, ["a false", "b true"]);
  viewport.dispose(); assert.equal(observers[0]!.disconnected, true);
});

test("a long transcript of diagrams compiles only what is near, and never fills the queue", async () => {
  const posted: { id: number; source: string }[] = []; let worker!: WorkerLike;
  const runner = new TexRunner(new URL("http://local/assets/tex-worker.js"), new URL("http://local/assets/tex/"), () => {
    worker = { onmessage: null, onerror: null, onmessageerror: null, terminate() {}, postMessage(data: { id: number; source: string }) { posted.push(data); } };
    return worker;
  }, 1_000);
  const reply = () => worker.onmessage!.call(worker as unknown as Worker, new MessageEvent("message", { data: { id: posted.at(-1)!.id, svg: `svg of ${posted.at(-1)!.source}` } }));
  const signal = new AbortController().signal;
  // 60 blocks, 30 different sources: more than the queue has ever held.
  const blocks = Array.from({ length: 60 }, (_, index) => {
    const place = block(), source = `diagram ${index % 30}`;
    return { place, source, result: whenNear(place.watch, signal, left => runner.render(source, signal, left)) };
  });
  assert.ok(blocks.length > TEX_QUEUE_LIMIT + 1);
  for (const { place } of blocks) place.move(false);
  await flush(); assert.equal(posted.length, 0, "Nothing off screen compiles.");
  // The learner is at the end: the last three blocks are near.
  for (const { place } of blocks.slice(-3)) place.move(true);
  assert.deepEqual(posted.map(job => job.source), ["diagram 27"]);
  reply(); reply(); reply();
  assert.deepEqual(await Promise.all(blocks.slice(-3).map(entry => entry.result)), ["svg of diagram 27", "svg of diagram 28", "svg of diagram 29"]);
  // Scrolling up past every other block: each enters and leaves before its turn.
  for (const { place } of blocks.slice(0, -3).reverse()) { place.move(true); place.move(false); await flush(); }
  assert.deepEqual(posted.map(job => job.source), ["diagram 27", "diagram 28", "diagram 29", "diagram 26"], "Only the block that had started keeps compiling.");
  // Two blocks with one source come to rest on screen and share one compilation.
  reply(); blocks[0]!.place.move(true); blocks[30]!.place.move(true);
  assert.equal(posted.length, 5); reply();
  assert.deepEqual(await Promise.all([blocks[0]!.result, blocks[30]!.result]), ["svg of diagram 0", "svg of diagram 0"]);
  runner.dispose();
});
