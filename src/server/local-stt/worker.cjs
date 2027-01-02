"use strict";
/** Adapted from #905. This is the ONLY module that loads sherpa-onnx. A request
 * naming a language is for TinyASR; Parakeet detects the language itself. */
const path = require("node:path");
const { splitAtQuietPoints, pcm16ToFloat32 } = require("./split.cjs");

const SAMPLE_RATE = 16_000;
const MAX_BYTES = 600 * SAMPLE_RATE * 2;
// The model tends to hallucinate a word on very short/silent input.
const MIN_SECONDS = 0.3;
const MIN_PEAK = 0.01;
let loaded = null;

function recognizerFor(dir) {
	if (loaded && loaded.dir === dir) return loaded.recognizer;
	const sherpa = require("sherpa-onnx-node");
	const recognizer = sherpa.OfflineRecognizer.createAsync({
		featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
		modelConfig: {
			transducer: {
				encoder: path.join(dir, "encoder.int8.onnx"),
				decoder: path.join(dir, "decoder.int8.onnx"),
				joiner: path.join(dir, "joiner.int8.onnx"),
			},
			tokens: path.join(dir, "tokens.txt"),
			numThreads: 2,
			provider: "cpu",
			debug: 0,
			modelType: "nemo_transducer",
		},
	});
	loaded = { dir, recognizer };
	recognizer.catch(() => {
		if (loaded?.recognizer === recognizer) loaded = null;
	});
	return recognizer;
}

function audible(samples, start, end) {
	if (end - start < MIN_SECONDS * SAMPLE_RATE) return false;
	for (let i = start; i < end; i++) if (Math.abs(samples[i]) >= MIN_PEAK) return true;
	return false;
}

async function transcribe(dir, pcm, language, live) {
	if (!(pcm instanceof Uint8Array) || pcm.byteLength % 2 || pcm.byteLength > MAX_BYTES) throw new Error("Invalid on-device audio size");
	if (language) return require("./tinyasr.cjs").transcribeTinyAsr(dir, pcm, language, live);
	const samples = pcm16ToFloat32(pcm);
	const parts = [];
	for (const [start, end] of splitAtQuietPoints(samples, SAMPLE_RATE)) {
		if (!audible(samples, start, end)) continue;
		const recognizer = await recognizerFor(dir);
		const stream = recognizer.createStream();
		stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: samples.subarray(start, end) });
		await recognizer.decodeAsync(stream);
		const text = recognizer.getResult(stream).text.trim();
		if (text) parts.push(text);
	}
	return parts.join(" ");
}

let busy = false;
function reply(message) {
	if (process.connected) process.send(message, (error) => { if (error) process.exit(1); });
}
process.on("message", async (message) => {
	if (!message || message.type !== "transcribe") return;
	const { id, dir, pcm, language, live } = message;
	if (busy) return reply({ id, error: "On-device dictation is busy" });
	busy = true;
	try {
		const result = await transcribe(dir, pcm, language, live);
		reply({ id, ...(live ? result : { text: result }) });
	} catch (error) {
		reply({ id, error: error instanceof Error ? error.message : String(error) });
	} finally {
		busy = false;
	}
});
process.on("disconnect", () => process.exit(0));
