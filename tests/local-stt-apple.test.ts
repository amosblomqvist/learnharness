import assert from "node:assert/strict";
import { execFileSync, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { appleSpeechPlatform, appleSpeechSwiftcArgs, createAppleSpeech } from "../src/server/local-stt/apple.ts";

const LOCALES = [
	{ id: "de_DE", label: "German (Germany)", installed: false },
	{ id: "en_US", label: "English (United States)", installed: true },
];

type Script = { lines?: object[]; code?: number; stderr?: string; hang?: boolean };

/** A stand-in for the helper: answers each run from `respond(args)`. */
function fakeHelper(respond: (args: readonly string[], stdin: Buffer) => Script | Promise<Script>) {
	const runs: { args: readonly string[]; env: NodeJS.ProcessEnv | undefined; stdin: Buffer }[] = [];
	const children: ChildProcess[] = [];
	const spawnImpl = (_command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => {
		const child = new EventEmitter() as ChildProcess & EventEmitter;
		const stdout = new PassThrough();
		const stderr = new PassThrough();
		const stdin = new PassThrough();
		Object.assign(child, { stdout, stderr, stdin, kill: () => { finish(null, "SIGTERM"); return true; } });
		const chunks: Buffer[] = [];
		stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
		let done = false;
		const finish = (code: number | null, signal: string | null) => {
			if (done) return;
			done = true;
			stdout.end();
			stderr.end();
			setImmediate(() => child.emit("close", code, signal));
		};
		const run = { args, env: options.env, stdin: Buffer.alloc(0) };
		runs.push(run);
		children.push(child);
		stdin.on("finish", () => { run.stdin = Buffer.concat(chunks); });
		setImmediate(async () => {
			await new Promise((resolve) => setImmediate(resolve));
			const script = await respond(args, run.stdin);
			for (const line of script.lines ?? []) stdout.write(`${JSON.stringify(line)}\n`);
			if (script.stderr) stderr.write(script.stderr);
			if (!script.hang) finish(script.code ?? 0, null);
		});
		return child;
	};
	return { spawnImpl, runs, children };
}

const statusLine = (locale = "en_US", locales = LOCALES) => ({ available: true, locale, locales });

test("macOS 26 (Darwin 25) and later only", () => {
	assert.equal(appleSpeechPlatform("darwin", "25.0.0"), true);
	assert.equal(appleSpeechPlatform("darwin", "27.2.0"), true);
	assert.equal(appleSpeechPlatform("darwin", "24.6.0"), false);
	assert.equal(appleSpeechPlatform("linux", "25.0.0"), false);
	assert.deepEqual(appleSpeechSwiftcArgs("arm64").slice(-2), ["-target", "arm64-apple-macos26.0"]);
});

test("no helper means Apple Speech is unavailable, without running anything", async () => {
	const helper = fakeHelper(() => ({ lines: [statusLine()] }));
	const apple = createAppleSpeech({ locate: async () => null, spawnImpl: helper.spawnImpl });
	assert.deepEqual(await apple.status(), { available: false });
	assert.equal(helper.runs.length, 0);
});

test("status reports the resolved language, its model state and the list", async () => {
	const helper = fakeHelper((args) => ({ lines: [statusLine(args[1] ?? "en_US")] }));
	const apple = createAppleSpeech({ locate: async () => "/bin/apple-speech", spawnImpl: helper.spawnImpl });
	assert.deepEqual(await apple.status(), { state: "ready", available: true, locale: "en_US", label: "English (United States)", locales: LOCALES });
	assert.deepEqual(await apple.status("de_DE"), { state: "missing", available: true, locale: "de_DE", label: "German (Germany)", locales: LOCALES });
	assert.deepEqual(helper.runs.map((run) => run.args), [["status"], ["status", "de_DE"]]);
	assert.equal(helper.runs[0]!.env?.DEEPGRAM_API_KEY, undefined, "the helper gets no keys");
});

test("status is cached briefly, and unavailable or failing helpers read as unavailable", async () => {
	let clock = 0;
	const helper = fakeHelper(() => ({ lines: [statusLine()] }));
	const apple = createAppleSpeech({ locate: async () => "/x", spawnImpl: helper.spawnImpl, now: () => clock });
	await apple.status();
	await apple.status();
	assert.equal(helper.runs.length, 1);
	clock += 31_000;
	await apple.status();
	assert.equal(helper.runs.length, 2);

	const unavailable = createAppleSpeech({ locate: async () => "/x", spawnImpl: fakeHelper(() => ({ lines: [{ available: false, locale: null, locales: [] }] })).spawnImpl });
	assert.deepEqual(await unavailable.status(), { available: false });
	const crashing = fakeHelper(() => ({ code: 1, stderr: "dyld: Symbol not found" }));
	const crashed = createAppleSpeech({ locate: async () => "/x", spawnImpl: crashing.spawnImpl });
	assert.deepEqual(await crashed.status(), { available: false });
	assert.deepEqual(await crashed.status(), { available: false });
	assert.equal(crashing.runs.length, 2, "a failed probe is retried, not cached");
});

test("install reports progress, then the installed language reads as ready", async () => {
	let installed = false;
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	const helper = fakeHelper(async (args) => {
		if (args[0] === "status") return { lines: [statusLine(args[1], LOCALES.map((l) => ({ ...l, installed: l.installed || installed })))] };
		await gate;
		installed = true;
		return { lines: [{ progress: 0 }, { progress: 0.5 }, { done: true }] };
	});
	const apple = createAppleSpeech({ locate: async () => "/x", spawnImpl: helper.spawnImpl });
	apple.install("de_DE");
	apple.install("de_DE");
	const downloading = await apple.status("de_DE");
	assert.equal(downloading.available && downloading.state, "downloading");
	release();
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(await apple.status("de_DE"), { state: "ready", available: true, locale: "de_DE", label: "German (Germany)", locales: LOCALES.map((l) => ({ ...l, installed: true })) });
	assert.equal(helper.runs.filter((run) => run.args[0] === "install").length, 1, "one install per language at a time");
});

test("a failed install leaves the language missing with the helper's error", async () => {
	const helper = fakeHelper((args) => args[0] === "status"
		? { lines: [statusLine(args[1])] }
		: { lines: [{ progress: 0.1 }, { error: "The network connection was lost." }], code: 1 });
	const apple = createAppleSpeech({ locate: async () => "/x", spawnImpl: helper.spawnImpl });
	apple.install("de_DE");
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(await apple.status("de_DE"), { state: "missing", error: "The network connection was lost.", available: true, locale: "de_DE", label: "German (Germany)", locales: LOCALES });
});

test("cancelling a download stops the helper and leaves the language missing without an error", async () => {
	const helper = fakeHelper((args) => args[0] === "status" ? { lines: [statusLine(args[1])] } : { lines: [{ progress: 0.2 }], hang: true });
	const apple = createAppleSpeech({ locate: async () => "/x", spawnImpl: helper.spawnImpl });
	apple.install("de_DE");
	await new Promise((resolve) => setTimeout(resolve, 20));
	apple.cancel("de_DE");
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(await apple.status("de_DE"), { state: "missing", available: true, locale: "de_DE", label: "German (Germany)", locales: LOCALES });
});

test("an aborted transcription kills the helper and rejects", async () => {
	const helper = fakeHelper(() => ({ hang: true }));
	const killed: string[] = [];
	const apple = createAppleSpeech({ locate: async () => "/x", spawnImpl: (command, args, options) => {
		const child = helper.spawnImpl(command, args, options);
		const kill = child.kill.bind(child);
		child.kill = ((signal?: NodeJS.Signals) => { killed.push(String(signal)); return kill(signal); }) as ChildProcess["kill"];
		return child;
	} });
	const controller = new AbortController();
	const pending = apple.transcribe("en_US", new Uint8Array(2), controller.signal);
	await new Promise((resolve) => setTimeout(resolve, 10));
	controller.abort(new Error("cancelled"));
	await assert.rejects(pending, /cancelled/);
	assert.deepEqual(killed, ["SIGKILL"]);
});

test("transcribe pipes the PCM to the helper and returns its text or its error", async () => {
	const helper = fakeHelper((_args, stdin) => stdin.byteLength === 4
		? { lines: [{ text: "Die Zelle" }] }
		: { lines: [{ error: "The German (Germany) speech model is not installed" }], code: 1 });
	const apple = createAppleSpeech({ locate: async () => "/x", spawnImpl: helper.spawnImpl });
	assert.equal(await apple.transcribe("de_DE", new Uint8Array([1, 0, 2, 0])), "Die Zelle");
	assert.deepEqual(helper.runs[0]!.args, ["transcribe", "de_DE"]);
	assert.deepEqual([...helper.runs[0]!.stdin], [1, 0, 2, 0]);
	await assert.rejects(apple.transcribe("de_DE", new Uint8Array(2)), /speech model is not installed/);
	const crashing = createAppleSpeech({ locate: async () => "/x", spawnImpl: fakeHelper(() => ({ code: null as unknown as number, stderr: "Trace/BPT trap" })).spawnImpl });
	await assert.rejects(crashing.transcribe("en_US", new Uint8Array(2)), /Apple speech recognition stopped unexpectedly .*Trace\/BPT trap/);
});

// Opt-in: compiles the real helper and transcribes speech made with `say`.
// LH_APPLE_SPEECH_TEST=1 on macOS 26+ with Xcode 26's toolchain.
test("the real helper transcribes English speech", { skip: process.env.LH_APPLE_SPEECH_TEST !== "1" || !appleSpeechPlatform() }, async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-apple-speech-"));
	try {
		const binary = path.join(dir, "apple-speech");
		execFileSync("xcrun", [...appleSpeechSwiftcArgs(), path.join("src", "server", "local-stt", "apple-speech.swift"), "-o", binary]);
		const wav = path.join(dir, "speech.wav");
		execFileSync("say", ["-o", wav, "--data-format=LEI16@16000", "The mitochondria is the powerhouse of the cell."]);
		// `say` writes a 4096-byte header ahead of the samples ("data" chunk).
		const bytes = fs.readFileSync(wav);
		const data = bytes.indexOf("data", 0, "latin1");
		const pcm = bytes.subarray(data + 8);
		const apple = createAppleSpeech({ locate: async () => binary });
		const status = await apple.status("en_US");
		assert.ok(status.available);
		assert.equal(status.locale, "en_US");
		if (status.state !== "ready") return; // English not installed here: nothing to transcribe with
		const text = await apple.transcribe("en_US", pcm);
		assert.match(text.toLowerCase(), /mitochondria .*powerhouse .*cell/);
		assert.equal(await apple.transcribe("en_US", new Uint8Array(32_000)), "", "silence is no text");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
