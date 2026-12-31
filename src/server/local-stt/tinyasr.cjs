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

	const create = (language, make) => {
		const job = withBytes(Buffer.from(`${language}\0`), make);
		if (!job) throw new Error(read(error));
		return job;
	};
	/** `join` marks text written without a space before it (Chinese, Thai, …). */
	const write = (text, words) => words.reduce((all, word) => all + (word.join || !all ? "" : " ") + word.text, text);
	const push = (samples, use) => {
		for (let at = 0; at < samples.length; at += CHUNK) withBytes(samples.subarray(at, at + CHUNK), (pcm, bytes) => use(pcm, bytes / 4));
	};

	function recording(samples, language) {
		const job = create(language, (code) => wasm.tinyasr_file_new(model, code, 0, error, ERROR_BYTES));
		let text = "";
		const drain = () => { for (let at; (at = wasm.tinyasr_file_next(job));) text = write(text, JSON.parse(read(at))); };
		push(samples, (pcm, count) => { wasm.tinyasr_file_push(job, pcm, count); drain(); });
		wasm.tinyasr_file_finish(job);
		drain();
		wasm.tinyasr_file_free(job);
		return text.trim();
	}

	let current = null;
	/** The next piece of a recording in progress. Text up to `settled` is final;
	 * the engine may still rewrite the rest as it hears more of the sentence. */
	function live(samples, language, { id, offset, last }) {
		if (offset === 0) {
			if (current) wasm.tinyasr_session_free(current.job);
			current = null;
			current = { id, received: 0, settled: "", text: "",
				job: create(language, (code) => wasm.tinyasr_session_new(model, code, wasm.tinyasr_clock(), 0, 0, error, ERROR_BYTES)) };
		}
		// Another recording took over, or this process restarted in between.
		if (current?.id !== id || current.received !== offset) throw new Error("Live dictation was interrupted");
		const session = current;
		const hear = (events) => {
			for (const event of JSON.parse(read(events))) {
				if (event.type === "commit") session.text = session.settled = write(session.settled, event.words);
				else if (event.type === "partial") session.text = write(session.settled, [...event.open, ...event.tail]);
			}
		};
		push(samples, (pcm, count) => hear(wasm.tinyasr_session_push(session.job, pcm, count)));
		session.received += samples.length;
		if (last) {
			hear(wasm.tinyasr_session_finish(session.job));
			wasm.tinyasr_session_free(session.job);
			current = null;
		}
		return { text: session.text, settled: last ? session.text.length : session.settled.length };
	}
	return { recording, live };
}

/** Synchronous: the parent cancels by killing this process. Resolves a whole
 * recording to its text, or with `live` one piece to the text so far. */
function transcribeTinyAsr(dir, pcm, language, live) {
	try {
		if (loaded?.dir !== dir) loaded = { dir, engine: start(dir) };
		const samples = pcm16ToFloat32(pcm);
		return live ? loaded.engine.live(samples, language, live) : loaded.engine.recording(samples, language);
	} catch (error) {
		// A trap leaves the instance unusable; the next clip starts a new one.
		loaded = null;
		throw error;
	}
}

module.exports = { transcribeTinyAsr };
