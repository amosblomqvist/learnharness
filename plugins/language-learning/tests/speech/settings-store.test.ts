import assert from "node:assert/strict";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { LINE_PAUSE, MAX_DIALOGUE_VOICES, readLinePause, voiceIdProblem } from "../../src/speech/settings-shape.ts";
import { createSettingsStore, isBaseCode, readVoiceRef } from "../../src/speech/settings-store.ts";

const folder = (t: { after(fn: () => void): void }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-speech-settings-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("a Voice ID is one short token: empty, blank, too long, spaces, punctuation and non-strings are refused", () => {
  for (const good of ["abc", "21m00Tcm4TlvDq8ikWAM", "voice-a_1.b", "x".repeat(64)]) assert.equal(voiceIdProblem(good), undefined, good);
  for (const bad of ["", "   ", "x".repeat(65), "a b", "a. Reveal", "-a", "a\u0000b", "a\nb", "a\u007fb", "v\u00a0b", 7, null, undefined]) {
    assert.equal(voiceIdProblem(bad), "Enter a valid Voice ID.", JSON.stringify(bad));
  }
});

test("the pause between lines accepts the slider's ends and refuses anything else", () => {
  assert.equal(readLinePause(LINE_PAUSE.min), 0);
  assert.equal(readLinePause(LINE_PAUSE.max), 1.5);
  for (const bad of [-0.01, Number.NaN, Number.POSITIVE_INFINITY, "0.4", null]) assert.equal(readLinePause(bad), undefined, String(bad));
});

test("a language voice's key is a lowercase base code of 2 or 3 letters", () => {
  for (const good of ["de", "zh", "yue"]) assert.equal(isBaseCode(good), true, good);
  for (const bad of ["DE", "pt-BR", "d", "deut", "", 7]) assert.equal(isBaseCode(bad), false, String(bad));
});

test("a saved voice keeps a trimmed ID and name and only bounded string labels", () => {
  assert.equal(readVoiceRef({ voiceId: " " }), undefined, "no usable ID");
  assert.equal(readVoiceRef("voice"), undefined);
  assert.deepEqual(readVoiceRef({ voiceId: " v1 ", name: "  Ana  ", labels: { accent: " castilian ", age: 30, empty: " " } }),
    { voiceId: "v1", name: "Ana", labels: { accent: "castilian" } });
  assert.deepEqual(readVoiceRef({ voiceId: "v1", name: " " }), { voiceId: "v1" }, "a blank name is left out");
  const many = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`k${index}`, "x".repeat(250)]));
  const voice = readVoiceRef({ voiceId: "v1", name: "n".repeat(250), labels: { ...many, ["k".repeat(41)]: "too long a key" } })!;
  assert.equal(voice.name!.length, 200);
  assert.equal(Object.keys(voice.labels!).length, 20, "at most 20 labels");
  assert.ok(Object.values(voice.labels!).every(label => label.length === 200));
  assert.ok(!Object.keys(voice.labels!).some(key => key.length > 40));
});

test("a saved settings file is read field by field: bad fields take their defaults, voices are deduplicated and capped", t => {
  const dir = folder(t);
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({
    version: 1, provider: "", voiceId: "v-main", voice: { voiceId: "v-other", name: "Not this one" }, modelId: 5,
    model: { id: "m", label: "M", maxTextLength: 0, languages: [] },
    languageVoices: { de: { voiceId: "v-de" }, DE: { voiceId: "v-x" }, fr: { voiceId: "" } },
    dialogue: { modelId: "", voices: [{ voiceId: "a" }, { voiceId: "a" }, { voiceId: "b" }, { voiceId: "c" }, { voiceId: "d" }], showQuestions: "never", pauseSeconds: 9, showSpeaker: "yes" },
  }));
  const store = createSettingsStore(dir);
  assert.equal(store.notice, undefined, "readable, so nothing was reset");
  assert.deepEqual(store.settings(), {
    provider: "elevenlabs", voiceId: "v-main", modelId: "eleven_flash_v2_5",
    languageVoices: { de: { voiceId: "v-de" } },
    dialogue: { modelId: "eleven_v4", voices: [{ voiceId: "a" }, { voiceId: "b" }, { voiceId: "c" }], showQuestions: "start", pauseSeconds: 0.4, showSpeaker: true },
  });
  assert.equal(store.settings().dialogue.voices.length, MAX_DIALOGUE_VOICES);
});

test("the settings store hands out copies: changing one does not change what it holds", t => {
  const store = createSettingsStore(folder(t));
  const copy = store.settings();
  copy.voiceId = "changed";
  copy.dialogue.voices.push({ voiceId: "x" });
  assert.equal(store.settings().voiceId, "");
  assert.deepEqual(store.settings().dialogue.voices, []);
});
