import assert from "node:assert/strict";
import { test } from "node:test";
import { pcmDuration, waveformBars, WAVEFORM_BARS } from "../../src/speech/waveform.ts";

const round = (bars: number[]) => bars.map(value => Math.round(value * 1000) / 1000);
const mono = (samples: number[], sampleRate = 8) => ({ sampleRate, channels: [Float32Array.from(samples)] });

test("silence draws a flat waveform of zeros", () => {
  assert.deepEqual(waveformBars(mono(new Array(100).fill(0)), 10), new Array(10).fill(0));
  assert.equal(waveformBars(mono(new Array(1000).fill(0))).length, WAVEFORM_BARS);
});

test("one spike lights only its own bar, at full height", () => {
  const samples = new Array(100).fill(0);
  samples[55] = -0.4;
  const bars = waveformBars(mono(samples), 10);
  assert.deepEqual(bars, [0, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
});

test("bars are the loudest sample of their slice, scaled to the loudest bar", () => {
  const samples = [0.1, -0.2, 0.5, 0.25, 0, 0, -0.5, 0.05];
  assert.deepEqual(round(waveformBars(mono(samples), 4)), [0.4, 1, 0, 1]);
});

test("a clip shorter than the bar count still gives every bar a value; an empty clip gives zeros", () => {
  const bars = waveformBars(mono([0.5, 1]), 4);
  assert.equal(bars.length, 4);
  assert.deepEqual(bars, [0.5, 0.5, 1, 1]);
  assert.deepEqual(waveformBars({ sampleRate: 8, channels: [] }, 3), [0, 0, 0]);
  assert.deepEqual(waveformBars(mono([]), 3), [0, 0, 0]);
});

test("stereo takes the louder channel in each slice", () => {
  const audio = { sampleRate: 8, channels: [Float32Array.from([0.2, 0, 0, 0]), Float32Array.from([0, 0, 0, -0.8])] };
  assert.deepEqual(round(waveformBars(audio, 2)), [0.25, 1]);
});

test("the clip's length comes from its samples", () => {
  assert.equal(pcmDuration(mono(new Array(16).fill(0), 8)), 2);
  assert.equal(pcmDuration({ sampleRate: 0, channels: [] }), 0);
});

test("odd inputs: no bars, a fractional count, an empty clip and a zero sample rate", () => {
  assert.deepEqual(waveformBars(mono([0.5, 1]), 0), []);
  assert.equal(waveformBars(mono([0.5, 1]), 2.7).length, 2, "the count is rounded down");
  assert.deepEqual(waveformBars({ sampleRate: 8, channels: [] }, 3), [0, 0, 0]);
  assert.equal(pcmDuration({ sampleRate: 0, channels: [Float32Array.from([1, 2])] }), 0);
});
