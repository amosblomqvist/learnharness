import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, it } from "node:test";
import { folderDeletionScope, type GraphNode } from "../src/core/index.ts";

// The sidebar's folder Delete (owner, 2026-11-18): the folder, its
// subfolders and every session inside go; imported notes inside move to the
// deleted folder's parent; the traces choice applies to every session.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-folder-deletion-"));
process.env.LH_DATA_DIR = root; process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
const { DELETE } = await import("../app/api/graph/sources/folders/[id]/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { deleteFolderWithSessions } = await import("../src/server/source-deletion.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { GRAPH_FORMAT_FILE, SOURCE_ORGANIZATION_FILE } = await import("../config.ts");
const { subscribe } = await import("../src/core/events.ts");
const { registerJobAbort, unregisterJobAbort } = await import("../src/agent/subagents/aborts.ts");
beforeEach(() => { fs.rmSync(root, { recursive: true, force: true }); fs.mkdirSync(root); fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}\n"); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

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
	const response = await remove("outer", "preserve-graph");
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
	assert.equal((await remove("outer", "delete-nodes")).status, 200);
	const nodes = stores.graphStore.readNodes();
	assert.deepEqual(nodes.map((n) => n.id).sort(), ["book_only", "shared"]);
	assert.ok(nodes.every((n) => n.provenance.every((p) => p.chatId !== teach.id)));
});

it("a top-level folder's notes move to the top level", async () => {
	setup();
	assert.equal((await remove("top", "preserve-graph")).status, 200);
	const { organization } = sourceDirectory.read();
	assert.deepEqual(organization.folders, []);
	assert.deepEqual(organization.placements, { book: { folderId: null, name: "My book" } });
});

it("a running turn inside refuses with nothing deleted; the mode is required; unknown folders 404", async () => {
	const { teach, practice } = setup();
	const before = structuredClone(sourceDirectory.read().organization);
	beginTurn(teach.id);
	try {
		const response = await remove("outer", "delete-nodes");
		assert.equal(response.status, 409);
		const body = await response.json() as { error: string; code: string };
		assert.equal(body.code, "turn_in_flight");
		assert.match(body.error, /Inner teaching/);
	} finally { endTurn(teach.id); }
	assert.ok(stores.chatStore.getChat(teach.id) && stores.chatStore.getChat(practice.id));
	assert.deepEqual(sourceDirectory.read().organization, before);
	assert.equal(stores.graphStore.readNodes().length, 3);
	assert.equal((await remove("outer", null)).status, 400);
	assert.equal((await remove("nope", "preserve-graph", scopeOf("outer"))).status, 404);
});

it("rejects a stale confirmation even if a moved session was replaced and the count is unchanged", async () => {
	const { teach, practice, kept } = setup();
	const reviewed = scopeOf("outer")!;
	sourceDirectory.change({ action: "move", kind: "source", id: teach.id, parentId: "side" });
	sourceDirectory.change({ action: "move", kind: "source", id: kept.id, parentId: "inner" });
	assert.equal(scopeOf("outer")!.chatIds.length, reviewed.chatIds.length);
	const response = await remove("outer", "delete-nodes", reviewed);
	assert.equal(response.status, 409);
	assert.equal((await response.json()).code, "folder_scope_changed");
	assert.ok([teach, practice, kept].every((chat) => stores.chatStore.getChat(chat.id)));
	assert.deepEqual(sourceDirectory.read().organization.folders.map((f) => f.id), ["top", "outer", "inner", "side"]);
	assert.equal(stores.graphStore.readNodes().length, 3);
	assert.equal((await remove("outer", "preserve-graph")).status, 200, "a freshly reviewed scope can be deleted");
	assert.ok(stores.chatStore.getChat(teach.id), "the moved-out chat survives");
});

it("requires a scope and protects the no-confirmation path for a folder that gained a session", async () => {
	const { kept } = setup();
	const state = sourceDirectory.read().organization;
	state.folders.push({ id: "empty", name: "Empty", parentId: null, createdAt: "now" });
	stores.sourceOrganizationStore.write(state);
	const empty = scopeOf("empty")!;
	assert.deepEqual(empty.chatIds, []);
	assert.equal((await remove("empty", "preserve-graph", null)).status, 400);
	sourceDirectory.change({ action: "move", kind: "source", id: kept.id, parentId: "empty" });
	assert.equal((await remove("empty", "preserve-graph", empty)).status, 409);
	assert.ok(stores.chatStore.getChat(kept.id));
	sourceDirectory.change({ action: "move", kind: "source", id: kept.id, parentId: "side" });
	assert.equal((await remove("empty", "preserve-graph", empty)).status, 200, "unchanged empty scopes still delete immediately");
});

it("rechecks after yielding for extraction wind-down, before starting destructive writes", async () => {
	const { teach, practice, kept } = setup();
	const pending = deleteFolderWithSessions("outer", "delete-nodes", scopeOf("outer"));
	// The initial guard ran synchronously. Mutate before the continuation resumes.
	sourceDirectory.change({ action: "move", kind: "source", id: kept.id, parentId: "inner" });
	await assert.rejects(pending, { status: 409, code: "folder_scope_changed" });
	assert.ok([teach, practice, kept].every((chat) => stores.chatStore.getChat(chat.id)));
	assert.equal(stores.graphStore.readNodes().length, 3);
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
	try { assert.equal((await remove("outer", "preserve-graph")).status, 200); }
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
		const response = await remove("outer", "delete-nodes");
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
			const response = await remove("outer", "delete-nodes");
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
		const response = await remove("outer", "preserve-graph");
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
		const response = await remove("outer", "delete-nodes", reviewed);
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
	assert.equal((await remove("outer", "delete-nodes", reviewed)).status, 409);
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
			const response = await remove("outer", "delete-nodes");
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
		response = await remove("outer", "preserve-graph", reviewed);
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
