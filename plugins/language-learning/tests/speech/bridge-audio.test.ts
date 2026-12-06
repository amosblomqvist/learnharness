/** The backend's audio reply, read into a clip: base64 bytes with an audio type, and a warning when there is one. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeAudio } from "../../src/speech/bridge-audio.ts";

const UNUSABLE = { message: "Text-to-speech returned unusable audio. Try again." };

test("a reply's base64 becomes the clip's bytes, typed as sent, with its warning", async () => {
  const clip = decodeAudio({ mimeType: "audio/mpeg", audioBase64: Buffer.from([0, 1, 254, 255]).toString("base64"), warning: "Shortened." });
  assert.equal(clip.blob.type, "audio/mpeg");
  assert.deepEqual([...new Uint8Array(await clip.blob.arrayBuffer())], [0, 1, 254, 255]);
  assert.equal(clip.warning, "Shortened.");
});

test("a warning that isn't text is left out, and an empty clip is still a clip", async () => {
  const clip = decodeAudio({ mimeType: "audio/wav", audioBase64: "", warning: 3 });
  assert.equal("warning" in clip, false);
  assert.equal(clip.blob.size, 0);
});

test("a reply that is not an object, has no audio type or no base64 text is refused", () => {
  for (const reply of [null, undefined, "audio", 3, {}, { mimeType: "text/plain", audioBase64: "" }, { mimeType: "audio/mpeg" }, { mimeType: "audio/mpeg", audioBase64: [1] }, { audioBase64: "" }]) {
    assert.throws(() => decodeAudio(reply), UNUSABLE, JSON.stringify(reply));
  }
});
