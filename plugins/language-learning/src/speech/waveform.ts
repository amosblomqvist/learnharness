import type { PcmAudio } from "./dialogue-audio.ts";

/** How many bars the player's waveform draws. */
export const WAVEFORM_BARS = 44;

/**
 * The waveform of a decoded clip: `count` bars, each the loudest sample (any channel) in its
 * slice of the clip, scaled so the loudest bar is 1. Silence gives all zeros. A clip shorter
 * than `count` samples repeats samples across bars, so every bar still has a value.
 */
export function waveformBars(audio: PcmAudio, count: number = WAVEFORM_BARS): number[] {
  const bars = Math.max(0, Math.floor(count));
  const length = audio.channels[0]?.length ?? 0;
  const peaks = new Array<number>(bars).fill(0);
  if (length === 0) return peaks;
  for (let bar = 0; bar < bars; bar++) {
    const start = Math.min(length - 1, Math.floor(bar * length / bars));
    const end = Math.min(length, Math.max(start + 1, Math.floor((bar + 1) * length / bars)));
    let peak = 0;
    for (const channel of audio.channels) {
      for (let index = start; index < end; index++) {
        const value = Math.abs(channel[index] ?? 0);
        if (value > peak) peak = value;
      }
    }
    peaks[bar] = peak;
  }
  const loudest = peaks.reduce((max, value) => Math.max(max, value), 0);
  return loudest > 0 ? peaks.map(value => value / loudest) : peaks;
}

/** The clip's length in seconds, from its decoded samples. */
export function pcmDuration(audio: PcmAudio): number {
  return audio.sampleRate > 0 ? (audio.channels[0]?.length ?? 0) / audio.sampleRate : 0;
}
