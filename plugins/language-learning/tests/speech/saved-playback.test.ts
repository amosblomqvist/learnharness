import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createPlaybackFiles } from "../../src/speech/playback-files.ts";
import { createPlaybackStore, lineStarted, speedMemory, startedAt, type PlaybackSaver } from "../../src/speech/playback-state.ts";

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
function filesIn(t: { after(fn: () => void): void }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-playback-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, files: createPlaybackFiles(directory) };
}
/** The store as the page wires it, straight onto the files. */
function saverOf(files: ReturnType<typeof createPlaybackFiles>): PlaybackSaver {
  return {
    load: async questionId => files.read({ questionId }),
    save: async (questionId, chatId, saved) => files.save({ questionId, chatId, ...saved }),
  };
}

test("a reload keeps a question's speed and that it was heard slowly; a new question starts at 1×", async t => {
  const { files } = filesIn(t);
  const before = createPlaybackStore(saverOf(files));
  const speed = speedMemory(before, "q1", "c1");
  await settle();
  speed.choose(0.75);
  before.update("q1", record => startedAt(record, 0.75));
  before.update("q1", record => lineStarted(record, 2, 0.75));
  await settle();

  const after = createPlaybackStore(saverOf(files));
  const restored = speedMemory(after, "q1", "c1");
  const fresh = speedMemory(after, "q2", "c1");
  await settle();
  assert.equal(restored.current(), 0.75);
  assert.equal(fresh.current(), 1);
  assert.deepEqual(after.get("q1").rates, [0.75]);
  assert.deepEqual(after.get("q1").lineReplays, [{ line: 2, count: 1, rates: [0.75] }]);
  assert.equal(after.get("q1").completed, false, "the full-playback gate is not kept");
});

test("what happens before the saved playback arrives is joined with it, never written over it", async t => {
  const { files } = filesIn(t);
  files.save({ questionId: "q1", chatId: "c1", speed: 0.75, rates: [0.75], lineReplays: [{ line: 1, count: 2, rates: [0.75] }] });
  const store = createPlaybackStore(saverOf(files));
  store.open("q1", "c1");
  store.update("q1", record => startedAt(record, 1));
  store.update("q1", record => lineStarted(record, 1, 1));
  await settle();
  await settle();
  assert.deepEqual(files.read({ questionId: "q1" }), { speed: 0.75, rates: [0.75, 1], lineReplays: [{ line: 1, count: 3, rates: [0.75, 1] }] });
});

test("an unreadable file is left as it is", async t => {
  const { directory, files } = filesIn(t);
  fs.mkdirSync(path.join(directory, "playback"));
  const file = path.join(directory, "playback", "q1.json");
  fs.writeFileSync(file, '{"version":2}');
  t.mock.method(console, "warn", () => {});
  const store = createPlaybackStore(saverOf(files));
  store.open("q1", "c1");
  await settle();
  store.update("q1", record => startedAt(record, 0.75));
  await settle();
  assert.equal(fs.readFileSync(file, "utf8"), '{"version":2}');
});

test("only well-formed values are saved, and purging a session removes its files alone", t => {
  const { directory, files } = filesIn(t);
  const good = { questionId: "q1", chatId: "c1", speed: 1, rates: [1], lineReplays: [] };
  for (const bad of [{ ...good, questionId: "../x" }, { ...good, chatId: "" }, { ...good, speed: 2 }, { ...good, rates: [1, 1] }, { ...good, lineReplays: [{ line: 0, count: 1, rates: [] }] }])
    assert.throws(() => files.save(bad), JSON.stringify(bad));
  files.purge("c1");
  files.save(good);
  files.save({ ...good, questionId: "q2", chatId: "c2" });
  files.purge("c1");
  assert.deepEqual(fs.readdirSync(path.join(directory, "playback")), ["q2.json"]);
});
