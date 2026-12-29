/** Fakes for the audio control's tests: a linkedom page, a recording audio element per clip, and the parts of a
 * mounted player read back from the DOM. */
import assert from "node:assert/strict";
import type { PlayerEnvironment } from "../../src/speech/audio-control.ts";
import type { PcmAudio } from "../../src/speech/dialogue-audio.ts";
import type { LoadedAudio, PlayerMedia } from "../../src/speech/player.ts";
import { newDocument } from "../repository/words-dom.ts";

export const document = newDocument();
export const Event = document.defaultView!.Event;
export const click = (node: Element | null) => { assert.ok(node, "the button exists"); node.dispatchEvent(new Event("click")); };
export function seekAt(wave: HTMLElement, fraction: number) {
  wave.getBoundingClientRect = () => ({ left: 10, width: 100 }) as DOMRect;
  const event = new Event("click");
  Object.defineProperty(event, "clientX", { value: 10 + fraction * 100 });
  wave.dispatchEvent(event);
}
export const clip = (): LoadedAudio => ({ blob: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mpeg" }) });
/** Two seconds at 8 samples a second: loud, then quiet. */
const pcm = (): PcmAudio => ({ sampleRate: 8, channels: [Float32Array.from([1, 0.5, 1, 0.5, 1, 0.5, 1, 0.5, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1])] });

type FakeMedia = PlayerMedia & { duration: number; plays: number };
export function environment(decode: PlayerEnvironment["decode"] = async () => pcm()) {
  const medias: FakeMedia[] = [];
  let tick: (() => void) | undefined;
  const env: PlayerEnvironment = {
    audio: () => {
      const media: FakeMedia = { src: "", currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, duration: 2, plays: 0,
        play: async () => { media.plays++; }, pause: () => {}, load: () => {} };
      medias.push(media);
      return media;
    },
    createURL: () => "blob:test", revokeURL() {}, decode,
    watch: next => { tick = next; return () => { if (tick === next) tick = undefined; }; },
  };
  return { env, medias, tick: () => tick?.(), watching: () => tick !== undefined, end: () => medias.at(-1)!.onended!.call(medias.at(-1) as unknown as HTMLAudioElement, new Event("ended")) };
}
export function counted(load: () => Promise<LoadedAudio> = async () => clip()) {
  let calls = 0;
  return { load: async () => { calls++; return load(); }, calls: () => calls };
}
export const parts = (root: HTMLElement) => ({
  play: root.querySelector("[data-testid=listening-play]") as HTMLButtonElement,
  normal: root.querySelector("[data-testid=listening-rate-normal]") as HTMLButtonElement,
  slow: root.querySelector("[data-testid=listening-slow]") as HTMLButtonElement,
  wave: root.querySelector(".lh-player__wave") as HTMLElement,
  time: root.querySelector(".lh-player__time")!.textContent,
  status: root.querySelector(".lh-player__status [role=status]")!.textContent,
  hint: root.querySelector(".lh-player__hint:not([data-reserved])")?.textContent ?? "",
  tone: root.querySelector(".lh-player__status [role=status]")!.getAttribute("data-tone"),
  lit: root.querySelectorAll(".lh-player__wave i[data-on=true]").length,
  bars: root.querySelectorAll(".lh-player__wave i").length,
  continueShown: !(root.querySelector("[data-testid=listening-continue]") as HTMLElement).hidden,
  regenerateShown: !(root.querySelector(".lh-listening-regenerate") as HTMLElement).hidden,
});
