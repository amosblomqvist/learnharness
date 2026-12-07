import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { folderDeletionScope, type GraphNode } from "../src/core/index.ts";
import type { PluginBackendContext } from "../src/core/plugins.ts";

// The sidebar's folder Delete (owner, 2026-11-18): the folder, its
// subfolders and every session inside go; imported notes inside move to the
// deleted folder's parent; the traces choice applies to every session.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-folder-deletion-"));
process.env.LH_DATA_DIR = root; process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw Error("Unexpected external network"); };
// The stage-B fixture plugin gives the plugin-record cases a record kind
// that declares purge. Its install and enable state survive the per-test wipe.
const PLUGIN = "kinds-fixture", LESSON = "kinds-fixture:lesson";
const fixtureDist = path.join(root, "plugins", PLUGIN, "dist");
fs.cpSync(path.resolve("tests/fixtures/session-kinds-plugin"), fixtureDist, { recursive: true });
fs.writeFileSync(path.join(root, "plugins-state.json"), JSON.stringify({ version: 1, enabled: {}, communityEnabled: true }));
const KEEP = new Set(["plugins", "plugins-state.json"]);
const { DELETE } = await import("../app/api/graph/sources/folders/[id]/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { deleteFolderWithSessions } = await import("../src/server/source-deletion.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { getPluginHost } = await import("../src/server/plugins.ts");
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
	assert.equal((await remove("outer", null)).status, 400);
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

// Plugin records: all or nothing, as for one session.
// Traces go only if every session in the folder can be cleaned: the graph,
// or a plugin record that is available and declares purge. Sessions with no
// record (practice) never block. Otherwise a purge request is refused (409)
// with nothing deleted, and the folder can still go with its traces kept.
describe("folder deletion with plugin records", () => {
	type Control = { purgeGate?: ((chatId: string) => Promise<void>) | null; purgeFail: boolean; purged: string[] };
	const host = async () => { const h = await getPluginHost(); await h.setEnabled(PLUGIN, true); return h; };
	const control = async () => await (await host()).call(PLUGIN, "control") as Control;
	const context = async () => await (await host()).call(PLUGIN, "context") as PluginBackendContext;
	const notebookRows = async (chatId: string) => (await (await host()).call(PLUGIN, "notebook") as Array<{ chatId: string }>).filter((row) => row.chatId === chatId).length;
	const seedNotebook = async (chatId: string) => {
		fs.appendFileSync(path.join((await context()).dataDirectory, "notebook.jsonl"), JSON.stringify({ batchId: `seed-${chatId}`, chatId, messages: [] }) + "\n");
	};
	const purgedCount = async (chatId: string) => (await control()).purged.filter((id) => id === chatId).length;

	async function pluginSetup(kind: string = LESSON) {
		const base = setup();
		const lessonA = stores.chatStore.createChat("Lesson A", kind as `${string}:${string}`);
		const lessonB = stores.chatStore.createChat("Lesson B", kind as `${string}:${string}`);
		const state = sourceDirectory.read().organization;
		state.placements[lessonA.id] = { folderId: "inner" };
		state.placements[lessonB.id] = { folderId: "outer" };
		stores.sourceOrganizationStore.write(state);
		await seedNotebook(lessonA.id); await seedNotebook(lessonB.id);
		return { ...base, lessonA, lessonB };
	}
	const allKept = (...ids: string[]) => ids.every((id) => stores.chatStore.getChat(id));

	it("purges every plugin-record session once, removes the graph traces, and the practice session does not block", async () => {
		const { teach, practice, lessonA, lessonB } = await pluginSetup();
		const response = await remove("outer", "purge");
		assert.equal(response.status, 200);
		assert.deepEqual(new Set((await response.json() as { deletedChatIds: string[] }).deletedChatIds), new Set([teach.id, practice.id, lessonA.id, lessonB.id]));
		assert.equal(await purgedCount(lessonA.id), 1);
		assert.equal(await purgedCount(lessonB.id), 1);
		assert.equal(await notebookRows(lessonA.id) + await notebookRows(lessonB.id), 0, "the plugin removed their rows");
		assert.deepEqual(stores.graphStore.readNodes().map((n) => n.id).sort(), ["book_only", "shared"]);
	});

	it("preserve never calls a plugin purge", async () => {
		const { lessonA, lessonB } = await pluginSetup();
		assert.equal((await remove("outer", "preserve")).status, 200);
		assert.equal(await purgedCount(lessonA.id) + await purgedCount(lessonB.id), 0);
		assert.equal(await notebookRows(lessonA.id), 1, "record data kept");
		assert.equal(stores.graphStore.readNodes().length, 3);
	});

	it("an unavailable record refuses purge with nothing deleted; preserve still works", async () => {
		const { teach, practice, lessonA, lessonB } = await pluginSetup();
		const before = structuredClone(sourceDirectory.read().organization);
		await (await getPluginHost()).setEnabled(PLUGIN, false);
		try {
			const response = await remove("outer", "purge");
			assert.equal(response.status, 409);
			const body = await response.json() as { code: string; error: string };
			assert.equal(body.code, "record-kind-unavailable");
			assert.match(body.error, /Lesson [AB]/);
			assert.ok(allKept(teach.id, practice.id, lessonA.id, lessonB.id));
			assert.deepEqual(sourceDirectory.read().organization, before);
			assert.equal(stores.graphStore.readNodes().length, 3, "graph traces untouched");
			assert.equal((await remove("outer", "preserve")).status, 200);
			assert.equal(stores.chatStore.getChat(lessonA.id), null);
		} finally { await (await getPluginHost()).setEnabled(PLUGIN, true); }
		assert.equal(await notebookRows(lessonA.id), 1, "preserve kept the record data");
	});

	it("a record without purge refuses purge; preserve still works", async () => {
		const ctx = await context();
		const offRecord = ctx.registerRecordKind({ id: "plain", label: "Plain", extract() {} });
		const offKind = ctx.registerSessionKind({ id: "plain-lesson", label: "Plain lesson", record: `${PLUGIN}:plain`, prompts: { prober: "a", teacher: "b" } });
		try {
			const { teach, lessonA, lessonB } = await pluginSetup(`${PLUGIN}:plain-lesson`);
			const response = await remove("outer", "purge");
			assert.equal(response.status, 409);
			const body = await response.json() as { code: string; error: string };
			assert.equal(body.code, "purge-unsupported");
			assert.match(body.error, /^Plain cannot remove the traces of “Lesson [AB]”$/);
			assert.ok(allKept(teach.id, lessonA.id, lessonB.id));
			assert.equal(stores.graphStore.readNodes().length, 3);
			assert.equal((await remove("outer", "preserve")).status, 200);
		} finally { offKind(); offRecord(); }
	});

	it("a failing purge keeps the folder, every session and the graph traces; a retry finishes", async () => {
		const { teach, practice, lessonA, lessonB } = await pluginSetup();
		const before = structuredClone(sourceDirectory.read().organization);
		const live = await control();
		live.purgeGate = async (chatId) => { if (chatId === lessonB.id) throw new Error("fixture purge failure"); };
		try {
			const response = await remove("outer", "purge");
			assert.equal(response.status, 500);
			const body = await response.json() as { code: string; error: string };
			assert.equal(body.code, "purge_failed");
			assert.equal(body.error, "Fixture notebook could not remove the traces of “Lesson B” — the folder was kept; try again");
		} finally { live.purgeGate = null; }
		assert.ok(allKept(teach.id, practice.id, lessonA.id, lessonB.id), "no session was deleted");
		assert.deepEqual(sourceDirectory.read().organization, before, "the folder is unchanged");
		assert.equal(stores.graphStore.readNodes().length, 3, "graph traces untouched");
		assert.equal(await notebookRows(lessonB.id), 1, "the failed session's record data is kept");
		assert.equal((await remove("outer", "purge")).status, 200, "retry succeeds");
		assert.equal(await notebookRows(lessonA.id) + await notebookRows(lessonB.id), 0);
		assert.equal(stores.graphStore.readNodes().length, 2);
	});
});
