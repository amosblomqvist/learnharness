"use strict";

/** Adapted from #905. Parakeet attends over the whole input, so limit each
 * decode to 30 seconds, splitting near a quiet frame to reduce word cuts.
 * Returns [start, end) sample ranges with no gaps or overlap. */
function splitAtQuietPoints(samples, sampleRate, maxSeconds = 30) {
	const total = samples.length;
	const maxLen = Math.floor(maxSeconds * sampleRate);
	if (total <= maxLen) return total === 0 ? [] : [[0, total]];
	const frame = Math.max(1, Math.floor(0.02 * sampleRate));
	const ranges = [];
	let start = 0;
	while (total - start > maxLen) {
		const searchFrom = start + Math.floor((maxLen * 2) / 3);
		const searchTo = start + maxLen - frame;
		let best = start + maxLen;
		let bestEnergy = Infinity;
		for (let at = searchFrom; at <= searchTo; at += frame) {
			let energy = 0;
			for (let i = at; i < at + frame; i++) energy += samples[i] * samples[i];
			if (energy < bestEnergy) {
				bestEnergy = energy;
				best = at + Math.floor(frame / 2);
			}
		}
		ranges.push([start, best]);
		start = best;
	}
	ranges.push([start, total]);
	return ranges;
}

function pcm16ToFloat32(pcm) {
	const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
	const out = new Float32Array(view.byteLength / 2);
	for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768;
	return out;
}

module.exports = { splitAtQuietPoints, pcm16ToFloat32 };
