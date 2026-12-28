import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const read = (file: string) => fs.readFileSync(new URL(`../../src/${file}`, import.meta.url), "utf8");

test("on-screen texts send the learner to Language Learning settings, not to Listening", () => {
  for (const file of ["speech/engine/elevenlabs.ts", "speech/engine/service.ts", "speech/settings-store.ts", "speech/settings-view.ts", "speech/README.md", "main.ts"]) {
    const source = read(file);
    assert.doesNotMatch(source, /Listening settings|Listening plugin|saved Listening|Listening (starts|stores|speaks|stops)/, file);
  }
  for (const file of ["speech/engine/elevenlabs.ts", "speech/engine/service.ts"]) assert.match(read(file), /Language Learning settings/, file);
});

test("the settings page has no section headings, and texts name Language Learning", () => {
  assert.doesNotMatch(read("main.ts"), /"Text-to-speech"|"Language repository"/);
  assert.doesNotMatch(read("repository/main.ts"), /Language Repository uses/);
});

test("texts about the extractor and auditor point to the host's Agent settings and its Cheap model", () => {
  // The pronunciation handler's message is checked in tests/repository/backend-pronunciations.test.ts.
  for (const file of ["repository/page/words-text.ts", "repository/README.md"]) {
    const source = read(file);
    assert.doesNotMatch(source, /Settings → Agents/, file);
    assert.match(source, /Cheap\**\)? ?.*Settings → Agent\b|Settings → Agent\b.*Cheap/, file);
  }
});
