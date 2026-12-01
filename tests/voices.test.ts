import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { VoiceEmbedError, VoiceInputError, addVoice, deleteVoice, getVoice, listVoices, voiceDeps } from "../src/server/voices.ts";

const original = { ...voiceDeps };
const made: string[] = [];
afterEach(() => {
	Object.assign(voiceDeps, original);
	for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A data folder of its own, voice tools ready, and seams standing in for ffmpeg, ffprobe and the encoder. */
function fixture(o: { seconds?: number; readable?: boolean; embedFails?: boolean } = {}) {
	const data = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-voices-"));
	made.push(data);
	voiceDeps.dataDir = () => data;
	voiceDeps.tools = () => "ready";
	voiceDeps.convert = async (_input, output) => {
		if (o.readable === false) return false;
		fs.writeFileSync(output, "RIFF fake wav");
		return true;
	};
	voiceDeps.probe = async () => o.seconds ?? 20;
	voiceDeps.embed = async () => {
		if (o.embedFails) throw new Error("encoder crashed");
		return Array.from({ length: 192 }, (_, i) => i / 192);
	};
	return data;
}

const clip = (name: string, bytes = new Uint8Array([1, 2, 3])) => ({ name, bytes, filename: "clip.mp3" });
const tempLeft = (data: string) => (fs.existsSync(path.join(data, "tmp")) ? fs.readdirSync(path.join(data, "tmp")) : []);

test("refuses bad clips and leaves no temp files", async () => {
	for (const [o, copy] of [
		[{ seconds: 5 }, "Use a clip between 10 and 60 seconds."],
		[{ seconds: 75 }, "Use a clip between 10 and 60 seconds."],
		[{ readable: false }, "That file isn't audio we can read."],
	] as const) {
		const data = fixture(o);
		await assert.rejects(addVoice(clip("Noah")), (e: unknown) => e instanceof VoiceInputError && e.message === copy);
		assert.deepEqual(tempLeft(data), []);
		assert.deepEqual(listVoices(), []);
	}
});

test("fifth voice is refused", async () => {
	fixture();
	for (const name of ["A", "B", "C", "D"]) await addVoice(clip(name));
	await assert.rejects(addVoice(clip("E")), { message: "You can keep up to 4 voices. Delete one first." });
	assert.equal(listVoices().length, 4);
});

test("a name already used, in any case, is refused", async () => {
	fixture();
	await addVoice(clip("Noah"));
	await assert.rejects(addVoice(clip(" noah ")), { message: "You already have a voice called Noah." });
});

test("an upload over 25 MB is refused before anything is written", async () => {
	const data = fixture();
	await assert.rejects(addVoice(clip("Noah", new Uint8Array(25 * 1024 * 1024 + 1))), { message: "That file is over 25 MB." });
	assert.equal(fs.existsSync(path.join(data, "tmp")), false);
});

test("a failed fingerprint is a readable error and leaves no temp files", async () => {
	const data = fixture({ embedFails: true });
	await assert.rejects(addVoice(clip("Noah")), (e: unknown) => e instanceof VoiceEmbedError && e.message === "Couldn't make a voice from that clip. Try another clip.");
	assert.deepEqual(tempLeft(data), []);
});

test("a good add stores exactly the four fields and no audio", async () => {
	const data = fixture();
	const voice = await addVoice(clip("  Noah  "));
	assert.equal(voice.name, "Noah");
	assert.equal("embedding" in voice, false);
	const stored = JSON.parse(fs.readFileSync(path.join(data, "voices", `${voice.id}.json`), "utf8"));
	assert.deepEqual(Object.keys(stored).sort(), ["createdAt", "embedding", "id", "name"]);
	assert.equal(stored.embedding.length, 192);
	assert.deepEqual(getVoice(voice.id), stored);
	assert.deepEqual(listVoices(), [voice]);
	const files = (fs.readdirSync(data, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(data, f)).isFile());
	assert.deepEqual(files, [path.join("voices", `${voice.id}.json`)]);
	const old = { ...stored, id: "old-abc123", name: "Old", consentedAt: stored.createdAt }; // saved before the consent box was dropped
	fs.writeFileSync(path.join(data, "voices", "old-abc123.json"), JSON.stringify(old));
	assert.deepEqual(getVoice("old-abc123"), { id: "old-abc123", name: "Old", embedding: stored.embedding, createdAt: stored.createdAt });
	fs.rmSync(path.join(data, "voices", "old-abc123.json"));
	assert.equal(deleteVoice(voice.id), true);
	assert.equal(getVoice(voice.id), null);
	assert.equal(deleteVoice(voice.id), false);
});

test("an upload a killed process left behind is removed on the next add", async () => {
	const data = fixture();
	const stale = path.join(data, "tmp", "voice-stale");
	fs.mkdirSync(stale, { recursive: true });
	fs.writeFileSync(path.join(stale, "upload.mp3"), "audio");
	await addVoice(clip("Noah"));
	assert.deepEqual(tempLeft(data), []);
});
