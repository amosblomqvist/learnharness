import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, it } from "node:test";
import { ownToolsDeps } from "../src/server/own-tools.ts";
import { runtimePaths } from "../src/server/runtime/paths.ts";
import { pcmToWav, resetWhisperForTests, transcribePcm, warmWhisper, whisperDeps, whisperLanguage, whisperState } from "../src/server/whisper.ts";

const original = { ...whisperDeps };
const savedTools = { ...ownToolsDeps };
afterEach(() => { Object.assign(whisperDeps, original); resetWhisperForTests(); Object.assign(ownToolsDeps, savedTools); });

it("the worker is your own Dictation Python with your own Dictation model when you use them", () => {
	Object.assign(ownToolsDeps, { active: () => true, saved: () => ({}) });
	assert.equal(whisperDeps.python(), runtimePaths().whisperPython);
	ownToolsDeps.saved = () => ({ dictationPython: "/mine/bin/python", dictationModel: "/mine/whisper" });
	assert.equal(whisperDeps.python(), "/mine/bin/python");
	assert.equal(whisperDeps.modelPath(), "/mine/whisper");
});

/** A stand-in worker speaking the same line protocol: echoes the WAV size. */
const FAKE = `
const fs = require("fs");
console.log(JSON.stringify({ ready: true }));
let buf = "";
process.stdin.on("data", (c) => {
	buf += c;
	let i;
	while ((i = buf.indexOf("\\n")) >= 0) {
		const req = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
		const size = fs.statSync(req.path).size;
		console.log(JSON.stringify(req.language === "xx" ? { id: req.id, error: "bad language" } : { id: req.id, text: "heard " + size + " bytes in " + req.language }));
	}
});`;

function fakeWorker() {
	Object.assign(whisperDeps, {
		platform: () => "darwin-arm64",
		setup: () => ({ ready: true, percent: 100 }),
		python: () => "/fake/python",
		modelPath: () => "/fake/model",
		spawnWorker: () => spawn(process.execPath, ["-e", FAKE], { stdio: ["pipe", "pipe", "pipe"] }),
	});
}

it("transcribes segments through one warm worker and reports errors per request", async () => {
	fakeWorker();
	const pcm = Buffer.alloc(32000); // 1 s
	assert.equal(await transcribePcm(pcm, "en-US"), "heard 32044 bytes in en");
	assert.equal(whisperState().state, "ready");
	assert.equal(await transcribePcm(pcm, "multi"), "heard 32044 bytes in null");
	await assert.rejects(transcribePcm(pcm, "xx"), /bad language/);
	assert.equal(await transcribePcm(Buffer.alloc(100), "en"), "", "a blip is not sent");
	assert.equal(fs.readdirSync(os.tmpdir()).some((f: string) => f.startsWith("jlt-dictation-")), false, "temp audio is removed");
});

it("explains when this machine cannot run it, or is still setting it up", async () => {
	Object.assign(whisperDeps, { platform: () => "linux-x64" });
	assert.deepEqual(whisperState(), { state: "unsupported", message: "On-device dictation needs a Mac with Apple silicon." });
	Object.assign(whisperDeps, { platform: () => "darwin-arm64", setup: () => ({ ready: false, percent: 37 }) });
	assert.deepEqual(whisperState(), { state: "setting-up", percent: 37 });
	await assert.rejects(warmWhisper(), /^Error: Setting up… \(37%\)$/);
});

it("a worker that dies fails its requests with a message", async () => {
	Object.assign(whisperDeps, {
		platform: () => "darwin-arm64", setup: () => ({ ready: true, percent: 100 }), modelPath: () => "/fake/model",
		spawnWorker: () => spawn(process.execPath, ["-e", "console.error('no mlx here'); process.exit(3)"], { stdio: ["pipe", "pipe", "pipe"] }),
	});
	await assert.rejects(warmWhisper(), /stopped \(3\): no mlx here/);
	assert.equal(whisperState().state, "failed");
});

it("the real worker gets no API keys, and loads its model offline", async () => {
	// A stand-in "python": exits with a message if a key leaked or HF isn't offline, else speaks the protocol.
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-whisper-env-"));
	const fake = path.join(dir, "python");
	fs.writeFileSync(fake, `#!/bin/sh
[ -n "$ANTHROPIC_API_KEY$OPENAI_API_KEY" ] && { echo "key leaked" >&2; exit 3; }
[ "$HF_HUB_OFFLINE" = "1" ] || { echo "online" >&2; exit 4; }
echo '{"ready": true}'
cat > /dev/null
`, { mode: 0o755 });
	const saved = { a: process.env.ANTHROPIC_API_KEY, o: process.env.OPENAI_API_KEY };
	process.env.ANTHROPIC_API_KEY = "sk-ant-x";
	process.env.OPENAI_API_KEY = "sk-x";
	try {
		Object.assign(whisperDeps, { platform: () => "darwin-arm64", setup: () => ({ ready: true, percent: 100 }), python: () => fake, modelPath: () => "/fake/model" });
		await warmWhisper();
		assert.equal(whisperState().state, "ready");
	} finally {
		for (const [k, v] of [["ANTHROPIC_API_KEY", saved.a], ["OPENAI_API_KEY", saved.o]] as const) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	}
});

it("WAV header and language mapping", () => {
	const wav = pcmToWav(Buffer.alloc(10));
	assert.equal(wav.length, 54);
	assert.equal(wav.toString("ascii", 0, 4), "RIFF");
	assert.equal(wav.readUInt32LE(24), 16000);
	assert.equal(whisperLanguage("en-GB"), "en");
	assert.equal(whisperLanguage("multi"), null);
	assert.equal(whisperLanguage(undefined), null);
});
