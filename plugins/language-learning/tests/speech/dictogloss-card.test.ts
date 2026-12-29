import assert from "node:assert/strict";
import { test } from "node:test";
import { DICTOGLOSS_CARD_TEXT, dictoglossState, mountDictoglossEditor, mountDictoglossSubmitted, readDictoglossDraft, type DictoglossDeps } from "../../src/speech/dictogloss-card.ts";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";
import type { LoadedAudio, PlayerMedia } from "../../src/speech/player.ts";
import { createListenCounter, dictoglossSubmissionProblems, type DictoglossPayload } from "../../src/repository/questions/dictogloss.ts";
import { flush, newDocument, trackFocus } from "../repository/words-dom.ts";

const PASSAGE = "上周我和朋友去了上海。我们参观了博物馆。我要了一碗羊肉面，不要香菜。";
const payload: DictoglossPayload = { target: [{ id: 1 }, { id: 2 }, { id: 3 }], passage: { text: PASSAGE, language: "zh" } };
const open = { listens: 0, locked: false, unavailable: false };

test("the card's value: nothing before the second listen ends, then the rebuild or \"I don't know\" with both listens; the text shown at any time; no audio as audio_unavailable", () => {
  assert.deepEqual(dictoglossState({ rebuild: "" }, open), { status: "empty" });
  assert.deepEqual(dictoglossState({ rebuild: "我们参观了" }, { ...open, listens: 1 }), { status: "empty" }, "no rebuild before the second listen ends");
  assert.deepEqual(dictoglossState({ rebuild: "我们参观了" }, { ...open, listens: 2 }), { status: "empty" }, "nor while the second listen plays");
  const locked = { listens: 2, locked: true, unavailable: false };
  assert.deepEqual(dictoglossState({ rebuild: "" }, locked), { status: "empty" });
  assert.deepEqual(dictoglossState({ rebuild: "  " }, locked), { status: "unready", value: { status: "answered", rebuild: "  ", listens: 2 } });
  assert.deepEqual(dictoglossState({ rebuild: "我们参观了博物馆。" }, locked), { status: "ready", value: { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 } });
  assert.deepEqual(dictoglossState({ rebuild: "我们", dontKnow: true }, locked), { status: "ready", value: { status: "answered", dontKnow: true, listens: 2 } });
  assert.deepEqual(dictoglossState({ rebuild: "", dontKnow: true }, { ...open, listens: 1 }), { status: "empty" }, "\"I don't know\" sits beside the box");
  assert.deepEqual(dictoglossState({ rebuild: "", textShown: true }, { ...open, listens: 1 }), { status: "ready", value: { status: "text_shown", listens: 1 } }, "Show text from the first listen");
  assert.deepEqual(dictoglossState({ rebuild: "我们", textShown: true }, locked), { status: "ready", value: { status: "text_shown", listens: 2 } });
  assert.deepEqual(dictoglossState({ rebuild: "我们" }, { ...open, unavailable: true }), { status: "ready", value: { status: "audio_unavailable" } }, "Continue another way");
});

test("the host's saved value is adopted as the draft", () => {
  assert.deepEqual(readDictoglossDraft({ status: "empty" }, { rebuild: "x" }), { rebuild: "x" });
  assert.deepEqual(readDictoglossDraft({ status: "ready", value: { status: "answered", rebuild: "我们", listens: 2 } }, { rebuild: "" }), { rebuild: "我们" });
  assert.deepEqual(readDictoglossDraft({ status: "ready", value: { status: "answered", dontKnow: true, listens: 2 } }, { rebuild: "我们" }), { rebuild: "我们", dontKnow: true });
  assert.deepEqual(readDictoglossDraft({ status: "ready", value: { status: "text_shown", listens: 1 } }, { rebuild: "" }), { rebuild: "", textShown: true });
  assert.deepEqual(readDictoglossDraft({ status: "ready", value: { status: "audio_unavailable" } }, { rebuild: "x" }), { rebuild: "x" });
});

/** A counter with one listen played. */
const oneListen = () => { const counter = createListenCounter(); playOne(counter); return counter; };
const playOne = (counter: ReturnType<typeof createListenCounter>) => counter.start("p1", counter.spend("p1"));
/** What the backend announces reaches every card on the same counter. */
const buses = new WeakMap<object, Set<(event: { topic: string; data?: unknown }) => void>>();

/** A card on a fake page with fake audio and a fake backend that counts listens like the real one. */
function card(options: { used?: number; refuse?: boolean | "answer"; shown?: boolean; load?: () => Promise<LoadedAudio>; failing?: string; refunding?: Promise<void>; replying?: Promise<void>; playing?: Promise<void>; starting?: Promise<void>; store?: DictoglossDeps["store"]; counter?: ReturnType<typeof createListenCounter> } = {}) {
  const document = newDocument();
  const container = document.createElement("div"), submitRowContainer = document.createElement("div"), abort = new AbortController();
  document.body.append(container, submitRowContainer);
  const counter = options.counter ?? createListenCounter();
  for (let i = 0; !options.counter && i < (options.used ?? 0); i++) playOne(counter);
  const bus = buses.get(counter) ?? new Set<(event: { topic: string; data?: unknown }) => void>();
  buses.set(counter, bus);
  const announce = () => queueMicrotask(() => { for (const listener of [...bus]) listener({ topic: "dictogloss-listens", data: { problemId: "p1" } }); });
  let shown = options.shown ?? false;
  let plays = 0;
  const calls: { operation: string; input: unknown }[] = [];
  const loads: unknown[][] = [];
  let media: PlayerMedia & { pauses: number; duration: number } | undefined;
  const deps: DictoglossDeps = {
    ui: { mountBadge: () => ({ update() {}, dispose() {} }), mountMarkdown: () => ({ update() {}, dispose() {} }) } as never,
    store: options.store ?? createPlaybackStore(),
    onNotification: listener => { bus.add(listener); return () => { bus.delete(listener); }; },
    load: async (...args) => { loads.push(args); return options.load ? options.load() : { blob: new Blob([new Uint8Array([1])], { type: "audio/mpeg" }) }; },
    call: async (operation, input) => {
      calls.push({ operation, input });
      if (operation === options.failing) throw new Error("Lost.");
      const { listen } = (input ?? {}) as { listen: number };
      if (operation === "dictogloss-unlisten") { await options.refunding; counter.giveBack("p1", listen); announce(); return { listens: counter.used("p1") }; }
      if (operation === "dictogloss-started") { await options.starting; const started = counter.start("p1", listen); announce(); return { started, listens: counter.used("p1") }; }
      if (operation === "dictogloss-listens") return { listens: counter.used("p1"), ...(counter.pending("p1") ? { pending: true } : {}), ...(shown ? { shown: true } : {}) };
      if (operation === "dictogloss-show") { shown = true; return { shown: true }; }
      if (operation === "dictogloss-listen") {
        if (shown) return { listens: counter.used("p1"), shown: true, refused: "The text of this passage was shown, so it takes no rebuild." };
        if (options.refuse === "answer") return { listens: 2, refused: "Both listens are used." };
        if (options.refuse) throw new Error("Both listens are used.");
        if (counter.used("p1") >= 2) return { listens: 2, refused: "Both listens are used.", ...(counter.pending("p1") ? { pending: true } : {}) };
        const spent = counter.spend("p1"), listens = counter.used("p1"); announce(); await options.replying; return { listens, listen: spent };
      }
      throw new Error(`unexpected ${operation}`);
    },
    media: {
      audio: () => (media = { src: "", currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, pauses: 0, duration: 2, play: async () => { plays++; await options.playing; }, pause() { this.pauses++; }, load: () => {} }),
      createURL: () => "blob:test", revokeURL: () => {},
      decode: async () => ({ sampleRate: 2, channels: [Float32Array.of(0.2, 0.6, 1, 0.3)] }),
    },
  };
  const states: unknown[] = [];
  const handle = mountDictoglossEditor(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: abort.signal, submitRowContainer, active: true, submission: { status: "empty" },
    input: { statement: "Listen twice, then write it down.", payload: { ...payload, modelSolution: PASSAGE } }, onChange: (state: unknown) => states.push(state) } as never, deps);
  const $ = (selector: string) => container.querySelector(selector) as HTMLElement;
  const button = (text: string) => [...container.querySelectorAll("button"), ...submitRowContainer.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") ?? b.textContent) === text) as HTMLButtonElement | undefined;
  const end = () => { media!.currentTime = media!.duration; media!.onended!.call(media as never, new Event("ended")); };
  /** The text shown from another window, after this card was mounted. */
  const showElsewhere = (notify = false) => { shown = true; if (notify) announce(); };
  return { document, container, submitRowContainer, abort, handle, states, calls, loads, $, button, end, showElsewhere, media: () => media!, plays: () => plays, used: () => counter.used("p1"), text: () => container.textContent! };
}

test("the card plays the passage twice, each listen spent in the backend when it starts, then locks the audio and opens the rebuild box; it shows no 0.75× and never the passage", async () => {
  const c = card();
  await flush();
  assert.ok(c.text().includes(DICTOGLOSS_CARD_TEXT.intro));
  assert.equal(c.$(".lh-dictogloss__notes").textContent, "Take notes in Your thinking below while you listen. Notes are never judged. Once your rebuild is written, Enter there sends it: use Shift+Enter for a new line.");
  assert.ok(!c.text().includes("0.75"), "no slow playback");
  assert.equal(c.button("Regenerate audio"), undefined);
  assert.equal(c.button("Stop"), undefined);
  assert.ok(!c.text().includes("参观") && !c.text().includes("上海"), "the passage is never on the page");
  assert.equal(c.$(".lh-dictogloss__count").textContent, "Listen 1 of 2");
  assert.equal(c.$(".lh-dictogloss__status").textContent, "Ready. The passage plays twice.");
  const row = c.$(".lh-player__row");
  assert.ok(row.firstElementChild === c.$(".lh-player__time") && row.contains(c.$(".lh-dictogloss__count")));
  assert.ok(c.$(".lh-dictogloss__play").nextElementSibling === c.$(".lh-dictogloss__progress"));
  const box = c.$("textarea") as HTMLTextAreaElement;
  assert.equal(box.disabled, true, "the box is closed");
  assert.equal(box.placeholder, "Write the whole passage from memory");
  assert.equal(c.container.querySelector(`label[for="${box.id}"]`)!.textContent, "Your rebuild");
  assert.ok(c.text().includes("The box opens after the second listen."));
  assert.equal(c.$(".lh-dictogloss__progress").getAttribute("role"), "progressbar");
  assert.equal(c.$(".lh-dictogloss__progress").getAttribute("aria-label"), "How far the passage has played");
  assert.equal(c.button(DICTOGLOSS_CARD_TEXT.dontKnow)!.disabled, true);
  assert.deepEqual(c.loads.map(args => args.slice(0, 2)), [[PASSAGE, "zh"]], "the audio is loaded when the card opens");

  c.button("Play")!.click();
  await flush();
  assert.deepEqual(c.loads.map(args => args.slice(0, 2)), [[PASSAGE, "zh"]], "the first Play uses that load: still one load");
  assert.deepEqual(c.calls.map(call => call.operation).filter(operation => operation !== "dictogloss-listens"), ["dictogloss-listen", "dictogloss-started"], "the listen is spent before it starts, and reported once it has");
  assert.equal(c.$(".lh-dictogloss__status").textContent, "Playing listen 1 of 2.");
  const wave = c.$(".lh-dictogloss__progress");
  assert.equal(wave.dataset.mode, "bars");
  assert.equal(wave.hasAttribute("tabindex"), false);
  wave.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
  const seek = new c.document.defaultView!.Event("click");
  Object.defineProperty(seek, "clientX", { value: 100 });
  wave.dispatchEvent(seek);
  assert.equal(wave.dataset.seekable, undefined);
  assert.equal(c.media().currentTime, 0, "clicking the waveform cannot consume the end of a limited listen");
  c.button("Pause")!.click();
  assert.equal(c.$(".lh-dictogloss__status").textContent, "Paused. Resume to finish this listen.");
  c.button("Resume")!.click();
  await flush();
  assert.equal(c.calls.filter(call => call.operation === "dictogloss-listen").length, 1, "resuming spends nothing");
  c.end();
  assert.equal(c.$(".lh-dictogloss__status").textContent, "Listen 1 done. One more listen, then the audio locks.");
  assert.equal(c.$(".lh-dictogloss__progress").getAttribute("aria-valuenow"), "100");
  assert.equal(box.disabled, true);
  assert.deepEqual(c.states.at(-1), { status: "empty" });

  c.button("Play again")!.click();
  await flush();
  assert.equal(c.$(".lh-dictogloss__count").textContent, "Listen 2 of 2");
  assert.equal(c.$(".lh-dictogloss__status").textContent, "Playing listen 2 of 2.");
  const running = c.container.querySelector<HTMLButtonElement>(".lh-dictogloss__play")!;
  assert.equal(running.disabled, false, "the same control keeps keyboard focus while the listen runs");
  assert.equal(running, c.button("Pause"));
  running.click();
  assert.equal(running, c.button("Resume"));
  running.click();
  await flush();
  assert.equal(c.calls.filter(call => call.operation === "dictogloss-listen").length, 2, "Pause and Resume spend no extra listen");
  assert.equal(box.disabled, true, "still closed while the second listen plays");
  assert.equal(c.$(".lh-dictogloss__player").getAttribute("data-locked"), null, "not locked while the second listen plays");
  c.end();
  assert.equal(c.$(".lh-dictogloss__status").textContent, "Audio locked. The passage will not play again.");
  assert.equal(c.$(".lh-dictogloss__player").getAttribute("data-locked"), "true", "the locked look after the second listen");
  assert.equal(box.disabled, false, "the box opens after the second listen");
  assert.equal(c.$(".lh-dictogloss__closed").hidden, true, "the line about the closed box goes");
  const play = c.container.querySelector<HTMLButtonElement>(".lh-dictogloss__play")!;
  assert.equal(play.disabled, true, "no third play");
  assert.equal(play.getAttribute("aria-disabled"), null);
  play.click();
  await flush();
  assert.equal(c.calls.filter(call => call.operation === "dictogloss-listen").length, 2);
  box.value = "我们参观了博物馆。"; box.dispatchEvent(new c.document.defaultView!.Event("input"));
  assert.deepEqual(c.states.at(-1), { status: "ready", value: { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 } });
  const skip = c.button(DICTOGLOSS_CARD_TEXT.dontKnow)!;
  assert.equal(skip.parentElement, c.submitRowContainer);
  assert.ok(c.container.contains(c.button(DICTOGLOSS_CARD_TEXT.showText)!), "Show text stays in the card");
  skip.click();
  assert.deepEqual(c.states.at(-1), { status: "ready", value: { status: "answered", dontKnow: true, listens: 2 } });
  assert.equal(box.disabled, true, "the box is locked while \"I don't know\" is pressed");
  c.abort.abort();
  assert.equal(c.container.children.length, 0);
  assert.equal(c.submitRowContainer.children.length, 0);
});

test("with \"I don't know\" pressed, Tab goes from it to Show text, which still works, then on to the host's next field", async () => {
  const c = card({ used: 2 });
  await flush();
  const focus = trackFocus(c.document);
  const skip = c.button(DICTOGLOSS_CARD_TEXT.dontKnow)!, show = c.button(DICTOGLOSS_CARD_TEXT.showText)!;
  skip.click();
  c.handle.focus?.();
  assert.equal(focus(), skip);
  assert.equal(c.handle.handleKeyDown?.("Tab"), "handled");
  assert.equal(focus(), show);
  assert.equal(show.disabled, false);
  assert.equal(c.handle.handleKeyDown?.("Tab"), "pass");
  c.handle.dispose();
});

test("a reload gives no extra listen: the card reads the listens used from the backend, and a listen the backend refuses never plays and locks the audio", async () => {
  const reloaded = card({ used: 2 });
  await flush();
  assert.equal(reloaded.$(".lh-dictogloss__status").textContent, "Audio locked. The passage will not play again.");
  assert.equal(reloaded.container.querySelector<HTMLButtonElement>(".lh-dictogloss__play")!.disabled, true);
  assert.equal((reloaded.$("textarea") as HTMLTextAreaElement).disabled, false);
  reloaded.handle.dispose();

  const half = card({ used: 1 });
  await flush();
  assert.ok(half.button("Play again"), "one listen left");
  half.handle.dispose();

  const refused = card({ refuse: true });
  await flush();
  refused.button("Play")!.click();
  await flush();
  assert.equal(refused.$(".lh-dictogloss__status").textContent, "Both listens are used.");
  assert.equal(refused.plays(), 0, "the refused listen never plays");
  assert.equal(refused.container.querySelector<HTMLButtonElement>(".lh-dictogloss__play")!.disabled, true);
  assert.equal((refused.$("textarea") as HTMLTextAreaElement).disabled, false, "the box opens");
  refused.handle.dispose();
});

test("a listen the backend refuses with an answer, as it does, locks the audio like a refused call", async () => {
  const refused = card({ refuse: "answer" });
  await flush();
  refused.button("Play")!.click();
  await flush();
  assert.equal(refused.$(".lh-dictogloss__status").textContent, "Both listens are used.");
  assert.equal(refused.plays(), 0, "the refused listen never plays");
  assert.equal(refused.container.querySelector<HTMLButtonElement>(".lh-dictogloss__play")!.disabled, true);
  assert.equal((refused.$("textarea") as HTMLTextAreaElement).disabled, false, "the box opens");
  refused.handle.dispose();
});

test("Show text ends the passage: it stops the audio, shows the passage with its hint, locks the box and sends the text shown with the listens used", async () => {
  const c = card();
  await flush();
  c.button("Play")!.click();
  await flush();
  assert.ok(c.text().includes("Ends this passage. Nothing is saved."));
  c.button("Show text")!.click();
  assert.equal(c.$(".lh-dictogloss__shown").textContent, "", "not before the backend has kept the press");
  await flush();
  assert.equal(c.$(".lh-dictogloss__shown h3").textContent, "The passage");
  assert.ok(c.$(".lh-dictogloss__shown").textContent!.includes(PASSAGE));
  assert.ok(c.text().includes("Submit to go on. Nothing is saved."));
  assert.deepEqual(c.states.at(-1), { status: "ready", value: { status: "text_shown", listens: 1 } });
  assert.equal(c.container.querySelector<HTMLButtonElement>(".lh-dictogloss__play")!.disabled, true);
  assert.equal(c.button("Show text")!.disabled, true);
  assert.equal((c.$("textarea") as HTMLTextAreaElement).disabled, true);
  c.handle.dispose();
});

test("the status line and the rebuild box say what is true in each state: the box points to the closed-box line only while it is closed, and after Show text the audio is locked and the box asks for nothing", async () => {
  const c = card();
  await flush();
  const box = c.$("textarea") as HTMLTextAreaElement;
  const closed = c.$(".lh-dictogloss__closed");
  assert.equal(box.getAttribute("aria-describedby"), closed.id, "closed: the box points to the line that says when it opens");
  c.button("Play")!.click();
  await flush();
  c.end();
  c.button("Play again")!.click();
  await flush();
  c.end();
  assert.equal(box.disabled, false);
  assert.equal(box.getAttribute("aria-describedby"), null, "open: no line says the box opens later");
  assert.equal(box.placeholder, DICTOGLOSS_CARD_TEXT.placeholder);
  c.handle.dispose();

  const shown = card();
  await flush();
  shown.button("Show text")!.click();
  await flush();
  const shownBox = shown.$("textarea") as HTMLTextAreaElement;
  assert.equal(shown.$(".lh-dictogloss__status").textContent, DICTOGLOSS_CARD_TEXT.locked, "not \"Ready. The passage plays twice.\"");
  assert.equal(shownBox.disabled, true);
  assert.equal(shownBox.getAttribute("aria-describedby"), null, "the box never opens, so no line says it will");
  assert.equal(shownBox.placeholder, "", "nor does it ask for the passage");
  assert.equal(shown.$(".lh-dictogloss__closed").hidden, true);
  shown.handle.dispose();
});

test("a listen the backend does not answer never plays and is not counted, and Show text it does not answer shows nothing", async () => {
  const lost = card({ failing: "dictogloss-listen" });
  await flush();
  lost.button("Play")!.click();
  await flush();
  assert.equal(lost.plays(), 0);
  assert.equal(lost.$(".lh-dictogloss__count").textContent, "Listen 1 of 2");
  assert.equal(lost.$(".lh-dictogloss__status").textContent, DICTOGLOSS_CARD_TEXT.listenFailed);
  assert.equal(lost.button("Play")!.disabled, false, "Play tries again");
  lost.handle.dispose();

  const hidden = card({ failing: "dictogloss-show" });
  await flush();
  hidden.button("Show text")!.click();
  await flush();
  assert.equal(hidden.$(".lh-dictogloss__shown").textContent, "");
  assert.equal(hidden.$(".lh-dictogloss__status").textContent, DICTOGLOSS_CARD_TEXT.showFailed);
  assert.equal(hidden.button("Show text")!.disabled, false);
  assert.ok(!hidden.states.some(state => (state as { value?: { status?: string } }).value?.status === "text_shown"));
  hidden.handle.dispose();
});

test("a second listen that breaks off with an audio error is given back, so the box stays closed and it can be heard again", async () => {
  const c = card({ used: 1 });
  await flush();
  c.button("Play again")!.click();
  await flush();
  assert.equal(c.used(), 2);
  c.media().onerror!.call(c.media() as never, new Event("error") as never);
  await flush();
  assert.equal(c.used(), 1);
  assert.equal((c.$("textarea") as HTMLTextAreaElement).disabled, true);
  assert.equal(c.button("Retry")!.disabled, false);
  c.handle.dispose();
});

test("Retry pressed before the given-back listen reaches the backend waits for it, instead of being told both are used", async () => {
  let arrive = () => {};
  const c = card({ used: 1, refunding: new Promise<void>(resolve => { arrive = resolve; }) });
  await flush();
  c.button("Play again")!.click();
  await flush();
  c.media().onerror!.call(c.media() as never, new Event("error") as never);
  await flush();
  c.button("Retry")!.click();
  await flush();
  arrive();
  await flush();
  assert.equal(c.used(), 2, "the retried listen is spent");
  assert.equal(c.plays(), 2, "and plays");
  assert.equal((c.$("textarea") as HTMLTextAreaElement).disabled, true, "no rebuild before it has ended");
  c.end();
  await flush();
  assert.equal((c.$("textarea") as HTMLTextAreaElement).disabled, false);
  c.handle.dispose();
});

test("a card mounted again while a listen is being given back waits for it before it reads the count", async () => {
  let arrive = () => {};
  const store = createPlaybackStore(), counter = oneListen();
  const first = card({ store, counter, refunding: new Promise<void>(resolve => { arrive = resolve; }) });
  await flush();
  first.button("Play again")!.click();
  await flush();
  first.media().onerror!.call(first.media() as never, new Event("error") as never);
  await flush();
  first.handle.dispose();
  const again = card({ store, counter });
  await flush();
  arrive();
  await flush();
  assert.equal(again.button("Play again")!.disabled, false, "a listen is left");
  assert.equal((again.$("textarea") as HTMLTextAreaElement).disabled, true, "and no rebuild yet");
  again.handle.dispose();
});

test("when the listens spent can't be read, the passage is not sent to Text-to-speech until the learner presses Play", async () => {
  const c = card({ failing: "dictogloss-listens" });
  await flush();
  c.handle.update({ active: true, submission: { status: "empty" } } as never);
  await flush();
  assert.equal(c.loads.length, 0);
  c.button("Play")!.click();
  await flush();
  assert.equal(c.loads.length, 1);
  assert.equal(c.plays(), 1);
  c.handle.dispose();
});

test("Show text is remembered in the backend, so a card mounted again after a reload shows the passage and sends the text shown, never a rebuild", async () => {
  const c = card();
  await flush();
  c.button("Play")!.click();
  await flush();
  c.button("Show text")!.click();
  await flush();
  assert.deepEqual(c.calls.filter(call => call.operation === "dictogloss-show").map(call => call.input), [{ problemId: "p1" }], "the press is sent to the backend");
  c.handle.dispose();

  const reloaded = card({ used: 2, shown: true });
  await flush();
  assert.ok(reloaded.$(".lh-dictogloss__shown").textContent!.includes(PASSAGE), "the passage stays shown");
  assert.deepEqual(reloaded.states.at(-1), { status: "ready", value: { status: "text_shown", listens: 2 } });
  assert.equal((reloaded.$("textarea") as HTMLTextAreaElement).disabled, true, "the box stays closed");
  assert.equal(reloaded.button("Show text")!.disabled, true);
  reloaded.handle.dispose();
});

test("a Play after the text was shown elsewhere plays nothing: the card shows the passage as the backend tells it", async () => {
  const c = card();
  await flush();
  c.showElsewhere();
  c.button("Play")!.click();
  await flush();
  assert.equal(c.plays(), 0, "nothing plays");
  assert.equal(c.used(), 0, "and no listen is spent");
  assert.ok(c.$(".lh-dictogloss__shown").textContent!.includes(PASSAGE));
  assert.deepEqual(c.states.at(-1), { status: "ready", value: { status: "text_shown", listens: 0 } });
  assert.equal(c.$(".lh-dictogloss__status").textContent, "Audio locked. The passage will not play again.");
  assert.equal((c.$("textarea") as HTMLTextAreaElement).disabled, true);
  c.handle.dispose();
});

test("row 34: text shown elsewhere locks the audio even while the opening load is still outstanding", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const c = card({ load: () => new Promise<LoadedAudio>(() => {}) });
  t.after(() => c.handle.dispose());
  await flush();
  assert.equal(c.loads.length, 1);
  c.showElsewhere(true);
  await flush();
  assert.deepEqual(c.states.at(-1), { status: "ready", value: { status: "text_shown", listens: 0 } });
  assert.ok(c.$(".lh-dictogloss__shown").textContent!.includes(PASSAGE));
  t.mock.timers.tick(1000);
  assert.equal(c.$(".lh-dictogloss__status").textContent, DICTOGLOSS_CARD_TEXT.locked);
  assert.equal(c.button("Play")!.disabled, true);
});

test("audio that fails offers Retry, then Continue another way after two failures, which sends audio_unavailable; Show text opens once the load has failed", async () => {
  const c = card({ load: async () => { throw new Error("Text-to-speech is unavailable. Try again."); } });
  await flush();
  assert.equal(c.$(".lh-dictogloss__unavailable").hidden, true);
  assert.equal(c.loads.length, 1, "the load at open failed");
  assert.equal(c.$(".lh-dictogloss__status").textContent, "Text-to-speech is unavailable. Try again.");
  assert.equal(c.button("Continue another way")?.hidden ?? true, true);
  assert.equal(c.button("Show text")!.disabled, false, "Show text opens after the failure");
  c.button("Retry")!.click();
  await flush();
  assert.equal(c.calls.filter(call => call.operation === "dictogloss-listen").length, 0, "a listen that never started is not spent");
  c.button("Continue another way")!.click();
  assert.deepEqual(c.states.at(-1), { status: "ready", value: { status: "audio_unavailable" } });
  assert.equal(c.$(".lh-dictogloss__unavailable").textContent, "Audio is unavailable. Submit to go on. Nothing is saved.");
  assert.equal(c.$(".lh-dictogloss__unavailable").hidden, false);
  assert.equal(c.$(".lh-dictogloss__status").textContent, "", "the speech error goes once the learner continues another way; the card's line for that state says the rest");
  assert.ok(!c.container.textContent!.includes("Text-to-speech is unavailable. Try again."));
  c.handle.dispose();
});

test("the audio is prepared when the card opens; Play and Show text wait until it is ready, then the card says it is ready", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let resolve!: (audio: LoadedAudio) => void;
  const c = card({ load: () => new Promise<LoadedAudio>(done => { resolve = done; }) });
  await flush();
  assert.equal(c.loads.length, 1, "one load at mount, before any Play");
  assert.equal(c.$(".lh-dictogloss__status").textContent, "");
  t.mock.timers.tick(300);
  assert.equal(c.$(".lh-player__row .lh-dictogloss__status").textContent, "Preparing audio…", "the shared metadata row shows a slow load");
  assert.equal(c.container.querySelector<HTMLButtonElement>(".lh-dictogloss__play")!.disabled, true, "Play waits for the audio");
  assert.equal(c.button("Show text")!.disabled, true, "Show text waits for the audio");
  assert.equal(c.$(".lh-dictogloss__player").getAttribute("data-locked"), null);
  resolve({ blob: new Blob([new Uint8Array([1])], { type: "audio/mpeg" }) });
  await flush();
  assert.equal(c.$(".lh-dictogloss__status").textContent, "Ready. The passage plays twice.");
  assert.equal(c.button("Play")!.disabled, false);
  assert.equal(c.button("Show text")!.disabled, false);
  c.button("Play")!.click();
  await flush();
  assert.equal(c.loads.length, 1, "the first Play uses the prepared audio");
  assert.equal(c.$(".lh-dictogloss__status").textContent, "Playing listen 1 of 2.");
  c.handle.dispose();
});

test("a card that opens with both listens spent loads nothing and has the locked look; one with the text shown loads nothing either", async () => {
  const spent = card({ used: 2 });
  await flush();
  assert.equal(spent.loads.length, 0, "no load when no listen is left");
  assert.equal(spent.$(".lh-dictogloss__player").getAttribute("data-locked"), "true");
  spent.handle.dispose();

  const shown = card({ used: 1, shown: true });
  await flush();
  assert.equal(shown.loads.length, 0, "no load once the text is shown");
  shown.handle.dispose();

  const half = card({ used: 1 });
  await flush();
  assert.equal(half.loads.length, 1, "one listen left: the audio is prepared");
  assert.equal(half.$(".lh-dictogloss__player").getAttribute("data-locked"), null);
  half.handle.dispose();
});

/** A submitted card with a fake backend for practice-results and fake live events. */
function submitted(submission: object, replies: unknown[] = []) {
  const document = newDocument();
  const container = document.createElement("div"), header = document.createElement("div");
  document.body.append(container);
  const badges: string[] = [];
  const calls: { operation: string; input: unknown }[] = [];
  const listeners = { notification: new Set<(event: { topic: string }) => void>(), app: new Set<(event: { type: string; chatId?: string }) => void>(), resync: new Set<() => void>() };
  let reply: unknown = { answers: [] };
  const queue = [...replies];
  const deps: DictoglossDeps = {
    ui: { mountBadge: (_slot: HTMLElement, props: { text: string }) => { badges.push(props.text); return { update() {}, dispose() {} }; } } as never,
    load: async () => { throw new Error("no audio on a submitted card"); },
    store: createPlaybackStore(),
    call: async (operation, input) => { calls.push({ operation, input }); if (queue.length) reply = queue.shift(); return reply; },
    onNotification: listener => { listeners.notification.add(listener); return () => listeners.notification.delete(listener); },
    onAppEvent: listener => { listeners.app.add(listener); return () => listeners.app.delete(listener); },
    onResync: listener => { listeners.resync.add(listener); return () => listeners.resync.delete(listener); },
  };
  const page = new AbortController();
  const dispose = mountDictoglossSubmitted(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: page.signal, headerContainer: header,
    input: { statement: "?", payload: { ...payload, modelSolution: PASSAGE } }, submission } as never, deps);
  const looks = () => calls.filter(call => call.operation === "practice-results").length;
  return { container, badges, calls, looks, listeners, dispose, page, setReply: (next: unknown) => { reply = next; }, $: (selector: string) => container.querySelector(selector) as HTMLElement | null,
    marks: (side: string) => [...container.querySelectorAll(`${side} .lh-dictogloss__mark`)].map(node => [node.textContent, node.getAttribute("data-result")]) };
}

const REBUILD = { status: "answered", rebuild: "我们去了博物馆，不要香彩。", listens: 2 };
const SPANS = [[{ start: 16, end: 19 }], [{ start: 13, end: 15 }], [{ start: 31, end: 33 }]];
const word = (form: string, pronunciation: string, meaning: string, result: string, owes: boolean) => ({ form, pronunciation, meaning, result, owes });
const checking = { answers: [{ submission: REBUILD, state: "checking", passageSpans: SPANS, rebuildSpans: [[], [], []],
  words: [word("博物馆", "bówùguǎn", "museum", "checking", false), word("参观", "cānguān", "to visit", "checking", false), word("香菜", "xiāngcài", "cilantro", "checking", false)] }] };
const checked = { answers: [{ submission: REBUILD, state: "checked", passageSpans: SPANS, rebuildSpans: [[{ start: 4, end: 7 }], [], [{ start: 10, end: 12 }]],
  words: [word("博物馆", "bówùguǎn", "museum", "right", false), word("参观", "cānguān", "to visit", "saidAnotherWay", true), word("香菜", "xiāngcài", "cilantro", "miss", true)] }] };

test("at Submit the card shows the rebuild, then Checking…, then the passage with neutral marks, and no list yet", async () => {
  const c = submitted(REBUILD, [checking]);
  assert.equal(c.$(".lh-dictogloss__state")!.textContent, "Checking…", "at once, before the backend answers");
  await flush();
  assert.equal(c.looks(), 1, "one look when the card mounts");
  assert.deepEqual(c.calls[0]!.input, { chatId: "c1", problemId: "p1" });
  const parts = [...c.container.querySelectorAll(".lh-dictogloss__side h3, .lh-dictogloss__state")];
  assert.deepEqual(parts.map(node => node.textContent), ["Your rebuild", "Checking…", "The passage"]);
  assert.equal(c.container.querySelector("audio, button"), null, "no replay after answering");
  assert.equal(c.$(".lh-dictogloss__side--passage .lh-dictogloss__text")!.textContent, PASSAGE);
  assert.equal(c.$(".lh-dictogloss__side--rebuild .lh-dictogloss__text")!.textContent, REBUILD.rebuild);
  assert.deepEqual(c.marks(".lh-dictogloss__side--passage"), [["参观", "checking"], ["博物馆", "checking"], ["香菜", "checking"]], "neutral marks, in text order");
  assert.deepEqual(c.marks(".lh-dictogloss__side--rebuild"), []);
  assert.equal(c.$(".lh-dictogloss__state [data-result]")!.getAttribute("data-result"), "checking");
  assert.equal(c.$(".lh-dictogloss__counts"), null);
  assert.equal(c.$(".lh-dictogloss__legend"), null, "the legend shows once checked");
  assert.equal(c.$(".lh-dictogloss__words"), null);
  c.dispose();
});

test("on the plugin's changed notice the card looks again and, once checked, shows the counts, the legend, the passage and the rebuild coloured, and each judged word with its pronunciation, meaning, result and comes back later", async () => {
  const c = submitted(REBUILD, [checking]);
  await flush();
  const rebuild = c.$(".lh-dictogloss__side--rebuild")!;
  const rebuildText = rebuild.querySelector(".lh-dictogloss__text");
  const passage = c.$(".lh-dictogloss__side--passage")!;
  c.setReply(checked);
  for (const listener of c.listeners.notification) listener({ topic: "changed" });
  await flush();
  assert.equal(c.looks(), 2);
  assert.equal(c.$(".lh-dictogloss__state"), null, "Checking… goes");
  assert.ok(c.$(".lh-dictogloss__side--rebuild") === rebuild && rebuild.querySelector(".lh-dictogloss__text") === rebuildText, "checking keeps the rebuild in place");
  assert.ok(c.$(".lh-dictogloss__side--passage") === passage, "checking keeps the passage in place");
  const parts = [...c.container.querySelectorAll(".lh-dictogloss__side h3, .lh-dictogloss__counts, .lh-dictogloss__legend, .lh-dictogloss__words h3")];
  assert.deepEqual(parts.map(node => node.classList.contains("lh-dictogloss__legend") ? "legend" : node.textContent),
    ["Your rebuild", "1 right · 1 miss · 1 said another way", "legend", "The passage", "The judged words"]);
  assert.equal(c.$(".lh-dictogloss__counts")!.textContent, "1 right · 1 miss · 1 said another way");
  assert.deepEqual([...c.container.querySelectorAll(".lh-dictogloss__legend .lh-dictogloss__key")].map(node => [node.textContent, node.querySelector("[data-result]")!.getAttribute("data-result")]),
    [["Right", "right"], ["Right, with help", "helped"], ["Miss", "miss"], ["Said another way", "saidAnotherWay"], ["Didn't know", "didntKnow"]]);
  assert.deepEqual(c.marks(".lh-dictogloss__side--passage"), [["参观", "saidAnotherWay"], ["博物馆", "right"], ["香菜", "miss"]]);
  assert.deepEqual(c.marks(".lh-dictogloss__side--rebuild"), [["博物馆", "right"], ["香彩", "miss"]]);
  assert.equal(c.$(".lh-dictogloss__side--rebuild .lh-dictogloss__text")!.textContent, REBUILD.rebuild, "the rebuild as written");
  assert.equal(c.$(".lh-dictogloss__words h3")!.textContent, "The judged words");
  const rows = [...c.container.querySelectorAll(".lh-dictogloss__word")];
  assert.deepEqual(rows.map(row => [row.querySelector(".lh-dictogloss__wordline")!.textContent, row.querySelector(".lh-result")!.textContent, row.querySelector(".lh-result")!.getAttribute("data-result"), row.querySelector(".lh-result-later")?.textContent ?? null]), [
    ["博物馆 · bówùguǎn · museum", "Right", "right", null],
    ["参观 · cānguān · to visit", "Said another way", "saidAnotherWay", "参观 comes back later."],
    ["香菜 · xiāngcài · cilantro", "Miss", "miss", "香菜 comes back later."],
  ]);
  for (const listener of c.listeners.notification) listener({ topic: "changed" });
  await flush();
  assert.equal(c.looks(), 2, "a checked answer stops looking");
  c.dispose();
});

test("a right word wins a rebuild span it shares with another judged word, so the card agrees with the saved result", async () => {
  // The miss on 面 quotes 面包 from the rebuild, the same span as the right 面包.
  const bread = { status: "answered", rebuild: "我去商店买面包。", listens: 1 };
  const result = (order: "miss first" | "right first") => {
    const miss = { word: word("面", "miàn", "noodles", "miss", true), spans: [{ start: 5, end: 7 }] };
    const right = { word: word("面包", "miànbāo", "bread", "right", false), spans: [{ start: 5, end: 7 }] };
    const judged = order === "miss first" ? [miss, right] : [right, miss];
    return { answers: [{ submission: bread, state: "checked", passageSpans: [[], []], rebuildSpans: judged.map(j => j.spans), words: judged.map(j => j.word) }] };
  };
  for (const order of ["miss first", "right first"] as const) {
    const c = submitted(bread, [result(order)]);
    await flush();
    assert.deepEqual(c.marks(".lh-dictogloss__side--rebuild"), [["面包", "right"]], order);
    assert.equal(c.$(".lh-dictogloss__side--rebuild .lh-dictogloss__text")!.textContent, bread.rebuild);
    c.dispose();
  }
});

test("the card looks again on a settled turn of its own chat and after a reconnect, never on a turn of another chat, ignores a reply older than its latest look, and stops when it is gone", async () => {
  const c = submitted(REBUILD, [checking]);
  await flush();
  for (const listener of c.listeners.app) listener({ type: "turn-settled", chatId: "other" });
  await flush();
  assert.equal(c.looks(), 1, "another chat's turn: no new call");
  for (const listener of c.listeners.app) listener({ type: "turn-settled", chatId: "c1" });
  await flush();
  assert.equal(c.looks(), 2);
  for (const listener of c.listeners.resync) listener();
  await flush();
  assert.equal(c.looks(), 3);
  c.page.abort();
  c.dispose();
  assert.equal(c.listeners.notification.size + c.listeners.app.size + c.listeners.resync.size, 0, "every listener released");
  assert.equal(c.container.children.length, 0);

  // Two looks in flight: the older reply, settling last, does not undo the newer one.
  const document = newDocument();
  const container = document.createElement("div");
  const pending: ((value: unknown) => void)[] = [];
  let notify!: (event: { topic: string }) => void;
  mountDictoglossSubmitted(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, headerContainer: document.createElement("div"),
    input: { statement: "?", payload: { ...payload, modelSolution: PASSAGE } }, submission: REBUILD } as never,
  { ui: {} as never, load: async () => { throw new Error("x"); }, store: createPlaybackStore(), call: () => new Promise(done => pending.push(done)), onNotification: listener => { notify = listener; return () => {}; } });
  notify({ topic: "changed" });
  pending[1]!(checked);
  await flush();
  pending[0]!(checking);
  await flush();
  assert.equal(container.querySelector(".lh-dictogloss__counts")!.textContent, "1 right · 1 miss · 1 said another way", "the stale reply is ignored");
});

test("the card itself shows no colour before its answer is checked, nor on an answer not checked, whatever results and spans the reply carries", async () => {
  const early = { answers: [{ ...checked.answers[0], state: "checking" }] };
  const c = submitted(REBUILD, [early]);
  await flush();
  assert.equal(c.$(".lh-dictogloss__state")!.textContent, "Checking…");
  assert.deepEqual(c.marks(".lh-dictogloss__side--passage").map(([, result]) => result), ["checking", "checking", "checking"], "neutral marks");
  assert.deepEqual(c.marks(".lh-dictogloss__side--rebuild"), [], "no marks in the rebuild");
  assert.equal(c.$(".lh-dictogloss__counts"), null);
  assert.equal(c.$(".lh-dictogloss__words"), null);
  c.dispose();
  const unchecked = submitted(REBUILD, [{ answers: [{ ...checked.answers[0], state: "not_checked" }] }]);
  await flush();
  assert.equal(unchecked.$(".lh-dictogloss__state")!.textContent, "Not checked.");
  assert.deepEqual(unchecked.marks(".lh-dictogloss__side--passage").map(([, result]) => result), ["not_checked", "not_checked", "not_checked"]);
  assert.deepEqual(unchecked.marks(".lh-dictogloss__side--rebuild"), []);
  assert.equal(unchecked.$(".lh-dictogloss__words"), null);
  unchecked.dispose();
});

test("a look that fails changes nothing on the card, so the checked result an earlier look brought stays", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  const pending: { done(value: unknown): void; fail(error: unknown): void }[] = [];
  let notify!: (event: { topic: string }) => void;
  mountDictoglossSubmitted(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, headerContainer: document.createElement("div"),
    input: { statement: "?", payload: { ...payload, modelSolution: PASSAGE } }, submission: REBUILD } as never,
  { ui: {} as never, load: async () => { throw new Error("x"); }, store: createPlaybackStore(), call: () => new Promise((done, fail) => pending.push({ done, fail })),
    onNotification: listener => { notify = listener; return () => {}; } });
  notify({ topic: "changed" });
  pending[0]!.done(checked);
  pending[1]!.fail(new Error("backend restarting"));
  await flush();
  assert.equal(container.querySelector(".lh-dictogloss__state"), null, "no Checking…");
  assert.equal(container.querySelector(".lh-dictogloss__counts")!.textContent, "1 right · 1 miss · 1 said another way");
  // The newer look failing first, the older reply still shows.
  const again = document.createElement("div");
  const later: typeof pending = [];
  mountDictoglossSubmitted(again, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, headerContainer: document.createElement("div"),
    input: { statement: "?", payload: { ...payload, modelSolution: PASSAGE } }, submission: REBUILD } as never,
  { ui: {} as never, load: async () => { throw new Error("x"); }, store: createPlaybackStore(), call: () => new Promise((done, fail) => later.push({ done, fail })),
    onNotification: listener => { notify = listener; return () => {}; } });
  notify({ topic: "changed" });
  later[1]!.fail(new Error("backend restarting"));
  await flush();
  later[0]!.done(checked);
  await flush();
  assert.equal(again.querySelector(".lh-dictogloss__counts")!.textContent, "1 right · 1 miss · 1 said another way");
});

test("a skipped batch's card says Not checked., shows the passage and the rebuild, and no colours", async () => {
  const notChecked = { answers: [{ ...checking.answers[0], state: "not_checked", words: checking.answers[0]!.words.map(w => ({ ...w, result: "not_checked" })) }] };
  const c = submitted(REBUILD, [notChecked]);
  await flush();
  assert.equal(c.$(".lh-dictogloss__state")!.textContent, "Not checked.");
  assert.equal(c.$(".lh-dictogloss__state [data-result]")!.getAttribute("data-result"), "not_checked");
  assert.deepEqual(c.marks(".lh-dictogloss__side--passage").map(([, result]) => result), ["not_checked", "not_checked", "not_checked"], "no colours");
  assert.equal(c.$(".lh-dictogloss__counts"), null);
  assert.equal(c.$(".lh-dictogloss__words"), null);
  assert.equal(c.$(".lh-result-later"), null, "nothing comes back");
  c.dispose();
});

test("\"I don't know\" shows Didn't know at once with no Checking…, then every judged word as Didn't know with comes back later", async () => {
  const dontKnow = { status: "answered", dontKnow: true, listens: 2 };
  const reply = { answers: [{ submission: dontKnow, state: "checked", passageSpans: SPANS,
    words: [word("博物馆", "bówùguǎn", "museum", "didntKnow", true), word("参观", "cānguān", "to visit", "didntKnow", true), word("香菜", "xiāngcài", "cilantro", "didntKnow", true)] }] };
  const c = submitted(dontKnow, [reply]);
  assert.ok(!c.container.textContent!.includes("Checking…"), "no Checking…");
  assert.equal(c.$(".lh-dictogloss__state [data-result]")!.getAttribute("data-result"), "didntKnow");
  assert.equal(c.$(".lh-dictogloss__side--rebuild .lh-dictogloss__text")!.textContent, "I don't know");
  await flush();
  assert.equal(c.$(".lh-dictogloss__counts")!.textContent, "3 didn't know");
  assert.deepEqual(c.marks(".lh-dictogloss__side--passage").map(([, result]) => result), ["didntKnow", "didntKnow", "didntKnow"]);
  assert.deepEqual([...c.container.querySelectorAll(".lh-result-later")].map(node => node.textContent), ["博物馆 comes back later.", "参观 comes back later.", "香菜 comes back later."]);
  c.dispose();
});

test("the card takes the first answer equal to its own submission, and keeps Checking… while none is", async () => {
  const other = { ...checked.answers[0], submission: { status: "answered", rebuild: "别的。", listens: 2 } };
  const c = submitted(REBUILD, [{ answers: [other, checking.answers[0]] }]);
  await flush();
  assert.equal(c.$(".lh-dictogloss__state")!.textContent, "Checking…", "its own entry is the second one");
  c.dispose();
  const none = submitted(REBUILD, [{ answers: [] }]);
  await flush();
  assert.equal(none.$(".lh-dictogloss__state")!.textContent, "Checking…");
  none.dispose();
});

test("counts: the results that occur, in a fixed order, one miss or several misses", () => {
  assert.equal(DICTOGLOSS_CARD_TEXT.counts({ right: 2, helped: 1, miss: 1, saidAnotherWay: 0, didntKnow: 0 }), "2 right · 1 right, with help · 1 miss");
  assert.equal(DICTOGLOSS_CARD_TEXT.counts({ right: 0, helped: 0, miss: 3, saidAnotherWay: 1, didntKnow: 2 }), "3 misses · 1 said another way · 2 didn't know");
});

test("Show text and audio unavailable stay a badge and a note, with no passage and no result", async () => {
  const shown = submitted({ status: "text_shown", listens: 1 });
  assert.equal(shown.container.textContent, "The text was shown. Nothing was saved.");
  const silent = submitted({ status: "audio_unavailable" });
  assert.equal(silent.container.textContent, "Audio was unavailable. Nothing was saved.");
  assert.equal(silent.container.querySelector("[data-testid=listening-audio]"), null, "no replay");
  await flush();
  assert.deepEqual([...shown.badges, ...silent.badges], ["text shown", "audio unavailable"]);
  assert.equal(shown.looks() + silent.looks(), 0, "nothing to look up");
  shown.dispose(); silent.dispose();
});

const rebuild = (counter: ReturnType<typeof createListenCounter>) => dictoglossSubmissionProblems({ status: "answered", rebuild: "我们", listens: counter.heard("p1") });
const NOT_YET = ["Write your rebuild after the second listen."];
const boxOf = (c: ReturnType<typeof card>) => c.$("textarea") as HTMLTextAreaElement;
const playOf = (c: ReturnType<typeof card>) => c.container.querySelector<HTMLButtonElement>(".lh-dictogloss__play")!;
const settle = async () => { for (let i = 0; i < 3; i++) await flush(); };
/** A promise and its release, for a backend reply that is still out. */
const held = () => { let release!: () => void; const reply = new Promise<void>(done => { release = done; }); return { reply, release }; };

test("a card mounted again while a listen is being spent shows it as loading, and offers it again when it was heard by nobody", async () => {
  const store = createPlaybackStore(), counter = oneListen(), permit = held();
  const first = card({ store, counter, replying: permit.reply });
  await flush();
  first.button("Play again")!.click();
  await flush();
  first.handle.dispose();
  const again = card({ store, counter });
  await settle();
  assert.equal(boxOf(again).disabled, true);
  assert.equal(again.$(".lh-dictogloss__status").textContent, DICTOGLOSS_CARD_TEXT.otherStarting);
  permit.release();
  await settle();
  assert.equal(first.plays(), 0);
  assert.equal(counter.used("p1"), 1, "given back");
  assert.equal(playOf(again).disabled, false);
  assert.equal(boxOf(again).disabled, true, "with no rebuild before it");
  playOf(again).click();
  await settle();
  assert.equal(again.plays(), 1);
  again.handle.dispose();
});

for (const before of ["mounted after the press", "mounted before it, then pressing Play"] as const) {
  test(`a second window ${before} opens no rebuild while the other's listen is starting, however often it asks`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const counter = oneListen(), permit = held();
    const first = card({ counter, replying: permit.reply });
    const early = before === "mounted after the press" ? undefined : card({ counter });
    await flush();
    first.button("Play again")!.click();
    await settle();
    const second = early ?? card({ counter });
    await settle();
    if (early) { playOf(early).click(); await settle(); }
    for (let i = 0; i < 2; i++) {
      assert.equal(boxOf(second).disabled, true);
      assert.equal(second.$(".lh-dictogloss__status").textContent, DICTOGLOSS_CARD_TEXT.otherStarting);
      t.mock.timers.tick(5000);
      await settle();
    }
    assert.deepEqual(rebuild(counter), NOT_YET, "the backend takes none either");
    permit.release();
    await settle();
    assert.equal(first.plays(), 1);
    assert.equal(boxOf(second).disabled, false, "the box opens once that listen has started");
    assert.deepEqual(rebuild(counter), []);
    first.handle.dispose();
    second.handle.dispose();
  });
}

test("a listen that started and then broke off is offered again in every open window, and none keeps a rebuild open", async () => {
  const counter = oneListen();
  const first = card({ counter });
  const early = card({ counter });
  await flush();
  first.button("Play again")!.click();
  await settle();
  const late = card({ counter });
  await settle();
  assert.deepEqual([early, late].map(c => boxOf(c).disabled), [false, false]);
  first.media().onerror!.call(first.media() as never, new Event("error") as never);
  await settle();
  assert.equal(counter.used("p1"), 1);
  assert.deepEqual(rebuild(counter), NOT_YET);
  for (const c of [first, early, late]) {
    assert.equal(boxOf(c).disabled, true);
    assert.equal(playOf(c).disabled, false, "the listen is left");
  }
  for (const c of [first, early, late]) c.handle.dispose();
});

test("a listen whose reply is held for half a minute is given back: it opens no rebuild anywhere and never plays", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const counter = createListenCounter();
  playOne(counter);
  const permit = held();
  const first = card({ counter, replying: permit.reply });
  await flush();
  first.button("Play again")!.click();
  await settle();
  const second = card({ counter });
  await settle();
  t.mock.timers.tick(30_000);
  await settle();
  assert.deepEqual(rebuild(counter), NOT_YET, "nothing was heard");
  assert.equal(boxOf(second).disabled, true);
  assert.equal(playOf(second).disabled, false, "the other window gets the listen");
  permit.release();
  await settle();
  assert.equal(first.plays(), 0, "a released listen is not played");
  assert.equal(first.$(".lh-dictogloss__status").textContent, "Audio could not start. Press Play to try again.");
  assert.equal(counter.used("p1"), 1);
  playOf(second).click();
  await settle();
  assert.equal(second.plays(), 1);
  assert.deepEqual(rebuild(counter), []);
  first.handle.dispose();
  second.handle.dispose();
});

test("audio that takes too long to start is given up: it counts no listen, and the other window gets the slot", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const counter = oneListen(), starting = held();
  const first = card({ counter, playing: starting.reply });
  const second = card({ counter });
  await flush();
  first.button("Play again")!.click();
  await settle();
  const media = first.media();
  t.mock.timers.tick(20_000);
  await settle();
  assert.equal(media.pauses > 0, true, "stopped before it started");
  assert.equal(first.$(".lh-dictogloss__status").textContent, "Audio could not start. Press Play to try again.");
  assert.equal(counter.used("p1"), 1, "given back");
  playOf(second).click();
  await settle();
  assert.equal(second.plays(), 1);
  starting.release();
  await settle();
  assert.equal(counter.heard("p1"), 2, "the late start adds nothing");
  assert.equal(first.calls.filter(call => call.operation === "dictogloss-started").length, 0);
  first.handle.dispose();
  second.handle.dispose();
});

test("audio whose start reaches the backend after the listen was released is stopped", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const counter = oneListen(), report = held();
  const c = card({ counter, starting: report.reply });
  await flush();
  c.button("Play again")!.click();
  await settle();
  const media = c.media();
  t.mock.timers.tick(30_000);
  report.release();
  await settle();
  assert.equal(counter.heard("p1"), 1);
  assert.equal(media.pauses > 0, true);
  assert.equal(c.$(".lh-dictogloss__status").textContent, "Audio could not start. Press Play to try again.");
  assert.equal(boxOf(c).disabled, true);
  c.handle.dispose();
});

test("an earlier press answered after a later one has started gives back its own listen, so an audio error gives back the later one", async () => {
  const counter = createListenCounter(), permit = held(), store = createPlaybackStore();
  const options: Parameters<typeof card>[0] = { counter, store, replying: permit.reply };
  const c = card(options);
  await flush();
  c.button("Play")!.click();
  await settle();
  store.claimPlayback(() => false);
  options.replying = undefined;
  await settle();
  playOf(c).click();
  await settle();
  assert.equal(counter.heard("p1"), 1);
  permit.release();
  await settle();
  assert.deepEqual([counter.used("p1"), counter.heard("p1")], [1, 1], "the earlier listen went back");
  c.media().onerror!.call(c.media() as never, new Event("error") as never);
  await settle();
  assert.deepEqual([counter.used("p1"), counter.heard("p1")], [0, 0], "and so did the one that broke off");
  assert.equal(c.calls.filter(call => call.operation === "dictogloss-unlisten").length, 2);
  assert.deepEqual(c.calls.filter(call => call.operation === "dictogloss-unlisten").map(call => (call.input as { listen: number }).listen), [1, 2]);
  c.handle.dispose();
});

test("a listen not reported as started within half a minute is released, and only the listen named is started or given back", () => {
  let now = 0;
  const counter = createListenCounter(() => now);
  const lost = counter.spend("p1");
  assert.deepEqual([counter.used("p1"), counter.heard("p1"), counter.pending("p1")], [1, 0, true]);
  now = 30_000;
  assert.deepEqual([counter.used("p1"), counter.heard("p1"), counter.pending("p1")], [0, 0, false]);
  const first = counter.spend("p1"), second = counter.spend("p1");
  assert.equal(counter.start("p1", lost), false, "a released listen does not come back, its slot taken or not");
  assert.equal(counter.start("p1", first), true);
  counter.giveBack("p1", lost);
  assert.deepEqual([counter.used("p1"), counter.heard("p1")], [2, 1], "a released listen takes no other with it");
  counter.giveBack("p1", second);
  assert.deepEqual([counter.used("p1"), counter.heard("p1")], [1, 1]);
});
