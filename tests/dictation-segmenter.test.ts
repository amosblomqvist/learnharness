import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_SEGMENTER, Segmenter, frameRms } from "../components/dictation-segmenter.ts";

const FRAME = 2048; // 128 ms at 16 kHz
const tone = (amp: number) => Int16Array.from({ length: FRAME }, (_, i) => Math.round(amp * 32767 * Math.sin(i / 5)));
const silence = () => new Int16Array(FRAME);

test("cuts at a pause once the segment is long enough", () => {
	const s = new Segmenter();
	const cuts: Int16Array[] = [];
	const push = (f: Int16Array) => { const out = s.push(f); if (out) cuts.push(out); };
	for (let i = 0; i < 30; i++) push(tone(0.2)); // 3.84 s of speech
	assert.equal(cuts.length, 0);
	for (let i = 0; i < 6; i++) push(silence()); // 768 ms pause
	assert.equal(cuts.length, 1);
	assert.equal(cuts[0]!.length, 36 * FRAME);
});

test("a short pause inside a short segment does not cut; the max length does", () => {
	const s = new Segmenter();
	let cut: Int16Array | null = null;
	for (let i = 0; i < 6; i++) cut = s.push(tone(0.2)) ?? cut;
	for (let i = 0; i < 8; i++) cut = s.push(silence()) ?? cut;
	assert.equal(cut, null, "1.8 s is under the minimum");
	let n = 14;
	while (!cut) { cut = s.push(tone(0.2)); n++; }
	assert.equal(n, Math.ceil(DEFAULT_SEGMENTER.maxMs / 128));
});

test("silence-only segments are dropped; the tail flushes", () => {
	const s = new Segmenter();
	for (let i = 0; i < 40; i++) assert.equal(s.push(silence()), null);
	assert.equal(s.flush(), null, "no speech, nothing to send");
	s.push(tone(0.2));
	assert.equal(s.flush()!.length, FRAME);
	assert.equal(s.flush(), null);
});

test("frame RMS", () => {
	assert.equal(frameRms(silence()), 0);
	assert.ok(Math.abs(frameRms(tone(0.5)) - 0.354) < 0.01);
});
