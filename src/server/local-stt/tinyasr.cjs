"use strict";
/** TinyASR in WebAssembly, so one file serves every platform. Calls the C API
 * in include/tinyasr.h; docs/tinyasr-model.md records the pinned build. */
const fs = require("node:fs");
const path = require("node:path");
const { gunzipSync } = require("node:zlib");
const { pcm16ToFloat32 } = require("./split.cjs");

const CHUNK = 16_000;
const ERROR_BYTES = 512;
let loaded = null;

function start(dir) {
	const module = new WebAssembly.Module(fs.readFileSync(path.join(__dirname, "tinyasr.wasm")));
	const { exports: wasm } = new WebAssembly.Instance(module, { env: { now: () => performance.now() / 1000 } });
	const error = wasm.tinyasr_alloc(ERROR_BYTES);
	/** The memory grows, so every access takes a fresh view of it. */
	const read = (at) => {
		const memory = new Uint8Array(wasm.memory.buffer);
		return Buffer.from(memory.subarray(at, memory.indexOf(0, at))).toString("utf8");
	};
	const withBytes = (bytes, use) => {
		const at = wasm.tinyasr_alloc(bytes.byteLength);
		new Uint8Array(wasm.memory.buffer).set(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), at);
		try { return use(at, bytes.byteLength); } finally { wasm.tinyasr_dealloc(at, bytes.byteLength); }
	};
	const file = (suffix) => gunzipSync(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((name) => name.endsWith(suffix)))));
	const model = withBytes(file(".tzf.gz"), (asr, asrBytes) => withBytes(file(".onnx.gz"), (vad, vadBytes) =>
		wasm.tinyasr_load(asr, asrBytes, vad, vadBytes, error, ERROR_BYTES)));
	if (!model) throw new Error(`Could not load the speech model: ${read(error)}`);

	return (samples, language) => {
		const job = withBytes(Buffer.from(`${language}\0`), (code) => wasm.tinyasr_file_new(model, code, 0, error, ERROR_BYTES));
		if (!job) throw new Error(read(error));
		let text = "";
		const drain = () => {
			for (let at; (at = wasm.tinyasr_file_next(job));) {
				// `join` marks text written without a space before it (Chinese, Thai, …).
				for (const word of JSON.parse(read(at))) text += (word.join || !text ? "" : " ") + word.text;
			}
		};
		for (let at = 0; at < samples.length; at += CHUNK) {
			withBytes(samples.subarray(at, at + CHUNK), (pcm, bytes) => wasm.tinyasr_file_push(job, pcm, bytes / 4));
			drain();
		}
		wasm.tinyasr_file_finish(job);
		drain();
		wasm.tinyasr_file_free(job);
		return text.trim();
	};
}

/** Synchronous: the parent cancels by killing this process. */
function transcribeTinyAsr(dir, pcm, language) {
	try {
		if (loaded?.dir !== dir) loaded = { dir, run: start(dir) };
		return loaded.run(pcm16ToFloat32(pcm), language);
	} catch (error) {
		// A trap leaves the instance unusable; the next clip starts a new one.
		loaded = null;
		throw error;
	}
}

module.exports = { transcribeTinyAsr };
