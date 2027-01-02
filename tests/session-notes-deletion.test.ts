import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { after, beforeEach, it, type TestContext } from "node:test";
import { folderDeletionScope } from "../src/core/session-folders.ts";
import { activate as activateNotes } from "../plugins/session-notes/src/backend.ts";
import type { NoteSnapshot, SaveResult } from "../plugins/session-notes/src/storage.ts";
import { retrySessionNoteCleanup } from "../src/store/session-notes-cleanup.ts";

const parent = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-notes-deletion-"));
const data = path.join(parent, "learning");
const notes = path.join(data, "core-plugin-data", "session-notes");
const chats = path.join(data, "chats");
const retries = path.join(notes, ".delete-retries");
const noteAt = (id: string) => path.join(notes, id + ".md");
const chatAt = (id: string) => path.join(chats, id + ".json");
process.env.LH_DATA_DIR = data;
process.env.LH_AUTH_FILE = path.join(parent, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
const { stores } = await import("../src/server/stores.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { DELETE: sessionDelete } = await import("../app/api/chats/[id]/route.ts");
const { DELETE: folderDelete } = await import("../app/api/graph/sources/folders/[id]/route.ts");
const { DELETE: sourceDelete } = await import("../app/api/graph/sources/route.ts");

beforeEach(() => {
	fs.rmSync(data, { force: true, recursive: true });
	fs.mkdirSync(notes, { recursive: true });
	fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}\n");
});
after(() => fs.rmSync(parent, { force: true, recursive: true }));

const chat = (kind?: "practice") => stores.chatStore.createChat("Synthetic lesson", kind);
const seedNote = (id: string, text = "# Synthetic note\n") => fs.writeFileSync(noteAt(id), text);
const remove = (id: string, mode = "preserve") => sessionDelete(
	new Request("http://localhost/api/chats/" + encodeURIComponent(id) + "?mode=" + mode, { method: "DELETE" }), { params: Promise.resolve({ id }) },
);
const lock = (t: TestContext, ids: string[]) => {
	const files = new Set(ids.map(noteAt));
	const original = fs.unlinkSync;
	return t.mock.method(fs, "unlinkSync", (file: fs.PathLike) => {
		if (typeof file === "string" && files.has(file)) throw Object.assign(new Error("Fixture sharing violation"), { code: "EPERM" });
		return original(file);
	});
};
const native = (t: TestContext) => {
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const cleanup = activateNotes({ dataDirectory: notes, signal: new AbortController().signal,
		learning: { getSession: id => stores.chatStore.getChat(id) },
		handle(name, handler) { handlers.set(name, handler); return () => { handlers.delete(name); }; },
	});
	t.after(cleanup);
	return { read: async (id: string) => await handlers.get("read-note")!({ sessionId: id }) as NoteSnapshot,
		save: async (id: string, text: string, expected: NoteSnapshot["revision"]) => await handlers.get("save-note")!({ sessionId: id, text, expected }) as SaveResult };
};
const retry = () => retrySessionNoteCleanup({ data, chats });
const restartCleanup = () => {
	const entry = new URL("../src/store/session-notes-cleanup.ts", import.meta.url).href;
	const script = `const { retrySessionNoteCleanup } = await import(process.argv[1]);
		await retrySessionNoteCleanup({data: process.argv[2], chats: process.argv[3]});`;
	execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, entry, data, chats], { timeout: 15_000 });
};

it("permanently deletes only the selected native Notes file, regardless of Notes activation or traces mode", async t => {
	const teach = chat(), practice = chat("practice"), kept = chat();
	const note = native(t);
	assert.equal((await note.save(teach.id, "Teaching", null)).status, "saved");
	assert.equal((await remove(teach.id)).status, 200);
	await assert.rejects(note.read(teach.id), /only available for saved/);
	assert.equal(fs.existsSync(noteAt(teach.id)), false);
	seedNote(practice.id);
	seedNote(kept.id, "Keep this");
	const alternate = path.join(data, "plugins", "session-cheat-sheets");
	fs.mkdirSync(alternate, { recursive: true });
	const alternateFile = path.join(alternate, practice.id + ".md");
	fs.writeFileSync(alternateFile, "Unrelated plugin file");
	const oldTemporary = path.join(notes, ".note-8a4fea91-de70-4c75-ae92-fde7b9120508.tmp");
	fs.writeFileSync(oldTemporary, "Ambiguous older write, not part of this delete");

	// The package is disabled by default; cleanup must not load/enable it.
	const settings = path.join(data, "plugins-state.json");
	const before = JSON.stringify({ enabled: { "session-notes": false }, communityEnabled: false });
	fs.writeFileSync(settings, before);
	const response = await remove(practice.id, "purge");
	assert.equal(response.status, 200);
	assert.equal((await response.json()).notesCleanupWarning, undefined);
	assert.equal(fs.existsSync(noteAt(practice.id)), false);
	assert.equal(fs.readFileSync(noteAt(kept.id), "utf8"), "Keep this");
	assert.equal(fs.readFileSync(alternateFile, "utf8"), "Unrelated plugin file");
	assert.ok(fs.existsSync(oldTemporary));
	assert.equal(fs.existsSync(retries), false, "normal deletes do not journal");
	assert.equal(fs.readFileSync(settings, "utf8"), before);
});

it("removes Notes owned by a saved third-party session even when its plugin is disabled", async () => {
	const item = stores.chatStore.createChat("Plugin session", "example-notes:free", { shape: "free" });
	seedNote(item.id);
	const result = await remove(item.id);
	assert.equal(result.status, 200);
	assert.equal(fs.existsSync(noteAt(item.id)), false);
	assert.ok(!stores.chatStore.getChat(item.id));
});

it("missing, blocked, invalid or failed deletes leave saved notes untouched and never authorize cleanup", async t => {
	const item = chat(), kept = chat();
	seedNote(item.id); seedNote(kept.id); seedNote("missing");
	assert.equal((await remove("missing")).status, 404);
	assert.equal((await remove("../" + kept.id)).status, 404);
	assert.equal((await remove(item.id, "cancel")).status, 400);
	beginTurn(item.id);
	try { assert.equal((await remove(item.id)).status, 409); }
	finally { endTurn(item.id); }
	const mock = t.mock.method(stores.chatStore, "deleteChat", () => false);
	assert.equal((await remove(item.id)).status, 500);
	mock.mock.restore();
	const alias = "renamed_record";
	fs.copyFileSync(chatAt(item.id), chatAt(alias));
	seedNote(alias);
	assert.equal((await remove(alias)).status, 404, "a different saved record ID is not a deletion target");
	assert.ok(stores.chatStore.getChat(item.id));
	await retry();
	for (const id of [item.id, kept.id, alias, "missing"]) assert.ok(fs.existsSync(noteAt(id)));
	assert.ok(!fs.existsSync(retries));
});

it("uses the reviewed folder and source deletion paths; graph-only source deletion keeps notes", async () => {
	const teaching = chat(), practice = chat("practice"), other = chat();
	for (const item of [teaching, practice, other]) seedNote(item.id);
	stores.graphStore.upsertSource({ id: "imported", filePath: "imported.md", importedAt: "2026-01-01" });
	stores.sourceOrganizationStore.write({ version: 1, folders: [{ id: "folder", name: "Synthetic folder", parentId: null, createdAt: "now" }], placements: {
		[teaching.id]: { folderId: "folder" }, [practice.id]: { folderId: "folder" }, imported: { folderId: "folder" },
	} });
	const reviewed = folderDeletionScope(sourceDirectory.read(), "folder");
	assert.ok(reviewed);
	const removeFolder = (scope: unknown) => folderDelete(new Request("http://localhost/api/graph/sources/folders/folder?mode=preserve",
		{ method: "DELETE", body: JSON.stringify(scope), headers: { "Content-Type": "application/json" } }), { params: Promise.resolve({ id: "folder" }) });
	assert.equal((await removeFolder({ ...reviewed, chatIds: [] })).status, 409);
	assert.ok(fs.existsSync(noteAt(teaching.id)));
	assert.equal((await removeFolder(reviewed)).status, 200);
	assert.equal(fs.existsSync(noteAt(teaching.id)), false);
	assert.equal(fs.existsSync(noteAt(practice.id)), false);
	assert.ok(fs.existsSync(noteAt(other.id)));
	assert.ok(stores.graphStore.readSources().some(source => source.id === "imported"));

	const removeSource = (deleteSessions: boolean) => sourceDelete(new Request("http://localhost/api/graph/sources",
		{ method: "DELETE", body: JSON.stringify({ folderIds: [], sourceIds: [other.id], deleteSessions }),
			headers: { "Content-Type": "application/json" } }));
	assert.equal((await removeSource(false)).status, 200);
	assert.ok(fs.existsSync(noteAt(other.id)));
	assert.equal((await removeSource(true)).status, 200);
	assert.equal(fs.existsSync(noteAt(other.id)), false);
});

it("a locked note returns an honest partial-success warning and records a scoped retry", async t => {
	const item = chat(), kept = chat();
	seedNote(item.id); seedNote(kept.id);
	const mock = lock(t, [item.id]);
	const response = await remove(item.id);
	assert.equal(response.status, 200);
	const body = await response.json();
	assert.equal(body.ok, true);
	assert.match(body.notesCleanupWarning, /retry when it starts/);
	assert.ok(!stores.chatStore.getChat(item.id));
	assert.ok(fs.existsSync(noteAt(item.id)), "the permission failure didn't delete or truncate text");
	assert.equal(fs.readdirSync(retries).length, 1);
	mock.mock.restore();
	restartCleanup(); await retry();
	assert.equal(fs.existsSync(noteAt(item.id)), false);
	assert.deepEqual(fs.readdirSync(retries), []);
	assert.ok(fs.existsSync(noteAt(kept.id)));
});

it("retries after a real Windows delete-sharing lock is released", { skip: process.platform !== "win32", timeout: 30_000 }, async () => {
	const item = chat(), kept = chat();
	seedNote(item.id); seedNote(kept.id);
	// The separate process allows readers, but not deletion or renaming.
	const command = `$ErrorActionPreference = 'Stop'
		$f = [IO.File]::Open($env:LH_TEST_LOCK_NOTE, 'Open', 'Read', 'ReadWrite')
		try { [Console]::WriteLine('held'); [Console]::Out.Flush(); [void][Console]::ReadLine() }
		finally { $f.Dispose() }`;
	const holder = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], {
		env: { ...process.env, LH_TEST_LOCK_NOTE: noteAt(item.id) }, windowsHide: true,
	});
	const exited = once(holder, "exit", { signal: AbortSignal.timeout(15_000) });
	try {
		const [ready] = await Promise.race([
			once(holder.stdout, "data", { signal: AbortSignal.timeout(10_000) }),
			exited.then(() => { throw new Error("Windows note lock exited before becoming ready"); }),
		]);
		assert.equal(String(ready).trim(), "held");
		const response = await remove(item.id);
		assert.equal(response.status, 200);
		assert.match((await response.json()).notesCleanupWarning, /retry when it starts/);
		assert.ok(fs.existsSync(noteAt(item.id)));
		assert.equal(fs.readdirSync(retries).length, 1);
		holder.stdin.end("\n");
		assert.equal((await exited)[0], 0);
		restartCleanup();
		assert.ok(!fs.existsSync(noteAt(item.id)));
		assert.deepEqual(fs.readdirSync(retries), []);
		assert.ok(fs.existsSync(noteAt(kept.id)));
	} finally { if (holder.exitCode === null) holder.kill(); }
});

it("does not retarget a retry to a restored record, replacement note, or preexisting orphan", async t => {
	const restored = chat(), replaced = chat(), unchanged = chat();
	for (const item of [restored, replaced, unchanged]) seedNote(item.id);
	const before = JSON.parse(fs.readFileSync(chatAt(restored.id), "utf8"));
	const mock = lock(t, [restored.id, replaced.id, unchanged.id]);
	for (const { id } of [restored, replaced, unchanged]) {
		const response = await remove(id);
		assert.equal(response.status, 200);
		assert.match((await response.json()).notesCleanupWarning, /retry when it starts/);
	}
	mock.mock.restore();
	before.version = 100;
	fs.writeFileSync(chatAt(restored.id), JSON.stringify(before)); // present but unreadable to the current app
	seedNote(replaced.id, "Independent replacement");
	seedNote("unrelated-orphan");
	fs.writeFileSync(path.join(retries, "unknown.tmp"), "unrelated");
	await retry();
	assert.ok(fs.existsSync(noteAt(restored.id)));
	assert.equal(fs.readFileSync(noteAt(replaced.id), "utf8"), "Independent replacement");
	assert.ok(fs.existsSync(noteAt("unrelated-orphan")));
	assert.equal(fs.existsSync(noteAt(unchanged.id)), false);
	assert.deepEqual(fs.readdirSync(retries), ["unknown.tmp"]);
});

it("reports retention when the receipt directory cannot be verified independently", async t => {
	const item = chat();
	seedNote(item.id);
	fs.writeFileSync(retries, "not a directory");
	lock(t, [item.id]);
	const response = await remove(item.id);
	assert.equal(response.status, 200);
	assert.match((await response.json()).notesCleanupWarning, /may remain/);
	assert.ok(!stores.chatStore.getChat(item.id));
	assert.ok(fs.existsSync(noteAt(item.id)));
	assert.equal(fs.readFileSync(retries, "utf8"), "not a directory");
});

it("never follows an unsafe note file or notes-directory symlink", { skip: process.platform === "win32" }, async () => {
	const linkedFile = chat(), linkedDirectory = chat();
	const elsewhere = fs.mkdtempSync(path.join(parent, "elsewhere-"));
	const external = path.join(elsewhere, linkedFile.id + ".md");
	fs.writeFileSync(external, "Outside");
	fs.symlinkSync(external, noteAt(linkedFile.id));
	assert.match((await (await remove(linkedFile.id)).json()).notesCleanupWarning, /may remain/);
	assert.equal(fs.readFileSync(external, "utf8"), "Outside");
	assert.ok(fs.lstatSync(noteAt(linkedFile.id)).isSymbolicLink());
	fs.rmSync(notes, { recursive: true });
	fs.writeFileSync(path.join(elsewhere, linkedDirectory.id + ".md"), "Outside too");
	fs.symlinkSync(elsewhere, notes, "dir");
	assert.match((await (await remove(linkedDirectory.id)).json()).notesCleanupWarning, /may remain/);
	await retry();
	assert.equal(fs.readFileSync(path.join(elsewhere, linkedDirectory.id + ".md"), "utf8"), "Outside too");
});

it("a save paused while staging cannot recreate a deleted lesson’s note", async t => {
	const item = chat();
	const note = native(t), text = "Saved before delete";
	const first = await note.save(item.id, text, null);
	assert.equal(first.status, "saved");
	if (first.status !== "saved") return;
	const reached = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
	const original = fs.promises.open;
	const mocked = t.mock.method(fs.promises, "open", async (...args: Parameters<typeof original>) => {
		const file = await original(...args);
		if (typeof args[0] === "string" && path.basename(args[0]).startsWith(".note-")) {
			reached.resolve();
			await finish.promise;
		}
		return file;
	});
	syncBuiltinESMExports();
	t.after(() => { mocked.mock.restore(); syncBuiltinESMExports(); });
	const save = note.save(item.id, "Edit racing deletion", first.revision);
	try {
		await Promise.race([reached.promise, save.then(() => assert.fail("save did not wait at the staging seam"))]);
		assert.equal((await remove(item.id)).status, 200);
	} finally { finish.resolve(); }
	assert.deepEqual(await save, { status: "conflict" });
	assert.equal(fs.existsSync(noteAt(item.id)), false);
	assert.deepEqual(fs.readdirSync(notes), []);
});


it("does not retry with the same lesson ID after the chats directory moved", async t => {
	const item = chat();
	seedNote(item.id);
	const mock = lock(t, [item.id]);
	const response = await remove(item.id);
	assert.match((await response.json()).notesCleanupWarning, /retry when it starts/);
	mock.mock.restore();
	const prior = fs.mkdtempSync(path.join(parent, "prior-chats-"));
	fs.renameSync(chats, path.join(prior, "chats"));
	fs.mkdirSync(chats);
	await retry();
	assert.ok(fs.existsSync(noteAt(item.id)));
	assert.deepEqual(fs.readdirSync(retries), []);
});

it("makes the final note liveness check and publish one turn, with no deferred rename", async t => {
	const item = chat();
	const note = native(t), first = await note.save(item.id, "Old", null);
	assert.equal(first.status, "saved");
	if (first.status !== "saved") return;
	const original = fs.promises.rename;
	const mocked = t.mock.method(fs.promises, "rename", async (from: fs.PathLike, to: fs.PathLike) => {
		if (to === noteAt(item.id)) await remove(item.id);
		return original(from, to);
	});
	syncBuiltinESMExports();
	t.after(() => { mocked.mock.restore(); syncBuiltinESMExports(); });
	assert.equal((await note.save(item.id, "New", first.revision)).status, "saved");
	assert.ok(stores.chatStore.getChat(item.id), "an asynchronous final rename would have let deletion interleave");
	assert.equal((await remove(item.id)).status, 200);
	assert.equal(fs.existsSync(noteAt(item.id)), false);
});
