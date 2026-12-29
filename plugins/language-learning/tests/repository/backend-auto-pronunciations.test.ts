import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import type { PluginInference, PluginInferenceRequest, PluginStorage } from "learnharness-plugin-api";
import { PRONUNCIATION_INSTRUCTIONS } from "../../src/repository/words/pronunciation.ts";
import { LESSON, PRACTICE, closedChat, ev, flush, harness } from "./backend-harness.ts";
import { addMeaning } from "./helpers.ts";

interface Sent {
  language: string;
  words: { id: number; form: string; meaning: string }[];
}
const reply = (text: string) => ({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop", timestamp: 1 });
const good = (sent: Sent, skip: readonly number[] = []) => reply(JSON.stringify({ words: sent.words.filter(w => !skip.includes(w.id))
  .map(({ id, meaning }) => ({ id, pronunciations: [{ pronunciation: "test", notation: "IPA", meaning }] })) }));
const pickedModel = { model: { provider: "fake", id: "cheap" } };
const gate = <T = void>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};
const beforeReturn = <T>(request: Promise<T>, hook: Promise<unknown>) => Promise.race([
  request, hook.then(() => assert.fail("the extraction hook returned without reaching the paid call")),
]);

// Like helpers.ts, load the real host module without including the host in the plugin's compilation.
const { runRecordHook, captureRecordExtractAuthority } = await import(new URL("../../../../src/server/record-lock.ts", import.meta.url).href) as {
  runRecordHook(authority: { storageOwner: object; signal: AbortSignal; extractOwnerSignal: AbortSignal; requireActive(): void }, hook: (signal: AbortSignal) => Promise<void>): Promise<void>;
  captureRecordExtractAuthority(owner: AbortSignal): { requireActive(): void } | undefined;
};

async function setup(t: TestContext, opts: {
  on?: boolean;
  extractionOff?: boolean;
  counts?: Record<string, number>;
  complete?(sent: Sent, request: PluginInferenceRequest): Promise<unknown>;
  catalog?(): Promise<unknown>;
  rejected?: boolean;
  inference?: NonNullable<Parameters<typeof harness>[2]>["inference"];
  storage?: NonNullable<Parameters<typeof harness>[2]>["storage"];
} = {}) {
  const requests: { sent: Sent; request: PluginInferenceRequest }[] = [];
  const storageOwner = {};
  let activation!: AbortSignal;
  const h = await harness(t, opts.extractionOff ? [{ id: "l1", updatedAt: "2100-01-01T00:00:00Z", messages: closedChat, kind: LESSON }] : [], {
    languages: ["es", "zh"], extractNow: opts.extractionOff ? () => ({ status: "refused", reason: "extraction-off" }) : undefined,
    worker: () => opts.rejected ? "failed" : "succeeded", inference: opts.inference, storage: opts.storage,
    catalog: opts.catalog ?? (async () => ({ rolePins: { extractor: pickedModel, auditor: pickedModel } })),
    complete: async (request: PluginInferenceRequest) => {
      const sent = JSON.parse(request.context.messages[0]!.content as string) as Sent;
      const lease = captureRecordExtractAuthority(activation);
      if (request.purpose === "background" && !lease) throw new Error("Missing extraction authority");
      lease?.requireActive();
      requests.push({ sent, request });
      const result = await (opts.complete?.(sent, request) ?? good(sent));
      lease?.requireActive();
      return result;
    },
    seed: async store => {
      if (opts.on !== undefined) await store.saveSettings({ ...store.settings(), autoPronunciations: opts.on });
      const words = Object.entries(opts.counts ?? { es: 2 }).flatMap(([language, count]) => Array.from({ length: count }, (_, i) => {
        const form = `${language}-${i}`;
        return { ref: form, language, kind: "word" as const, form, form_key: form, meaning: `meaning of ${form}` };
      }));
      await store.saveBatch("older", "seeds", words, words.map(word => ({ ...ev(word.form, { chat_id: "older" }), item_ref: word.ref })));
    },
  });
  activation = h.signal;
  const extract = (id: string, { kind = LESSON, lease = new AbortController().signal, messages = closedChat }: {
    kind?: string; lease?: AbortSignal; messages?: unknown[];
  } = {}) => {
    const signal = AbortSignal.any([activation, lease]);
    return runRecordHook({ storageOwner, signal, extractOwnerSignal: activation, requireActive: () => signal.throwIfAborted() }, hookSignal =>
      h.recordKinds.get("repository")!.extract({
        recordKindId: "language-learning:repository", chatId: id, sessionKindId: kind, batchId: id, messages, context: { messages }, signal: hookSignal,
      }));
  };
  const call = (method: string, input?: unknown) => h.handlers.get(method)!(input);
  const save = (changes: object) => call("save-repository-settings", changes);
  const panel = async (id: number, regenerate?: boolean) => await call("get-pronunciations", { itemIds: [id], ...(regenerate === undefined ? {} : { regenerate }) }) as {
    error: string | null; saved: number; results: { itemId: number; ok: boolean; fetchedAt?: string; stale?: boolean }[];
  };
  const id = (form: string) => h.db().itemSummaries(null).find(item => item.form === form)!.id;
  const wordsSent = () => requests.map(({ sent }) => sent.words.map(w => w.id));
  const status = async () => (await call("overview") as { status: { lastError: string | null } }).status;
  return { h, extract, call, save, panel, id, requests, wordsSent, status, db: h.db };
}

it("the default is off; turning it on only starts after a new, evidence-bearing lesson batch", async t => {
  const s = await setup(t);
  await s.extract("off");
  assert.equal(s.db().batchState("off", "off")?.outcome, "saved");
  assert.deepEqual(s.requests, []);
  await s.save({ autoPronunciations: true });
  await s.extract("off"); // Already saved.
  await s.extract("practice", { kind: PRACTICE });
  await s.extract("empty", { messages: [] });
  assert.deepEqual(s.requests, []);
  await s.extract("lesson");
  assert.deepEqual(s.wordsSent(), [[s.id("es-0"), s.id("es-1")]]);
  await s.call("reset-settings");
  assert.equal(s.db().settings().autoPronunciations, undefined);
});

it("Extraction Off is refused by the host; even Process now doesn't pay for missing pronunciations", async t => {
  const s = await setup(t, { on: true, extractionOff: true });
  const result = await s.call("process-now") as { notice: string };
  assert.equal(result.notice, "Extraction is switched off.");
  assert.deepEqual(s.requests, []);
  assert.equal(s.h.starts.length, 0);
});

it("the host-triggered hook awaits paid calls of at most 50 words in one listed language at a time", { timeout: 5000 }, async t => {
  const waiting = gate();
  const first = gate();
  let calls = 0;
  const s = await setup(t, { on: true, counts: { es: 52, zh: 2, fr: 1 }, complete: async sent => {
    if (++calls === 1) { first.resolve(); await waiting.promise; }
    return good(sent);
  } });
  const stale = s.id("es-51");
  await s.db().replacePronunciations(stale, [{ pronunciation: "old", notation: "IPA", meaning: "old" }], "2026-11-18T10:00:00.000Z");
  await addMeaning(s.db(), stale, "new sense");
  assert.equal(s.db().item(stale)?.pronunciations_stale, 1);
  let resolved = false;
  const extracting = s.extract("lesson").then(() => { resolved = true; });
  await beforeReturn(first.promise, extracting);
  await flush();
  assert.equal(resolved, false, "the inference still has the active record hook it needs");
  assert.equal(s.db().batchState("lesson", "lesson")?.outcome, "saved");
  assert.equal(s.requests.length, 1, "no second paid call while the first is running");
  waiting.resolve();
  await extracting;
  assert.deepEqual(s.requests.map(({ sent }) => [sent.language, sent.words.length]), [["es", 50], ["es", 1], ["zh", 2]]);
  assert.ok(s.requests.every(({ request }) => request.purpose === "background" && request.model.id === "cheap"
    && request.context.systemPrompt === PRONUNCIATION_INSTRUCTIONS));
  for (const id of s.wordsSent().flat()) assert.equal(s.db().pronunciations(id)[0]?.pronunciation, "test");
  assert.equal(s.db().pronunciations(stale)[0]?.pronunciation, "old");
  assert.deepEqual(s.db().pronunciations(s.id("fr-0")), []);
  await s.extract("next");
  assert.equal(s.requests.length, 3, "pronunciations with rows, even stale ones, are not generated again");
});

it("turning off the setting mid-sweep cancels its call without saving the late reply", { timeout: 5000 }, async t => {
  const first = gate<AbortSignal>();
  const waiting = gate();
  const s = await setup(t, { on: true, counts: { es: 51 }, complete: async (sent, request) => {
    first.resolve(request.signal!);
    await waiting.promise;
    return good(sent);
  } });
  const run = s.extract("lesson");
  const signal = await beforeReturn(first.promise, run);
  await s.save({ autoPronunciations: false });
  assert.equal(signal.aborted, true);
  waiting.resolve();
  await run;
  assert.equal(s.requests.length, 1);
  assert.equal(s.db().pronunciationsByItem("es").size, 0);
});

it("Stop, Extraction Off and plugin disable revoke an in-flight sweep without another call or saving its reply", async t => {
  for (const reason of ["Stop", "Extraction Off", "plugin disabled"]) await t.test(reason, { timeout: 5000 }, async t => {
    const first = gate<AbortSignal>();
    const waiting = gate();
    const lease = new AbortController();
    const s = await setup(t, { on: true, counts: { es: 51 }, complete: async (sent, request) => {
      first.resolve(request.signal!);
      await waiting.promise;
      return good(sent);
    } });
    const run = s.extract("lesson", { lease: lease.signal });
    const paidCall = await beforeReturn(first.promise, run);
    const joined = s.panel(s.id("es-0"));
    if (reason === "plugin disabled") s.h.disable();
    else lease.abort(new DOMException(reason, "AbortError"));
    assert.equal(paidCall.aborted, true);
    waiting.resolve();
    await run;
    assert.equal((await joined).error, "call_failed");
    assert.equal(s.requests.length, 1);
    assert.equal(s.db().pronunciationsByItem("es").size, 0);
    assert.equal(s.db().batchState("lesson", "lesson")?.outcome, "saved");
    if (reason !== "plugin disabled") {
      await s.extract("lesson");
      assert.equal(s.requests.length, 1, "an already-saved batch is not swept on redelivery");
      await s.extract("next-lesson");
      assert.equal(s.requests.length, 3, "the next lesson can generate the gap");
    }
  });
});

it("the background sweep and the word panel don't pay twice for a word either one already owns", { timeout: 5000 }, async t => {
  const readyUser = gate();
  const finishUser = gate();
  const readyBackground = gate();
  const finishBackground = gate();
  const s = await setup(t, { on: true, complete: async (sent, request) => {
    if (request.purpose === "user") { readyUser.resolve(); await finishUser.promise; }
    else { readyBackground.resolve(); await finishBackground.promise; }
    return good(sent);
  } });
  const [a, b] = [s.id("es-0"), s.id("es-1")];
  const manual = s.panel(a);
  await readyUser.promise;
  const sweep = s.extract("lesson");
  await beforeReturn(readyBackground.promise, sweep);
  const joined = s.panel(b, true);
  assert.deepEqual(s.wordsSent(), [[a], [b]], "Regenerate joins a running sweep instead of paying again");
  finishBackground.resolve();
  await sweep;
  assert.equal((await joined).saved, 1);
  finishUser.resolve();
  assert.equal((await manual).saved, 1);
  assert.deepEqual(s.wordsSent(), [[a], [b]]);
});

it("a delayed Get returns the rows a sweep just saved without a second paid request", async t => {
  const s = await setup(t, { on: true, counts: { es: 1 } });
  const id = s.id("es-0");
  const deliver = gate();
  const get = deliver.promise.then(() => s.panel(id));
  await s.extract("lesson");
  deliver.resolve();
  const answer = await get;
  assert.equal(answer.saved, 1);
  assert.equal(answer.results[0]?.fetchedAt, s.db().item(id)?.pronunciations_fetched_at);
  assert.equal(answer.results[0]?.stale, false);
  assert.equal(s.requests.length, 1);
});

it("a delayed Update returns rows already refreshed, but an explicit Regenerate sends another call", async t => {
  const s = await setup(t, { counts: { es: 1 } });
  const id = s.id("es-0");
  await s.panel(id);
  await addMeaning(s.db(), id, "new sense");
  assert.equal(s.db().item(id)?.pronunciations_stale, 1);
  const deliver = gate();
  const update = deliver.promise.then(() => s.panel(id));
  const fresh = await s.panel(id);
  deliver.resolve();
  assert.deepEqual(await update, fresh);
  assert.equal(s.requests.length, 2);
  assert.equal((await s.panel(id, true)).saved, 1);
  assert.equal(s.requests.length, 3);
});

it("a rejected answer stops that sweep but leaves the lesson saved and retries only missing words next lesson", async t => {
  let calls = 0;
  let bad = 0;
  const s = await setup(t, { on: true, counts: { es: 2, zh: 1 }, complete: async (sent, request) => {
    if (request.purpose === "user" || ++calls > 3) return good(sent);
    return calls === 1 ? good(sent, [bad]) : reply("not JSON");
  } });
  bad = s.id("es-0");
  const saved = s.id("es-1");
  for (const lesson of ["first", "second", "third"]) {
    await s.extract(lesson);
    assert.equal(s.db().batchState(lesson, lesson)?.outcome, "saved");
    assert.equal((await s.status()).lastError, null);
  }
  assert.deepEqual(s.wordsSent(), [[bad, saved], [bad], [bad]]);
  await s.extract("fourth");
  assert.deepEqual(s.wordsSent().at(-1), [s.id("zh-0")], "skip the word after its third rejected answer");
  assert.equal((await s.panel(bad)).saved, 1, "the panel ignores the strike count");
});

it("an outage ends the sweep without giving a word a strike or marking the lesson failed", async t => {
  let calls = 0;
  const s = await setup(t, { on: true, complete: async sent => {
    if (++calls <= 3) throw new Error("provider unavailable");
    return good(sent);
  } });
  for (const lesson of ["first", "second", "third", "fourth"]) {
    await s.extract(lesson);
    assert.equal((await s.status()).lastError, null);
  }
  assert.equal(s.requests.length, 4);
  assert.equal(s.db().pronunciationsByItem("es").size, 2);
});

it("strike counts do not survive a plugin restart", async t => {
  let fail = true;
  const s = await setup(t, { on: true, complete: async sent => fail ? reply("not JSON") : good(sent) });
  for (const lesson of ["first", "second", "third", "fourth"]) await s.extract(lesson);
  assert.equal(s.requests.length, 3);
  await s.h.restart();
  fail = false;
  await s.extract("fifth");
  assert.equal(s.requests.length, 4);
  assert.equal(s.db().pronunciationsByItem("es").size, 2);
});

it("an unset Cheap model at sweep time quietly makes no paid call", async t => {
  let reads = 0;
  const s = await setup(t, { on: true, catalog: async () => ({ rolePins: { extractor: ++reads === 1 ? pickedModel : undefined, auditor: pickedModel } }) });
  await s.extract("lesson");
  assert.equal(s.db().batchState("lesson", "lesson")?.outcome, "saved");
  assert.equal((await s.status()).lastError, null);
  assert.deepEqual(s.requests, []);
});

it("checks the switch and listed languages again after the catalog answers, before paying", { timeout: 5000 }, async t => {
  for (const change of [{ autoPronunciations: false }, { languages: ["zh"] }]) await t.test(JSON.stringify(change), async t => {
    const lookedUp = gate();
    const waiting = gate();
    let reads = 0;
    const s = await setup(t, { on: true, catalog: async () => {
      if (++reads === 2) { lookedUp.resolve(); await waiting.promise; }
      return { rolePins: { extractor: pickedModel, auditor: pickedModel } };
    } });
    const extract = s.extract("lesson");
    await beforeReturn(lookedUp.promise, extract);
    await s.save(change);
    waiting.resolve();
    await extract;
    assert.deepEqual(s.requests, []);
  });
});

const { createPluginInference } = await import(new URL("../../../../src/server/plugin-inference.ts", import.meta.url).href) as {
  createPluginInference(info: { signal: AbortSignal; dataDirectory: string }, deps: {
    catalog(): unknown; providerKeyPresent(): boolean; engineForSpec(): Promise<unknown>;
  }): { inference: PluginInference };
};

it("the host doesn't dispatch a pending sweep after Off or removal of its language", async t => {
  const cases = [
    { change: { autoPronunciations: false }, expected: 0 },
    { change: { languages: ["zh"] }, expected: 0 },
    { change: { retention: 0.92 }, expected: 1 },
  ];
  for (const { change, expected } of cases) await t.test(JSON.stringify(change), { timeout: 5000 }, async t => {
    const preparing = gate();
    const waiting = gate();
    let dispatches = 0;
    const model = pickedModel.model;
    const s = await setup(t, { on: true, inference: info => createPluginInference(info, {
      catalog: () => ({ rolePins: { extractor: pickedModel, auditor: pickedModel }, providers: [{ id: model.provider }], models: [model] }),
      providerKeyPresent: () => true,
      async engineForSpec() {
        preparing.resolve();
        await waiting.promise;
        return {
          model: { ...model, api: "fixture" }, level: "off",
          streamFn: () => {
            dispatches++;
            const message = { ...reply("{\"words\": []}"), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
            return { async *[Symbol.asyncIterator]() { yield { type: "done", reason: "stop", message }; }, end() {} };
          },
        };
      },
    }).inference });
    const extract = s.extract("lesson");
    await beforeReturn(preparing.promise, extract);
    await s.save(change);
    waiting.resolve();
    await extract;
    await flush();
    assert.equal(dispatches, expected);
    assert.equal((await s.status()).lastError, null);
  });
});

/** A gate before admission to the real storage, preserving FIFO between the settings and pronunciation writes. */
function queuedStorage(ignoreSignal = false) {
  let tail = Promise.resolve();
  let held: ReturnType<typeof gate<void>> | undefined;
  let queued: ReturnType<typeof gate<AbortSignal | undefined>> | undefined;
  return {
    holdNext: () => (held = gate()),
    observeNext: () => (queued = gate<AbortSignal | undefined>()),
    wrap: (storage: PluginStorage): PluginStorage => ({ ...storage, withWriteScope(write, options) {
      queued?.resolve(options?.signal);
      queued = undefined;
      const wait = held;
      held = undefined;
      const run = tail.then(async () => { if (wait) await wait.promise; return storage.withWriteScope(write, ignoreSignal ? undefined : options); });
      tail = run.then(() => undefined, () => undefined);
      return run;
    } }),
  };
}

it("once Off is saved, a pronunciation reply waiting in the write queue cannot be committed", async t => {
  for (const blocked of [false, true]) await t.test(blocked ? "another write ahead of Off" : "Off at the head of the queue", { timeout: 5000 }, async t => {
    const storage = queuedStorage(blocked);
    const heard = gate();
    const reply = gate();
    const s = await setup(t, { on: true, storage: storage.wrap, counts: { es: 1 }, complete: async sent => {
      heard.resolve(); await reply.promise; return good(sent);
    } });
    const extract = s.extract("lesson");
    await beforeReturn(heard.promise, extract);
    const release = storage.holdNext();
    if (blocked) void s.save({ retention: 0.92 });
    const off = s.save({ autoPronunciations: false });
    const queued = storage.observeNext();
    reply.resolve();
    const writeSignal = await beforeReturn(queued.promise, extract);
    release.resolve();
    await Promise.all([off, extract]);
    assert.equal(writeSignal?.aborted, true, "the lease follows the pronunciation write into the queue");
    assert.equal(s.db().pronunciationsByItem("es").size, 0);
    assert.equal(s.db().batchState("lesson", "lesson")?.outcome, "saved");
    assert.equal((await s.status()).lastError, null);
    await s.save({ autoPronunciations: true });
    await s.extract("next-lesson");
    assert.equal(s.db().pronunciationsByItem("es").size, 1);
  });
});

it("Stop revokes already queued writes without charging a strike, even if the queue doesn't check the signal", { timeout: 5000 }, async t => {
  const storage = queuedStorage(true);
  let held: { heard: ReturnType<typeof gate<void>>; reply: ReturnType<typeof gate<void>> } | undefined;
  const s = await setup(t, { on: true, storage: storage.wrap, counts: { es: 1 }, complete: async sent => {
    if (held) { held.heard.resolve(); await held.reply.promise; }
    return good(sent);
  } });
  for (const lesson of ["first", "second", "third"]) {
    const stop = new AbortController();
    held = { heard: gate(), reply: gate() };
    const extract = s.extract(lesson, { lease: stop.signal });
    await beforeReturn(held.heard.promise, extract);
    const release = storage.holdNext();
    const queued = storage.observeNext();
    held.reply.resolve();
    const writeSignal = await beforeReturn(queued.promise, extract);
    stop.abort();
    release.resolve();
    await extract;
    assert.equal(writeSignal?.aborted, true);
    assert.equal(s.db().pronunciationsByItem("es").size, 0);
  }
  held = undefined;
  await s.extract("fourth");
  assert.equal(s.requests.length, 4, "three revoked writes did not skip the word");
  assert.equal(s.db().pronunciationsByItem("es").size, 1);
});

it("a skipped lesson batch doesn't start a sweep", async t => {
  const s = await setup(t, { on: true, rejected: true });
  await assert.rejects(() => s.extract("lesson"));
  await assert.rejects(() => s.extract("lesson"));
  await s.extract("lesson");
  assert.equal(s.db().batchState("lesson", "lesson")?.outcome, "skipped");
  assert.deepEqual(s.requests, []);
});
