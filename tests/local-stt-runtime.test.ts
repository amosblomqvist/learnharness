import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import type { ChildProcess, ForkOptions } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createLocalTranscriber, transcriberEnv } from "../src/server/local-stt/runtime.ts";
import { LOCAL_STT_MAX_BYTES } from "../src/core/local-stt.ts";

class FakeWorker extends EventEmitter {
	killed = false;
	message?: { id: number; dir: string; pcm: Uint8Array };
	send(message: typeof this.message, done: (error: Error | null) => void) {
		this.message = message;
		done(null);
	}
	kill() { this.killed = true; return true; }
	close() { this.emit("exit", null, "SIGKILL"); this.emit("close", null, "SIGKILL"); }
	answer(text: string) { this.emit("message", { id: this.message?.id, text }); }
}

function fixture(overrides: Parameters<typeof createLocalTranscriber>[0] = {}) {
	const children: FakeWorker[] = [];
	const transcriber = createLocalTranscriber({ ...overrides, forkImpl(_path, _args, opts: ForkOptions) {
		assert.equal(opts.serialization, "advanced");
		assert.deepEqual(opts.execArgv, []);
		const child = new FakeWorker();
		children.push(child);
		return child as unknown as ChildProcess;
	} });
	function child(index: number) {
		const item = children[index];
		assert.ok(item, `worker ${index} should exist`);
		return item;
	}
	return { children, child, transcriber, clip: new Uint8Array([0, 1]) };
}

const signal = () => new AbortController().signal;
const { splitAtQuietPoints, pcm16ToFloat32 } = createRequire(import.meta.url)("../src/server/local-stt/split.cjs") as {
	splitAtQuietPoints: (samples: Float32Array, sampleRate: number, maxSeconds?: number) => [number, number][];
	pcm16ToFloat32: (pcm: Uint8Array) => Float32Array;
};

test("PCM conversion respects little-endian signs and subarray offsets", () => {
	const pcm = new Uint8Array([99, 0, 128, 0, 0, 255, 127, 99]);
	assert.deepEqual([...pcm16ToFloat32(pcm.subarray(1, 7))], [-1, 0, 32767 / 32768]);
});

test("long audio is split into bounded adjacent windows with a cut in the quiet frame", () => {
	const samples = new Float32Array(65 * 1000).fill(1);
	samples.fill(0, 25_000, 25_020);
	const ranges = splitAtQuietPoints(samples, 1000);
	assert.deepEqual(ranges[0], [0, 25_010]);
	let previous = 0;
	for (const [start, end] of ranges) {
		assert.equal(start, previous);
		assert.ok(end - start <= 30_000);
		previous = end;
	}
	assert.equal(previous, samples.length);
});

test("worker gets no provider keys", () => {
	assert.deepEqual(transcriberEnv({ PATH: "path", DEEPGRAM_API_KEY: "secret", LH_AUTH_FILE: "secretpath", ELECTRON_RUN_AS_NODE: "1" }), { PATH: "path", ELECTRON_RUN_AS_NODE: "1" });
});

test("idle worker shutdown fences the next request until close; old child cannot reject new request", async () => {
	const { children, child, transcriber, clip } = fixture({ idleMs: 1 });
	const first = transcriber.transcribe("model", clip, signal());
	child(0).answer("first");
	assert.equal(await first, "first");
	await delay(10);
	assert.ok(child(0).killed);
	const next = transcriber.transcribe("model", clip, signal());
	assert.equal(children.length, 1);
	child(0).close();
	await delay(0);
	assert.equal(children.length, 2);
	child(0).emit("error", new Error("late callback"));
	child(0).answer("old");
	child(1).answer("next");
	assert.equal(await next, "next");
	const stop = transcriber.stop();
	child(1).close();
	await stop;
});

test("cancel kills only its child; next clip waits for exit, with bounded admission", async () => {
	const { transcriber, children, child, clip } = fixture();
	const abort = new AbortController();
	const first = transcriber.transcribe("model", clip, abort.signal);
	await assert.rejects(transcriber.transcribe("model", clip, signal()), /busy/);
	abort.abort();
	await assert.rejects(first, /cancelled/);
	assert.equal(child(0).killed, true);
	const next = transcriber.transcribe("model", clip, signal());
	assert.equal(children.length, 1);
	child(0).close();
	await delay(0);
	child(1).answer("new");
	assert.equal(await next, "new");
	const stop = transcriber.stop();
	child(1).close();
	await stop;
});

test("timeout bounds a hung worker and removal waits for confirmed death", async () => {
	const { transcriber, child, clip } = fixture({ timeoutMs: 5 });
	const hold = setTimeout(() => {}, 1_000);
	try {
		await assert.rejects(transcriber.transcribe("model", clip, signal()), /timed out/);
		assert.equal(child(0).killed, true);
		let removed = false;
		const stop = transcriber.stop().then(() => { removed = true; });
		await delay(10);
		assert.equal(removed, false);
		await assert.rejects(transcriber.transcribe("model", clip, signal()), /busy/);
		child(0).close();
		await stop;
		assert.equal(removed, true);
	} finally { clearTimeout(hold); }
});

test("removing a model never loses a clip that another model is transcribing", async () => {
	const { child, transcriber, clip } = fixture();
	const spoken = transcriber.transcribe("persian", clip, signal());
	await assert.rejects(transcriber.stop("english"), /another model/);
	await assert.rejects(transcriber.stop(null), /another model/, "a download being cancelled has no directory");
	assert.equal(child(0).killed, false);
	child(0).answer("kept");
	assert.equal(await spoken, "kept");
	const removed = transcriber.stop("english");
	child(0).close();
	await removed;
	assert.ok(child(0).killed, "an idle child closes its files before any removal");
});

test("a live reply must say how much of its text is final", async () => {
	const live = { id: "a-1", offset: 0, last: false };
	for (const [reply, valid] of [[{ settled: 2, until: 9 }, true], [{}, false], [{ settled: null, until: 9 }, false], [{ settled: 2 }, false]] as const) {
		const { child, transcriber, clip } = fixture();
		const pending = transcriber.live("m", clip, signal(), "fa", live);
		await delay(0);
		child(0).emit("message", { id: child(0).message!.id, text: "hi there", ...reply });
		if (valid) assert.deepEqual(await pending, { text: "hi there", settled: 2, until: 9 });
		else await assert.rejects(pending);
		const stopping = transcriber.stop();
		child(0).close();
		await stopping;
	}
});

test("spawn failure without exit still releases worker on close", async () => {
	const { transcriber, child, clip } = fixture();
	const first = transcriber.transcribe("model", clip, signal());
	child(0).emit("error", new Error("spawn failed"));
	child(0).emit("close", -1, null);
	await assert.rejects(first, /stopped unexpectedly/);
	const next = transcriber.transcribe("model", clip, signal());
	child(1).answer("success");
	assert.equal(await next, "success");
	const stop = transcriber.stop();
	child(1).close();
	await stop;
});

test("invalid audio never spawns and silence succeeds through real child without a native model", async () => {
	const { transcriber, children } = fixture();
	await assert.rejects(transcriber.transcribe("model", new Uint8Array(1), signal()), /size/);
	await assert.rejects(transcriber.transcribe("model", new Uint8Array(LOCAL_STT_MAX_BYTES + 2), signal()), /size/);
	assert.equal(children.length, 0);
	const real = createLocalTranscriber();
	try { assert.equal(await real.transcribe("not-a-model", new Uint8Array(32_000), signal()), ""); }
	finally { await real.stop(); }
});
