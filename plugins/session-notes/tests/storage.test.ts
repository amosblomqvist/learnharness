import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { activate } from "../src/backend.ts";
import type { NoteSnapshot, SaveResult } from "../src/storage.ts";
import { createDocuments, type DocumentState } from "../src/documents.ts";

async function backend(t: TestContext) {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), "session-notes-store-"));
  const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
  const signal = new AbortController().signal;
  const teaching = { id: "teach", title: "Teaching fixture", createdAt: "", updatedAt: "", messages: [] };
  const practice = { ...teaching, id: "practice", kind: "practice" as const };
  const sessions = new Map<string, typeof teaching & { kind?: "practice" | `fixture:${string}` }>([[teaching.id, teaching], [practice.id, practice]]);
  const cleanup = activate({ dataDirectory, signal, learning: { getSession: id => sessions.get(id) ?? null }, handle(name, handler) {
    handlers.set(name, handler);
    return () => { handlers.delete(name); };
  } });
  t.after(async () => { await cleanup(); await rm(dataDirectory, { force: true, recursive: true }); });
  return { dataDirectory, sessions, invoke: async (method: string, input: unknown) => handlers.get(method)!(input),
    read: async (sessionId: string) => await handlers.get("read-note")!({ sessionId }) as NoteSnapshot,
    save: async (sessionId: string, text: string, expected: NoteSnapshot["revision"]) => await handlers.get("save-note")!({ sessionId, text, expected }) as SaveResult };
}

test("opens without a file, replaces UTF-8 atomically, and never mixes saved teaching/practice notes", async t => {
  const store = await backend(t);
  assert.deepEqual(await store.read("teach"), { text: "", revision: null });
  assert.deepEqual(await store.save("teach", "", null), { status: "saved", revision: null });
  assert.deepEqual(await readdir(store.dataDirectory), []);
  const first = "# First\n\nLaTeX $\\pi$ 🚀\n";
  assert.equal((await store.save("teach", first, null)).status, "saved");
  assert.equal(await readFile(path.join(store.dataDirectory, "teach.md"), "utf8"), first);
  const prior = await store.read("teach");
  assert.equal(prior.text, first);
  assert.deepEqual(await store.save("teach", first, null), { status: "saved", revision: prior.revision });
  assert.equal((await store.save("practice", "# Separate", null)).status, "saved");
  assert.equal((await store.save("teach", "", prior.revision)).status, "saved");
  assert.equal((await store.read("teach")).text, "");
  assert.equal((await store.read("practice")).text, "# Separate");
  assert.deepEqual((await readdir(store.dataDirectory)).sort(), ["practice.md", "teach.md"]);
});

test("reads and saves in plugin session kinds of either shape, and still refuses a missing session", async t => {
  const store = await backend(t);
  for (const [id, kind] of [["lesson", "fixture:lesson"], ["drill", "fixture:drill"]] as const) {
    store.sessions.set(id, { id, title: "Plugin fixture", createdAt: "", updatedAt: "", messages: [], kind });
    assert.deepEqual(await store.read(id), { text: "", revision: null });
    assert.equal((await store.save(id, `# ${id}`, null)).status, "saved");
    assert.equal((await store.read(id)).text, `# ${id}`);
  }
  await assert.rejects(store.read("missing"), /only available for saved sessions/);
  await assert.rejects(store.save("missing", "No", null), /only available for saved sessions/);
});

test("racing writers cannot silently overwrite a different note; queued reads see the outcome", async t => {
  const store = await backend(t);
  const expected1 = (await store.read("teach")).revision;
  const expected2 = (await store.read("teach")).revision;
  const first = store.save("teach", "A", expected1);
  const second = store.save("teach", "B", expected2);
  const read = store.read("teach");
  assert.equal((await first).status, "saved");
  assert.deepEqual(await second, { status: "conflict" });
  assert.equal((await read).text, "A");
  const expected3 = (await read).revision;
  await writeFile(path.join(store.dataDirectory, "teach.md"), "outside");
  assert.deepEqual(await store.save("teach", "C", expected3), { status: "conflict" });
  assert.equal((await store.read("teach")).text, "outside");
});

test("a second frontend retains its editable dirty draft across close/reopen without overwriting the first frontend", async t => {
  const store = await backend(t);
  const first = createDocuments(store, new AbortController().signal)("teach");
  const openSecond = createDocuments(store, new AbortController().signal);
  const second = openSecond("teach");
  const closeFirst = first.observe(() => {});
  let snapshot: DocumentState | undefined;
  const off = second.observe(state => { snapshot = state; });
  await Promise.all([first.flush(), second.flush()]);
  first.edit("first window");
  await first.flush();
  closeFirst();
  second.edit("second window");
  await assert.rejects(second.append("selected passage"), /changed outside this editor/);
  assert.equal(snapshot?.error?.kind, "conflict");
  assert.equal(snapshot?.text, "second window\n\nselected passage");
  off();
  await assert.rejects(second.flush(), /changed outside this editor/);
  const offAgain = openSecond("teach").observe(state => { snapshot = state; });
  assert.equal(snapshot?.text, "second window\n\nselected passage");
  assert.equal(snapshot?.dirty, true);
  assert.equal((await store.read("teach")).text, "first window");
  await second.loadSaved("wrong draft");
  assert.equal(snapshot?.dirty, true, "discard only the draft confirmed by the user");
  await second.loadSaved("second window\n\nselected passage");
  assert.equal(snapshot?.text, "first window");
  assert.equal(snapshot?.dirty, false);
  assert.equal(snapshot?.error, null);
  assert.equal(snapshot?.reset, 1);
  assert.equal((await store.read("teach")).text, "first window", "loading the saved revision must not write");
  second.edit("first window with a new edit");
  await second.flush();
  assert.equal((await store.read("teach")).text, "first window with a new edit");
  offAgain();
});

test("refuses unsafe names, unsaved targets, invalid requests and unreadable text without creating or replacing notes", async t => {
  const store = await backend(t);
  for (const id of ["../escape", "a/b", "a\\b", "..", "NUL", "x".repeat(251)]) {
    await assert.rejects(store.read(id), /valid saved session ID/);
    await assert.rejects(store.save(id, "No", null), /valid saved session ID/);
  }
  await assert.rejects(store.save("missing", "No", null), /only available for saved/);
  await assert.rejects(store.invoke("save-note", { sessionId: "teach", text: 10, expected: null }), /note text/);
  await assert.rejects(store.invoke("save-note", { sessionId: "teach", text: "yes", expected: "wrong" }), /note revision/);
  await assert.rejects(store.save("teach", "\ud800", null), /note text/);
  assert.deepEqual(await readdir(store.dataDirectory), []);
  const file = path.join(store.dataDirectory, "teach.md");
  await writeFile(file, Buffer.from([255, 254]));
  await assert.rejects(store.read("teach"), /encoded data/);
  await assert.rejects(store.save("teach", "No", null), /encoded data/);
  assert.deepEqual(await readFile(file), Buffer.from([255, 254]));
  store.sessions.delete("teach");
  await assert.rejects(store.read("teach"), /only available for saved/);
  assert.deepEqual(await readFile(file), Buffer.from([255, 254]));
});

test("does not follow a note symlink on read or replace", { skip: process.platform === "win32" }, async t => {
  const store = await backend(t);
  const destination = path.join(store.dataDirectory, "untouched");
  await writeFile(destination, "outside");
  await symlink(destination, path.join(store.dataDirectory, "teach.md"));
  await assert.rejects(store.read("teach"), /not a regular file/);
  await assert.rejects(store.save("teach", "No", null), /not a regular file/);
  assert.equal(await readFile(destination, "utf8"), "outside");
});
