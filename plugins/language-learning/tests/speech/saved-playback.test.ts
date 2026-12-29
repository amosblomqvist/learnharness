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
    load: async (questionId, chatId) => files.read({ questionId, chatId }),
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
  assert.deepEqual(files.read({ questionId: "q1", chatId: "c1" }), { speed: 0.75, rates: [0.75, 1], lineReplays: [{ line: 1, count: 3, rates: [0.75, 1] }] });
});

test("an unreadable file is left as it is", async t => {
  const { directory, files } = filesIn(t);
  fs.mkdirSync(path.join(directory, "playback"));
  const file = path.join(directory, "playback", "c1.q1.json");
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
  files.purge("c9");
  files.save(good);
  files.save({ ...good, questionId: "q2", chatId: "c2" });
  files.purge("c1");
  assert.deepEqual(fs.readdirSync(path.join(directory, "playback")), ["c2.q2.json"]);
});

test("a stale save keeps what was heard slowly, and another session's save for the question stands apart", t => {
  const { files } = filesIn(t);
  files.save({ questionId: "q1", chatId: "c1", speed: 0.75, rates: [0.75], lineReplays: [{ line: 1, count: 2, rates: [0.75] }] });
  files.save({ questionId: "q1", chatId: "c1", speed: 1, rates: [1], lineReplays: [{ line: 1, count: 1, rates: [1] }] });
  const kept = { speed: 1, rates: [0.75, 1], lineReplays: [{ line: 1, count: 2, rates: [0.75, 1] }] };
  assert.deepEqual(files.read({ questionId: "q1", chatId: "c1" }), kept);
  assert.equal(files.read({ questionId: "q1", chatId: "c2" }), null);
  files.save({ questionId: "q1", chatId: "c2", speed: 1, rates: [], lineReplays: [] });
  assert.deepEqual(files.read({ questionId: "q1", chatId: "c1" }), kept);
  files.save({ questionId: "q3", chatId: "c2", speed: 1, rates: [1], lineReplays: [] });
  files.save({ questionId: "q3", chatId: "c1", speed: 0.75, rates: [0.75], lineReplays: [] });
  assert.equal(files.heardSlow("c1", "q3"), true, "a save under another session first changes nothing");
});

test("a save that arrives after its session was deleted writes nothing, and a linked folder is refused", t => {
  const { directory, files } = filesIn(t);
  const late = { questionId: "q1", chatId: "c1", speed: 0.75, rates: [0.75], lineReplays: [] };
  files.save(late);
  files.purge("c1");
  assert.throws(() => createPlaybackFiles(directory).save(late), /deleted/);
  assert.throws(() => createPlaybackFiles(directory, () => false).save({ ...late, chatId: "c3" }), /deleted/);
  assert.deepEqual(fs.readdirSync(path.join(directory, "playback")), []);
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "lh-elsewhere-"));
  t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
  fs.rmSync(path.join(directory, "playback"), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(directory, "playback"));
  assert.throws(() => files.save({ ...late, chatId: "c4" }), /not a folder/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test("an open card takes in the slow speed another window saved", async t => {
  const { files } = filesIn(t);
  const here = createPlaybackStore(saverOf(files)), there = createPlaybackStore(saverOf(files));
  here.open("q1", "c1");
  there.open("q1", "c1");
  await settle();
  there.update("q1", record => lineStarted(startedAt(record, 1), 1, 1));
  here.update("q1", record => lineStarted(startedAt(record, 0.75), 1, 0.75));
  await settle();
  await settle();
  there.refresh("q1");
  await settle();
  await settle();
  assert.deepEqual(there.get("q1").rates, [1, 0.75]);
  assert.deepEqual(there.get("q1").lineReplays, [{ line: 1, count: 1, rates: [1, 0.75] }]);
  assert.equal(there.get("q1").speed, undefined, "the other window's speed switch stays its own");
});

test("a window that only listened never undoes the speed chosen in another", async t => {
  const { files } = filesIn(t);
  const here = createPlaybackStore(saverOf(files)), there = createPlaybackStore(saverOf(files));
  const chosen = speedMemory(here, "q1", "c1"), other = speedMemory(there, "q1", "c1");
  await settle();
  chosen.choose(0.75);
  await settle();
  there.refresh("q1");
  await settle();
  await settle();
  assert.equal(other.current(), 1);
  there.update("q1", record => startedAt(record, 1));
  await settle();
  await settle();
  assert.deepEqual(files.read({ questionId: "q1", chatId: "c1" }), { speed: 0.75, rates: [1], lineReplays: [] });
  other.choose(0.75);
  other.choose(1);
  await settle();
  await settle();
  assert.equal(files.read({ questionId: "q1", chatId: "c1" })!.speed, 1, "a choice made there is kept");
  chosen.choose(0.75);
  await settle();
  await settle();
  assert.equal(files.read({ questionId: "q1", chatId: "c1" })!.speed, 0.75, "pressing the speed already shown here counts too");
});

test("a slow listen saved for this chat's question is known when the answer is accepted", t => {
  const { files } = filesIn(t);
  files.save({ questionId: "q1", chatId: "c1", rates: [1], lineReplays: [{ line: 1, count: 1, rates: [0.75] }] });
  files.save({ questionId: "q2", chatId: "c1", rates: [1], lineReplays: [] });
  assert.deepEqual([files.heardSlow("c1", "q1"), files.heardSlow("c1", "q2"), files.heardSlow("c2", "q1"), files.heardSlow("c1", "none")], [true, false, false, false]);
});

test("removing a session's playback takes its crash leftovers and its damaged files", t => {
  const { directory, files } = filesIn(t);
  files.save({ questionId: "kept", chatId: "keep", speed: 1, rates: [1], lineReplays: [] });
  const folder = path.join(directory, "playback");
  fs.writeFileSync(path.join(folder, ".q1.json-0000.tmp"), '{"chatId":"gone"');
  fs.writeFileSync(path.join(folder, "gone.q2.json"), '{"chatId":"gone", torn');
  files.purge("gone");
  assert.deepEqual(fs.readdirSync(folder), ["keep.kept.json"]);
});

test("nothing is saved from a session whose traces are to be removed, though it is still there", t => {
  const { directory } = filesIn(t);
  const files = createPlaybackFiles(directory, () => true, chatId => chatId === "gone");
  files.save({ questionId: "q1", chatId: "gone", speed: 0.75, rates: [0.75], lineReplays: [] });
  files.save({ questionId: "q1", chatId: "keep", speed: 1, rates: [1], lineReplays: [] });
  assert.deepEqual(fs.readdirSync(path.join(directory, "playback")), ["keep.q1.json"]);
});
