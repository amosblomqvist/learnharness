/** The full player's waveform and time. Each loaded clip is decoded once for its bars, which fill as it plays; where
 * the browser can't decode it, a plain progress line stands in. Before a clip loads the wave is a flat line. */
import type { PcmAudio } from "./dialogue-audio.ts";
import type { PlaybackRate } from "./engine/limits.ts";
import type { LoadedAudio } from "./player.ts";
import { clock } from "./audio-control-state.ts";
import { pcmDuration, waveformBars } from "./waveform.ts";

export interface WaveformDeps {
  /** Decodes a clip for its bars; undefined (or a throw) where the browser can't. */
  decode(blob: Blob): Promise<PcmAudio | undefined>;
  /** Calls `tick` often while audio plays; returns a cancel function. */
  watch(tick: () => void): () => void;
  /** Where playback is in the loaded clip, in seconds of audio. */
  position(): { time: number; duration: number | undefined } | undefined;
  /** The speed the time is counted at. */
  rate(): PlaybackRate;
}

export function mountWaveform(document: Document, wave: HTMLElement, time: HTMLElement, deps: WaveformDeps) {
  /** The clip being played: undefined until one loads; bars once decoded; failed where the browser can't decode it. */
  let shape: { blob: Blob; bars?: number[]; duration?: number; failed?: boolean } | undefined;
  let drawn: "flat" | "bars" | "line" | undefined;
  let fills: HTMLElement[] = [];
  let unwatch: (() => void) | undefined;
  let disposed = false;

  const drawWave = () => {
    const mode = shape?.bars ? "bars" : shape?.failed ? "line" : "flat";
    if (mode === drawn) return;
    drawn = mode;
    wave.dataset.mode = mode;
    fills = [];
    if (mode === "bars") {
      wave.replaceChildren(...shape!.bars!.map(value => {
        const bar = document.createElement("i");
        bar.style.height = `${Math.max(8, Math.round(value * 100))}%`;
        fills.push(bar);
        return bar;
      }));
    } else if (mode === "line") {
      const track = document.createElement("span");
      track.className = "lh-player__track";
      const fill = document.createElement("span");
      fill.className = "lh-player__fill";
      track.append(fill);
      fills = [fill];
      wave.replaceChildren(track);
    } else {
      const line = document.createElement("span");
      line.className = "lh-player__flat";
      wave.replaceChildren(line);
    }
  };
  /** The fill and the time, from where the media is now. */
  const drawProgress = () => {
    const at = deps.position();
    const duration = at?.duration ?? shape?.duration;
    const progress = at && duration ? Math.min(1, Math.max(0, at.time / duration)) : 0;
    if (drawn === "bars") fills.forEach((bar, index) => { if ((index + 0.5) / fills.length <= progress) bar.dataset.on = "true"; else delete bar.dataset.on; });
    else if (drawn === "line") fills[0]!.style.width = `${(progress * 100).toFixed(2)}%`;
    const rate = deps.rate();
    time.textContent = duration ? `${clock((at?.time ?? 0) / rate)} / ${clock(Math.round(duration / rate))}` : "";
  };

  return {
    /** A clip was loaded (by Play, a preload or a new take): decode it, unless it is the one already drawn. */
    clipLoaded(clip: LoadedAudio) {
      if (shape?.blob === clip.blob) return;
      const entry: NonNullable<typeof shape> = { blob: clip.blob };
      shape = entry;
      drawWave();
      const settle = (pcm: PcmAudio | undefined) => {
        if (disposed || shape !== entry) return;
        if (pcm && pcm.channels.length && (pcm.channels[0]?.length ?? 0) > 0) { entry.bars = waveformBars(pcm); entry.duration = pcmDuration(pcm); }
        else entry.failed = true;
        drawWave();
        drawProgress();
      };
      let decoding: Promise<PcmAudio | undefined>;
      try { decoding = deps.decode(clip.blob); } catch { decoding = Promise.resolve(undefined); }
      decoding.then(settle, () => settle(undefined));
    },
    draw() { drawWave(); drawProgress(); },
    /** Redraws the progress often while audio plays, and stops when it doesn't. */
    follow(playing: boolean) {
      if (playing && !unwatch) unwatch = deps.watch(drawProgress);
      else if (!playing && unwatch) { unwatch(); unwatch = undefined; }
    },
    /** Stops following; a decode that settles later draws nothing. */
    dispose() { disposed = true; unwatch?.(); unwatch = undefined; },
  };
}
