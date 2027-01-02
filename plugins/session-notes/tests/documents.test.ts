import assert from "node:assert/strict";
import { test } from "node:test";
import { appendParagraph, createDocuments, type DocumentState } from "../src/documents.ts";
import type { NoteSnapshot, SaveResult } from "../src/storage.ts";

const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture() {
  const scope = new AbortController();
  const writes: { id: string; text: string; expected: string | null }[] = [];
  const snapshots = new Map<string, NoteSnapshot>();
  const clock = new Map<() => void, number>();
  let now = 0;
  const dirty: boolean[] = [];
  let onRead: ((id: string) => Promise<NoteSnapshot>) | undefined;
  let onSave: (() => Promise<void>) | undefined;
  const open = createDocuments({
    async read(id) { return onRead ? onRead(id) : snapshots.get(id) ?? { text: "", revision: null }; },
    async save(id, text, expected): Promise<SaveResult> {
      writes.push({ id, text, expected });
      await onSave?.();
      const revision = String(writes.length);
      snapshots.set(id, { text, revision });
      return { status: "saved", revision };
    },
  }, scope.signal, (run, after) => {
    clock.set(run, now + after);
    return () => { clock.delete(run); };
  }, pending => { dirty.push(pending); });
  const mount = (id: string) => {
    const note = open(id);
    let state: DocumentState;
    const close = note.observe(snapshot => { state = snapshot; });
    return { note, close, state: () => state };
  };
  return { scope, writes, snapshots, open, mount, dirty,
    setRead: (value: typeof onRead) => { onRead = value; }, setSave: (value: typeof onSave) => { onSave = value; },
    advance(ms: number) {
      now += ms;
      for (const [run, when] of clock) if (when <= now) { clock.delete(run); run(); }
    },
  };
}

test("append preserves the projected bytes and fills only a missing paragraph separator", () => {
  const selection = "  projected words\n$x$\n";
  assert.equal(appendParagraph("", selection), selection);
  assert.equal(appendParagraph("note", selection), `note\n\n${selection}`);
  assert.equal(appendParagraph("note\n", selection), `note\n\n${selection}`);
  assert.equal(appendParagraph("note\n \n", selection), `note\n \n${selection}`);
  assert.equal(appendParagraph("note\r\n", selection), `note\r\n\r\n${selection}`);
});

test("autosave waits for 500 ms of inactivity; close flushes only its session and reopen sees pending text", async () => {
  const f = fixture();
  const teaching = f.mount("teach"), practice = f.mount("practice");
  await turn();
  assert.deepEqual(f.writes, []);
  teaching.note.edit("a");
  f.advance(499); await turn();
  teaching.note.edit("ab");
  f.advance(499); await turn();
  assert.deepEqual(f.writes, []);
  f.advance(1); await turn();
  assert.deepEqual(f.writes, [{ id: "teach", text: "ab", expected: null }]);
  const hold = deferred<void>();
  f.setSave(() => hold.promise);
  teaching.note.edit("abc");
  practice.note.edit("other session");
  teaching.close(); await turn();
  assert.deepEqual(f.writes.at(-1), { id: "teach", text: "abc", expected: "1" });
  assert.equal(f.writes.length, 2);
  const reopened = f.mount("teach");
  assert.equal(reopened.state().text, "abc");
  assert.equal(reopened.state().dirty, true);
  hold.resolve(); await turn();
  assert.equal(reopened.state().dirty, false);
  practice.close(); reopened.close(); await turn();
  assert.deepEqual(f.writes.at(-1), { id: "practice", text: "other session", expected: null });
  assert.equal(f.writes.length, 3);
});

test("early flush starts loaded saves immediately and the window stays dirty until all saves succeed", async () => {
  const f = fixture();
  const a = f.mount("teach"), b = f.mount("practice"); await turn();
  const hold = deferred<void>();
  f.setSave(() => hold.promise);
  a.note.edit("one"); b.note.edit("two");
  assert.deepEqual(f.dirty, [true]);
  f.open.flushPending();
  assert.equal(f.writes.length, 2, "loaded note writes start before a dismissal callback returns");
  assert.equal(a.state().saving, true);
  assert.equal(b.state().saving, true);
  assert.deepEqual(f.dirty, [true]);
  hold.resolve(); await turn();
  assert.deepEqual(f.dirty, [true, false]);
  f.advance(500); await turn();
  assert.equal(f.writes.length, 2);
  a.close(); b.close();
});

test("activation abort does not flush a newer draft or begin a second write after an accepted write", async () => {
  const f = fixture();
  const panel = f.mount("teach"); await turn();
  const hold = deferred<void>();
  f.setSave(() => hold.promise);
  panel.note.edit("accepted before abort");
  const accepted = panel.note.flush();
  panel.note.edit("newer unsaved draft");
  f.open.flushPending();
  f.scope.abort();
  hold.resolve(); await accepted;
  f.advance(500); f.open.flushPending(); await turn();
  assert.deepEqual(f.writes, [{ id: "teach", text: "accepted before abort", expected: null }]);
});

test("a selection is ordered with in-flight autosave and the following edit, not overwritten by either", async () => {
  const f = fixture();
  const panel = f.mount("teach"); await turn();
  const hold = deferred<void>();
  f.setSave(() => hold.promise);
  panel.note.edit("draft");
  f.advance(500); await turn();
  const added = f.open("teach").append("highlighted");
  assert.equal(panel.state().text, "draft\n\nhighlighted");
  panel.note.edit("newer draft\n\nhighlighted");
  hold.resolve(); await added;
  assert.deepEqual(f.writes, [
    { id: "teach", text: "draft", expected: null },
    { id: "teach", text: "draft\n\nhighlighted", expected: "1" },
  ]);
  f.advance(499); await turn();
  assert.equal(f.writes.length, 2);
  f.advance(1); await turn();
  assert.deepEqual(f.writes.at(-1), { id: "teach", text: "newer draft\n\nhighlighted", expected: "2" });
  panel.close();
});

test("closed-panel append shares its read with a new mount and retains both selections across a failed save", async () => {
  const f = fixture();
  const load = deferred<NoteSnapshot>();
  f.setRead(() => load.promise);
  f.setSave(async () => { throw new Error("disk full"); });
  const first = f.open("teach").append("one");
  const second = f.open("teach").append("two");
  const panel = f.mount("teach");
  assert.equal(panel.state().text, null);
  load.resolve({ text: "existing", revision: "base" });
  await Promise.all([assert.rejects(first, /disk full/), assert.rejects(second, /disk full/)]);
  assert.equal(panel.state().error?.kind, "save");
  assert.equal(panel.state().text, "existing\n\none\n\ntwo");
  assert.equal(panel.state().dirty, true);
  f.setSave(undefined);
  await panel.note.flush();
  assert.equal(panel.state().error, null);
  assert.equal(panel.state().dirty, false);
  assert.deepEqual(f.snapshots.get("teach"), { text: "existing\n\none\n\ntwo", revision: "2" });
  panel.close();
});

test("a read failure does not turn a closed-panel append into a write against a blank document", async () => {
  const f = fixture();
  f.setRead(async () => { throw new Error("read failed"); });
  await assert.rejects(f.open("teach").append("kept selection"), /read failed/);
  assert.deepEqual(f.writes, []);
  const panel = f.mount("teach");
  assert.equal(panel.state().text, null);
  assert.equal(panel.state().error?.kind, "read");
  f.setRead(async () => ({ text: "actual source", revision: "base" }));
  await panel.note.flush();
  assert.deepEqual(f.writes, [{ id: "teach", text: "actual source\n\nkept selection", expected: "base" }]);
  panel.close();
});
