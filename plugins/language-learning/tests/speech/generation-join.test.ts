import assert from "node:assert/strict";
import { test } from "node:test";
import type { CachedAudio, SpeechCache } from "../../src/speech/engine/cache.ts";
import { createElevenLabsProvider } from "../../src/speech/engine/elevenlabs.ts";
import type { ModelInfo, TtsProvider } from "../../src/speech/engine/provider.ts";
import { createDialogueService, createSpeechService } from "../../src/speech/engine/service.ts";

const model: ModelInfo = { id: "eleven_v4", label: "Eleven v4", maxTextLength: 3000, languages: ["es"] };
const segments = [{ start: 0, end: 0.5 }, { start: 1, end: 1.5 }];
const audio = (take: number) => ({ audio: new Uint8Array([0xff, 0xfb, take]), mimeType: "audio/mpeg", segments });

function deferred() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

function gate() {
  const began = deferred(), released = deferred();
  return { began: began.wait, release: released.release, wait: () => { began.release(); return released.wait; } };
}

function harness(kind: "speech" | "dialogue") {
  let saved: CachedAudio | null = null;
  let readGate: ReturnType<typeof gate> | undefined;
  let generationGate: ReturnType<typeof gate> | undefined;
  let paid = 0;
  let failSave = false, failGeneration = false;
  const failure = new Error("provider failed");
  const reads: ("peek" | "normal")[] = [];
  const cache: SpeechCache = {
    async get(_key, options) {
      reads.push(options?.peek ? "peek" : "normal");
      const answer = saved, held = readGate;
      readGate = undefined;
      if (held) await held.wait();
      return answer;
    },
    async put(_key, audio, mimeType, segments) {
      if (failSave) throw new Error("disk full");
      saved = { audio, mimeType, ...(segments ? { segments } : {}) };
    },
  };
  const generate = async () => {
    const take = ++paid, held = generationGate;
    generationGate = undefined;
    if (held) await held.wait();
    if (failGeneration) throw failure;
    return audio(take);
  };
  const provider: TtsProvider = {
    ...createElevenLabsProvider({ fetch: async () => { throw new Error("no network"); } }),
    synthesize: async () => { const { audio, mimeType } = await generate(); return { audio, mimeType }; },
    synthesizeDialogue: generate,
  };
  const options = { cache, selection: () => ({ provider, modelId: model.id, model, voiceId: "voice" }), key: () => "test-key" };
  const service = kind === "speech" ? createSpeechService(options) : createDialogueService(options);
  const input = kind === "speech" ? { text: "Hola", language: "es" }
    : { lines: [{ text: "Hola", voiceId: "one" }, { text: "Buenas", voiceId: "two" }], language: "es" };
  return {
    play: () => service(input), regenerate: () => service({ ...input, regenerate: true }), peek: () => service(input, true),
    holdRead: () => readGate = gate(), holdGeneration: () => generationGate = gate(),
    setSaved: (take: number | null) => { saved = take === null ? null : audio(take); },
    failSave: () => { failSave = true; }, failGeneration: (fail: boolean) => { failGeneration = fail; },
    failure, reads, paid: () => paid,
  };
}

for (const kind of ["speech", "dialogue"] as const) {
  test(`${kind} row 24: cache hit doesn't wait for R, cache miss joins running R`, async () => {
    const h = harness(kind);
    h.setSaved(42);
    const held = h.holdGeneration(), r = h.regenerate();
    await held.began;
    const hit = await h.play();
    assert.equal(hit.cache, "hit");
    assert.equal(hit.audio[2], 42);
    h.setSaved(null);
    const read = h.holdRead(), n = h.play();
    await read.began;
    read.release();
    held.release();
    assert.deepEqual(await n, await r);
    assert.equal(h.paid(), 1);
  });

  for (const outcome of ["saved", "unsaved", "failed"] as const) {
    test(`${kind} row 25: held miss still joins an R that settled (${outcome})`, async () => {
      const h = harness(kind);
      if (outcome === "unsaved") h.failSave();
      if (outcome === "failed") h.failGeneration(true);
      const provider = h.holdGeneration(), r = h.regenerate();
      await provider.began;
      const read = h.holdRead(), n = h.play();
      await read.began;
      provider.release();
      if (outcome === "failed") {
        await assert.rejects(r, error => error === h.failure);
        h.failGeneration(false);
        read.release();
        await assert.rejects(n, error => error === h.failure);
      } else {
        const result = await r;
        read.release();
        assert.deepEqual(await n, result);
      }
      assert.equal(h.paid(), 1);
    });
  }

  test(`${kind} row 26: R starts during N's lookup and N misses before R settles`, async () => {
    const h = harness(kind);
    const read = h.holdRead(), n = h.play();
    await read.began;
    const provider = h.holdGeneration(), r = h.regenerate();
    await provider.began;
    read.release();
    provider.release();
    assert.deepEqual(await n, await r);
    assert.equal(h.paid(), 1);
  });

  for (const takes of [1, 2]) {
    test(`${kind} row 26: ${takes} regenerate(s) start and settle during N's lookup; N uses the latest`, async () => {
      const h = harness(kind);
      const read = h.holdRead(), n = h.play();
      await read.began;
      const first = await h.regenerate();
      const latest = takes === 1 ? first : await h.regenerate();
      read.release();
      assert.deepEqual(await n, latest);
      assert.equal(h.paid(), takes);
    });
  }

  test(`${kind} row 27: N1 keeps its own take; N2 joins R, not N1`, async () => {
    const h = harness(kind);
    const one = h.holdGeneration(), n1 = h.play();
    await one.began;
    const two = h.holdGeneration(), r = h.regenerate();
    await two.began;
    const n2 = h.play();
    two.release();
    const fresh = await r;
    one.release();
    assert.equal((await n1).audio[2], 1);
    assert.deepEqual(await n2, fresh);
    assert.equal(fresh.audio[2], 2);
    assert.equal(h.paid(), 2);
  });

  test(`${kind} row 28: N2's held miss joins N1 even after N1 settles unsaved`, async () => {
    const h = harness(kind);
    h.failSave();
    const provider = h.holdGeneration(), n1 = h.play();
    await provider.began;
    const read = h.holdRead(), n2 = h.play();
    // N1's result must not replace N2's cache lookup. Let it finish before releasing the miss.
    provider.release();
    const unsaved = await n1;
    assert.deepEqual(h.reads, ["normal", "normal"]);
    await read.began;
    read.release();
    assert.deepEqual(await n2, unsaved);
    assert.equal(h.paid(), 1);
  });

  test(`${kind} row 29: joined N gets the same R error, while a later press can generate`, async () => {
    const h = harness(kind);
    h.failGeneration(true);
    const provider = h.holdGeneration(), r = h.regenerate();
    await provider.began;
    const n = h.play();
    const rejected = Promise.all([assert.rejects(r, error => error === h.failure), assert.rejects(n, error => error === h.failure)]);
    provider.release();
    await rejected;
    assert.equal(h.paid(), 1);
    h.failGeneration(false);
    assert.equal((await h.play()).audio[2], 2);
    assert.equal(h.paid(), 2);
  });

  test(`${kind} row 29: a later N doesn't join a failed R kept for an older lookup`, async () => {
    const h = harness(kind);
    h.failGeneration(true);
    const provider = h.holdGeneration(), r = h.regenerate();
    await provider.began;
    const read = h.holdRead(), n = h.play();
    await read.began;
    provider.release();
    await assert.rejects(r, error => error === h.failure);
    h.failGeneration(false);
    const later = h.play();
    read.release();
    await assert.rejects(n, error => error === h.failure);
    assert.equal((await later).audio[2], 2);
    assert.equal(h.paid(), 2);
  });

  for (const method of ["play", "regenerate"] as const) {
    test(`${kind} row 30: peek reads only the saved cache during ${method}`, async () => {
      const h = harness(kind);
      const provider = h.holdGeneration(), pending = h[method]();
      await provider.began;
      assert.equal(await h.peek(), null);
      h.setSaved(42);
      assert.equal((await h.peek())?.audio[2], 42);
      assert.deepEqual(h.reads, [...(method === "play" ? ["normal"] : []), "peek", "peek"]);
      assert.equal(h.paid(), 1);
      provider.release();
      await pending;
    });
  }
}
