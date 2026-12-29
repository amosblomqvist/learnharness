import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { test, type TestContext } from "node:test";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { activate as activateRepository } from "../../../src/repository/main.ts";
import { createSpeechService } from "../../../src/speech/engine/service.ts";
import type { ExpectedSpeechSettings } from "../../../src/speech/engine/identity.ts";
import type { ModelInfo, TtsProvider } from "../../../src/speech/engine/provider.ts";
import type { SpeechCache } from "../../../src/speech/engine/cache.ts";
import type { LoadOptions, PlayerMedia } from "../../../src/speech/player.ts";
import { createPlaybackStore } from "../../../src/speech/playback-state.ts";
import { browserEnvironment } from "../../../src/speech/audio-control.ts";
import { mountGatedAudio } from "../../../src/speech/practice-audio.ts";
import { fakeDeps, flush, newDocument, overview, trackFocus } from "../words-dom.ts";
import { billDetail, plainDetail } from "./word-panel-fixtures.ts";

function hold<T = void>() {
  let release!: (value: T) => void, fail!: (error: Error) => void;
  const promise = new Promise<T>((resolve, reject) => { release = resolve; fail = reject; });
  return { promise, release, fail };
}

const status = () => ({ provider: "one", modelId: "model", voiceId: "A", ready: true,
  model: { id: "model", label: "Speech", maxTextLength: 2000, languages: ["zh", "de", "ru", "ar"] } as ModelInfo,
  languageVoices: {} as Record<string, { voiceId: string }>, dialogue: { showSpeaker: false, pauseSeconds: 0.4 } });
type Status = ReturnType<typeof status>;
const message = "The audio settings just changed. Try again.";
const play = (panel: HTMLElement) => panel.querySelector<HTMLButtonElement>(".lh-player__play")!;
const take = (panel: HTMLElement) => panel.querySelector<HTMLButtonElement>('[data-testid="listening-regenerate"]')!;
const live = (panel: HTMLElement) => panel.querySelector('.lh-player__status [role="status"]')?.textContent;
const wave = (panel: HTMLElement) => panel.querySelector(".lh-player__wave")?.getAttribute("data-mode");

/** The actual backend generation/cache decision, with only provider I/O and saved files faked. */
async function rig(t: TestContext, options: { data?: ReturnType<typeof overview>; initial?: ReturnType<typeof hold<Status>>; setup?: Partial<Status> } = {}) {
  let data = options.data ?? overview();
  let current = { ...status(), ...options.setup };
  const loads: { expected?: ExpectedSpeechSettings; regenerate?: boolean }[] = [], peeks: (ExpectedSpeechSettings | undefined)[] = [];
  const paid: string[] = [], heard: string[] = [];
  const media: (PlayerMedia & { duration: number; pauses: number })[] = [];
  const waiting: ReturnType<typeof hold<void>>[] = [];
  const reads: ReturnType<typeof hold<Status>>[] = options.initial ? [options.initial] : [];
  const saved = new Map<string, NonNullable<Awaited<ReturnType<SpeechCache["get"]>>>>();
  let canSave = true;
  const speech = createSpeechService({
    cache: {
      get: async key => saved.get(key) ?? null,
      put: async (key, audio, mimeType) => {
        if (!canSave) throw new Error("The take was not saved.");
        saved.set(key, { audio, mimeType });
      },
    },
    selection: () => ({ ...current, provider: {
      id: current.provider, label: "Speech",
      async synthesize({ voiceId, language, model, text }: Parameters<TtsProvider["synthesize"]>[0]) {
        const bytes = `${this.id}/${model.id}/${voiceId}/${language}/${text} #${paid.length + 1}`;
        paid.push(bytes);
        await waiting.shift()?.promise;
        return { mimeType: "audio/mpeg", audio: new TextEncoder().encode(bytes) };
      },
    } as TtsProvider }),
    key: () => current.ready ? "fake" : undefined,
    maxConcurrent: 8,
  });
  const blob = (result: NonNullable<Awaited<ReturnType<typeof speech>>>) => ({ blob: new Blob([new Uint8Array(result.audio)], { type: result.mimeType }) });
  const sound = {
    store: createPlaybackStore(),
    speaks: async (language: string) => current.ready && current.model.languages.includes(language.split("-")[0]!), // baseline frontend
    async load(text: string, language: string, options?: LoadOptions, expected?: ExpectedSpeechSettings) {
      loads.push({ expected, ...options });
      return blob(await speech({ text, language, ...options, expectedSettings: expected }));
    },
    async loadCached(text: string, language: string, expected?: ExpectedSpeechSettings) {
      peeks.push(expected);
      const audio = await speech({ text, language, expectedSettings: expected }, true).catch(() => null);
      return audio ? blob(audio) : undefined;
    },
    environment: {
      audio: () => {
        const made = { src: "", duration: 2, pauses: 0, currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null,
          pause() { this.pauses++; }, load() {}, async play() { heard.push(await resolveObjectURL(this.src)?.text() ?? ""); } };
        media.push(made);
        return made;
      },
      decode: async () => ({ sampleRate: 2, channels: [Float32Array.of(0.5, 1, 0.5, 1)] }),
    },
  };
  const document = newDocument();
  const focus = trackFocus(document);
  const root = document.createElement("div");
  document.body.append(root);
  const deps = fakeDeps(document, {
    overview: () => data,
    "get-status": () => reads.shift()?.promise ?? current,
    "item-detail": input => {
      const { itemId } = input as { itemId: number };
      const word = data.items.find(word => word.id === itemId)!;
      return word.form === "买单" ? billDetail(itemId) : plainDetail(itemId, word.form);
    },
  });
  const cleanups: (() => void)[] = [];
  let view!: Parameters<PluginFrontendContext["registerRecordView"]>[0];
  await activateRepository({ ...deps, cleanup: (stop: () => void) => cleanups.push(stop),
    registerRecordView: (record: typeof view) => { view = record; return () => {}; },
  } as unknown as PluginFrontendContext, sound);
  let mount: AbortController | undefined;
  const show = async () => { mount = new AbortController(); view.mount(root, mount.signal); await flush(); };
  const hide = () => { mount?.abort(); mount = undefined; };
  t.after(() => { hide(); for (const stop of cleanups) stop(); });
  await show();
  const defaultId = data.items.find(word => word.form === "刷卡")?.id ?? data.items[0]!.id;
  const panel = () => root.querySelector<HTMLElement>(".lr-words-panel")!;
  const tile = (id = defaultId) => root.querySelector<HTMLElement>(`.lr-words-tile[data-id="${id}"]`)!;
  const open = async (id = defaultId) => { tile(id).querySelector<HTMLButtonElement>(".lr-words-tile__open")!.click(); await flush(); return panel(); };
  const tilePlay = (id = defaultId) => tile(id).querySelector<HTMLButtonElement>(".lr-words-play")!;
  const next = <V>(queue: ReturnType<typeof hold<V>>[]) => { const task = hold<V>(); queue.push(task); return task; };
  const configure = (patch: Partial<Status>) => { current = { ...current, ...patch }; };
  const event = () => deps.notify("status-changed", current);
  const set = (patch: Partial<Status>) => { configure(patch); event(); };
  const save = (text = "刷卡", language = "zh") => speech({ text, language });
  return { deps, root, focus, paid, heard, media, peeks, loads, panel, open, tilePlay, show, hide, configure, set, event, save, sound,
    wordId: (form: string) => data.items.find(word => word.form === form)!.id,
    statusReads: () => deps.calls.filter(c => c.method === "get-status").length,
    current: () => current, setData: (next: typeof data) => { data = next; deps.notify("changed"); },
    holdCall: () => next(waiting), holdRead: () => next(reads), unsaved: () => { canSave = false; } };
}

test("rows 1 and 23: no relevant status change redraws nothing; idle, playing and paused panel keep focus and position", async t => {
  const page = await rig(t, { setup: { languageVoices: { zh: { voiceId: "A" } } } });
  const id = page.wordId("买单"), panel = await page.open(id), button = play(panel), tile = page.tilePlay(id);
  const quote = panel.querySelector(".lr-words-play");
  assert.ok(quote);
  button.focus();
  const checks = [
    () => page.set({ dialogue: { showSpeaker: true, pauseSeconds: 1 } }),
    () => page.set({ languageVoices: { zh: { voiceId: "A" }, de: { voiceId: "other language" } } }),
    () => page.set({ voiceId: "new default" }),
  ];
  for (const [index, change] of checks.entries()) {
    if (index > 0) { button.click(); await flush(); }
    const media = page.media.at(-1);
    if (media) media.currentTime = 0.75;
    change();
    await flush();
    assert.ok(play(panel) === button && page.tilePlay(id) === tile && page.focus() === button);
    assert.ok(panel.querySelector(".lr-words-play") === quote);
    assert.equal(button.dataset.state, ["idle", "playing", "paused"][index]);
    if (media) assert.equal(media.currentTime, 0.75);
  }
  assert.equal(page.paid.length, 1);
  page.deps.notify("changed"); // A real review/detail redraw may rebuild the grid but keeps the panel.
  await flush();
  assert.ok(play(panel) === button && page.focus() === button);
  assert.equal(button.dataset.state, "paused");
});

test("rows 1 and 23: with All languages shown, German status updates leave a focused Mandarin tile playing", async t => {
  const page = await rig(t, { data: overview({ recentLanguage: null }) });
  const german = page.wordId("Vorfall"), a = page.tilePlay(), before = page.tilePlay(german);
  assert.ok(before);
  a.focus(); a.click(); await flush();
  const media = page.media.at(-1)!;
  media.currentTime = 0.8;
  const unchanged = () => {
    assert.ok(page.tilePlay() === a && page.focus() === a);
    assert.equal(a.dataset.state, "playing");
    assert.equal(media.currentTime, 0.8);
    assert.deepEqual(page.heard, page.paid);
    assert.equal(page.paid.length, 1);
  };
  page.set({ languageVoices: { de: { voiceId: "B" } } }); await flush();
  assert.ok(page.tilePlay(german) && page.tilePlay(german) !== before);
  unchanged();
  const model = page.current().model;
  page.set({ model: { ...model, languages: model.languages.filter(language => language !== "de") } }); await flush();
  assert.equal(page.tilePlay(german), null);
  unchanged();
  page.set({ voiceId: "C" }); await flush();
  assert.ok(page.tilePlay() && page.tilePlay() !== a);
  assert.equal(media.src, "");
  assert.equal(page.paid.length, 1);
});

for (const action of ["normal", "take"] as const) {
  test(action === "normal" ? "row 2: the last press joins a held normal load" : "row 3: Play is disabled while a new take is in flight", async t => {
    const page = await rig(t);
    const panel = await page.open(), start = page.holdCall();
    (action === "take" ? take(panel) : play(panel)).click();
    await flush();
    const playBefore = play(panel);
    page.set({ dialogue: { showSpeaker: true, pauseSeconds: 0.4 } });
    await flush();
    const panelBusy = live(panel), playDisabled = play(panel).getAttribute("aria-disabled");
    play(panel).click(); // Reviewer repro for R: this must not become a fresh normal load.
    page.tilePlay().click();
    await flush();
    assert.equal(page.paid.length, 1);
    if (action === "take") {
      assert.equal(panelBusy, "Making a new take…");
      assert.equal(playDisabled, "true");
    }
    assert.ok(play(panel) === playBefore);
    assert.deepEqual(page.heard, []);
    start.release();
    await flush();
    if (action === "take") {
      assert.deepEqual(page.heard, [], "a disabled Play press didn't queue anything");
      page.tilePlay().click(); await flush();
    }
    assert.deepEqual(page.heard, page.paid);
  });
  for (const close of ["panel", "page", "page during event"] as const) {
    test(`rows 4–5: reopen ${close} during ${action}, busy without another load or autoplay`, async t => {
      const page = await rig(t);
      const firstPanel = await page.open(), pending = page.holdCall();
      (action === "take" ? take(firstPanel) : play(firstPanel)).click();
      await flush();
      if (close === "panel") firstPanel.querySelector<HTMLButtonElement>(".lr-words-panel__close button")!.click(); else page.hide();
      if (close === "page during event") page.set({ dialogue: { showSpeaker: true, pauseSeconds: 0.7 } });
      if (close !== "panel") await page.show();
      const other = await page.open();
      assert.equal(action === "take" ? live(other) : play(other).dataset.state, action === "take" ? "Making a new take…" : "loading");
      assert.equal(page.tilePlay().getAttribute("aria-busy"), "true");
      pending.release();
      await flush();
      assert.deepEqual(page.heard, []);
      assert.equal(page.paid.length, 1);
      play(other).click();
      await flush();
      assert.deepEqual(page.heard, page.paid);
    });
  }
}

test("row 2: the panel's Play joins an ordinary tile request after a different language changes voice", async t => {
  const page = await rig(t);
  const panel = await page.open(), held = page.holdCall();
  page.tilePlay().click(); await flush();
  page.set({ languageVoices: { de: { voiceId: "B" } } }); await flush();
  play(panel).click(); await flush();
  held.release(); await flush();
  assert.equal(page.paid.length, 1);
  assert.deepEqual(page.heard, page.paid);
  assert.equal(play(panel).dataset.state, "playing");
});

for (const change of ["own voice", "default voice", "model", "provider", "text", "language"] as const) {
  test(`row 6: ${change} changes identity and only looks for saved audio on the new player`, async t => {
    const data = overview({ recentLanguage: null });
    const page = await rig(t, { data });
    const panel = await page.open(), before = play(panel);
    if (change !== "default voice") { before.click(); await flush(); }
    if (change === "own voice") before.click(); // paused
    const cost = page.paid.length;
    const oldMedia = page.media.at(-1);
    if (change === "own voice") page.set({ languageVoices: { zh: { voiceId: "B" } } });
    if (change === "default voice") page.set({ voiceId: "B" });
    if (change === "model") page.set({ modelId: "other", model: { ...page.current().model, id: "other" } });
    if (change === "provider") page.set({ provider: "two" });
    if (change === "text" || change === "language") {
      page.setData({ ...data, items: data.items.map(word => word.form !== "刷卡" ? word
        : change === "text" ? { ...word, form: "改字" } : { ...word, language: "de" }) });
    }
    await flush();
    assert.ok(play(panel) !== before);
    if (oldMedia) assert.equal(oldMedia.src, "");
    assert.equal(wave(panel), "empty");
    assert.equal(page.paid.length, cost, "refresh didn't generate");
    play(panel).click();
    await flush();
    assert.equal(page.paid.length, cost + 1);
    assert.equal(page.heard.at(-1), page.paid.at(-1));
  });
}

test("row 6: changing to an already saved voice costs nothing and stops the running player", async t => {
  const page = await rig(t);
  page.configure({ voiceId: "B" }); await page.save();
  page.set({ voiceId: "A" }); await flush();
  const panel = await page.open();
  play(panel).click(); await flush();
  page.set({ voiceId: "B" }); await flush();
  assert.equal(wave(panel), "bars");
  assert.deepEqual(page.heard, [page.paid[1]]);
  play(panel).click(); await flush();
  assert.deepEqual(page.heard, [page.paid[1], page.paid[0]]);
  assert.equal(page.paid.length, 2);
});

for (const action of ["normal", "take"] as const) {
  for (const order of ["A first", "B first"] as const) {
    test(`row 7: changing voice during ${action}; ${order} cannot affect the other identity's request`, async t => {
      const page = await rig(t);
      const panel = await page.open(), a = page.holdCall();
      (action === "take" ? take(panel) : play(panel)).click();
      await flush();
      page.set({ voiceId: "B" });
      await flush();
      const b = page.holdCall();
      play(panel).click();
      await flush();
      assert.equal(page.paid.length, 2);
      if (order === "A first") { a.release(); await flush(); assert.deepEqual(page.heard, []); }
      page.tilePlay().click();
      await flush();
      b.release();
      await flush();
      if (order === "B first") { a.release(); await flush(); }
      assert.deepEqual(page.heard, [page.paid[1]]);
      assert.equal(page.paid.length, 2);
    });
  }
  test(`row 8: voice A's held ${action} is still available after switching to B and back`, async t => {
    const page = await rig(t);
    const panel = await page.open(), a = page.holdCall();
    (action === "take" ? take(panel) : play(panel)).click();
    await flush();
    page.set({ voiceId: "B" });
    await flush();
    play(panel).click();
    await flush();
    page.set({ voiceId: "A" });
    await flush();
    assert.equal(action === "take" ? live(panel) : play(panel).dataset.state, action === "take" ? "Making a new take…" : "loading");
    page.tilePlay().click();
    await flush();
    a.release();
    await flush();
    if (action === "take") {
      assert.deepEqual(page.heard, [page.paid[1]], "returning to A didn't queue a Play");
      page.tilePlay().click(); await flush();
    }
    assert.deepEqual(page.heard, [page.paid[1], page.paid[0]]);
    assert.equal(page.paid.length, 2);
  });
}

test("row 8: switching away and back without generating B keeps the one outstanding take", async t => {
  const page = await rig(t);
  const panel = await page.open(), pending = page.holdCall();
  take(panel).click(); await flush();
  page.set({ voiceId: "B" }); await flush();
  page.set({ voiceId: "A" }); await flush();
  page.tilePlay().click(); await flush();
  assert.equal(page.paid.length, 1);
  pending.release(); await flush();
  assert.deepEqual(page.heard, []);
  page.tilePlay().click(); await flush();
  assert.deepEqual(page.heard, page.paid);
});

for (const heldClip of ["empty", "played", "unplayed"] as const) {
  for (const presses of [0, 1, 2]) {
    for (const outcome of ["succeeds", "fails"] as const) {
      const repro = heldClip === "unplayed" && presses === 2 && outcome === "succeeds"
        ? "review repro: two presses with an unplayed replacement do not queue a Play" : `row 3/15: tile ${heldClip}, ${presses} busy presses, regenerate ${outcome}`;
      test(repro, async t => {
        const page = await rig(t);
        const panel = await page.open(), tile = page.tilePlay();
        page.unsaved();
        if (heldClip !== "empty") {
          tile.click(); await flush(); tile.click();
          if (heldClip === "unplayed") { take(panel).click(); await flush(); }
        }
        const prior = page.paid.at(-1), heard = [...page.heard], count = page.paid.length;
        const next = page.holdCall();
        take(panel).click(); await flush();
        const fresh = page.paid.at(-1), disabled = tile.getAttribute("aria-disabled");
        for (let n = 0; n < presses; n++) tile.click();
        if (outcome === "succeeds") next.release(); else next.fail(new Error("New take failed."));
        await flush();
        assert.deepEqual(page.heard, heard, "a press during Regenerate queued nothing");
        assert.equal(tile.getAttribute("aria-busy"), null);
        assert.equal(tile.getAttribute("aria-disabled"), null);
        assert.equal(tile.title, "", "only the panel reports a failed take");
        if (outcome === "fails") assert.equal(live(panel), "New take failed.");
        assert.equal(page.paid.length, count + 1);
        if (outcome === "succeeds" || prior !== undefined) {
          tile.click(); await flush();
          assert.deepEqual(page.heard, [...heard, outcome === "succeeds" ? fresh : prior]);
          assert.equal(page.paid.length, count + 1, "the take wasn't saved, so this must come from memory");
        }
        assert.equal(disabled, "true", "there is no waiting Play action while Regenerate is in flight");
      });
    }
  }
}

test("review repro: a busy tile ignores Play while another tile plays, then adopts the new take without interrupting it", async t => {
  const page = await rig(t);
  const panel = await page.open(), tile = page.tilePlay(), other = page.tilePlay(page.wordId("买单"));
  page.unsaved();
  tile.click(); await flush(); tile.click();
  const pending = page.holdCall(); take(panel).click(); await flush();
  tile.click(); other.click(); await flush();
  const otherMedia = page.media.at(-1)!, pauses = otherMedia.pauses;
  pending.release(); await flush();
  assert.equal(other.dataset.state, "playing");
  assert.equal(otherMedia.pauses, pauses);
  assert.deepEqual(page.heard, [page.paid[0], page.paid[2]]);
  tile.click(); await flush();
  assert.deepEqual(page.heard, [page.paid[0], page.paid[2], page.paid[1]]);
  assert.equal(page.paid.length, 3);
});

for (const finish of ["pressed Stop", "reached the end"] as const) {
  test(`row 3: a focused tile during Regenerate is disabled only after it ${finish}`, async t => {
    const page = await rig(t);
    const panel = await page.open(), tile = page.tilePlay();
    page.unsaved();
    tile.focus(); tile.click(); await flush();
    const attrs = () => [tile.getAttribute("aria-label"), tile.getAttribute("aria-busy"), tile.getAttribute("aria-disabled")];
    assert.deepEqual(attrs(), ["Stop 刷卡", null, null]);
    const next = page.holdCall(); take(panel).click(); await flush();
    assert.deepEqual(attrs(), ["Stop 刷卡", "true", null]);
    assert.ok(page.focus() === tile);
    if (finish === "pressed Stop") tile.click();
    else {
      const media = page.media.at(-1)!;
      media.onended!.call(media as unknown as HTMLAudioElement, new Event("ended"));
    }
    assert.deepEqual(attrs(), ["Play 刷卡", "true", "true"]);
    tile.click();
    next.release(); await flush();
    assert.deepEqual(attrs(), ["Play 刷卡", null, null]);
    assert.ok(page.focus() === tile);
    assert.deepEqual(page.heard, [page.paid[0]]);
    tile.click(); await flush();
    assert.deepEqual(page.heard, page.paid);
  });
}

test("row 4: a tile mounted during an unsaved Regenerate keeps the result for its next press", async t => {
  const page = await rig(t);
  page.unsaved();
  const panel = await page.open(), pending = page.holdCall();
  take(panel).click(); await flush();
  page.hide(); await page.show();
  const tile = page.tilePlay();
  assert.equal(tile.getAttribute("aria-busy"), "true");
  assert.equal(tile.getAttribute("aria-disabled"), "true");
  pending.release(); await flush();
  assert.deepEqual(page.heard, []);
  tile.click(); await flush();
  assert.deepEqual(page.heard, page.paid);
  assert.equal(page.paid.length, 1);
});

for (const change of ["tile removed", "voice replaced"] as const) {
  test(`row 7: no playback or takeover for a tile ${change} while a take runs`, async t => {
    const data = overview();
    const page = await rig(t, { data });
    page.unsaved();
    const panel = await page.open(), tile = page.tilePlay(), pending = page.holdCall();
    take(panel).click(); await flush();
    tile.click();
    if (change === "voice replaced") page.set({ voiceId: "B" });
    else page.setData({ ...data, items: data.items.filter(word => word.form !== "刷卡") });
    await flush();
    assert.ok(!page.root.contains(tile));
    pending.release(); await flush();
    assert.deepEqual(page.heard, []);
    assert.equal(page.media.length, 0);
    assert.equal(page.paid.length, 1);
    if (change === "voice replaced") {
      page.tilePlay().click(); await flush();
      assert.equal(page.paid.length, 2);
      assert.deepEqual(page.heard, [page.paid[1]]);
    }
  });
}

for (const outcome of ["same identity", "different identity", "request fails"] as const) {
  test(`row 16: two tile presses during an unsaved normal load, ${outcome}`, async t => {
    const data = overview({ recentLanguage: null });
    const first = data.items.find(word => word.form === "刷卡")!;
    const second = { ...first, id: first.id + 100, language: "zh-CN", form: "  刷卡  " };
    const page = await rig(t, { data: { ...data, items: [...data.items, second] } });
    const panel = await page.open(first.id), tile = page.tilePlay(first.id);
    const other = page.tilePlay(outcome === "different identity" ? page.wordId("买单") : second.id);
    page.unsaved();
    const pending = page.holdCall();
    play(panel).click(); await flush();
    tile.click(); await flush();
    other.click(); await flush();
    const different = outcome === "different identity";
    assert.equal(page.paid.length, different ? 2 : 1);
    assert.deepEqual(page.heard, different ? [page.paid[1]] : []);
    const pauses = different ? page.media.at(-1)!.pauses : 0;
    if (outcome === "request fails") {
      pending.fail(new Error("Play failed.")); await flush();
      assert.deepEqual(page.heard, []);
      assert.equal(other.title, "Play failed.");
      tile.click(); await flush();
      assert.deepEqual(page.heard, [page.paid[1]]);
      assert.equal(page.paid.length, 2);
    } else {
      pending.release(); await flush();
      assert.deepEqual(page.heard, [page.paid[different ? 1 : 0]]);
      assert.equal(tile.dataset.state, "ready");
      assert.equal(other.dataset.state, "playing");
      if (different) assert.equal(page.media.at(-1)!.pauses, pauses);
      tile.click(); await flush();
      assert.deepEqual(page.heard, [page.paid[different ? 1 : 0], page.paid[0]]);
      assert.equal(page.paid.length, different ? 2 : 1);
    }
  });
}

test("row 9: returning to a saved voice finds its latest take without another generation", async t => {
  const page = await rig(t);
  const panel = await page.open();
  take(panel).click(); await flush(); take(panel).click(); await flush();
  page.set({ voiceId: "B" }); await flush();
  page.set({ voiceId: "A" }); await flush();
  assert.equal(wave(panel), "bars");
  play(panel).click(); await flush();
  assert.equal(page.paid.length, 2);
  assert.deepEqual(page.heard, [page.paid[1]]);
});

for (const action of ["play", "take", "saved", "quote"] as const) {
  test(`row 10: a stale ${action} sends expected settings; it cannot get B stamped as A`, async t => {
    const page = await rig(t);
    if (action === "saved") { page.configure({ voiceId: "B" }); await page.save(); await page.open(); }
    else { await page.open(action === "quote" ? page.wordId("买单") : undefined); page.configure({ voiceId: "B" }); }
    const panel = page.panel();
    if (action === "play") play(panel).click();
    if (action === "take") take(panel).click();
    if (action === "quote") panel.querySelector<HTMLButtonElement>('[data-section="met"] .lr-words-play')!.click();
    await flush();
    const expected = action === "saved" ? page.peeks.at(-1) : page.loads.at(-1)?.expected;
    assert.equal(expected?.voiceId, "A");
    assert.equal(page.paid.length, action === "saved" ? 1 : 0);
    assert.equal(wave(panel), "empty");
    assert.deepEqual(page.heard, []);
    page.set({ voiceId: "A" });
    await flush();
    assert.equal(wave(panel), "empty", "B wasn't drawn or retained as A");
  });
}

test("row 10: a local resume under the last known A snapshot makes no request to B", async t => {
  const page = await rig(t);
  const panel = await page.open(), button = play(panel);
  button.click(); await flush(); button.click();
  const reads = page.statusReads();
  page.configure({ voiceId: "B" });
  button.click(); await flush();
  assert.equal(page.loads.length, 1);
  assert.equal(page.statusReads(), reads);
  assert.deepEqual(page.heard, [page.paid[0], page.paid[0]]);
  page.event(); await flush();
  assert.ok(play(panel) !== button);
  assert.equal(page.media[0]?.src, "");
});

test("row 10: restoring A while recovering from a refused B request never replays automatically", async t => {
  const page = await rig(t);
  const panel = await page.open(), read = page.holdRead();
  page.configure({ voiceId: "B" });
  play(panel).click(); await flush();
  page.configure({ voiceId: "A" });
  read.release(page.current()); await flush();
  assert.equal(live(panel), message);
  assert.deepEqual(page.heard, []);
  assert.equal(page.paid.length, 0);
});

test("row 10: if the mismatch refresh fails, Play shows the readable error and never retries itself", async t => {
  const page = await rig(t);
  const panel = await page.open(), read = page.holdRead();
  page.configure({ voiceId: "B" });
  play(panel).click();
  await flush();
  read.fail(new Error("Offline"));
  await flush();
  assert.equal(live(panel), message);
  assert.equal(page.paid.length, 0);
  assert.deepEqual(page.heard, []);
});

test("row 11: two regenerates alone cost exactly two calls; the first tile Play uses the second take", async t => {
  const page = await rig(t);
  const panel = await page.open();
  take(panel).click(); await flush();
  take(panel).click(); await flush();
  assert.deepEqual(page.heard, []);
  assert.equal(page.paid.length, 2);
  page.tilePlay().click(); await flush();
  assert.deepEqual(page.heard, [page.paid[1]]);
  assert.equal(page.paid.length, 2);
});

for (const action of ["one take", "two takes", "panel failure", "tile failure"] as const) {
  test(`rows 11–12, 14–15: a tile with unsaved audio, ${action}`, async t => {
    const page = await rig(t);
    const panel = await page.open();
    page.unsaved();
    if (action === "panel failure") play(panel).click(); else page.tilePlay().click();
    await flush();
    if (action === "tile failure") page.tilePlay().click(); // stop without freeing the unsaved clip
    const generation = page.holdCall();
    take(panel).click(); await flush();
    if (action === "tile failure") page.tilePlay().click();
    if (action.endsWith("failure")) generation.fail(new Error("Take failed.")); else generation.release();
    await flush();
    if (action === "two takes") { take(panel).click(); await flush(); }
    if (action.endsWith("failure")) assert.equal(live(panel), "Take failed.");
    assert.deepEqual(page.heard, [page.paid[0]]);
    const expected = action.endsWith("failure") ? page.paid[0] : page.paid.at(-1);
    (action === "panel failure" ? play(panel) : page.tilePlay()).click();
    await flush();
    assert.deepEqual(page.heard, [page.paid[0], expected]);
    assert.equal(page.paid.length, action === "two takes" ? 3 : 2);
  });
}

for (const phase of ["loading", "playing", "paused"] as const) {
  test(`row 16: another record shares a canonical request, never the first record's ${phase} player`, async t => {
    const data = overview({ recentLanguage: null });
    const first = data.items.find(word => word.form === "刷卡")!;
    const second = { ...first, id: first.id + 100, language: "zh-CN", form: "  刷卡  " };
    const page = await rig(t, { data: { ...data, items: [first, second] } });
    const panel = await page.open(first.id), old = play(panel);
    const generation = phase === "loading" ? page.holdCall() : undefined;
    old.click(); await flush();
    if (phase === "paused") old.click();
    await page.open(second.id);
    assert.ok(play(panel) !== old);
    assert.equal(play(panel).dataset.state, phase === "loading" ? "loading" : "idle");
    if (phase === "loading") {
      assert.equal(page.peeks.length, 1, "equivalent work was joined instead of previewing");
      generation!.release(); await flush();
      assert.deepEqual(page.heard, [], "the new panel does not inherit the first press");
    } else {
      assert.equal(page.media[0]?.src, "");
      assert.deepEqual(page.heard, [page.paid[0]], "no autoplay when moving to the second record");
    }
    play(panel).click(); await flush();
    assert.equal(page.heard.at(-1), page.paid[0]);
    assert.equal(page.paid.length, 1);
  });
}

test("row 16: two explicit tile presses share canonical work; a different spoken text starts its own request", async t => {
  const data = overview({ recentLanguage: null });
  const first = data.items.find(word => word.form === "刷卡")!;
  const equivalent = { ...first, id: first.id + 100, language: "zh-CN", form: "  刷卡  " };
  const different = { ...first, id: first.id + 200, form: "付钱" };
  const page = await rig(t, { data: { ...data, items: [first, equivalent, different] } });
  const a = page.holdCall();
  page.tilePlay(first.id).click(); await flush();
  page.tilePlay(equivalent.id).click(); await flush();
  const b = page.holdCall();
  page.tilePlay(different.id).click(); await flush();
  assert.equal(page.paid.length, 2);
  assert.deepEqual(page.heard, []);
  a.release(); await flush();
  assert.deepEqual(page.heard, [], "the newer request owns Play, even with another identity");
  b.release(); await flush();
  assert.deepEqual(page.heard, [page.paid[1]]);
  page.tilePlay(equivalent.id).click(); await flush();
  assert.deepEqual(page.heard, [page.paid[1], page.paid[0]]);
  assert.equal(page.paid.length, 2);
});

for (const reason of ["key", "language support"] as const) {
  test(`rows 17–18: losing ${reason} removes the player, then restoration joins the original request without playing`, async t => {
    const page = await rig(t);
    const panel = await page.open();
    page.tilePlay().click(); await flush(); // Have a clip playing when readiness is lost.
    const pending = page.holdCall(); take(panel).click(); await flush();
    const model = page.current().model;
    if (reason === "key") page.set({ ready: false }); else page.set({ model: { ...model, languages: ["de"] } });
    await flush();
    assert.ok(!play(panel));
    assert.ok(!page.tilePlay());
    assert.equal(page.media[0]?.src, "");
    page.set({ ready: true, model }); await flush();
    assert.equal(live(panel), "Making a new take…");
    pending.release(); await flush();
    assert.equal(page.heard.length, 1);
    assert.equal(page.paid.length, 2);
    page.set({ ready: false }); await flush();
    page.set({ ready: true }); await flush();
    assert.equal(wave(panel), "bars", "when nothing is pending, restoration only looks up the saved take");
    assert.equal(page.paid.length, 2);
  });
}

test("row 19: the first successful snapshot offers Play without generating or changing the open record", async t => {
  const first = hold<Status>();
  const page = await rig(t, { initial: first });
  const panel = await page.open();
  assert.ok(!play(panel) && !page.tilePlay());
  first.release(status()); await flush();
  assert.ok(play(panel) && page.tilePlay());
  assert.deepEqual(page.heard, []);
  assert.deepEqual(page.paid, []);
});

test("rows 19–20: no Play before the first snapshot; a newer event wins over the held initial read", async t => {
  const first = hold<Status>();
  const page = await rig(t, { initial: first });
  const panel = await page.open();
  assert.ok(!play(panel));
  assert.ok(!page.tilePlay());
  page.set({ voiceId: "B" }); await flush();
  const player = play(panel);
  first.release(status()); await flush();
  assert.ok(play(panel) === player);
  play(panel).click(); await flush();
  assert.equal(page.paid.length, 1);
  assert.match(page.paid[0]!, /\/B\//);
});

for (const haveSnapshot of [false, true]) {
  test(`row 21: a newer failed status read fences out an older read (${haveSnapshot ? "known" : "unknown"} snapshot)`, async t => {
    const first = hold<Status>();
    const page = await rig(t, haveSnapshot ? {} : { initial: first });
    const panel = await page.open();
    const old = play(panel);
    const slow = haveSnapshot ? page.holdRead() : first;
    if (haveSnapshot) page.deps.resync();
    const failed = page.holdRead(); page.deps.resync();
    failed.fail(new Error("Disconnected")); await flush();
    slow.release({ ...status(), voiceId: "B" }); await flush();
    assert.ok(play(panel) === old);
    if (haveSnapshot) { old.click(); await flush(); assert.match(page.paid[0]!, /\/A\//); }
    else assert.ok(panel.querySelector(".lr-words-setup"));
  });
}

for (const closed of [false, true]) {
  for (const missed of [false, true]) {
    test(`rows 1, 5, 6, 22: reconnect ${missed ? "with" : "without"} a missed voice change, Words ${closed ? "closed" : "open"}`, async t => {
      const page = await rig(t);
      const panel = await page.open(), old = play(panel), pending = closed ? page.holdCall() : undefined;
      play(panel).click(); await flush();
      if (closed) page.hide(); else play(panel).click(); // Reviewer's paused-word repro.
      if (missed) page.configure({ voiceId: "B" });
      page.deps.resync(); await flush();
      const reopened = closed ? (await page.show(), await page.open()) : panel;
      if (!closed && !missed) assert.ok(play(reopened) === old && old.dataset.state === "paused");
      if (!closed && missed) assert.ok(play(reopened) !== old);
      play(reopened).click(); await flush();
      pending?.release(); await flush();
      assert.equal(page.paid.length, missed ? 2 : 1);
      assert.match(page.heard.at(-1)!, missed ? /\/B\// : /\/A\//);
    });
  }
}

for (const newer of ["event", "read", "failure"] as const) {
  test(`row 22: ${newer} does not let a stale reconnect replace the last valid selection`, async t => {
    const page = await rig(t);
    const panel = await page.open(), old = page.holdRead();
    const before = page.statusReads();
    page.deps.resync();
    assert.equal(page.statusReads(), before + 1);
    if (newer === "event") page.set({ voiceId: "B" });
    if (newer === "read") { page.configure({ voiceId: "B" }); page.deps.resync(); }
    if (newer === "failure") { const failed = page.holdRead(); page.deps.resync(); failed.fail(new Error("Offline")); }
    await flush();
    const after = play(panel);
    old.release({ ...status(), voiceId: "stale" }); await flush();
    assert.ok(play(panel) === after);
    play(panel).click(); await flush();
    assert.match(page.heard[0]!, newer === "failure" ? /\/A\// : /\/B\//);
  });
}

function questionPlayer(page: Awaited<ReturnType<typeof rig>>) {
  const root = page.root.ownerDocument.createElement("div");
  page.root.append(root);
  const { sound } = page;
  const controller = new AbortController();
  mountGatedAudio(root, { subject: "listening", id: "q1", chatId: "chat", store: sound.store,
    load: options => sound.load("question", "zh", options),
    environment: { ...browserEnvironment(root.ownerDocument.defaultView), ...sound.environment },
  }, "pending", controller.signal);
  return { root, close: () => { controller.abort(); root.remove(); } };
}

test("row 32: a reopened pending card shares one paid regenerate, without unlocking Submit before its full listen", async t => {
  const page = await rig(t);
  const first = questionPlayer(page);
  t.after(first.close);
  await flush();
  play(first.root).click(); await flush();
  page.media.at(-1)!.onended!.call(page.media.at(-1) as unknown as HTMLAudioElement, new Event("ended"));
  assert.equal(page.sound.store.get("q1").completed, true);
  const pending = page.holdCall(); take(first.root).click(); await flush();
  first.close();
  const second = questionPlayer(page);
  t.after(second.close);
  assert.equal(live(second.root), "Making a new take…");
  play(second.root).click(); await flush();
  pending.release(); await flush();
  assert.equal(page.sound.store.get("q1").completed, false);
  assert.equal(page.paid.length, 2, "one original generation and one regenerate");
  play(second.root).click(); await flush();
  assert.equal(page.sound.store.get("q1").completed, false);
  page.media.at(-1)!.onended!.call(page.media.at(-1) as unknown as HTMLAudioElement, new Event("ended"));
  assert.equal(page.sound.store.get("q1").completed, true);
  assert.deepEqual(page.heard, page.paid);
});

test("row 35: a loaded question card keeps its clip when the Words snapshot changes voice", async t => {
  const page = await rig(t);
  const card = questionPlayer(page);
  t.after(card.close);
  await flush();
  play(card.root).click(); await flush();
  play(card.root).click();
  page.set({ voiceId: "B" }); await flush();
  play(card.root).click(); await flush();
  assert.equal(page.paid.length, 1);
  assert.deepEqual(page.heard, [page.paid[0], page.paid[0]]);
});