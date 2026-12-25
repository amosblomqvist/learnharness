import test from "node:test";
import assert from "node:assert/strict";
import { TexRunner, type WorkerLike } from "../src/tex-runner.ts";
import { SVG_LIMIT, TEX_QUEUE_LIMIT } from "../src/contract.ts";
import { TEX_ERROR_BYTES } from "../src/tex-diagnostics.ts";

class FakeWorker implements WorkerLike {
  onmessage: WorkerLike["onmessage"] = null;
  onerror: WorkerLike["onerror"] = null;
  onmessageerror: WorkerLike["onmessageerror"] = null;
  messages: { id: number; source: string; resourcesUrl: string }[] = [];
  terminated = 0;
  postMessage(data: { id: number; source: string; resourcesUrl: string }): void { this.messages.push(data); }
  terminate(): void { this.terminated++; }
  reply(value: object): void {
    this.onmessage?.call(this as unknown as Worker, new MessageEvent("message", { data: { id: this.messages.at(-1)!.id, ...value } }));
  }
}
function fixture(timeout = 1_000) {
  const workers: FakeWorker[] = [];
  const runner = new TexRunner(new URL("http://local/assets/tex-worker.js"), new URL("http://local/assets/tex/"), () => {
    const worker = new FakeWorker(); workers.push(worker); return worker;
  }, timeout);
  return { runner, workers, render: (source = "TeX", signal = new AbortController().signal) => runner.render(source, signal) };
}

test("TeX is lazy and serial, ignores stale identities, and reuses one worker on success", async () => {
  const host = fixture(); assert.equal(host.workers.length, 0);
  const bare = String.raw`\begin{tikzpicture}\draw (0,0)--(1,1);\end{tikzpicture}`;
  const first = host.render(bare), second = host.render("two");
  const worker = host.workers[0]!;
  assert.equal(worker.messages.length, 1); assert.equal(worker.messages[0]!.resourcesUrl, "http://local/assets/tex/");
  assert.equal(worker.messages[0]!.source, bare, "Only the Worker’s compilation copy gets wrapped.");
  worker.reply({ id: 0, svg: "stale" }); assert.equal(worker.messages.length, 1);
  worker.reply({ svg: "first" }); assert.equal(await first, "first");
  assert.equal(worker.messages.length, 2); worker.reply({ svg: "second" }); assert.equal(await second, "second");
  assert.equal(host.workers.length, 1); host.runner.dispose(); host.runner.dispose(); assert.equal(worker.terminated, 1);
  await assert.rejects(host.render(), { name: "AbortError" });
});

test("active cancellation terminates; queued cancellation removes only its waiter; disposal rejects all", async () => {
  const host = fixture(); const active = new AbortController(), queued = new AbortController();
  const first = assert.rejects(host.render("one", active.signal), { name: "AbortError" });
  const skipped = assert.rejects(host.render("skip", queued.signal), { name: "AbortError" });
  const next = host.render("next"); queued.abort();
  assert.equal(host.workers[0]!.terminated, 0); active.abort(); await first; await skipped;
  assert.equal(host.workers[0]!.terminated, 1); assert.equal(host.workers.length, 2);
  assert.equal(host.workers[1]!.messages[0]!.source, "next"); host.workers[1]!.reply({ svg: "next" }); assert.equal(await next, "next");
  const current = assert.rejects(host.render(), { name: "AbortError" });
  const pending = assert.rejects(host.render(), { name: "AbortError" });
  host.runner.dispose(); await current; await pending;
});

test("deadline forcibly terminates an unresponsive worker; errors/output bounds replace the engine", async () => {
  const host = fixture(15);
  await assert.rejects(host.render(), /exceeded/); assert.equal(host.workers[0]!.terminated, 1);
  const failed = assert.rejects(host.render(), /bad TeX/); host.workers[1]!.reply({ error: "bad TeX" }); await failed;
  assert.equal(host.workers[1]!.terminated, 1);
  const huge = assert.rejects(host.render(), /2 MiB/); host.workers[2]!.reply({ svg: "x".repeat(SVG_LIMIT + 1) }); await huge;
  const valid = host.render(); host.workers[3]!.reply({ svg: "recovered" }); assert.equal(await valid, "recovered");
  host.runner.dispose();
});

test("worker errors are bounded and plain text while the next queued job gets a fresh engine", async () => {
  const host = fixture();
  const first = assert.rejects(host.render(), error => {
    assert.ok(error instanceof Error);
    assert.ok(new TextEncoder().encode(error.message).length <= TEX_ERROR_BYTES);
    assert.ok(error.message.startsWith("<script>not markup</script>"));
    return true;
  });
  const next = host.render("next");
  host.workers[0]!.reply({ error: "<script>not markup</script>" + "🙂".repeat(2000) });
  await first;
  assert.equal(host.workers[0]!.terminated, 1);
  assert.equal(host.workers[1]!.messages[0]!.source, "next");
  host.workers[1]!.reply({ svg: "recovered" }); assert.equal(await next, "recovered");
  host.runner.dispose();
});

test("waiting queue is bounded at 16 and source/aborted inputs don't create workers", async () => {
  const host = fixture(); const aborted = new AbortController(); aborted.abort();
  await assert.rejects(host.render("TeX", aborted.signal)); await assert.rejects(host.render("x".repeat(32 * 1024 + 1)));
  assert.equal(host.workers.length, 0);
  const accepted = Array.from({ length: TEX_QUEUE_LIMIT + 1 }, () => assert.rejects(host.render(), { name: "AbortError" }));
  await assert.rejects(host.render(), /queue is full/); host.runner.dispose(); await Promise.all(accepted);
});

test("RCB-1: idle worker onerror and onmessageerror terminate and discard the dead worker immediately", async () => {
  const host = fixture(10_000);
  const first = host.render("first");
  const w0 = host.workers[0]!;
  w0.reply({ svg: "svg-1" });
  assert.equal(await first, "svg-1");
  assert.equal(w0.terminated, 0);

  // Worker crashes while idle (no active job): must terminate and detach immediately.
  let prevented = false;
  w0.onerror?.call(w0 as unknown as Worker, { preventDefault() { prevented = true; } } as ErrorEvent);
  assert.equal(prevented, true);
  assert.equal(w0.terminated, 1);
  assert.equal(w0.onmessage, null);
  assert.equal(w0.onerror, null);
  assert.equal(w0.onmessageerror, null);

  // Next render must spawn a fresh worker immediately without stalling on w0.
  const second = host.render("second");
  assert.equal(host.workers.length, 2);
  const w1 = host.workers[1]!;
  assert.equal(w0.messages.length, 1);
  assert.equal(w1.messages.length, 1);
  w1.reply({ svg: "svg-2" });
  assert.equal(await second, "svg-2");
  assert.equal(w1.terminated, 0);

  // Worker hits onmessageerror while idle: must also terminate and discard immediately.
  w1.onmessageerror?.call(w1 as unknown as Worker, new MessageEvent("messageerror"));
  assert.equal(w1.terminated, 1);
  assert.equal(w1.onmessage, null);
  assert.equal(w1.onerror, null);
  assert.equal(w1.onmessageerror, null);

  const third = host.render("third");
  assert.equal(host.workers.length, 3);
  const w2 = host.workers[2]!;
  assert.equal(w2.messages.length, 1);
  w2.reply({ svg: "svg-3" });
  assert.equal(await third, "svg-3");
  host.runner.dispose();
  assert.equal(w2.terminated, 1);
});
