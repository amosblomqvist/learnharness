import type { LineTiming, LineTimings } from "./engine/provider.ts";

/**
 * ElevenLabs reports each dialogue line as ending exactly where the next speaker starts, so
 * the short silence between turns belongs to the earlier line and its end sits on (or just
 * past) the next speaker's first sound. This module finds the real quiet moment at each
 * boundary, cuts there, and adds the learner's chosen pause. Line replay then stops inside
 * silence, and whole playback gets a natural gap between turns. It works on the audio already
 * received, so nothing extra is requested from ElevenLabs.
 */

export interface PcmAudio {
  sampleRate: number;
  /** One array of samples (-1…1) per channel, all the same length. */
  channels: Float32Array[];
}

const FRAME_SECONDS = 0.01;
/** Quiet means at least 30 dB below the loudest frame of the clip. */
const QUIET_RATIO = 10 ** (-30 / 20);
const MIN_QUIET_SECONDS = 0.03;
/**
 * The gap between turns ends where the next speaker starts, which is where ElevenLabs puts the
 * boundary (measured within ±0.05 s on real clips). Only quiet stretches that end this close to
 * the boundary count, so a pause inside a line is never mistaken for the gap between turns.
 */
const GAP_END_BEFORE_SECONDS = 0.25;
const GAP_END_AFTER_SECONDS = 0.15;

/** Loudness per frame (about 10 ms, a whole number of samples), averaged over channels. */
function frameLoudness(audio: PcmAudio): { frames: Float32Array; frameSeconds: number } {
  const size = Math.max(1, Math.round(audio.sampleRate * FRAME_SECONDS));
  const length = audio.channels[0]?.length ?? 0;
  const frames = new Float32Array(Math.ceil(length / size));
  for (let frame = 0; frame < frames.length; frame++) {
    let sum = 0, count = 0;
    for (const channel of audio.channels) {
      for (let index = frame * size; index < Math.min(length, (frame + 1) * size); index++) { sum += channel[index]! * channel[index]!; count++; }
    }
    frames[frame] = count ? Math.sqrt(sum / count) : 0;
  }
  return { frames, frameSeconds: size / audio.sampleRate };
}

/**
 * Where to cut between two lines: the middle of the quiet stretch whose end is nearest the
 * reported boundary, among stretches that end within the allowed distance and inside
 * [from, to] seconds. Without such a stretch, the reported boundary is kept.
 */
function findCut(loudness: { frames: Float32Array; frameSeconds: number }, threshold: number, boundary: number, from: number, to: number): number {
  const { frames, frameSeconds } = loudness;
  const first = Math.max(0, Math.floor(from / frameSeconds));
  const last = Math.min(frames.length - 1, Math.ceil(to / frameSeconds));
  const minFrames = Math.max(1, Math.ceil(MIN_QUIET_SECONDS / frameSeconds));
  let best: { start: number; end: number; distance: number } | undefined;
  for (let frame = first; frame <= last;) {
    if (frames[frame]! > threshold) { frame++; continue; }
    const start = frame;
    while (frame <= last && frames[frame]! <= threshold) frame++;
    const end = frame; // exclusive
    if (end - start < minFrames) continue;
    const startSeconds = start * frameSeconds, endSeconds = end * frameSeconds;
    if (endSeconds < boundary - GAP_END_BEFORE_SECONDS || endSeconds > boundary + GAP_END_AFTER_SECONDS) continue;
    const distance = Math.abs(endSeconds - boundary);
    if (!best || distance < best.distance) best = { start: startSeconds, end: endSeconds, distance };
  }
  return best ? (best.start + best.end) / 2 : boundary;
}

/** The reported boundary between line `index` and the next, when either side has a timing. */
function boundaryAfter(segments: LineTimings, index: number): number | undefined {
  return segments[index + 1]?.start ?? segments[index]?.end ?? undefined;
}

/**
 * Cuts the clip between lines and inserts `pauseSeconds` of silence at each cut. Returns the
 * new audio and each line's range in it (null stays null: that line can't be replayed alone).
 */
export function spaceLines(audio: PcmAudio, segments: LineTimings, pauseSeconds: number): { audio: PcmAudio; segments: LineTimings } {
  const { sampleRate } = audio;
  const length = audio.channels[0]?.length ?? 0;
  const duration = length / sampleRate;
  const loudness = frameLoudness(audio);
  const peak = loudness.frames.reduce((max, value) => Math.max(max, value), 0);
  const threshold = Math.max(peak * QUIET_RATIO, 1e-4);

  // One cut per boundary that has a reported position; cuts never run backwards.
  const cuts: (number | undefined)[] = [];
  let previous = 0;
  for (let index = 0; index < segments.length - 1; index++) {
    const boundary = boundaryAfter(segments, index);
    if (boundary === undefined) { cuts.push(undefined); continue; }
    // Stay between the middles of the two lines, so a short line is never skipped over.
    const current = segments[index], next = segments[index + 1];
    const from = Math.max(previous, current ? (current.start + current.end) / 2 : previous);
    const to = next ? (next.start + next.end) / 2 : duration;
    let cut = findCut(loudness, threshold, boundary, from, to);
    if (cut <= previous) cut = Math.max(boundary, previous);
    if (cut <= previous && index > 0) { cuts.push(undefined); continue; }
    cut = Math.min(duration, cut);
    cuts.push(cut);
    previous = cut;
  }

  const gap = Math.round(Math.max(0, pauseSeconds) * sampleRate);
  const cutSamples = cuts.map(cut => cut === undefined ? undefined : Math.round(cut * sampleRate));
  const inserted = cutSamples.filter(cut => cut !== undefined).length;
  const channels = audio.channels.map(channel => {
    const out = new Float32Array(channel.length + gap * inserted);
    let read = 0, write = 0;
    for (const cut of cutSamples) {
      if (cut === undefined) continue;
      out.set(channel.subarray(read, cut), write);
      write += cut - read + gap; // the gap stays zero: silence
      read = cut;
    }
    out.set(channel.subarray(read), write);
    return out;
  });

  /** Seconds in the new clip for a position in the old one, just after any cut at that spot. */
  const shifted = (seconds: number, afterCut: boolean) => {
    const before = cuts.filter(cut => cut !== undefined && (afterCut ? cut <= seconds : cut < seconds)).length;
    return seconds + before * (gap / sampleRate);
  };
  const ranges = segments.map((segment, index): LineTiming | null => {
    if (!segment) return null;
    const startCut = index > 0 ? cuts[index - 1] : 0;
    const endCut = index < segments.length - 1 ? cuts[index] : duration;
    const start = startCut === undefined ? shifted(segment.start, true) : shifted(startCut, true);
    const end = endCut === undefined ? shifted(segment.end, false) : shifted(endCut, false);
    return end > start ? { start, end } : null;
  });
  return { audio: { sampleRate, channels }, segments: ranges };
}

/** 16-bit PCM WAV, so the player keeps pitch-preserving speed changes. */
export function encodeWav(audio: PcmAudio): Uint8Array<ArrayBuffer> {
  const channels = audio.channels.length;
  const length = audio.channels[0]?.length ?? 0;
  const bytes = new Uint8Array(44 + length * channels * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => { for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index)); };
  text(0, "RIFF"); view.setUint32(4, bytes.length - 8, true); text(8, "WAVE");
  text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, audio.sampleRate, true); view.setUint32(28, audio.sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, length * channels * 2, true);
  let offset = 44;
  for (let index = 0; index < length; index++) {
    for (const channel of audio.channels) {
      const sample = Math.max(-1, Math.min(1, channel[index]!));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return bytes;
}

/** Decodes with the browser's Web Audio API; undefined where it isn't available. */
export async function decodeInBrowser(blob: Blob): Promise<PcmAudio | undefined> {
  const Context = (globalThis as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext;
  if (!Context) return undefined;
  const decoded = await new Context(1, 1, 44100).decodeAudioData(await blob.arrayBuffer());
  return { sampleRate: decoded.sampleRate, channels: Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index)) };
}

/** Speech is fine in mono, and it halves the WAV the card keeps. */
function toMono(audio: PcmAudio): PcmAudio {
  if (audio.channels.length <= 1) return audio;
  const length = audio.channels[0]!.length;
  const mono = new Float32Array(length);
  for (const channel of audio.channels) for (let index = 0; index < length; index++) mono[index]! += channel[index]! / audio.channels.length;
  return { sampleRate: audio.sampleRate, channels: [mono] };
}

/**
 * The clip with natural pauses and line ranges that stop inside silence. With no pause (or no
 * boundary to cut), the original clip is kept and only the line ranges move. If the audio can't
 * be decoded here, the original clip and timings are kept.
 */
export async function spaceDialogue(blob: Blob, segments: LineTimings, pauseSeconds: number, decode: (blob: Blob) => Promise<PcmAudio | undefined> = decodeInBrowser): Promise<{ blob: Blob; segments: LineTimings }> {
  if (segments.length < 2 || segments.every(segment => segment === null)) return { blob, segments };
  try {
    const pcm = await decode(blob);
    if (!pcm || !pcm.channels.length) return { blob, segments };
    const mono = toMono(pcm);
    if (pauseSeconds <= 0) return { blob, segments: spaceLines(mono, segments, 0).segments };
    const spaced = spaceLines(mono, segments, pauseSeconds);
    if (spaced.audio.channels[0]!.length === mono.channels[0]!.length) return { blob, segments: spaced.segments };
    return { blob: new Blob([encodeWav(spaced.audio)], { type: "audio/wav" }), segments: spaced.segments };
  } catch {
    return { blob, segments };
  }
}
