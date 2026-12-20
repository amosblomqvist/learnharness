import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-story-voice-"));
process.env.LH_DATA_DIR = path.join(dir, "data");
const { createVoice } = await import("../src/server/story-voice.ts");
const { createVoiceFiles, VOICE_FILES } = await import("../src/server/story-voice-files.ts");
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// A fake lh-voice: same protocol, a node script. It records how it was started and exits when stdin closes.
function fakeProgram() {
	const program = path.join(dir, "program");
	fs.mkdirSync(program, { recursive: true });
	fs.writeFileSync(
		path.join(program, "lh-voice"),
		`#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(path.join(dir, "starts.log"))}, process.argv.slice(2).join(" ") + "\\n");
console.log(JSON.stringify({ ready: true }));
require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => {
	const m = JSON.parse(l);
	if (m.words.includes("die")) process.exit(3);
	if (m.words.includes("hang")) return;
	if (m.words.includes("bad")) return console.log(JSON.stringify({ id: m.id, error: "no such word" }));
	fs.writeFileSync(m.file, "WAV");
	console.log(JSON.stringify({ id: m.id, seconds: m.words.length / 4, words: m.words.includes("plain") ? null : m.words.map((_, i) => ({ start: i, end: i + 1, confidence: 1 })) }));
});
`,
		{ mode: 0o755 },
	);
	return program;
}

test("the voice starts when first needed, speaks in order, reports errors, restarts after a crash and ends when idle", async () => {
	const program = fakeProgram();
	const models = path.join(dir, "models");
	const voice = createVoice({ dir: program, models, idleMs: 80 });
	const out = (n: string) => path.join(dir, n + ".wav");
	assert.equal(fs.existsSync(path.join(dir, "starts.log")), false);
	const [a, b] = await Promise.all([voice.speak(["so", "who"], out("a")), voice.speak(["plain"], out("b"))]);
	assert.equal(a.seconds, 0.5);
	assert.equal(a.words!.length, 2);
	assert.equal(b.words, null);
	assert.equal(fs.readFileSync(out("a"), "utf8"), "WAV");
	await assert.rejects(voice.speak(["bad"], out("c")), /no such word/);
	// A crash fails what was asked; the next call starts a new helper.
	await assert.rejects(voice.speak(["die"], out("d")), /stopped/);
	assert.equal((await voice.speak(["x"], out("e"))).seconds, 0.25);
	// Idle: the helper ends, and the next scene starts it again.
	await delay(400);
	await voice.speak(["y"], out("f"));
	const starts = fs.readFileSync(path.join(dir, "starts.log"), "utf8").trim().split("\n");
	assert.equal(starts.length, 3);
	assert.equal(starts[0], `--models ${models}`);
	// A request aborted before the helper took it is dropped.
	const stop = new AbortController();
	const slow = voice.speak(["z"], out("g"));
	const dropped = voice.speak(["q"], out("h"), stop.signal);
	stop.abort();
	await slow;
	await assert.rejects(dropped, /stopped/);
	assert.equal(fs.existsSync(out("h")), false);
	const order: string[] = [];
	const speak = (n: string, first?: boolean) => voice.speak([n], out(n), undefined, first).then(() => order.push(n));
	await Promise.all([speak("now"), speak("later"), speak("again", true)]);
	assert.deepEqual(order, ["now", "again", "later"]);
	voice.close();
	await assert.rejects(voice.speak(["x"], out("i"), AbortSignal.abort()), /stopped/);
});

test("a silent helper is ended, and one that was replaced does not fail the new one's work", async () => {
	const out = path.join(dir, "silent.wav");
	const silent = createVoice({ dir: fakeProgram(), models: dir, silenceMs: 600 });
	await assert.rejects(silent.speak(["hang"], out), /stopped/);
	assert.equal((await silent.speak(["x"], out)).seconds, 0.25);
	// Closed and needed again before the old process is gone.
	for (let i = 0; i < 5; i++) {
		silent.close();
		assert.equal((await silent.speak(["x", "y"], out)).seconds, 0.5);
	}
	silent.close();
});

// ─── downloading the voice files ──────────────────────────────────────────────

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const blobs = new Map([
	["one.bin", Buffer.alloc(300_000, 1)],
	["two.bin", Buffer.alloc(1000, 2)],
]);
async function serve(options: { ranges?: boolean; damage?: string; slow?: boolean } = {}) {
	const requests: string[] = [];
	const server = http.createServer(async (req, res) => {
		const name = req.url!.slice(1);
		const data = blobs.get(name);
		if (!data) return res.writeHead(404).end();
		requests.push(`${name} ${req.headers.range ?? ""}`.trim());
		const body = options.damage === name ? Buffer.alloc(data.length, 9) : data;
		const from = options.ranges ? Number(/bytes=(\d+)-/.exec(req.headers.range ?? "")?.[1] ?? 0) : 0;
		res.writeHead(from ? 206 : 200, { "content-length": body.length - from });
		res.write(body.subarray(from, from + 1000));
		if (options.slow) await delay(300);
		res.end(body.subarray(from + 1000));
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
	const files = [...blobs].map(([name, data]) => ({ name, url: () => base + name, bytes: data.length, sha256: sha(data) }));
	return { requests, files, close: () => server.close() };
}

test("the voice files are listed with size and checksum", () => {
	assert.equal(VOICE_FILES.length, 7);
	assert.equal(VOICE_FILES.at(-1)!.bytes, 205171744);
	// The main voice model is the 8-bit copy, saved under the name the engine opens.
	assert.equal(VOICE_FILES[0]!.name, "flow_lm_main.onnx");
	assert.match(VOICE_FILES[0]!.url(), /\/flow_lm_main_8bit\.onnx$/);
	assert.equal(VOICE_FILES[0]!.bytes, 85221975);
	assert.match(
		VOICE_FILES.at(-1)!.url(),
		/huggingface\.co\/yashsingh1\/mms-forced-aligner-gguf\/resolve\/27a009eb567352da0f88adc3e4c02184dd8fe9fe\//,
	);
	for (const f of VOICE_FILES) assert.match(f.sha256, /^[0-9a-f]{64}$/);
});

test("a download checks each file, moves it into place and is ready only when all are there", async () => {
	const server = await serve();
	const target = path.join(dir, "dl1");
	const files = createVoiceFiles({ dir: target, files: server.files, available: () => true });
	assert.equal(files.status().status, "missing");
	assert.equal(files.ready(), false);
	files.download();
	assert.equal(files.status().status, "downloading");
	await files.settled();
	assert.equal(files.status().status, "ready");
	assert.equal(files.ready(), true);
	assert.deepEqual(fs.readdirSync(target).sort(), ["one.bin", "two.bin"]);
	await files.remove();
	assert.equal(fs.existsSync(target), false);
	assert.equal(files.status().status, "missing");
	server.close();
});

test("a damaged file is refused and never counts as ready", async () => {
	const server = await serve({ damage: "two.bin" });
	const target = path.join(dir, "dl2");
	const files = createVoiceFiles({ dir: target, files: server.files, available: () => true });
	files.download();
	await files.settled();
	const status = files.status();
	assert.equal(status.status, "failed");
	assert.match(status.error!, /two.bin is damaged/);
	assert.equal(files.ready(), false);
	assert.deepEqual(fs.readdirSync(target), ["one.bin"]);
	server.close();
});

test("a part that is already there is resumed with a range; a server without ranges starts over", async () => {
	const server = await serve({ ranges: true });
	const target = path.join(dir, "dl3");
	fs.mkdirSync(target, { recursive: true });
	fs.writeFileSync(path.join(target, "one.bin.part"), blobs.get("one.bin")!.subarray(0, 100_000));
	const files = createVoiceFiles({ dir: target, files: server.files, available: () => true });
	files.download();
	await files.settled();
	assert.equal(files.ready(), true);
	assert.ok(server.requests.includes("one.bin bytes=100000-"));
	server.close();
	const plain = await serve();
	const target2 = path.join(dir, "dl4");
	fs.mkdirSync(target2, { recursive: true });
	fs.writeFileSync(path.join(target2, "one.bin.part"), blobs.get("one.bin")!.subarray(0, 100_000));
	const again = createVoiceFiles({ dir: target2, files: plain.files, available: () => true });
	again.download();
	await again.settled();
	assert.equal(again.ready(), true);
	plain.close();
});

test("a part left from an older version of a file is fetched again from the start, not refused", async () => {
	const server = await serve({ ranges: true });
	for (const [name, stale] of [
		["dl9", Buffer.alloc(100_000, 7)],
		["dl10", Buffer.alloc(400_000, 7)],
	] as const) {
		const target = path.join(dir, name);
		fs.mkdirSync(target, { recursive: true });
		fs.writeFileSync(path.join(target, "one.bin.part"), stale);
		const files = createVoiceFiles({ dir: target, files: server.files, available: () => true });
		files.download();
		await files.settled();
		assert.equal(files.status().status, "ready", name);
		assert.deepEqual(fs.readFileSync(path.join(target, "one.bin")), blobs.get("one.bin"));
	}
	server.close();
});

test("a part that had all its bytes is finished without asking again; a file that can't be written is a failure, not a crash", async () => {
	const server = await serve({ ranges: true });
	const target = path.join(dir, "dl7");
	fs.mkdirSync(target, { recursive: true });
	fs.writeFileSync(path.join(target, "one.bin.part"), blobs.get("one.bin")!);
	const files = createVoiceFiles({ dir: target, files: server.files, available: () => true });
	files.download();
	await files.settled();
	assert.equal(files.ready(), true);
	assert.ok(!server.requests.some((r) => r.startsWith("one.bin")));
	const blocked = path.join(dir, "dl8");
	fs.mkdirSync(path.join(blocked, "one.bin.part"), { recursive: true });
	const other = createVoiceFiles({ dir: blocked, files: server.files.map((f) => ({ ...f, bytes: 1e9 })), available: () => true });
	other.download();
	await other.settled();
	assert.equal(other.status().status, "failed");
	server.close();
});

test("cancel keeps what is finished and shows no failure; remove ends the voice first; no program means unavailable", async () => {
	const server = await serve({ slow: true });
	const target = path.join(dir, "dl5");
	const order: string[] = [];
	const files = createVoiceFiles({
		dir: target,
		files: server.files,
		available: () => true,
		beforeRemove: () => order.push("voice closed"),
	});
	files.download();
	await delay(100);
	files.cancel();
	await files.settled();
	assert.equal(files.status().status, "missing");
	assert.equal(files.ready(), false);
	await files.remove();
	assert.deepEqual(order, ["voice closed"]);
	assert.equal(fs.existsSync(target), false);
	server.close();
	const none = createVoiceFiles({ dir: target, files: server.files, available: () => false });
	none.download();
	assert.equal(none.status().status, "unavailable");
	assert.equal(none.ready(), false);
});
