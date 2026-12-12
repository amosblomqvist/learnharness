import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { DictationTransportError, startDictationSession, warmDeepgram, type DictationSession } from "../components/dictation-engines.ts";
import type { DictationRunConfig } from "../components/dictation-preference.ts";
import type { DictationLanguage } from "../src/core/dictation.ts";

/** The dictation-flow fake socket, with from_finalize results. */
class Socket extends EventTarget {
	static CONNECTING = 0;
	static OPEN = 1;
	static all: Socket[] = [];
	readyState = Socket.CONNECTING;
	sent: unknown[] = [];
	constructor(readonly url: string, readonly protocols: string[]) { super(); Socket.all.push(this); }
	get language() { return new URL(this.url).searchParams.get("language"); }
	send(data: unknown) { this.sent.push(data); }
	close() { this.readyState = 3; }
	open() { this.readyState = Socket.OPEN; this.dispatchEvent(new Event("open")); }
	end(code = 1000) { this.close(); this.dispatchEvent(Object.assign(new Event("close"), { code })); }
	final(text: string, { fromFinalize = false } = {}) {
		this.dispatchEvent(Object.assign(new Event("message"), {
			data: JSON.stringify({ type: "Results", is_final: true, from_finalize: fromFinalize, channel: { alternatives: [{ transcript: text }] } }),
		}));
	}
	get frames() { return this.sent.filter(item => item instanceof Int16Array).map(item => (item as Int16Array)[0]); }
	get controls() { return this.sent.filter(item => typeof item === "string").map(item => JSON.parse(item as string).type as string); }
	/** Frames and control messages in the order they were sent. */
	get log() { return this.sent.map(item => typeof item === "string" ? JSON.parse(item).type as string : (item as Int16Array)[0]); }
}

const config: DictationRunConfig = {
	engine: "deepgram", language: "en", customBaseUrl: "", customModel: "", groqModel: "whisper-large-v3-turbo",
	secondLanguage: "zh", switchMode: "press",
};
const globals = globalThis as Record<string, unknown>;
const saved = { WebSocket: globals.WebSocket, fetch: globals.fetch };
let mints = 0;

beforeEach(() => {
	Socket.all = [];
	mints = 0;
	globals.WebSocket = Socket;
	globals.fetch = async (url: string) => {
		assert.equal(url, "/api/stt/token");
		return Response.json({ token: `token-${++mints}` });
	};
});
afterEach(() => { globals.WebSocket = saved.WebSocket; globals.fetch = saved.fetch; });

const tick = () => new Promise(resolve => setImmediate(resolve));
const frame = (n: number) => new Int16Array([n]);

/** The next token mints wait until the test answers them. */
function holdMints() {
	const answers: Array<(response: Response) => void> = [];
	globals.fetch = (url: string) => {
		assert.equal(url, "/api/stt/token");
		return new Promise<Response>(resolve => { answers.push(resolve); });
	};
	return {
		get waiting() { return answers.length; },
		succeed: async () => { answers.shift()!(Response.json({ token: `token-${++mints}` })); await tick(); },
		fail: async () => { answers.shift()!(Response.json({ message: "mint failed" }, { status: 500 })); await tick(); },
	};
}

async function start(language: DictationLanguage = "en", { connect = true } = {}) {
	// Each test starts from a freshly minted warm token.
	warmDeepgram();
	let ready = 0;
	const session = await startDictationSession({ ...config, language }, { ready: () => { ready++; }, limit: () => {} }, new AbortController().signal);
	let settled = false;
	const outcome = session.result.then(
		text => { settled = true; return { text }; },
		(error: unknown) => { settled = true; return { error }; },
	);
	if (connect) session.connect();
	await tick();
	return {
		session, outcome,
		get ready() { return ready; },
		get settled() { return settled; },
		switchTo: async (to: DictationLanguage) => { (session as Required<DictationSession>).switchLanguage(to); await tick(); },
	};
}

describe("Deepgram session language switch", () => {
	it("without a switch the session behaves as today", async () => {
		const run = await start();
		assert.equal(Socket.all.length, 1);
		const [only] = Socket.all as [Socket];
		assert.equal(only.language, "en");
		run.session.push(frame(1));
		only.open();
		assert.equal(run.ready, 1);
		run.session.push(frame(2));
		only.final("hello");
		only.final("world");
		run.session.finish();
		assert.deepEqual(only.log, [1, 2, "CloseStream"]);
		only.end(1000);
		assert.deepEqual(await run.outcome, { text: "hello world" });
	});

	it("switch sends Finalize then CloseStream to the left socket and opens one in the new language", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		await run.switchTo("zh");
		assert.deepEqual(first.controls, ["Finalize", "CloseStream"]);
		assert.equal(Socket.all.length, 2);
		const second = Socket.all[1]!;
		assert.equal(second.language, "zh");
		second.open();
		assert.equal(run.ready, 1, "ready fires on the first open only");
		assert.deepEqual(second.controls, []);
	});

	it("frames after a switch queue, then arrive in order; none reach the old socket", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		run.session.push(frame(1));
		run.session.push(frame(2));
		await run.switchTo("zh");
		run.session.push(frame(3));
		run.session.push(frame(4));
		const second = Socket.all[1]!;
		second.open();
		run.session.push(frame(5));
		assert.deepEqual(first.log, [1, 2, "Finalize", "CloseStream"]);
		assert.deepEqual(second.log, [3, 4, 5]);
	});

	it("late and from_finalize results of a left socket stay in its stretch", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("good");
		await run.switchTo("zh");
		const second = Socket.all[1]!;
		second.open();
		second.final("你好");
		first.final("morning");
		first.final("teacher", { fromFinalize: true });
		first.end(1000);
		run.session.finish();
		second.end(1000);
		assert.deepEqual(await run.outcome, { text: "good morning teacher 你好" });
	});

	it("the left socket's normal close does not end the dictation", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("one");
		await run.switchTo("zh");
		first.end(1000);
		await tick();
		assert.equal(run.settled, false);
		const second = Socket.all[1]!;
		second.open();
		run.session.push(frame(7));
		assert.deepEqual(second.frames, [7]);
		second.final("二");
		run.session.finish();
		assert.deepEqual(second.controls, ["CloseStream"]);
		second.end(1000);
		assert.deepEqual(await run.outcome, { text: "one 二" });
	});

	it("Stop joins stretches in spoken order with one space; empty stretches add nothing", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		await run.switchTo("zh");
		Socket.all[1]!.open();
		await run.switchTo("en");
		const [, second, third] = Socket.all as [Socket, Socket, Socket];
		third.open();
		third.final("three");
		first.final("one");
		run.session.finish();
		second.end(1000);
		third.end(1000);
		first.end(1000);
		assert.deepEqual(await run.outcome, { text: "one three" });
	});

	it("Stop waits for every stretch socket to close", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		await run.switchTo("zh");
		const second = Socket.all[1]!;
		second.open();
		second.final("你好");
		run.session.finish();
		second.end(1000);
		await tick();
		assert.equal(run.settled, false);
		first.final("late");
		first.end(1000);
		assert.deepEqual(await run.outcome, { text: "late 你好" });
	});

	it("a stretch left before its socket opened still sends its frames, then closes", async () => {
		const run = await start();
		Socket.all[0]!.open();
		await run.switchTo("zh");
		run.session.push(frame(1));
		run.session.push(frame(2));
		await run.switchTo("en");
		run.session.push(frame(3));
		const [, second, third] = Socket.all as [Socket, Socket, Socket];
		assert.equal(third.language, "en");
		second.open();
		assert.deepEqual(second.log, [1, 2, "Finalize", "CloseStream"]);
		third.open();
		assert.deepEqual(third.log, [3]);
	});

	it("switching to the current language does nothing", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		await run.switchTo("en");
		assert.equal(Socket.all.length, 1);
		assert.deepEqual(first.controls, []);
		await run.switchTo("zh");
		await run.switchTo("zh");
		assert.equal(Socket.all.length, 2);
		assert.deepEqual(Socket.all[1]!.controls, []);
	});

	it("a failed switch retries once with a fresh token", async () => {
		const run = await start();
		Socket.all[0]!.open();
		await run.switchTo("zh");
		run.session.push(frame(1));
		Socket.all[1]!.end(1006);
		await tick();
		assert.equal(Socket.all.length, 3);
		const retry = Socket.all[2]!;
		assert.equal(retry.language, "zh");
		assert.deepEqual(retry.protocols, ["bearer", "token-2"]);
		run.session.push(frame(2));
		retry.open();
		assert.deepEqual(retry.frames, [1, 2]);
		assert.equal(run.settled, false);
	});

	it("a second failure ends with the text so far and an error", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("hello");
		await run.switchTo("zh");
		Socket.all[1]!.end(1006);
		await tick();
		Socket.all[2]!.end(1006);
		const { error } = await run.outcome as { error: unknown };
		assert.ok(error instanceof DictationTransportError);
		assert.equal(error.transcript, "hello");
		assert.equal(error.message, "Could not switch dictation language");
		assert.equal(first.readyState, 3);
	});

	it("the switch socket reuses the warm token", async () => {
		const run = await start();
		Socket.all[0]!.open();
		// The warm token is refreshed after Start: the switch must take the
		// current warm token, not the one this recording started with.
		warmDeepgram();
		await tick();
		assert.equal(mints, 2);
		await run.switchTo("zh");
		assert.deepEqual(Socket.all[0]!.protocols, ["bearer", "token-1"]);
		assert.deepEqual(Socket.all[1]!.protocols, ["bearer", "token-2"]);
		assert.equal(mints, 2, "the switch mints nothing of its own");
	});

	it("cancel closes every socket and delivers nothing", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("discard me");
		await run.switchTo("zh");
		const second = Socket.all[1]!;
		run.session.cancel();
		assert.equal(first.readyState, 3);
		assert.equal(second.readyState, 3);
		first.final("late");
		second.open();
		assert.deepEqual(second.sent, []);
		assert.deepEqual(await run.outcome, { text: "" });
	});

	it("a switch before the microphone is live opens nothing; connect opens one socket in the new language", async () => {
		const run = await start("en", { connect: false });
		await run.switchTo("zh");
		assert.equal(Socket.all.length, 0, "no socket before the mic graph is live");
		assert.equal(run.ready, 0);
		run.session.push(frame(1));
		run.session.connect();
		await tick();
		assert.equal(Socket.all.length, 1);
		const only = Socket.all[0]!;
		assert.equal(only.language, "zh");
		assert.equal(run.ready, 0, "ready waits for the socket to open");
		only.open();
		assert.equal(run.ready, 1);
		only.final("你好");
		run.session.finish();
		assert.deepEqual(only.log, [1, "CloseStream"]);
		only.end(1000);
		assert.deepEqual(await run.outcome, { text: "你好" });
	});

	it("switching there and back before the microphone is live starts in the first language", async () => {
		const run = await start("en", { connect: false });
		await run.switchTo("zh");
		await run.switchTo("en");
		run.session.connect();
		await tick();
		assert.deepEqual(Socket.all.map(socket => socket.language), ["en"]);
	});

	it("Stop right after a switch whose token mint then fails keeps the left socket's words and shows no error", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("hello");
		const mint = holdMints();
		warmDeepgram();
		await run.switchTo("zh");
		assert.equal(mint.waiting, 1);
		run.session.finish();
		await mint.fail();
		assert.equal(run.settled, false, "the left socket's results are still arriving");
		first.final("world", { fromFinalize: true });
		first.end(1000);
		assert.deepEqual(await run.outcome, { text: "hello world" });
		assert.equal(Socket.all.length, 1);
	});

	it("Stop right after a switch whose token mint then succeeds opens no socket", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("hello");
		const mint = holdMints();
		warmDeepgram();
		await run.switchTo("zh");
		run.session.finish();
		await mint.succeed();
		assert.equal(Socket.all.length, 1, "a closed stretch opens nothing");
		first.end(1000);
		assert.deepEqual(await run.outcome, { text: "hello" });
	});

	it("Stop while a dropped switch socket waits for its retry token, then that mint fails, shows no error", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("hello");
		await run.switchTo("zh");
		const mint = holdMints();
		Socket.all[1]!.end(1006);
		await tick();
		assert.equal(mint.waiting, 1);
		run.session.finish();
		await mint.fail();
		first.end(1000);
		assert.deepEqual(await run.outcome, { text: "hello" });
	});
});

describe("Deepgram session language switch edge cases", () => {
	it("Stop right after a switch with queued frames sends them, then closes the new socket", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("one");
		(run.session as Required<DictationSession>).switchLanguage("zh");
		run.session.push(frame(1));
		run.session.push(frame(2));
		run.session.finish();
		await tick();
		const second = Socket.all[1]!;
		second.open();
		assert.deepEqual(second.log, [1, 2, "CloseStream"]);
		second.final("二");
		second.end(1000);
		first.end(1000);
		assert.deepEqual(await run.outcome, { text: "one 二" });
	});

	it("Stop right after a switch without queued frames opens no new socket", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("one");
		(run.session as Required<DictationSession>).switchLanguage("zh");
		run.session.finish();
		await tick();
		assert.equal(Socket.all.length, 1);
		assert.deepEqual(first.controls, ["Finalize", "CloseStream"]);
		first.final("more", { fromFinalize: true });
		first.end(1000);
		assert.deepEqual(await run.outcome, { text: "one more" });
	});

	it("an abnormal close of a left socket keeps its words, with no error and no retry", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("one");
		await run.switchTo("zh");
		first.end(1006);
		await tick();
		assert.equal(Socket.all.length, 2, "no retry for a left socket");
		assert.equal(mints, 1);
		assert.equal(run.settled, false);
		const second = Socket.all[1]!;
		second.open();
		second.final("二");
		run.session.finish();
		second.end(1000);
		assert.deepEqual(await run.outcome, { text: "one 二" });
	});

	it("an abnormal close of the current socket after earlier stretches retries once with a fresh token and keeps every stretch", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("one");
		await run.switchTo("zh");
		first.end(1000);
		const second = Socket.all[1]!;
		second.open();
		second.final("二");
		second.end(1006);
		await tick();
		assert.equal(Socket.all.length, 3);
		const retry = Socket.all[2]!;
		assert.equal(retry.language, "zh");
		assert.deepEqual(retry.protocols, ["bearer", "token-2"]);
		retry.open();
		retry.final("三");
		run.session.finish();
		assert.deepEqual(retry.controls, ["CloseStream"]);
		retry.end(1000);
		assert.deepEqual(await run.outcome, { text: "one 二 三" });
	});

	it("a switch whose connection fails before it opens is retried after the learner switched on, and its words keep their place", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("one");
		await run.switchTo("zh");
		const zh = Socket.all[1]!;
		run.session.push(frame(1));
		await run.switchTo("en");
		const third = Socket.all[2]!;
		third.open();
		third.final("three");
		zh.end(1006);
		await tick();
		assert.equal(Socket.all.length, 4);
		const retry = Socket.all[3]!;
		assert.equal(retry.language, "zh");
		assert.deepEqual(retry.protocols, ["bearer", "token-2"]);
		retry.open();
		assert.deepEqual(retry.log, [1, "Finalize", "CloseStream"]);
		retry.final("二");
		retry.end(1000);
		first.end(1000);
		run.session.finish();
		third.end(1000);
		assert.deepEqual(await run.outcome, { text: "one 二 three" });
	});

	it("a left switch with queued speech whose retry fails too ends the dictation with the text so far and an error", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("one");
		await run.switchTo("zh");
		run.session.push(frame(1));
		await run.switchTo("en");
		Socket.all[2]!.open();
		Socket.all[2]!.final("three");
		Socket.all[1]!.end(1006);
		await tick();
		Socket.all[3]!.end(1006);
		const { error } = await run.outcome as { error: unknown };
		assert.ok(error instanceof DictationTransportError);
		assert.equal(error.transcript, "one three");
		assert.equal(error.message, "Could not switch dictation language");
	});

	it("a left switch with queued speech whose retry token fails ends the dictation with an error", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("one");
		await run.switchTo("zh");
		run.session.push(frame(1));
		await run.switchTo("en");
		const mint = holdMints();
		Socket.all[1]!.end(1006);
		await tick();
		assert.equal(mint.waiting, 1);
		await mint.fail();
		const { error } = await run.outcome as { error: unknown };
		assert.ok(error instanceof DictationTransportError);
		assert.equal(error.transcript, "one");
		assert.equal(error.message, "Could not switch dictation language");
	});

	it("a left switch without queued speech whose connection fails before it opens closes with no retry and no error", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("one");
		await run.switchTo("zh");
		await run.switchTo("en");
		const third = Socket.all[2]!;
		third.open();
		Socket.all[1]!.end(1006);
		await tick();
		assert.equal(Socket.all.length, 3, "no retry");
		assert.equal(mints, 1);
		assert.equal(run.settled, false);
		third.final("three");
		run.session.finish();
		first.end(1000);
		third.end(1000);
		assert.deepEqual(await run.outcome, { text: "one three" });
	});

	it("a switch socket that opened and later drops twice reports the lost connection, not a failed switch", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("one");
		await run.switchTo("zh");
		const second = Socket.all[1]!;
		second.open();
		second.final("二");
		second.end(1006);
		await tick();
		Socket.all[2]!.end(1006);
		const { error } = await run.outcome as { error: unknown };
		assert.ok(error instanceof DictationTransportError);
		assert.equal(error.transcript, "one 二");
		assert.equal(error.message, "Deepgram connection lost (1006)");
	});

	it("a switch socket that opened and later drops, then fails to get a token, reports the failed reconnect", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		await run.switchTo("zh");
		const second = Socket.all[1]!;
		second.open();
		second.final("二");
		const mint = holdMints();
		second.end(1006);
		await tick();
		await mint.fail();
		const { error } = await run.outcome as { error: unknown };
		assert.ok(error instanceof DictationTransportError);
		assert.equal(error.transcript, "二");
		assert.equal(error.message, "Deepgram reconnect failed");
	});

	it("each stretch keeps at most 256 frames while its socket is opening", async () => {
		const run = await start();
		const first = Socket.all[0]!;
		for (let n = 0; n < 300; n++) run.session.push(frame(n));
		first.open();
		assert.equal(first.frames.length, 256);
		assert.equal(first.frames[0], 44);
		await run.switchTo("zh");
		for (let n = 1000; n < 1300; n++) run.session.push(frame(n));
		const second = Socket.all[1]!;
		second.open();
		assert.equal(second.frames.length, 256);
		assert.equal(second.frames[0], 1044);
		assert.equal(second.frames.at(-1), 1299);
		assert.equal(first.frames.length, 256, "nothing of the new stretch reaches the left socket");
	});
});

describe("Deepgram session safety timers with several stretches", () => {
	it("Stop settles 3 s after the current socket closes while a left socket stays open", async t => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("one");
		await run.switchTo("zh");
		const second = Socket.all[1]!;
		second.open();
		second.final("二");
		run.session.finish();
		second.end(1000);
		t.mock.timers.tick(2999);
		await tick();
		assert.equal(run.settled, false);
		t.mock.timers.tick(1);
		assert.deepEqual(await run.outcome, { text: "one 二" });
	});

	it("a current socket that never opens ends with a timeout error after 10 s, keeping earlier words", async t => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("one");
		await run.switchTo("zh");
		run.session.push(frame(1));
		run.session.finish();
		first.end(1000);
		t.mock.timers.tick(9999);
		await tick();
		assert.equal(run.settled, false);
		t.mock.timers.tick(1);
		const { error } = await run.outcome as { error: unknown };
		assert.ok(error instanceof DictationTransportError);
		assert.equal(error.transcript, "one");
		assert.equal(error.message, "Deepgram connection timed out");
	});

	it("a left socket that never opens is dropped after 10 s without an error", async t => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const run = await start();
		const first = Socket.all[0]!;
		first.open();
		first.final("one");
		await run.switchTo("zh");
		run.session.push(frame(1));
		await run.switchTo("en");
		const [, second, third] = Socket.all as [Socket, Socket, Socket];
		third.open();
		third.final("three");
		run.session.finish();
		first.end(1000);
		third.end(1000);
		t.mock.timers.tick(9999);
		await tick();
		assert.equal(run.settled, false, "the left socket may still open");
		t.mock.timers.tick(1);
		assert.deepEqual(await run.outcome, { text: "one three" });
		assert.equal(second.readyState, 3);
	});
});
