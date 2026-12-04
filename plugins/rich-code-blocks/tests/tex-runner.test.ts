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
  const first = host.render("one"), second = host.render("two");
  const worker = host.workers[0]!;
  assert.equal(worker.messages.length, 1); assert.equal(worker.messages[0]!.resourcesUrl, "http://local/assets/tex/");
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
  const accepted = Array.from({ length: TEX_QUEUE_LIMIT + 1 }, (_, index) => assert.rejects(host.render(`TeX ${index}`), { name: "AbortError" }));
  await assert.rejects(host.render("one more"), /queue is full \(16 waiting jobs\)/);
  // A source that is already in line is joined; it needs no free place.
  const joined = assert.rejects(host.render(`TeX ${TEX_QUEUE_LIMIT}`), { name: "AbortError" });
  host.runner.dispose(); await Promise.all([...accepted, joined]);
});

test("blocks with the same source share one compilation, running or waiting", async () => {
  const host = fixture(); const leaving = new AbortController();
  const first = host.render("same"), second = host.render("same");
  const gone = assert.rejects(host.render("same", leaving.signal), { name: "AbortError" });
  const queued = [host.render("later"), host.render("later")];
  const worker = host.workers[0]!;
  assert.deepEqual(worker.messages.map(message => message.source), ["same"]);
  leaving.abort(); await gone; assert.equal(worker.terminated, 0, "The others still wait for the job.");
  worker.reply({ svg: "shared" }); assert.deepEqual(await Promise.all([first, second]), ["shared", "shared"]);
  assert.deepEqual(worker.messages.map(message => message.source), ["same", "later"]);
  worker.reply({ svg: "also shared" }); assert.deepEqual(await Promise.all(queued), ["also shared", "also shared"]);
  // A failure reaches everyone on the job too.
  const failed = [assert.rejects(host.render("bad"), /bad TeX/), assert.rejects(host.render("bad"), /bad TeX/)];
  worker.reply({ error: "bad TeX" }); await Promise.all(failed);
  host.runner.dispose();
});

test("a running job stops only when its last caller leaves", async () => {
  const host = fixture(); const one = new AbortController(), two = new AbortController();
  const first = assert.rejects(host.render("same", one.signal), { name: "AbortError" });
  const second = assert.rejects(host.render("same", two.signal), { name: "AbortError" });
  one.abort(); await first; assert.equal(host.workers[0]!.terminated, 0);
  two.abort(); await second; assert.equal(host.workers[0]!.terminated, 1);
  host.runner.dispose();
});

test("giving up a place in line removes a waiting job and leaves a running one alone", async () => {
  const host = fixture(); const signal = new AbortController().signal;
  const running = new AbortController(), waiting = new AbortController(), shared = new AbortController();
  const first = host.runner.render("running", signal, running.signal);
  const second = assert.rejects(host.runner.render("waiting", signal, waiting.signal), { name: "AbortError" });
  const third = assert.rejects(host.runner.render("shared", signal, shared.signal), { name: "AbortError" });
  const fourth = host.render("shared");
  const worker = host.workers[0]!;
  running.abort(); waiting.abort(); shared.abort(); await second; await third;
  assert.equal(worker.terminated, 0); assert.deepEqual(worker.messages.map(message => message.source), ["running"]);
  worker.reply({ svg: "kept" }); assert.equal(await first, "kept");
  assert.deepEqual(worker.messages.map(message => message.source), ["running", "shared"], "The withdrawn job never compiles.");
  worker.reply({ svg: "shared" }); assert.equal(await fourth, "shared");
  await assert.rejects(host.runner.render("late", signal, waiting.signal), { name: "AbortError" });
  assert.equal(worker.messages.length, 2);
  host.runner.dispose();
});
