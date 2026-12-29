import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginActionContext, PluginActionPlacement, PluginSelection } from "learnharness-plugin-api";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";
import type { PlayerMedia } from "../../src/speech/player.ts";
import { createReadAloud, type ReadAloudDeps } from "../../src/speech/read-aloud.ts";

const AUDIO = { mimeType: "audio/mpeg", audioBase64: Buffer.from([0xff, 0xfb, 1]).toString("base64"), cache: "miss" };
const READY = { ready: true, model: { id: "eleven_flash_v2_5", label: "Flash v2.5", maxTextLength: 3, languages: ["en"] } };
const TOP_BAR = { placement: "top-bar", surface: "session", sessionId: "s", kind: "teaching" } as unknown as PluginActionContext;

function selection(text: string, signal = new AbortController().signal): PluginSelection {
  return Object.freeze({ text, source: { kind: "message" as const, messageId: "m1" }, selector: { start: 0, end: text.length, prefix: "", suffix: "" }, sessionId: "s", kind: "teaching",
    surfaceTarget: Object.freeze({}) as PluginSelection["surfaceTarget"], signal });
}

/** A fake frontend: get-status answers with `status`, synthesize with AUDIO. */
function harness(status: unknown = READY, options: { synthesize?: (input: unknown) => Promise<unknown>; playFails?: boolean } = {}) {
  const store = createPlaybackStore();
  const calls: { method: string; input: unknown }[] = [];
  const media: (PlayerMedia & { paused: boolean })[] = [];
  const listeners = new Set<(event: { topic: string; data?: unknown }) => void>();
  let settingsOpened = 0;
  const placements = new Set<PluginActionPlacement>();
  const placementChanges: string[] = [];
  const deps: ReadAloudDeps = {
    call: async (method, input) => {
      calls.push({ method, input });
      if (method === "get-status") { if (status instanceof Error) throw status; return status; }
      if (method === "synthesize") return options.synthesize ? options.synthesize(input) : AUDIO;
      throw new Error(`unexpected ${method}`);
    },
    onNotification: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    openSettings: () => { settingsOpened++; },
    placeAction: placement => {
      placements.add(placement);
      placementChanges.push("placed");
      return () => { placements.delete(placement); placementChanges.push("removed"); };
    },
    slot: store,
    audio: () => {
      const element = { src: "", currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, paused: true,
        play: async () => { if (options.playFails) throw new Error("NotAllowedError"); element.paused = false; }, pause: () => { element.paused = true; }, load: () => {} } as PlayerMedia & { paused: boolean };
      media.push(element);
      return element;
    },
    createURL: () => "blob:test",
    revokeURL: () => {},
  };
  const readAloud = createReadAloud(deps);
  return {
    readAloud, store, calls, media,
    notify: (data: unknown) => { for (const listener of [...listeners]) listener({ topic: "status-changed", data }); },
    end: (index: number) => media[index]!.onended!.call(media[index] as unknown as HTMLAudioElement, new Event("ended")),
    stopDisabled: () => { const { disabled } = readAloud.stopAction; return typeof disabled === "function" ? disabled(TOP_BAR) : disabled === true; },
    syntheses: () => calls.filter(call => call.method === "synthesize").map(call => call.input),
    settingsOpened: () => settingsOpened,
    placements, placementChanges,
    listeners,
  };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test("the selection button and the top-bar Stop reading use the agreed names", () => {
  const { readAloud } = harness();
  assert.equal(readAloud.selectionAction.id, "read-aloud");
  assert.equal(readAloud.selectionAction.name, "Read aloud");
  assert.equal(readAloud.selectionAction.ariaLabel, "Read the selection aloud");
  assert.match(readAloud.selectionAction.icon ?? "", /^<svg /);
  assert.equal(readAloud.stopAction.id, "stop-reading");
  assert.equal(readAloud.stopAction.name, "Stop reading");
});

test("a selection longer than the saved model's limit, in code points, asks to shorten it", async () => {
  const h = harness();
  const label = (text: string) => h.readAloud.selectionAction.disabledLabel!(selection(text));
  assert.equal(label("abcd"), null, "no limit is known before the status arrives");
  await settle();
  assert.equal(label("abc"), null);
  assert.equal(label("𠮷𠮷𠮷"), null, "three code points (six UTF-16 units) fit a limit of 3");
  assert.equal(label("abcd"), "Shorten selection");
  assert.equal(label("𠮷𠮷𠮷𠮷"), "Shorten selection");
  h.notify({ ...READY, model: { ...READY.model, maxTextLength: 10 } });
  assert.equal(label("abcd"), null, "status-changed updates the limit");
});

test("the length counts the text as the backend checks it: layout whitespace collapsed and trimmed", async () => {
  const h = harness();
  await settle();
  const label = (text: string) => h.readAloud.selectionAction.disabledLabel!(selection(text));
  assert.equal(label("  a \n\t b\r\n"), null, "counts as \"a b\", three code points");
  assert.equal(label("a  b c"), "Shorten selection", "counts as \"a b c\", five code points");
});

test("not set up beats too long: the button stays Read aloud and opens Language Learning settings", async () => {
  const h = harness({ ready: false, model: READY.model });
  await settle();
  assert.equal(h.readAloud.selectionAction.disabledLabel!(selection("abcdef")), null);
  await h.readAloud.selectionAction.run(selection("abcdef"));
  assert.equal(h.settingsOpened(), 1);
  assert.deepEqual(h.syntheses(), []);
  h.notify(READY);
  assert.equal(h.readAloud.selectionAction.disabledLabel!(selection("abcdef")), "Shorten selection", "once ready, the limit applies");
});

test("not set up: the click opens Language Learning settings and synthesizes nothing", async () => {
  const h = harness({ ready: false, model: READY.model });
  await h.readAloud.selectionAction.run(selection("hi"));
  assert.equal(h.settingsOpened(), 1);
  assert.deepEqual(h.syntheses(), []);
  h.notify(READY);
  await h.readAloud.selectionAction.run(selection("hi"));
  assert.equal(h.settingsOpened(), 1);
  assert.equal(h.syntheses().length, 1);
});

test("a status that can't be read counts as not set up", async () => {
  const h = harness(new Error("backend down"));
  await h.readAloud.selectionAction.run(selection("hi"));
  assert.equal(h.settingsOpened(), 1);
  assert.deepEqual(h.syntheses(), []);
});

test("ready: the selected text is sent without a language and plays at 1×", async () => {
  const h = harness();
  await h.readAloud.selectionAction.run(selection("你好 means hello"));
  assert.deepEqual(h.syntheses(), [{ text: "你好 means hello" }]);
  assert.equal(h.media.length, 1);
  assert.equal(h.media[0]!.playbackRate, 1);
  assert.equal(h.media[0]!.paused, false);
});

test("Stop reading is placed only while read-aloud audio loads or plays", async () => {
  const h = harness();
  await settle();
  assert.equal(h.placements.size, 0, "an idle session has no Stop reading button");
  await h.readAloud.selectionAction.run(selection("hi"));
  assert.deepEqual([...h.placements], [{ id: "stop-reading-top-bar", actionId: "stop-reading", location: "top-bar", sessions: ["teaching", "practice"] }]);
  assert.equal(h.stopDisabled(), false);
  assert.deepEqual(h.placementChanges, ["placed"], "loading then playing keeps the same placement");
  await h.readAloud.stopAction.run(TOP_BAR);
  assert.equal(h.media[0]!.paused, true);
  assert.equal(h.placements.size, 0, "Stop removes the button again");
  await h.readAloud.selectionAction.run(selection("hi"));
  assert.equal(h.placements.size, 1);
  h.end(1);
  await settle();
  assert.equal(h.placements.size, 0, "a natural end also removes it");
  assert.deepEqual(h.placementChanges, ["placed", "removed", "placed", "removed"]);
});

test("Stop reading while the clip loads cancels the read, so it never plays", async () => {
  let deliver!: (value: unknown) => void;
  const h = harness(READY, { synthesize: () => new Promise(resolve => { deliver = resolve; }) });
  await settle();
  const read = h.readAloud.selectionAction.run(selection("hi"));
  await settle();
  assert.equal(h.stopDisabled(), false, "enabled while loading");
  assert.equal(h.placements.size, 1, "entering loading places the action");
  await h.readAloud.stopAction.run(TOP_BAR);
  assert.equal(h.placements.size, 0, "leaving loading removes it again");
  deliver(AUDIO);
  await read;
  assert.equal(h.media.length, 0, "the late clip never plays");
  assert.deepEqual(h.placementChanges, ["placed", "removed"], "the late response never places it again");
});

test("a second read stops the first; question audio stops read aloud too", async () => {
  const h = harness();
  await h.readAloud.selectionAction.run(selection("one"));
  const staleEnd = h.media[0]!.onended!;
  await h.readAloud.selectionAction.run(selection("two"));
  assert.deepEqual(h.syntheses(), [{ text: "one" }, { text: "two" }]);
  assert.equal(h.media[0]!.paused, true, "the first read stopped");
  assert.equal(h.media[0]!.src, "", "and released its audio");
  assert.equal(h.media[1]!.paused, false);
  assert.equal(h.stopDisabled(), false);
  staleEnd.call(h.media[0] as unknown as HTMLAudioElement, new Event("ended"));
  assert.equal(h.stopDisabled(), false, "a stale end of the first read changes nothing");
  // A question player claims the same one-player-per-window slot.
  h.store.claimPlayback(() => true);
  assert.equal(h.media[1]!.paused, true);
  assert.equal(h.stopDisabled(), true);
});

test("a read whose audio fails rejects with the readable message, for the plugin error report", async () => {
  const h = harness(READY, { synthesize: async () => { throw new Error("ElevenLabs is rate-limiting requests. Wait a moment and try again."); } });
  await assert.rejects(Promise.resolve(h.readAloud.selectionAction.run(selection("hi"))), /rate-limiting/);
  assert.equal(h.stopDisabled(), true);
});

test("a read whose audio can't start asks to select the text again, not to press Play", async () => {
  const h = harness(READY, { playFails: true });
  await assert.rejects(Promise.resolve(h.readAloud.selectionAction.run(selection("hi"))), { message: "Audio could not start. Select the text and try again." });
  assert.equal(h.stopDisabled(), true);
});

test("dispose stops reading and stops listening for status changes", async () => {
  const h = harness();
  await h.readAloud.selectionAction.run(selection("hi"));
  h.readAloud.dispose();
  assert.equal(h.media[0]!.paused, true);
  assert.equal(h.listeners.size, 0);
  assert.equal(h.placements.size, 0, "dispose removes Stop reading immediately");
  assert.equal(h.store.stopPlayback(), false, "the slot is released");
});

test("a read still waiting for the saved settings goes nowhere once its page or the plugin is gone", async () => {
  for (const [status, leave] of [[READY, "page"], [READY, "plugin"], [{ ready: false }, "page"]] as const) {
    let answer!: (value: unknown) => void;
    const h = harness(new Promise(resolve => { answer = resolve; }));
    const page = new AbortController();
    const reading = h.readAloud.selectionAction.run(selection("abc", page.signal));
    if (leave === "page") page.abort(); else h.readAloud.dispose();
    answer(status);
    await reading;
    assert.deepEqual(h.syntheses(), [], "no text is sent");
    assert.equal(h.settingsOpened(), 0);
  }
});

test("audio that arrives after the learner left the page doesn't start; a reading already playing goes on", async () => {
  let answer!: (value: unknown) => void;
  const h = harness(READY, { synthesize: () => new Promise(resolve => { answer = resolve; }) });
  const page = new AbortController();
  const reading = h.readAloud.selectionAction.run(selection("abc", page.signal));
  await settle();
  page.abort();
  answer(AUDIO);
  await reading;
  assert.equal(h.media.filter(media => !media.paused).length, 0);
  assert.equal(h.stopDisabled(), true);

  const next = new AbortController();
  const playing = h.readAloud.selectionAction.run(selection("abc", next.signal));
  await settle();
  answer(AUDIO);
  await playing;
  next.abort();
  assert.equal(h.media.filter(media => !media.paused).length, 1);
});
