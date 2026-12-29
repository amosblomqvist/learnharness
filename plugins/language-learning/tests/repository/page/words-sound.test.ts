/** Sound on the word page, with a fake speech part: Play on tiles that never opens the panel, Play with Slower in
 * the panel, Play only on right, natural quotes, one playback slot, and the page without speech. */
import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { test } from "node:test";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { activate as activateRepository } from "../../../src/repository/main.ts";
import type { WordSound } from "../../../src/repository/page/word-sound.ts";
import type { WordDetail } from "../../../src/repository/page/word-panel.ts";
import { createPlaybackStore } from "../../../src/speech/playback-state.ts";
import type { PlayerMedia } from "../../../src/speech/player.ts";
import { HEARING_NEEDS_SPEECH, PRONUNCIATION, SET_UP_SPEECH } from "../../../src/repository/page/words-text.ts";
import { REGENERATE_NOTE } from "../../../src/speech/audio-control-parts.ts";
import { change, choose, fakeDeps, flush, newDocument, overview, press, select, trackFocus } from "../words-dom.ts";
import { billDetail, plainDetail } from "./word-panel-fixtures.ts";

const text = (node: Element | null) => node?.textContent ?? "";
function fakeSound(ready: boolean) {
  const loads: [string, string][] = [];
  const lookups: [string, string][] = [];
  const regenerates: string[] = [];
  const store = createPlaybackStore();
  const played: string[] = [];
  let claims = 0, pauses = 0, voice = 1;
  /** While set, loads wait until `release()`. */
  let held: (() => void)[] | null = null;
  const claim = store.claimPlayback;
  store.claimPlayback = stop => { claims++; claim(stop); };
  const made: PlayerMedia[] = [];
  const media = (): PlayerMedia => {
    const m = { async play(this: PlayerMedia) { played.push(await resolveObjectURL(this.src)?.text() ?? ""); }, pause() { pauses++; }, load() {}, currentTime: 0, onended: null, onerror: null, src: "", playbackRate: 1, preservesPitch: true } as unknown as PlayerMedia;
    made.push(m);
    return m;
  };
  const sound: WordSound = {
    load: async (t, l, options) => {
      if (options?.regenerate) regenerates.push(t); else loads.push([t, l]);
      const audio = `voice ${voice}: ${options?.regenerate ? `take ${regenerates.length}` : "normal"}`;
      if (held) await new Promise<void>(resolve => held!.push(resolve));
      return { blob: new Blob([audio], { type: "audio/mpeg" }) };
    },
    loadCached: async (t, l) => {
      lookups.push([t, l]);
      return t === "买单" ? { blob: new Blob([`voice ${voice}: normal`], { type: "audio/mpeg" }) } : undefined;
    },
    store,
    environment: { audio: media, decode: async () => ({ sampleRate: 2, channels: [Float32Array.from([0.5, 1, 0.5, 1])] }) },
  };
  const release = (waiting = held) => { if (held === waiting) held = null; for (const resolve of waiting ?? []) resolve(); };
  const status = () => ({ provider: "fake", modelId: "model", voiceId: `voice ${voice}`, ready, model: { languages: ["zh", "ar", "de", "ru"] } });
  return { sound, status, loads, lookups, regenerates, made, played, claims: () => claims, pauses: () => pauses,
    newVoice: () => { voice++; }, setReady: (value: boolean) => { ready = value; }, release,
    hold: () => { const waiting = held = []; return () => release(waiting); } };
}

async function mounted(speaks: boolean | null, details: (id: number, form: string) => WordDetail | Promise<WordDetail> = (id, form) => (form === "买单" ? billDetail(id) : plainDetail(id, form))) {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const data = overview();
  const forms = new Map(data.items.map(w => [w.id, w.form]));
  const fake = fakeSound(speaks ?? false);
  let broken = false;
  const deps = fakeDeps(document, { "get-status": fake.status,
    overview: () => { if (broken) throw new Error("The repository can't be read."); return data; },
    "item-detail": input => { const id = (input as { itemId: number }).itemId; return details(id, forms.get(id)!); } });
  const cleanups: (() => void)[] = [];
  let record!: Parameters<PluginFrontendContext["registerRecordView"]>[0];
  await activateRepository({ ...deps, cleanup: (stop: () => void) => cleanups.push(stop),
    registerRecordView: (view: typeof record) => { record = view; return () => {}; },
  } as unknown as PluginFrontendContext, speaks === null ? undefined : fake.sound);
  let mount = new AbortController();
  const remount = async () => {
    mount.abort();
    mount = new AbortController();
    record.mount(container, mount.signal);
    record.mountTopBar!(container, mount.signal);
    await flush();
  };
  await remount();
  const tile = (form: string) => [...container.querySelectorAll(".lr-words-tile")].find(t => text(t.querySelector(".lr-words-tile__form")) === form)!;
  const open = async (form: string) => { (tile(form).querySelector(".lr-words-tile__open") as HTMLButtonElement).click(); await flush(); return container.querySelector(".lr-words-panel") as HTMLElement; };
  return { document, container, deps, fake, tile, open, remount, hide: () => mount.abort(),
    unmount: () => { mount.abort(); for (const stop of cleanups) stop(); },
    changeVoice: () => { fake.newVoice(); deps.notify("status-changed", fake.status()); },
    failOverview: () => { broken = true; } };
}

test("each tile has a Play that speaks the written form and does not open the panel", async () => {
  const page = await mounted(true);
  const play = page.tile("买单").querySelector(".lr-words-play") as HTMLButtonElement;
  assert.equal(play.getAttribute("aria-label"), "Play 买单");
  assert.equal(play.closest(".lr-words-tile__open"), null, "beside the open button, not inside it");
  play.click();
  await flush();
  assert.deepEqual(page.fake.loads, [["买单", "zh"]]);
  assert.equal(page.container.querySelector(".lr-words-panel"), null, "the panel stays shut");
  assert.ok(page.fake.claims() >= 1, "it plays through the speech part's one playback slot");
});

test("the word panel uses the transcript's player and opening a word only looks for already saved audio", async () => {
  const page = await mounted(true);
  const panel = await page.open("买单");
  const row = panel.querySelector(".lr-words-panel__word")!;
  assert.ok(!row.querySelector("button"), "the heading is not crowded by the transport");
  const player = panel.querySelector('.lr-words-panel__audio [data-testid="listening-audio"]')!;
  assert.ok(player, "the word uses the transcript's full player");
  assert.equal(player.querySelector(".lh-player__play")!.getAttribute("aria-label"), "Play 买单");
  assert.equal(text(player.querySelector('[data-testid="listening-slow"]')), "Slower");
  assert.equal(player.querySelector(".lh-player__wave")!.getAttribute("data-mode"), "bars");
  assert.equal(text(player.querySelector(".lh-player__time")), "0:00 / 0:02");
  assert.equal(player.querySelector(".lh-player__hint"), null);
  assert.deepEqual([...new Set(page.fake.lookups.map(lookup => JSON.stringify(lookup)))], ['["买单","zh"]']);
  assert.deepEqual([page.fake.loads.length, page.fake.regenerates.length, page.fake.made.length], [0, 0, 0]);
  const head = panel.querySelector(".lr-words-panel__head")!;
  const order = [...head.children].map(c => c.className);
  assert.deepEqual(order.slice(0, 3), ["lr-words-panel__word", "lr-words-panel__meaning", "lr-words-panel__sub"]);
  assert.equal(text(head.querySelector(".lr-words-panel__language")), "Chinese", "the language name on the line under the meaning");
  const other = await page.open("刷卡");
  assert.equal(other.querySelector(".lh-player__wave")!.getAttribute("data-mode"), "empty", "a cache miss keeps the empty waveform");
  assert.ok(page.fake.lookups.some(([t, l]) => t === "刷卡" && l === "zh"));
  assert.equal(page.fake.loads.length, 0, "opening an uncached word never buys a clip");
});

test("a changed notification restores focus to the replacement tile's Play button without scrolling", async t => {
  const page = await mounted(true);
  t.after(page.unmount);
  let focusOptions: FocusOptions | undefined;
  const active = trackFocus(page.document, options => { focusOptions = options; });
  const play = () => page.tile("服务员").querySelector<HTMLButtonElement>(".lr-words-play")!;
  const old = play();
  old.focus();
  page.deps.notify("changed");
  await flush();
  assert.ok(play() !== old, "the tile's Play was replaced");
  assert.ok(active() === play(), "the new Play for the same word has focus, not its open button");
  assert.equal(focusOptions?.preventScroll, true);
});

test("the full word player keeps its arrows and focus; Escape from the player closes the panel", async t => {
  const page = await mounted(true);
  t.after(page.unmount);
  const active = trackFocus(page.document);
  const panel = await page.open("服务员");
  const player = panel.querySelector('[data-testid="listening-audio"]')!;
  const controls = [...player.querySelectorAll<HTMLButtonElement>("button")].filter(button => !button.hidden && !button.closest("[hidden]"));
  for (const testId of ["listening-play", "listening-slow", "listening-regenerate"]) {
    assert.ok(controls.some(button => button.dataset.testid === testId));
  }
  for (const button of controls) {
    button.focus();
    for (const key of ["ArrowLeft", "ArrowRight"]) {
      assert.equal(press(button, key).defaultPrevented, false, `leave ${key} on ${button.dataset.testid ?? button.textContent} alone`);
      assert.equal(panel.getAttribute("aria-label"), "Word page: 服务员");
      assert.ok(active() === button, "focus stays in the original player");
    }
  }
  assert.equal(press(active()!, "Escape").defaultPrevented, true);
  assert.equal(page.container.querySelector(".lr-words-panel"), null);
  assert.ok(active() === page.tile("服务员").querySelector(".lr-words-tile__open"));
});

test("the small Play buttons on tiles and quotes still step through words", async t => {
  const page = await mounted(true);
  t.after(page.unmount);
  const panel = await page.open("买单");
  const quotePlay = panel.querySelector("[data-section='met'] .lr-words-play")!;
  assert.equal(press(quotePlay, "ArrowRight").defaultPrevented, true);
  await flush();
  assert.equal(panel.getAttribute("aria-label"), "Word page: 服务员");
  assert.equal(press(page.tile("服务员").querySelector(".lr-words-play")!, "ArrowLeft").defaultPrevented, true);
  await flush();
  assert.equal(panel.getAttribute("aria-label"), "Word page: 买单");
});

test("the word's Play: a busy state while loading, then Pause while playing and Resume once paused; Slower plays at 0.75×", async () => {
  const page = await mounted(true);
  const panel = await page.open("买单");
  const play = panel.querySelector<HTMLButtonElement>('[data-testid="listening-play"]')!;
  const slow = panel.querySelector<HTMLButtonElement>('[data-testid="listening-slow"]')!;
  page.fake.hold();
  play!.click();
  await flush();
  assert.equal(play!.dataset.state, "loading");
  assert.equal(play.getAttribute("aria-disabled"), "true");
  page.fake.release();
  await flush();
  assert.deepEqual(page.fake.loads.at(-1), ["买单", "zh"], "it speaks the written form");
  assert.equal(play!.dataset.state, "playing");
  assert.equal(play.hasAttribute("aria-disabled"), false);
  assert.equal(play.getAttribute("aria-label"), "Pause 买单");
  assert.ok(play!.innerHTML.includes("<rect"), "the icon swaps to Pause");
  const before = page.fake.pauses();
  play!.click();
  await flush();
  assert.ok(page.fake.pauses() > before, "pressed again, it pauses");
  assert.equal(play!.dataset.state, "paused");
  assert.equal(play.getAttribute("aria-label"), "Resume 买单");
  assert.ok(play!.innerHTML.includes("<polygon"));
  play!.click();
  await flush();
  assert.equal(play!.dataset.state, "playing", "and resumes");
  slow!.click();
  await flush();
  assert.equal(page.fake.made.at(-1)!.playbackRate, 0.75);
  assert.equal(slow.getAttribute("aria-pressed"), "true", "the chosen rate stays marked");
  assert.equal(page.fake.loads.length, 1, "changing speed does not play from the beginning or request a new clip");
});

test("the word panel offers Regenerate before Play and makes a new take without playing it", async () => {
  const page = await mounted(true);
  const panel = await page.open("买单");
  const link = panel.querySelector<HTMLButtonElement>('.lh-player__row [data-testid="listening-regenerate"]')!;
  assert.ok(link && !link.hidden && !link.closest("[hidden]"));
  assert.equal(link.title, REGENERATE_NOTE);
  link.click();
  await flush();
  assert.equal(link.hidden, false);
  assert.deepEqual(page.fake.regenerates, ["买单"]);
  assert.deepEqual([page.fake.loads.length, page.fake.made.length], [0, 0]);
});

test("row 13: the word panel keeps the same focused player and outstanding take when its details arrive", async t => {
  let finishDetail!: () => void;
  const page = await mounted(true, (id, form) => new Promise(resolve => { finishDetail = () => resolve(plainDetail(id, form)); }));
  t.after(page.unmount);
  trackFocus(page.document);
  const panel = await page.open("刷卡");
  const link = panel.querySelector<HTMLButtonElement>('[data-testid="listening-regenerate"]')!;
  link.focus();
  page.fake.hold();
  link.click();
  finishDetail();
  await flush();
  panel.querySelector<HTMLButtonElement>('.lh-player__play')!.click();
  assert.deepEqual(page.fake.regenerates, ["刷卡"]);
  assert.deepEqual(page.fake.loads, [], "the redraw did not enable a second request");
  assert.ok(page.document.activeElement === link && panel.contains(link), "focus stays on the attached Regenerate button");
  assert.equal(text(panel.querySelector('.lh-player__status [role="status"]')), "Making a new take…");
  page.fake.release();
  await flush();
  assert.ok(page.document.activeElement === link);
  assert.equal(link.getAttribute("aria-disabled"), null);
});

for (const action of ["regenerate", "play"]) {
  test(`on a cache miss the tile shares the panel's ${action} without buying another clip`, async t => {
    const page = await mounted(true);
    t.after(page.unmount);
    const panel = await page.open("刷卡");
    page.fake.hold();
    panel.querySelector<HTMLButtonElement>(`[data-testid="listening-${action}"]`)!.click();
    page.tile("刷卡").querySelector<HTMLButtonElement>(".lr-words-play")!.click();
    assert.deepEqual(page.fake.regenerates, action === "regenerate" ? ["刷卡"] : []);
    assert.deepEqual(page.fake.loads, action === "play" ? [["刷卡", "zh"]] : [], "tile did not start a second request");
    page.fake.release();
    await flush();
    const tile = page.tile("刷卡").querySelector<HTMLButtonElement>(".lr-words-play")!;
    if (action === "regenerate") {
      assert.equal(tile.dataset.state, "ready", "the busy press didn't queue playback");
      tile.click(); await flush();
    }
    assert.equal(tile.dataset.state, "playing");
  });
}

test("the panel joins the tile's outstanding cache miss, without a second load or regenerate", async t => {
  const page = await mounted(true);
  t.after(page.unmount);
  page.fake.hold();
  page.tile("刷卡").querySelector<HTMLButtonElement>(".lr-words-play")!.click();
  const panel = await page.open("刷卡");
  panel.querySelector<HTMLButtonElement>('[data-testid="listening-regenerate"]')!.click();
  panel.querySelector<HTMLButtonElement>(".lh-player__play")!.click();
  assert.deepEqual(page.fake.loads, [["刷卡", "zh"]]);
  assert.deepEqual(page.fake.regenerates, []);
  assert.deepEqual(page.fake.lookups, [], "the panel joined outstanding work instead of previewing");
  page.fake.release();
  await flush();
  assert.equal(panel.querySelector<HTMLElement>(".lh-player__play")!.dataset.state, "playing");
});

test("reopening a word joins its slow known-saved load without a Preparing announcement or another lookup", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = await mounted(true);
  t.after(page.unmount);
  const first = await page.open("买单");
  assert.equal(first.querySelector(".lh-player__wave")!.getAttribute("data-mode"), "bars");
  page.fake.hold();
  first.querySelector<HTMLButtonElement>(".lh-player__play")!.click();
  first.querySelector<HTMLButtonElement>(".lr-words-panel__close button")!.click();
  const second = await page.open("买单");
  const play = second.querySelector<HTMLButtonElement>(".lh-player__play")!;
  play.click();
  t.mock.timers.tick(1000);
  assert.equal(text(second.querySelector('.lh-player__status [role="status"]')), "");
  assert.equal(play.getAttribute("aria-busy"), "true");
  assert.deepEqual(page.fake.loads, [["买单", "zh"]]);
  assert.deepEqual(page.fake.lookups, [["买单", "zh"]]);
  page.fake.release();
  await flush();
  assert.equal(play.dataset.state, "playing");
  assert.equal(play.getAttribute("aria-busy"), null);
});

test("a word tile with an unused take always plays the newest take from its panel", async t => {
  const page = await mounted(true);
  t.after(page.unmount);
  const panel = await page.open("刷卡");
  const tilePlay = page.tile("刷卡").querySelector<HTMLButtonElement>(".lr-words-play")!;
  tilePlay.click();
  await flush();
  const regenerate = panel.querySelector<HTMLButtonElement>('[data-testid="listening-regenerate"]')!;
  regenerate.click();
  await flush();
  regenerate.click();
  await flush();
  assert.deepEqual(page.fake.played, ["voice 1: normal"], "neither take played between regenerations");
  tilePlay.click();
  await flush();
  assert.deepEqual(page.fake.played, ["voice 1: normal", "voice 1: take 2"]);
  assert.deepEqual(page.fake.loads, [["刷卡", "zh"]], "the tile owned both replacement takes");
});

test("a settings change discards paused word audio even when speech stays ready", async t => {
  const page = await mounted(true);
  t.after(page.unmount);
  const panel = await page.open("买单");
  const play = () => panel.querySelector<HTMLButtonElement>(".lh-player__play")!;
  play().click();
  await flush();
  play().click();
  assert.equal(play().dataset.state, "paused");
  page.changeVoice();
  await flush();
  assert.deepEqual(page.fake.loads, [["买单", "zh"]], "refresh only consults saved audio");
  play().click();
  await flush();
  assert.deepEqual(page.fake.played, ["voice 1: normal", "voice 2: normal"], "Play must not resume the old voice");
  assert.deepEqual(page.fake.lookups, [["买单", "zh"], ["买单", "zh"]]);
});

for (const action of ["play", "regenerate"] as const) {
  for (const first of ["old", "new"] as const) {
    test(`a settings change isolates an outstanding word ${action} request when the ${first} voice settles first`, async t => {
      const page = await mounted(true);
      t.after(page.unmount);
      const panel = await page.open("刷卡");
      const press = () => panel.querySelector<HTMLButtonElement>(`[data-testid="listening-${action}"]`)!.click();
      const releaseOld = page.fake.hold();
      press();
      await flush();
      const calls = () => page.fake.loads.length + page.fake.regenerates.length;
      assert.equal(calls(), 1);
      page.changeVoice();
      await flush();
      assert.equal(calls(), 1, "refresh doesn't generate audio");
      const releaseNew = page.fake.hold();
      press();
      await flush();
      assert.equal(calls(), 2, "a press starts fresh work with the changed settings");
      if (first === "old") {
        releaseOld();
        await flush();
        assert.deepEqual(page.fake.played, [], "the old request can neither play nor resolve the new wait");
      }
      const tilePlay = page.tile("刷卡").querySelector<HTMLButtonElement>(".lr-words-play")!;
      tilePlay.click();
      await flush();
      assert.equal(calls(), 2, "the tile cannot buy a second clip while the new request runs");
      releaseNew();
      await flush();
      if (action === "regenerate") {
        assert.deepEqual(page.fake.played, [], "a disabled tile never queues a Play");
        tilePlay.click(); await flush();
      }
      assert.deepEqual(page.fake.played, [`voice 2: ${action === "play" ? "normal" : "take 2"}`]);
      if (first === "new") { releaseOld(); await flush(); }
      tilePlay.click();
      tilePlay.click();
      await flush();
      assert.deepEqual(page.fake.played, Array(2).fill(`voice 2: ${action === "play" ? "normal" : "take 2"}`));
      assert.equal(calls(), 2, "the old result did not replace the new clip");
    });
  }
}

test("changing voice while the word page is closed leaves its outstanding request with the old identity", async t => {
  const page = await mounted(true);
  t.after(page.unmount);
  const panel = await page.open("刷卡");
  const release = page.fake.hold();
  panel.querySelector<HTMLButtonElement>('[data-testid="listening-regenerate"]')!.click();
  page.hide();
  page.changeVoice();
  await page.remount();
  const reopened = await page.open("刷卡");
  reopened.querySelector<HTMLButtonElement>(".lh-player__play")!.click();
  await flush();
  assert.deepEqual(page.fake.loads, [["刷卡", "zh"]], "the initial request belongs to a different voice");
  release();
  await flush();
  assert.deepEqual(page.fake.played, ["voice 2: normal"]);
});

test("the word's Play stops when the panel steps to another word or closes", async () => {
  const page = await mounted(true);
  for (const leave of ["next", "close"] as const) {
    const panel = await page.open("买单");
    panel.querySelector<HTMLButtonElement>('[data-testid="listening-play"]')!.click();
    await flush();
    const before = page.fake.pauses();
    (page.container.querySelector(leave === "next" ? '.lr-words-panel button[aria-label="Next word"]' : ".lr-words-panel__close button") as HTMLButtonElement).click();
    await flush();
    assert.ok(page.fake.pauses() > before, `${leave} stops it`);
  }
});

test("quotes from right answers get the same small icon Play, and only those", async () => {
  const page = await mounted(true);
  const panel = await page.open("买单");
  const entries = [...panel.querySelectorAll('[data-section="met"] .lr-words-entry')];
  const playable = entries.map(e => !!e.querySelector(".lr-words-play"));
  // newest first: hear_type right, helped right, wrong, a right pick, unnatural (the 买单 fixture rebuilt)
  assert.deepEqual(playable, [true, true, false, true, false]);
  assert.equal(panel.querySelector('[data-section="met"] [data-testid="listening-audio"]'), null);
  const quote = entries[0]!.querySelector<HTMLButtonElement>(".lr-words-play")!;
  assert.equal(quote.getAttribute("aria-label"), "Play 我来买单。");
  quote.click(); await flush();
  assert.deepEqual(page.fake.loads.at(-1), ["我来买单。", "zh"], "a quote speaks its sentence");
  assert.equal(quote.getAttribute("aria-label"), "Stop 我来买单。");
  quote.click();
  assert.equal(quote.getAttribute("aria-label"), "Play 我来买单。");
  assert.equal(panel.querySelector(".lr-words-setup"), null);
  assert.equal(panel.querySelector('[data-section="ladders"]')!.textContent!.includes(HEARING_NEEDS_SPEECH), false);
});

test("a quote hidden by a disclosure or Show newest five stops playing", async () => {
  const page = await mounted(true);
  const panel = await page.open("买单");
  const met = panel.querySelector('[data-section="met"]')!;
  const toggle = met.querySelector<HTMLButtonElement>(".host-disclosure")!;
  const play = async (button: HTMLButtonElement) => {
    button.click();
    await flush();
    assert.equal(button.dataset.state, "playing");
    return page.fake.pauses();
  };
  let before = await play(met.querySelector<HTMLButtonElement>(".lr-words-play")!);
  toggle.click();
  assert.ok(page.fake.pauses() > before, "closing the section stops its audio");
  toggle.click();
  const more = met.querySelector<HTMLButtonElement>(".lr-words-more")!;
  more.click();
  const extra = [...met.querySelectorAll(".lr-words-entry")].slice(5)
    .map(entry => entry.querySelector<HTMLButtonElement>(".lr-words-play")).find(Boolean)!;
  before = await play(extra);
  more.click();
  assert.ok(page.fake.pauses() > before, "hiding the extra quotes stops their audio");
});

test("without speech: no Play on tiles or quotes, a Set up speech link in the panel, and the heard next test with its note", async () => {
  for (const speaks of [false, null]) {
    const page = await mounted(speaks);
    assert.equal(page.container.querySelector(".lr-words-tile .lr-words-play"), null, "no button on tiles");
    let panel = await page.open("买单");
    assert.equal(panel.querySelector(".lr-words-play"), null, "no Play on quotes");
    assert.equal(panel.querySelector('[data-testid="listening-audio"]'), null);
    assert.equal(panel.querySelector('[data-testid="listening-slow"]'), null, "no Slower");
    const link = panel.querySelector(".lr-words-setup") as HTMLButtonElement;
    assert.equal(text(link), SET_UP_SPEECH);
    assert.ok(link.closest(".lr-words-panel__audio"), "where the transport would be");
    link.click();
    assert.equal(page.deps.settingsOpened(), 1);
    panel = await page.open("刷卡");
    const heard = panel.querySelector('.lr-words-ladder[data-track="heard"]')!;
    assert.ok(text(heard).includes("Next test: Write down what you heard"), "the heard next test still shows");
    assert.ok(text(heard).includes(HEARING_NEEDS_SPEECH));
  }
});

test("a speech settings change asks again whether speech speaks the language", async () => {
  const page = await mounted(false);
  assert.equal(page.container.querySelector(".lr-words-tile .lr-words-play"), null);
  page.fake.setReady(true);
  page.deps.notify("status-changed", page.fake.status());
  await flush();
  assert.ok(page.container.querySelector(".lr-words-tile .lr-words-play"));
});

test("audio the panel started stops when the panel closes, steps to another word or the page goes away", async () => {
  const page = await mounted(true);
  const playQuote = async () => {
    const panel = page.container.querySelector(".lr-words-panel")!;
    const play = panel.querySelector('[data-section="met"] .lr-words-play') as HTMLButtonElement;
    play.click();
    await flush();
    assert.equal(play.dataset.state, "playing");
    return page.fake.pauses();
  };
  await page.open("买单");
  let before = await playQuote();
  page.container.querySelector<HTMLButtonElement>(".lr-words-panel__close button")!.click();
  await flush();
  assert.ok(page.fake.pauses() > before, "closing the panel stops it");
  await page.open("买单");
  before = await playQuote();
  (page.container.querySelector('.lr-words-panel button[aria-label="Next word"]') as HTMLButtonElement).click();
  await flush();
  assert.ok(page.fake.pauses() > before, "stepping to another word stops it");
  await page.open("买单");
  before = await playQuote();
  page.unmount();
  assert.ok(page.fake.pauses() > before, "unmounting stops it");
});

test("the note on what Play says for a word with several pronunciations shows only where speech can play it", async () => {
  for (const speaks of [true, false]) {
    const page = await mounted(speaks, (id, form) => {
      const word = overview().items.find(w => w.form === form)!;
      return plainDetail(id, form, { pronunciations: word.pronunciations, pronunciationsFetchedAt: word.pronunciationsFetchedAt, pronunciationsStale: word.pronunciationsStale });
    });
    choose(select(page.container, "language"), "ru");
    await flush();
    const panel = await page.open("замок");
    assert.equal(text(panel.querySelector('[data-section="pronunciation"]')).includes(PRONUNCIATION.multiple), speaks, `speech ${speaks ? "set up" : "not set up"}`);
  }
});

test("a tile's audio stops when its tile leaves the grid: no match, or a reload that fails", async () => {
  const page = await mounted(true);
  const search = () => page.container.querySelector('input[data-control="search"]') as HTMLInputElement;
  const play = () => (page.tile("买单").querySelector(".lr-words-play") as HTMLButtonElement).click();
  // Still loading when the tile goes: it never starts.
  page.fake.hold();
  play();
  await flush();
  change(search(), "no such word");
  page.fake.release();
  await flush();
  assert.equal(page.fake.made.length, 0, "nothing plays from a tile that is gone");
  change(search(), "");
  play();
  await flush();
  const before = page.fake.pauses();
  change(search(), "no such word");
  assert.ok(page.fake.pauses() > before, "what plays stops");
  change(search(), "");
  play();
  await flush();
  const playing = page.fake.pauses();
  page.failOverview();
  page.deps.notify("changed");
  await flush();
  assert.ok(page.fake.pauses() > playing, "a failed reload removes the tiles and stops them");
  assert.equal(page.container.querySelectorAll(".lr-words-tile").length, 0);
});
