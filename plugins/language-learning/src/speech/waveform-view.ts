/** The full player's waveform and time. Each loaded clip is decoded once for its bars, which fill as it plays; where
 * the browser can't decode it, a plain progress line stands in. Before a clip loads, empty bars reserve its space. */
import type { PcmAudio } from "./dialogue-audio.ts";
import type { PlaybackRate } from "./engine/limits.ts";
import { clock } from "./audio-control-state.ts";
import { pcmDuration, WAVEFORM_BARS, waveformBars } from "./waveform.ts";

export interface WaveformDeps {
  /** Decodes a clip for its bars; undefined (or a throw) where the browser can't. */
  decode(blob: Blob): Promise<PcmAudio | undefined>;
  /** Calls `tick` often while audio plays; returns a cancel function. */
  watch(tick: () => void): () => void;
  observeWidth?(element: HTMLElement, resized: (width: number) => void): () => void;
  /** Where playback is in the loaded clip, in seconds of audio. */
  position(): { time: number; duration: number | undefined } | undefined;
  /** The speed the time is counted at. */
  rate(): PlaybackRate;
  /** Optional pointer-only seeking; ask again on the click so the player enforces its current gate. */
  seek?: { available(): boolean; to(seconds: number, duration: number): void };
  /** Reports the progress for a read-only accessible progress bar. */
  progress?(fraction: number): void;
}

// One nominal 2px bar and 2px gap. Keep a small peak envelope so resizing does not re-decode or retain PCM.
const ENVELOPE_BARS = 1024;
const barsForWidth = (width: number) => Math.max(1, Math.floor((width + 2) / 4));

export function mountWaveform(document: Document, wave: HTMLElement, time: HTMLElement, deps: WaveformDeps) {
  /** The last requested blob, weakly held to deduplicate decodes without keeping saved audio alive. */
  let latest: WeakRef<Blob> | undefined;
  /** Keep the last drawn waveform visible while its replacement decodes. */
  let shape: { envelope?: Float32Array; duration?: number; failed?: boolean } | undefined;
  let count = wave.clientWidth > 0 ? barsForWidth(wave.clientWidth) : WAVEFORM_BARS;
  let drawn: "empty" | "bars" | "line" | undefined;
  let fills: HTMLElement[] = [];
  let unwatch: (() => void) | undefined;
  let disposed = false;

  const drawWave = () => {
    const envelope = shape?.envelope;
    const mode = envelope ? "bars" : shape?.failed ? "line" : "empty";
    if (mode === drawn) return;
    drawn = mode;
    wave.dataset.mode = mode;
    fills = [];
    if (mode !== "line") {
      const bars = envelope ? waveformBars({ channels: [envelope], sampleRate: 1 }, count) : Array<number>(count).fill(0.35);
      wave.replaceChildren(...bars.map(value => {
        const bar = document.createElement("i");
        bar.style.height = `${Math.max(8, Math.round(value * 100))}%`;
        fills.push(bar);
        return bar;
      }));
    } else {
      const track = document.createElement("span");
      track.className = "lh-player__track";
      const fill = document.createElement("span");
      fill.className = "lh-player__fill";
      track.append(fill);
      fills = [fill];
      wave.replaceChildren(track);
    }
  };
  /** The fill and the time, from where the media is now. */
  const drawProgress = () => {
    const at = deps.position();
    const duration = at?.duration ?? shape?.duration;
    const progress = at && duration ? Math.min(1, Math.max(0, at.time / duration)) : 0;
    if (duration && deps.seek?.available()) wave.dataset.seekable = "true"; else delete wave.dataset.seekable;
    deps.progress?.(progress);
    if (drawn === "bars") fills.forEach((bar, index) => { if ((index + 0.5) / fills.length <= progress) bar.dataset.on = "true"; else delete bar.dataset.on; });
    else if (drawn === "line") fills[0]!.style.width = `${(progress * 100).toFixed(2)}%`;
    const rate = deps.rate();
    time.textContent = duration ? `${clock((at?.time ?? 0) / rate)} / ${clock(Math.round(duration / rate))}` : "";
  };

  const click = (event: MouseEvent) => {
    const duration = deps.position()?.duration ?? shape?.duration;
    if (!duration || !deps.seek?.available()) return;
    const rect = wave.getBoundingClientRect();
    if (rect.width <= 0) return;
    deps.seek.to((event.clientX - rect.left) / rect.width * duration, duration);
    drawProgress();
  };
  if (deps.seek) wave.addEventListener("click", click);
  const unobserve = deps.observeWidth?.(wave, width => {
    if (disposed || !Number.isFinite(width) || width <= 0) return;
    const next = barsForWidth(width);
    if (next === count) return;
    count = next;
    if (!drawn || drawn === "line") return;
    drawn = undefined;
    drawWave();
    drawProgress();
  });

  return {
    /** A saved preview or playable clip arrived: decode it unless it is the one already requested. */
    clipLoaded(blob: Blob) {
      if (latest?.deref() === blob) return;
      const request = latest = new WeakRef(blob);
      const settle = (pcm: PcmAudio | undefined) => {
        if (disposed || latest !== request) return;
        shape = pcm && pcm.channels.length && (pcm.channels[0]?.length ?? 0) > 0
          ? { envelope: Float32Array.from(waveformBars(pcm, ENVELOPE_BARS)), duration: pcmDuration(pcm) } : { failed: true };
        drawn = undefined; // The bars can change even when their display mode stays the same.
        drawWave();
        drawProgress();
      };
      let decoding: Promise<PcmAudio | undefined>;
      try { decoding = deps.decode(blob); } catch { decoding = Promise.resolve(undefined); }
      decoding.then(settle, () => settle(undefined));
    },
    draw() { drawWave(); drawProgress(); },
    /** Redraws the progress often while audio plays, and stops when it doesn't. */
    follow(playing: boolean) {
      if (playing && !unwatch) unwatch = deps.watch(drawProgress);
      else if (!playing && unwatch) { unwatch(); unwatch = undefined; }
    },
    /** Stops following; a decode that settles later draws nothing. */
    dispose() { disposed = true; wave.removeEventListener("click", click); unobserve?.(); unwatch?.(); unwatch = undefined; },
  };
}
