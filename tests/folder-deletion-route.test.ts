import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { chainSourceDirectory, folderDeletionScope, type GraphNode } from "../src/core/index.ts";
import type { PluginBackendContext } from "../src/core/plugins.ts";

// The sidebar's folder Delete (owner, 2026-11-18): the folder, its
// subfolders and every session inside go; imported notes inside move to the
// deleted folder's parent; the traces choice applies to every session.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-folder-deletion-"));
process.env.LH_DATA_DIR = root; process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw Error("Unexpected external network"); };
// Both an exact plugin notebook binding and a plugin-to-graph binding.
const PLUGIN = "kinds-fixture", LESSON = "kinds-fixture:lesson";
const fixtureDist = path.join(root, "plugins", PLUGIN, "dist");
fs.cpSync(path.resolve("tests/fixtures/session-kinds-plugin"), fixtureDist, { recursive: true });
const KEEP = new Set(["plugins", "plugins-state.json"]);
const { DELETE } = await import("../app/api/graph/sources/folders/[id]/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { deleteFolderWithSessions } = await import("../src/server/source-deletion.ts");
const { POST: changeSources, DELETE: deleteSources } = await import("../app/api/graph/sources/route.ts");
const { runRecordExtraction } = await import("../src/server/record-extraction.ts");
const { resolveChatRecord } = await import("../src/server/record-kinds.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { getPluginHost } = await import("../src/server/plugins.ts");
const { GRAPH_FORMAT_FILE, SOURCE_ORGANIZATION_FILE } = await import("../config.ts");
const { subscribe } = await import("../src/core/events.ts");
const { registerJobAbort, unregisterJobAbort } = await import("../src/agent/subagents/aborts.ts");
beforeEach(() => {
	for (const entry of fs.readdirSync(root)) if (!KEEP.has(entry)) fs.rmSync(path.join(root, entry), { recursive: true, force: true });
	fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}\n");
});
after(async () => { await (await getPluginHost()).dispose(); globalThis.fetch = realFetch; fs.rmSync(root, { recursive: true, force: true }); });

const scopeOf = (id: string) => folderDeletionScope(sourceDirectory.read(), id);
const remove = (id: string, mode: string | null, scope: unknown = scopeOf(id)) => DELETE(
	new Request(`http://localhost/api/graph/sources/folders/${id}${mode ? `?mode=${mode}` : ""}`, {
		method: "DELETE", body: JSON.stringify(scope), headers: { "Content-Type": "application/json" },
	}),
	{ params: Promise.resolve({ id }) },
);
const node = (id: string, sources: string[]): GraphNode =>
	({ id, name: id, statement: `${id} statement`, aliases: [], createdAt: "2026-10-30", provenance: sources.map((chatId) => ({ chatId, messageId: "m" })) });

function setup() {
	const teach = stores.chatStore.createChat("Inner teaching");
	const practice = stores.chatStore.createChat("Outer drill", "practice");
	const kept = stores.chatStore.createChat("Elsewhere");
	stores.graphStore.upsertSource({ id: "book", filePath: "book.md", importedAt: "2026-10-30" });
	stores.graphStore.appendNode(node("teach_only", [teach.id]));
	stores.graphStore.appendNode(node("shared", [teach.id, kept.id]));
	stores.graphStore.appendNode(node("book_only", ["book"]));
	stores.sourceOrganizationStore.write({ version: 1, folders: [
		{ id: "top", name: "Top", parentId: null, createdAt: "now" },
		{ id: "outer", name: "Outer", parentId: "top", createdAt: "now" },
		{ id: "inner", name: "Inner", parentId: "outer", createdAt: "now" },
		{ id: "side", name: "Side", parentId: "top", createdAt: "now" },
	], placements: {
		[teach.id]: { folderId: "inner" },
		[practice.id]: { folderId: "outer" },
		[kept.id]: { folderId: "side" },
		book: { folderId: "inner", name: "My book" },
	} });
	return { teach, practice, kept };
}

it("deletes the folder, its subfolders and every session inside; notes move to the parent; graph kept by default", async () => {
	const { teach, practice, kept } = setup();
	const response = await remove("outer", "preserve");
	assert.equal(response.status, 200);
	const body = await response.json() as { deletedChatIds: string[]; graphRevision: number };
	assert.deepEqual(new Set(body.deletedChatIds), new Set([teach.id, practice.id]), "practice sessions go too");
	assert.equal(typeof body.graphRevision, "number");
	assert.equal(stores.chatStore.getChat(teach.id), null);
	assert.equal(stores.chatStore.getChat(practice.id), null);
	assert.ok(stores.chatStore.getChat(kept.id));
	const { organization } = sourceDirectory.read();
	assert.deepEqual(organization.folders.map((f) => f.id), ["top", "side"]);
	assert.deepEqual(organization.placements, { [kept.id]: { folderId: "side" }, book: { folderId: "top", name: "My book" } });
	assert.deepEqual(stores.graphStore.readNodes().map((n) => n.id).sort(), ["book_only", "shared", "teach_only"], "unchecked: the graph keeps their contributions");
});

it("with traces checked the sessions' graph traces go; shared topics and notes survive", async () => {
	const { teach } = setup();
	assert.equal((await remove("outer", "purge")).status, 200);
	const nodes = stores.graphStore.readNodes();
	assert.deepEqual(nodes.map((n) => n.id).sort(), ["book_only", "shared"]);
	assert.ok(nodes.every((n) => n.provenance.every((p) => p.chatId !== teach.id)));
});

it("mixed purge preserves content attributed to an explicitly unrecorded plugin chat", async () => {
	const { teach } = setup();
	const none = stores.chatStore.createChat("Unrecorded", "offline-fixture:drill", { shape: "practice" });
	const org = sourceDirectory.read().organization;
	stores.sourceOrganizationStore.write({ ...org, placements: { ...org.placements, [none.id]: { folderId: "outer" } } });
	// Defensive fixture: a known-no-record chat cannot grant purge authority
	// over stale/imported graph provenance that happens to name it.
	stores.graphStore.appendNode(node("unrecorded_only", [none.id]));
	stores.graphStore.appendNode(node("unrecorded_shared", [none.id, teach.id]));
	const response = await remove("outer", "purge");
	assert.equal(response.status, 200);
	assert.equal(stores.chatStore.getChat(none.id), null);
	const nodes = stores.graphStore.readNodes();
	assert.equal(nodes.some(row => row.id === "teach_only"), false);
	for (const id of ["unrecorded_only", "unrecorded_shared"]) {
		assert.deepEqual(nodes.find(row => row.id === id)?.provenance.map(point => point.chatId), [none.id]);
	}
});

it("Graph Sources hides a no-record chat and cannot purge by its id, with or without session deletion", async () => {
	const chat = stores.chatStore.createChat("Unrecorded", "offline-fixture:drill", { shape: "practice" });
	const old = node("old_node", [chat.id]);
	stores.graphStore.appendNode(old);
	stores.coverage.append({ chatId: chat.id, fp: "old", tokens: 10, foldedAt: "now" });
	stores.graphStore.appendCheckpoint({ chatId: chat.id, foldedAt: "now" });
	const directory = sourceDirectory.read();
	assert.equal(directory.sources.find(row => row.id === chat.id)?.hasRecord, false);
	assert.equal(chainSourceDirectory(directory).sources.some(row => row.id === chat.id), false);
	for (const deleteSessions of [false, true]) {
		const request = new Request("http://x/api/graph/sources", { method: "DELETE", body: JSON.stringify({ sourceIds: [chat.id], folderIds: [], deleteSessions }) });
		assert.equal((await deleteSources(request)).status, 200);
		assert.equal(stores.chatStore.getChat(chat.id) === null, deleteSessions);
		assert.equal(stores.coverage.read().some(row => row.chatId === chat.id), !deleteSessions);
		assert.equal(stores.graphStore.readCheckpoints().some(row => row.chatId === chat.id), !deleteSessions);
		assert.deepEqual(stores.graphStore.readNodes().find(row => row.id === old.id), old);
	}
});

it("a top-level folder's notes move to the top level", async () => {
	setup();
	assert.equal((await remove("top", "preserve")).status, 200);
	const { organization } = sourceDirectory.read();
	assert.deepEqual(organization.folders, []);
	assert.deepEqual(organization.placements, { book: { folderId: null, name: "My book" } });
});

it("a running turn inside refuses with nothing deleted; the mode is required; unknown folders 404", async () => {
	const { teach, practice } = setup();
	const before = structuredClone(sourceDirectory.read().organization);
	beginTurn(teach.id);
	try {
		const response = await remove("outer", "purge");
		assert.equal(response.status, 409);
		const body = await response.json() as { error: string; code: string };
		assert.equal(body.code, "turn_in_flight");
		assert.match(body.error, /Inner teaching/);
	} finally { endTurn(teach.id); }
	assert.ok(stores.chatStore.getChat(teach.id) && stores.chatStore.getChat(practice.id));
	assert.deepEqual(sourceDirectory.read().organization, before);
	assert.equal(stores.graphStore.readNodes().length, 3);
	for (const mode of [null, "preserve-graph", "delete-nodes"]) {
		assert.equal((await remove("outer", mode)).status, 400, String(mode));
		assert.ok(stores.chatStore.getChat(teach.id) && stores.chatStore.getChat(practice.id));
		assert.deepEqual(sourceDirectory.read().organization, before);
		assert.equal(stores.graphStore.readNodes().length, 3);
	}
	assert.equal((await remove("nope", "preserve", scopeOf("outer"))).status, 404);
});

it("rejects a stale confirmation even if a moved session was replaced and the count is unchanged", async () => {
	const { teach, practice, kept } = setup();
	const reviewed = scopeOf("outer")!;
	sourceDirectory.change({ action: "move", kind: "source", id: teach.id, parentId: "side" });
	sourceDirectory.change({ action: "move", kind: "source", id: kept.id, parentId: "inner" });
	assert.equal(scopeOf("outer")!.chatIds.length, reviewed.chatIds.length);
	const response = await remove("outer", "purge", reviewed);
	assert.equal(response.status, 409);
	assert.equal((await response.json()).code, "folder_scope_changed");
	assert.ok([teach, practice, kept].every((chat) => stores.chatStore.getChat(chat.id)));
	assert.deepEqual(sourceDirectory.read().organization.folders.map((f) => f.id), ["top", "outer", "inner", "side"]);
	assert.equal(stores.graphStore.readNodes().length, 3);
	assert.equal((await remove("outer", "preserve")).status, 200, "a freshly reviewed scope can be deleted");
	assert.ok(stores.chatStore.getChat(teach.id), "the moved-out chat survives");
});

it("requires a scope and protects the no-confirmation path for a folder that gained a session", async () => {
	const { kept } = setup();
	const state = sourceDirectory.read().organization;
	state.folders.push({ id: "empty", name: "Empty", parentId: null, createdAt: "now" });
	stores.sourceOrganizationStore.write(state);
	const empty = scopeOf("empty")!;
	assert.deepEqual(empty.chatIds, []);
	assert.equal((await remove("empty", "preserve", null)).status, 400);
	sourceDirectory.change({ action: "move", kind: "source", id: kept.id, parentId: "empty" });
	assert.equal((await remove("empty", "preserve", empty)).status, 409);
	assert.ok(stores.chatStore.getChat(kept.id));
	sourceDirectory.change({ action: "move", kind: "source", id: kept.id, parentId: "side" });
	assert.equal((await remove("empty", "preserve", empty)).status, 200, "unchanged empty scopes still delete immediately");
});

it("rechecks after yielding for extraction wind-down, before starting destructive writes", async () => {
	const { teach, practice, kept } = setup();
	const pending = deleteFolderWithSessions("outer", "purge", scopeOf("outer"));
	// The initial guard ran synchronously. Mutate before the continuation resumes.
	sourceDirectory.change({ action: "move", kind: "source", id: kept.id, parentId: "inner" });
	await assert.rejects(pending, { status: 409, code: "folder_scope_changed" });
	assert.ok([teach, practice, kept].every((chat) => stores.chatStore.getChat(chat.id)));
	assert.equal(stores.graphStore.readNodes().length, 3);
});

it("a mixed folder refuses a running turn, purges a valid graph binding, and preserves plugin records when disabled", async () => {
	const { teach, practice, kept } = setup();
	const host = await getPluginHost();
	await host.setCommunityEnabled(true);
	await host.setEnabled(PLUGIN, true);
	const ctx = await host.call(PLUGIN, "context") as PluginBackendContext;
	const lesson = stores.chatStore.createChat("Notebook lesson", LESSON, { shape: "teaching", recordKindId: `${PLUGIN}:notebook` });
	const graphLesson = stores.chatStore.createChat("Graph lesson", `${PLUGIN}:graph-lesson`, { shape: "teaching", recordKindId: "graph" });
	const state = sourceDirectory.read().organization;
	state.placements[lesson.id] = { folderId: "inner" };
	state.placements[kept.id] = { folderId: "top" };
	state.placements[graphLesson.id] = { folderId: "side" };
	stores.sourceOrganizationStore.write(state);
	const notebook = path.join(ctx.dataDirectory, "notebook.jsonl");
	const rows = JSON.stringify({ batchId: "seed", chatId: lesson.id, messages: [] }) + "\n";
	fs.writeFileSync(notebook, rows);
	const graph = stores.graphStore.readNodes();
	const before = structuredClone(sourceDirectory.read().organization);
	beginTurn(teach.id);
	try {
		const mixed = await remove("outer", "purge");
		assert.equal(mixed.status, 409);
		assert.equal((await mixed.json()).code, "turn_in_flight");
	} finally { endTurn(teach.id); }
	assert.deepEqual(scopeOf("side")!.chatIds, [graphLesson.id]);
	const pluginOnly = await remove("side", "purge");
	assert.equal(pluginOnly.status, 200);
	assert.equal(stores.chatStore.getChat(graphLesson.id), null);
	assert.ok([teach, practice, lesson].every(chat => stores.chatStore.getChat(chat.id)));
	assert.deepEqual(sourceDirectory.read().organization.folders, before.folders.filter(folder => folder.id !== "side"));
	assert.deepEqual(stores.graphStore.readNodes(), graph);
	assert.equal(fs.readFileSync(notebook, "utf8"), rows);
	assert.deepEqual((await host.call(PLUGIN, "control") as { purged: string[] }).purged, []);

	await host.setEnabled(PLUGIN, false);
	assert.equal((await remove("outer", "preserve")).status, 200, "preserve works even when the plugin is unavailable");
	assert.equal(stores.chatStore.getChat(lesson.id), null);
	assert.ok(stores.chatStore.getChat(kept.id));
	assert.deepEqual(stores.graphStore.readNodes(), graph);
	assert.equal(fs.readFileSync(notebook, "utf8"), rows);
});

it("folder purge revalidates the native kind after wind-down and fails closed on an unreadable target", async t => {
	const { teach } = setup();
	const expected = scopeOf("outer");
	const get = stores.chatStore.getChat;
	let unreadable = false;
	t.mock.method(stores.chatStore, "getChat", (id: string) => id === teach.id && unreadable ? null : get(id));
	const pending = deleteFolderWithSessions("outer", "purge", expected);
	unreadable = true;
	await assert.rejects(pending, { status: 409, code: "purge-unsupported" });
	await assert.rejects(deleteFolderWithSessions("outer", "purge", expected), { status: 409, code: "purge-unsupported" });
	assert.ok(get(teach.id));
	assert.deepEqual(scopeOf("outer"), expected);
	assert.equal(stores.graphStore.readNodes().length, 3);
});

async function pluginFolder(mixed = true, count = 1) {
	const { teach, practice, kept } = setup();
	const host = await getPluginHost();
	await host.setCommunityEnabled(true);
	await host.setEnabled(PLUGIN, true);
	const ctx = await host.call(PLUGIN, "context") as PluginBackendContext;
	const ctl = await host.call(PLUGIN, "control") as {
		gate: ((batch: { signal: AbortSignal }) => Promise<void>) | null;
		purgeGate: ((chatId: string) => Promise<void>) | null; purged: string[];
	};
	ctl.purged.length = 0;
	const state = sourceDirectory.read().organization;
	if (!mixed) for (const chat of [teach, practice]) state.placements[chat.id] = { folderId: "side" };
	const lessons = Array.from({ length: count }, (_, i) => {
		const chat = stores.chatStore.createChat(`Notebook lesson ${i}`, LESSON, { shape: "teaching", recordKindId: `${PLUGIN}:notebook` });
		stores.chatStore.saveMessages(chat.id, [newUserMessage("Extract this lesson")]);
		state.placements[chat.id] = { folderId: "inner" };
		return chat;
	});
	stores.sourceOrganizationStore.write(state);
	const ledger = path.join(ctx.dataDirectory, "records", "notebook", "coverage.jsonl");
	fs.rmSync(path.dirname(ledger), { recursive: true, force: true });
	const notebook = path.join(ctx.dataDirectory, "notebook.jsonl");
	fs.rmSync(notebook, { force: true });
	async function targetFor(id: string) {
		const target = await resolveChatRecord(stores.chatStore.getChat(id)!);
		if (target.status !== "plugin") throw Error("expected plugin record");
		return target;
	}
	async function coverAll() {
		for (const chat of lessons) {
			assert.equal((await runRecordExtraction({ chatStore: stores.chatStore }, chat.id, await targetFor(chat.id), "manual")).status, "done");
		}
	}
	return { teach, practice, kept, lessons, ledger, notebook, ctl, targetFor, coverAll };
}

for (const mixed of [false, true]) it(`permits moves during wind-down of a ${mixed ? "mixed" : "plugin-only"} folder, then refuses without effects`, { timeout: 5000 }, async () => {
	const { lessons: [chat], ledger, notebook, ctl, kept, targetFor, coverAll } = await pluginFolder(mixed);
	await coverAll();
	const coverage = fs.readFileSync(ledger, "utf8");
	const savedNotebook = fs.readFileSync(notebook, "utf8");
	const graph = stores.graphStore.readNodes();
	stores.chatStore.saveMessages(chat!.id, [...stores.chatStore.getChat(chat!.id)!.messages, newUserMessage("Another turn")]);
	const running = Promise.withResolvers<AbortSignal>();
	const release = Promise.withResolvers<void>();
	ctl.gate = async ({ signal }) => { running.resolve(signal); await release.promise; signal.throwIfAborted(); };
	const extracting = runRecordExtraction({ chatStore: stores.chatStore }, chat!.id, await targetFor(chat!.id), "manual");
	let deleting: Promise<unknown> | undefined;
	try {
		const signal = await running.promise;
		const aborted = Promise.withResolvers<void>();
		signal.addEventListener("abort", () => aborted.resolve(), { once: true });
		const deletion = deleteFolderWithSessions("outer", "purge", scopeOf("outer"));
		deleting = assert.rejects(deletion, { status: 409, code: "folder_scope_changed" });
		void deleting.catch(() => undefined); // Observed below; handle a failure before extraction aborts.
		const competingTurn = beginTurn(chat!.id);
		if (competingTurn) endTurn(chat!.id);
		assert.equal(competingTurn, false, "reserve the set synchronously, before requesting abort");
		// On the parent, the request may refuse before even requesting wind-down.
		assert.equal(await Promise.race([aborted.promise.then(() => "aborted"), deletion.then(() => "finished", () => "refused")]), "aborted");
		sourceDirectory.change({ action: "move", kind: "source", id: kept.id, parentId: "inner" });
		release.resolve();
		await deleting;
		assert.deepEqual(ctl.purged, []);
		assert.equal(fs.readFileSync(ledger, "utf8"), coverage);
		assert.equal(fs.readFileSync(notebook, "utf8"), savedNotebook);
		assert.deepEqual(stores.graphStore.readNodes(), graph);
		assert.ok(stores.chatStore.getChat(chat!.id));
	} finally { release.resolve(); await Promise.allSettled([extracting, deleting]); ctl.gate = null; }
});

it("during destructive folder work protects exact note/root membership across routes without blocking unrelated changes; releases on failure", { timeout: 5000 }, async () => {
	const { lessons: [chat], kept, ledger, ctl, coverAll } = await pluginFolder();
	await coverAll();
	const coveredBefore = fs.readFileSync(ledger, "utf8");
	assert.ok(coveredBefore.includes(chat!.id));
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	ctl.purgeGate = async () => { entered.resolve(); await release.promise; throw Error("test hook failure"); };
	const deleting = remove("outer", "purge");
	const change = (body: unknown) => changeSources(new Request("http://x/api/graph/sources", { method: "POST", body: JSON.stringify(body) }));
	const graphDelete = (sourceIds: string[]) => deleteSources(new Request("http://x/api/graph/sources", { method: "DELETE", body: JSON.stringify({ sourceIds, folderIds: [], deleteSessions: false }) }));
	try {
		assert.equal(await Promise.race([entered.promise.then(() => "entered"), deleting.then(() => "finished")]), "entered");
		assert.ok(!fs.readFileSync(ledger, "utf8").includes(chat!.id));
		const before = sourceDirectory.read().organization;
		for (const body of [
			{ action: "move", kind: "source", id: "book", parentId: null },
			{ action: "move", kind: "source", id: chat!.id, parentId: "side" },
			{ action: "move", kind: "source", id: kept.id, parentId: "inner" },
			{ action: "move", kind: "folder", id: "outer", parentId: null },
			{ action: "move", kind: "folder", id: "inner", parentId: "side" },
			{ action: "move", kind: "folder", id: "side", parentId: "inner" },
		]) {
			const out = await change(body);
			assert.equal(out.status, 409);
			assert.equal((await out.json()).code, "folder_deletion_pending");
		}
		const notes = await graphDelete(["book"]);
		assert.equal(notes.status, 409);
		assert.equal((await notes.json()).code, "folder_deletion_pending");
		assert.deepEqual(sourceDirectory.read().organization, before);
		assert.ok(stores.graphStore.readSources().some(source => source.id === "book"));
		assert.ok(stores.graphStore.readNodes().some(node => node.id === "book_only"));
		assert.equal((await graphDelete([chat!.id])).status, 200, "graph-only trace removal does not change reviewed membership");
		assert.equal((await change({ action: "move", kind: "source", id: kept.id, parentId: null })).status, 200);
		assert.equal((await change({ action: "rename-source", id: "book", name: "Renamed note" })).status, 200);
		release.resolve();
		const response = await deleting;
		assert.equal(response.status, 500);
		assert.equal((await response.json()).report.chats.find((row: { chatId: string }) => row.chatId === chat!.id).purge, "possibly_partial");
		assert.ok(stores.chatStore.getChat(chat!.id));
		assert.equal((await change({ action: "move", kind: "source", id: "book", parentId: null })).status, 200, "scope guard released on failure");
	} finally { release.resolve(); await deleting; ctl.purgeGate = null; }
});

it("preflights the strict ledgers for the whole selection before invalidating any record", async () => {
	const { lessons: [first], ctl, ledger, coverAll } = await pluginFolder();
	await coverAll();
	const before = fs.readFileSync(ledger, "utf8");
	const host = await getPluginHost();
	const ctx = await host.call(PLUGIN, "context") as PluginBackendContext;
	let calls = 0;
	const unregisterRecord = ctx.registerRecordKind({ id: "other", label: "Other", extract() {}, purge() { calls++; } });
	const unregisterKind = ctx.registerSessionKind({ id: "other-kind", label: "Other lesson", record: `${PLUGIN}:other`, prompts: { prober: "p", teacher: "t" } });
	const second = stores.chatStore.createChat("Other", `${PLUGIN}:other-kind`, { shape: "teaching", recordKindId: `${PLUGIN}:other` });
	sourceDirectory.change({ action: "move", kind: "source", id: second.id, parentId: "outer" });
	const broken = path.join(path.dirname(path.dirname(ledger)), "other", "coverage.jsonl");
	fs.mkdirSync(path.dirname(broken), { recursive: true });
	const corrupt = '{"bad-row":true}\n';
	fs.writeFileSync(broken, corrupt);
	try {
		const response = await remove("outer", "purge");
		assert.equal(response.status, 500);
		const body = await response.json();
		assert.equal(body.code, "purge_failed");
		assert.ok(body.report.chats.every((row: { coverage: { status: string } }) => row.coverage.status === "not_attempted"));
		assert.equal(body.report.graph, "not_attempted");
		assert.equal(fs.readFileSync(ledger, "utf8"), before);
		assert.equal(fs.readFileSync(broken, "utf8"), corrupt);
		assert.deepEqual(ctl.purged, []);
		assert.equal(calls, 0);
		assert.ok(stores.chatStore.getChat(first!.id) && stores.chatStore.getChat(second.id));
	} finally { unregisterKind(); unregisterRecord(); fs.rmSync(path.dirname(broken), { recursive: true, force: true }); }
});

it("reports a partial multi-chat purge, keeps every source, and admits a fresh successful retry", { timeout: 5000 }, async () => {
	const { lessons, kept, ledger, notebook, ctl, coverAll } = await pluginFolder(true, 3);
	await coverAll();
	const ids = lessons.map(chat => chat.id).sort();
	let calls = 0;
	ctl.purgeGate = async () => { if (++calls === 2) throw Error("second hook fails"); };
	try {
		const response = await remove("outer", "purge");
		assert.equal(response.status, 500);
		const report = (await response.json()).report;
		assert.equal(report.graph, "not_attempted");
		const rows = report.chats.filter((row: { chatId: string }) => ids.includes(row.chatId));
		assert.deepEqual(rows.map((row: { purge: string }) => row.purge), ["completed", "possibly_partial", "not_attempted"]);
		assert.deepEqual(rows.map((row: { source: string }) => row.source), ["kept", "kept", "kept"]);
		assert.ok(ids.every(id => stores.chatStore.getChat(id)));
		assert.ok(ids.every(id => !fs.readFileSync(ledger, "utf8").includes(id)), "all plugin checkpoints invalidated before the first hook");
		assert.deepEqual(ctl.purged, [ids[0]]);
		assert.ok(fs.readFileSync(notebook, "utf8").includes(ids[1]!));
		assert.ok(stores.graphStore.readNodes().some(node => node.id === "teach_only"));
		sourceDirectory.change({ action: "move", kind: "source", id: kept.id, parentId: "outer" });
		sourceDirectory.change({ action: "move", kind: "source", id: kept.id, parentId: "side" });
	} finally { ctl.purgeGate = null; }
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	ctl.purgeGate = async () => { entered.resolve(); await release.promise; };
	const retry = remove("outer", "purge");
	try {
		assert.equal(await Promise.race([entered.promise.then(() => "entered"), retry.then(() => "finished")]), "entered");
		sourceDirectory.change({ action: "move", kind: "source", id: kept.id, parentId: null });
		sourceDirectory.change({ action: "rename-source", id: "book", name: "Renamed during retry" });
		release.resolve();
		assert.equal((await retry).status, 200);
		assert.ok(ids.every(id => !stores.chatStore.getChat(id)));
		assert.ok(ids.every(id => !fs.readFileSync(notebook, "utf8").includes(id)));
		assert.equal(scopeOf("outer"), null);
		assert.ok(stores.chatStore.getChat(kept.id));
		assert.deepEqual(sourceDirectory.read().organization.placements, { [kept.id]: { folderId: null }, book: { folderId: "top", name: "Renamed during retry" } });
	} finally { release.resolve(); await retry; ctl.purgeGate = null; }
});

it("reports source unlinks that completed before a later host unlink failed", async t => {
	const { lessons, ctl } = await pluginFolder(false, 3);
	const [first, second, third] = lessons.map(chat => chat.id).sort();
	const deleteChat = stores.chatStore.deleteChat;
	const fail = t.mock.method(stores.chatStore, "deleteChat", (id: string) => id !== second && deleteChat(id));
	let response;
	try { response = await remove("outer", "purge"); }
	finally { fail.mock.restore(); }
	assert.equal(response.status, 500);
	const body = await response.json();
	assert.equal(body.code, "deletion_failed");
	assert.deepEqual(body.report.chats.map((row: { source: string }) => row.source), ["deleted", "delete_failed", "kept"]);
	assert.deepEqual(body.report.chats.map((row: { purge: string }) => row.purge), ["completed", "completed", "completed"]);
	assert.deepEqual(ctl.purged, [first, second, third]);
	assert.equal(stores.chatStore.getChat(first!), null);
	assert.ok(stores.chatStore.getChat(second!) && stores.chatStore.getChat(third!));
	assert.equal((await remove("outer", "purge")).status, 200, "retry accepts the refreshed still-present set");
});

const jobFile = (id: string) => path.join(root, "jobs", `${id}.json`);
const diskSnapshot = () => Object.fromEntries(fs.readdirSync(root, { recursive: true, withFileTypes: true })
	.filter(entry => entry.isFile())
	.map(entry => path.join(entry.parentPath, entry.name))
	.map(file => [file, fs.readFileSync(file, "utf8")]));
const createJob = (chatId: string, toolCallId: string) =>
	stores.jobStore.createJob({ chatId, toolCallId, kind: "research" });

it("removes finished jobs and their crash leftovers only for the selected sessions", async () => {
	const { teach, practice, kept } = setup();
	const completed = createJob(teach.id, "completed");
	stores.jobStore.updateJob(completed.id, { status: "done" });
	// Legacy completed work could still look running until delivery.
	const delivery = createJob(practice.id, "delivery");
	stores.jobStore.updateJob(delivery.id, { result: { body: "pending delivery" } });
	const unrelated = createJob(kept.id, "other-folder");
	const backup = (id: string) => `${jobFile(id)}.tmp-synthetic`;
	for (const job of [completed, delivery, unrelated]) fs.writeFileSync(backup(job.id), "test crash leftover");
	fs.writeFileSync(jobFile("job_broken"), "{"); // unreadable records still skipped
	const untouched = fs.readFileSync(jobFile(unrelated.id), "utf8");
	const events: string[] = [];
	const stop = subscribe(event => { if (event.type === "jobs-changed" && event.chatId) events.push(event.chatId); });
	try { assert.equal((await remove("outer", "preserve")).status, 200); }
	finally { stop(); }
	for (const job of [completed, delivery]) {
		assert.equal(stores.jobStore.getJob(job.id), null);
		assert.equal(fs.existsSync(backup(job.id)), false);
	}
	assert.equal(fs.readFileSync(jobFile(unrelated.id), "utf8"), untouched);
	assert.equal(fs.readFileSync(backup(unrelated.id), "utf8"), "test crash leftover");
	assert.equal(fs.readFileSync(jobFile("job_broken"), "utf8"), "{");
	assert.deepEqual(events, [teach.id, practice.id].sort(), "existing per-chat change notifications");
});

it("refuses a live job even if a legacy record still has a saved result", async () => {
	const { teach } = setup();
	const job = createJob(teach.id, "live-with-result");
	stores.jobStore.updateJob(job.id, { result: { body: "pending delivery" } });
	registerJobAbort(job.id, new AbortController());
	const before = diskSnapshot();
	try {
		const response = await remove("outer", "purge");
		assert.equal(response.status, 409);
		assert.equal((await response.json()).code, "jobs_running");
		assert.deepEqual(diskSnapshot(), before, "the running-job refusal precedes every graph and chat write");
	} finally { unregisterJobAbort(job.id); }
});

for (const change of ["create", "advance"] as const) {
	it(`rechecks a job that can ${change} during awaited extraction wind-down`, async () => {
		const { teach, practice } = setup();
		const existing = change === "advance" ? createJob(practice.id, "retry") : undefined;
		if (existing) stores.jobStore.updateJob(existing.id, { status: "done" });
		const controller = new AbortController();
		const running = new Map([[teach.id, { chatId: teach.id, kind: "chat", phase: "extracting", startedAt: 1, usage: {}, controller }]]);
		const g = globalThis as { __lhExtractionRuns?: unknown };
		const previous = g.__lhExtractionRuns;
		g.__lhExtractionRuns = { running, inFlight: new Set(), lastStartedAt: 1 };
		let before: ReturnType<typeof diskSnapshot> | undefined;
		controller.signal.addEventListener("abort", () => {
			queueMicrotask(() => {
				if (existing) stores.jobStore.updateJob(existing.id, { status: "running" });
				else createJob(practice.id, "new-during-wind-down");
				before = diskSnapshot();
				running.delete(teach.id);
			});
		}, { once: true });
		try {
			const response = await remove("outer", "purge");
			assert.equal(response.status, 409);
			const result = await response.json();
			assert.equal(result.code, "jobs_running");
			assert.match(result.error, /Outer drill/);
			assert.equal(controller.signal.aborted, true);
			assert.ok(before);
			assert.deepEqual(diskSnapshot(), before);
		} finally { g.__lhExtractionRuns = previous; }
	});
}

it("rechecks a different target if a synchronous jobs listener changes it between deletions", async () => {
	const { teach, practice, kept } = setup();
	const [first, second] = [teach.id, practice.id].sort() as [string, string];
	const completed = createJob(first, "delete-first");
	stores.jobStore.updateJob(completed.id, { status: "done" });
	const later = createJob(second, "activate-second");
	stores.jobStore.updateJob(later.id, { status: "done" });
	const unaffected = createJob(kept.id, "unrelated");
	const originalPlacement = fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8");
	const originalOther = fs.readFileSync(jobFile(unaffected.id), "utf8");
	const stop = subscribe(event => {
		if (event.type === "jobs-changed" && event.chatId === first) {
			stores.jobStore.updateJob(later.id, { status: "running" });
		}
	});
	try {
		const response = await remove("outer", "preserve");
		assert.equal(response.status, 409);
		assert.equal((await response.json()).code, "jobs_running");
		assert.equal(stores.chatStore.getChat(first), null, "keep the existing partial-progress behavior");
		assert.ok(stores.chatStore.getChat(second), "a newly busy session is not removed");
		assert.equal(stores.jobStore.getJob(later.id)?.status, "running");
		assert.equal(fs.readFileSync(jobFile(unaffected.id), "utf8"), originalOther);
		assert.equal(fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8"), originalPlacement);
	} finally { stop(); }
});

it("invalid organization or a future graph format refuses before deleting any jobs", async () => {
	const { teach } = setup();
	createJob(teach.id, "keep-on-format-error");
	const validOrg = fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8");
	const reviewed = scopeOf("outer");
	for (const [file, content] of [[SOURCE_ORGANIZATION_FILE, "{"], [SOURCE_ORGANIZATION_FILE, '{"version":2}'], [GRAPH_FORMAT_FILE, '{"version":999}']] as const) {
		fs.writeFileSync(SOURCE_ORGANIZATION_FILE, validOrg);
		fs.writeFileSync(file, content);
		const before = diskSnapshot();
		const response = await remove("outer", "purge", reviewed);
		assert.equal(response.status, 500);
		assert.deepEqual(diskSnapshot(), before);
	}
});

it("a torn graph stamp still does not hide a running job", async () => {
	const { practice } = setup();
	createJob(practice.id, "still-busy");
	const reviewed = scopeOf("outer");
	fs.writeFileSync(GRAPH_FORMAT_FILE, "{");
	const before = diskSnapshot();
	assert.equal((await remove("outer", "purge", reviewed)).status, 409);
	assert.deepEqual(diskSnapshot(), before);
});

for (const fault of ["directory", "job file"] as const) {
	it(`a transient ${fault} read error cannot hide the next chat's job or abort extraction`, async () => {
		const { teach, practice } = setup();
		const [first, second] = [teach.id, practice.id].sort() as [string, string];
		const job = createJob(second, "late-listed-job");
		const controller = new AbortController();
		const running = new Map([[first, { chatId: first, kind: "chat", phase: "extracting", startedAt: 1, usage: {}, controller }]]);
		controller.signal.addEventListener("abort", () => running.clear(), { once: true });
		const g = globalThis as { __lhExtractionRuns?: unknown };
		const previous = g.__lhExtractionRuns;
		g.__lhExtractionRuns = { running, inFlight: new Set(), lastStartedAt: 1 };

		const before = diskSnapshot();
		const readDirectory = fs.readdirSync, readFile = fs.readFileSync;
		let failed = false;
		const readOnce = (read: typeof readDirectory | typeof readFile, file: string) => (...args: unknown[]) => {
			if (!failed && args[0] === file) {
				failed = true;
				throw new Error("synthetic transient read failure");
			}
			return Reflect.apply(read, fs, args);
		};
		if (fault === "directory") fs.readdirSync = readOnce(readDirectory, path.dirname(jobFile(job.id))) as typeof readDirectory;
		else fs.readFileSync = readOnce(readFile, jobFile(job.id)) as typeof readFile;
		syncBuiltinESMExports();
		try {
			const response = await remove("outer", "purge");
			assert.equal(response.status, 409);
			assert.equal((await response.json()).code, "jobs_running");
			assert.equal(failed, true);
			assert.equal(controller.signal.aborted, false, "refuse during the initial gate, not after canceling another session's extraction");
			assert.deepEqual(diskSnapshot(), before);
		} finally {
			fs.readdirSync = readDirectory;
			fs.readFileSync = readFile;
			syncBuiltinESMExports();
			g.__lhExtractionRuns = previous;
		}
	});
}

it("reuses one job-directory scan per phase across multiple selected sessions", async () => {
	const { teach, practice, kept } = setup();
	const extra1 = stores.chatStore.createChat("Extra 1");
	const extra2 = stores.chatStore.createChat("Extra 2");
	sourceDirectory.change({ action: "move", kind: "source", id: extra1.id, parentId: "outer" });
	sourceDirectory.change({ action: "move", kind: "source", id: extra2.id, parentId: "outer" });
	const target1 = createJob(teach.id, "target-1");
	const target2 = createJob(practice.id, "target-2");
	stores.jobStore.updateJob(target1.id, { status: "done" });
	stores.jobStore.updateJob(target2.id, { status: "done" });
	const unrelated = [createJob(kept.id, "other-1"), createJob(kept.id, "other-2"), createJob(kept.id, "other-3")];
	for (const job of unrelated) stores.jobStore.updateJob(job.id, { status: "done" });

	const reviewed = scopeOf("outer");
	const jobsDir = path.join(root, "jobs");
	const readDirectory = fs.readdirSync, readFile = fs.readFileSync;
	let jobDirReads = 0;
	let jobFileReads = 0;
	fs.readdirSync = ((...args: unknown[]) => {
		if (args[0] === jobsDir) jobDirReads++;
		return Reflect.apply(readDirectory, fs, args);
	}) as typeof readDirectory;
	fs.readFileSync = ((...args: unknown[]) => {
		if (typeof args[0] === "string" && path.dirname(args[0]) === jobsDir) jobFileReads++;
		return Reflect.apply(readFile, fs, args);
	}) as typeof readFile;
	syncBuiltinESMExports();

	let response: Response;
	try {
		response = await remove("outer", "preserve", reviewed);
	} finally {
		fs.readdirSync = readDirectory;
		fs.readFileSync = readFile;
		syncBuiltinESMExports();
	}

	assert.equal(response.status, 200);
	assert.equal(jobDirReads, 4, "1 preflight scan + 1 deletion scan + 2 removeLeftoverTemps checks");
	assert.equal(jobFileReads, 10, "5 job files read once per phase across 4 target sessions");
	assert.equal(stores.jobStore.getJob(target1.id), null);
	assert.equal(stores.jobStore.getJob(target2.id), null);
	for (const job of unrelated) assert.ok(stores.jobStore.getJob(job.id));
});


it("rechecks the job inventory after a plugin purge yields", { timeout: 5000 }, async () => {
	const { teach, ctl } = await pluginFolder(true);
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	ctl.purgeGate = async () => { entered.resolve(); await release.promise; };
	const deleting = remove("outer", "purge");
	try {
		await entered.promise;
		const job = createJob(teach.id, "started-during-purge");
		release.resolve();
		const response = await deleting;
		assert.equal(response.status, 409);
		const body = await response.json();
		assert.equal(body.code, "jobs_running");
		assert.equal(body.report.graph, "not_attempted");
		assert.ok(body.report.chats.every((row: { source: string }) => row.source === "kept"));
		assert.ok(stores.chatStore.getChat(teach.id));
		assert.equal(stores.jobStore.getJob(job.id)?.status, "running");
	} finally { release.resolve(); await deleting; ctl.purgeGate = null; }
});
