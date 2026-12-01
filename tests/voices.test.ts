import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { VoiceInputError, addVoice, deleteVoice, getVoice, listVoices, voiceDeps } from "../src/server/voices.ts";

const original = { ...voiceDeps };
const made: string[] = [];
afterEach(() => {
	Object.assign(voiceDeps, original);
	for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A data folder of its own, voice tools ready, and seams standing in for ffmpeg, ffprobe and the encoder. */
function fixture(o: { seconds?: number; readable?: boolean } = {}) {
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
	voiceDeps.embed = async () => Array.from({ length: 192 }, (_, i) => i / 192);
	return data;
}

const clip = (name: string, consent = true) => ({ name, bytes: new Uint8Array([1, 2, 3]), filename: "clip.mp3", consent });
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

test("a voice without the consent confirmation is refused", async () => {
	fixture();
	await assert.rejects(addVoice(clip("Noah", false)), (e: unknown) => e instanceof VoiceInputError);
	assert.deepEqual(listVoices(), []);
});

test("a good add stores exactly the five fields and no audio", async () => {
	const data = fixture();
	const voice = await addVoice(clip("  Noah  "));
	assert.equal(voice.name, "Noah");
	assert.equal("embedding" in voice, false);
	const stored = JSON.parse(fs.readFileSync(path.join(data, "voices", `${voice.id}.json`), "utf8"));
	assert.deepEqual(Object.keys(stored).sort(), ["consentedAt", "createdAt", "embedding", "id", "name"]);
	assert.equal(stored.embedding.length, 192);
	assert.deepEqual(getVoice(voice.id), stored);
	assert.deepEqual(listVoices(), [voice]);
	const files = (fs.readdirSync(data, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(data, f)).isFile());
	assert.deepEqual(files, [path.join("voices", `${voice.id}.json`)]);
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
