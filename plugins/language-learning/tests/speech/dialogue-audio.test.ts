import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav, spaceDialogue, spaceLines, type PcmAudio } from "../../src/speech/dialogue-audio.ts";

const RATE = 1000;
/** Synthetic clip: speech (a loud tone) and silence, by [seconds, loud] runs. */
function clip(runs: [number, boolean][]): PcmAudio {
  const samples: number[] = [];
  for (const [seconds, loud] of runs) for (let index = 0; index < Math.round(seconds * RATE); index++) samples.push(loud ? 0.5 * Math.sin(index) : 0);
  return { sampleRate: RATE, channels: [Float32Array.from(samples)] };
}
const loudAt = (audio: PcmAudio, seconds: number) => Math.abs(audio.channels[0]![Math.round(seconds * RATE)]!) > 0.01;
const close = (actual: number, expected: number, message?: string) => assert.ok(Math.abs(actual - expected) < 0.02, `${message ?? ""} ${actual} ≈ ${expected}`);

// Line 1 speaks 0–1.0, quiet 1.0–1.4, line 2 speaks 1.4–2.4, quiet 2.4–2.7, line 3 speaks 2.7–3.5.
// ElevenLabs-style timings put each boundary where the next speaker starts (or just after).
const audio = clip([[1, true], [0.4, false], [1, true], [0.3, false], [0.8, true]]);
const reported = [{ start: 0, end: 1.4 }, { start: 1.4, end: 2.74 }, { start: 2.74, end: 3.5 }];

test("cuts land in the quiet gap between turns, even when the reported boundary is inside the next line", () => {
  const { segments } = spaceLines(audio, reported, 0);
  close(segments[0]!.end, 1.2, "line 1 ends mid-silence");
  close(segments[1]!.start, 1.2);
  close(segments[1]!.end, 2.55, "line 2 ends before line 3's first sound, not at the reported 2.74");
  close(segments[2]!.end, 3.5);
});

test("the chosen pause is inserted at every cut, and line ranges move with it", () => {
  const { audio: spaced, segments } = spaceLines(audio, reported, 0.4);
  assert.equal(spaced.channels[0]!.length, audio.channels[0]!.length + 2 * 0.4 * RATE);
  close(segments[0]!.end, 1.2);
  close(segments[1]!.start, 1.6, "line 2 starts after the added pause");
  close(segments[1]!.end, 2.95);
  close(segments[2]!.start, 3.35);
  close(segments[2]!.end, 4.3);
  // A line playback that overshoots its end by up to 0.1 s still only hears silence.
  for (const line of segments.slice(0, 2)) for (let extra = 0; extra <= 0.1; extra += 0.01) assert.equal(loudAt(spaced, line!.end + extra), false);
  assert.equal(loudAt(spaced, segments[1]!.start + 0.25), true, "the next line's speech is intact");
});

test("a line without a timing stays unavailable; a boundary without a quiet gap keeps the reported cut", () => {
  const { segments } = spaceLines(audio, [{ start: 0, end: 1.4 }, null, { start: 2.74, end: 3.5 }], 0.4);
  assert.equal(segments[1], null);
  close(segments[0]!.end, 1.2);
  close(segments[2]!.start, 2.55 + 0.8, "the cut before line 3 still moves into the quiet gap");
  const nonstop = clip([[2, true]]);
  const flat = spaceLines(nonstop, [{ start: 0, end: 1 }, { start: 1, end: 2 }], 0.5).segments;
  close(flat[0]!.end, 1);
  close(flat[1]!.start, 1.5);
});

test("WAV encoding writes a valid 16-bit PCM header and clamped samples", () => {
  const wav = encodeWav({ sampleRate: 8000, channels: [Float32Array.from([0, 1, -1, 2])] });
  const view = new DataView(wav.buffer);
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), "RIFF");
  assert.equal(String.fromCharCode(...wav.subarray(8, 12)), "WAVE");
  assert.equal(view.getUint32(24, true), 8000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), 8);
  assert.deepEqual([view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true), view.getInt16(50, true)], [0, 32767, -32768, 32767]);
});

test("spacing falls back to the original clip when the audio can't be decoded here", async () => {
  const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mpeg" });
  const original = await spaceDialogue(blob, reported, 0.4, async () => undefined);
  assert.equal(original.blob, blob);
  assert.deepEqual(original.segments, reported);
  const failing = await spaceDialogue(blob, reported, 0.4, async () => { throw new Error("EncodingError"); });
  assert.equal(failing.blob, blob);
  const spaced = await spaceDialogue(blob, reported, 0.4, async () => audio);
  assert.equal(spaced.blob.type, "audio/wav");
  close(spaced.segments[1]!.start, 1.6);
});

test("a pause inside a line is never taken for the gap between turns", () => {
  // Line 1: "Hola… ¿qué tal?" with a 0.2 s pause inside it; line 2 starts after only 0.02 s.
  const tight = clip([[0.6, true], [0.2, false], [0.6, true], [0.02, false], [1, true]]);
  const { segments } = spaceLines(tight, [{ start: 0, end: 1.42 }, { start: 1.42, end: 2.42 }], 0.4);
  close(segments[0]!.end, 1.42, "the reported boundary is kept");
  close(segments[1]!.start, 1.82);
  assert.equal(tight.channels[0]!.length + 0.4 * RATE, spaceLines(tight, [{ start: 0, end: 1.42 }, { start: 1.42, end: 2.42 }], 0.4).audio.channels[0]!.length, "one pause, at the boundary only");
});

test("a very short line keeps its own range and is never skipped", () => {
  // Line 2 is a 0.25 s "Sí" with no gap before it but a clear gap after it.
  const short = clip([[1, true], [0.25, true], [0.4, false], [1, true]]);
  const { audio: spaced, segments } = spaceLines(short, [{ start: 0, end: 1 }, { start: 1, end: 1.65 }, { start: 1.65, end: 2.65 }], 0.4);
  close(segments[0]!.end, 1, "no gap before Sí: the reported boundary");
  close(segments[1]!.start, 1.4);
  assert.ok(segments[1]!.end > 1.65 && segments[1]!.end < 2.05, "Sí ends in the gap after it");
  assert.equal(loudAt(spaced, segments[1]!.end), false);
  assert.equal(loudAt(spaced, segments[1]!.start + 0.1), true, "Sí's own speech is inside its range");
  close(segments[2]!.start, segments[1]!.end + 0.4);
  assert.ok(segments.every(segment => segment !== null));
});

test("pause 0 keeps the original clip and only moves line ends into silence", async () => {
  const blob = new Blob([new Uint8Array([1])], { type: "audio/mpeg" });
  const result = await spaceDialogue(blob, reported, 0, async () => audio);
  assert.equal(result.blob, blob, "no re-encoding without a pause");
  close(result.segments[1]!.end, 2.55);
  assert.equal((await spaceDialogue(blob, [null, null, null], 0.4, async () => { throw new Error("not called"); })).blob, blob, "nothing to cut, nothing decoded");
});

test("frame timing follows the real sample rate, so cuts don't drift", () => {
  const rate = 22050;
  const samples: number[] = [];
  for (const [seconds, loud] of [[30, true], [0.4, false], [1, true]] as [number, boolean][]) for (let index = 0; index < Math.round(seconds * rate); index++) samples.push(loud ? 0.5 * Math.sin(index) : 0);
  const long: PcmAudio = { sampleRate: rate, channels: [Float32Array.from(samples)] };
  const { segments } = spaceLines(long, [{ start: 0, end: 30.4 }, { start: 30.4, end: 31.4 }], 0);
  close(segments[0]!.end, 30.2, "the middle of the gap, 30 s in");
});

test("stereo clips are mixed to mono before encoding", async () => {
  const left = audio.channels[0]!, right = Float32Array.from(left);
  const blob = new Blob([new Uint8Array([1])], { type: "audio/mpeg" });
  const result = await spaceDialogue(blob, reported, 0.4, async () => ({ sampleRate: RATE, channels: [left, right] }));
  const header = new DataView(await result.blob.arrayBuffer());
  assert.equal(header.getUint16(22, true), 1, "one channel");
});
