import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { after, it } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-source-organization-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { GET, POST } = await import("../app/api/graph/sources/route.ts");
const { POST: importPost } = await import("../app/api/graph/import/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { protectFolderScope } = await import("../src/server/folder-deletion-scope.ts");
const { folderDeletionScope } = await import("../src/core/session-folders.ts");
const { extraction } = await import("../src/server/chat-handler.ts");
const { SOURCE_ORGANIZATION_FILE } = await import("../config.ts");
const { tinyPdf } = await import("./helpers/tiny-pdf.ts");
const change = (action: unknown) => POST(new Request("http://localhost/api/graph/sources", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action) }));
const sourceId = (filePath: string) => `src_${createHash("sha256").update(filePath).digest("hex").slice(0, 12)}`;

it("GET is a non-writing read and inventories all sessions, imported records and missing provenance", async () => {
	const before = await GET(); assert.equal(before.status, 200);
	assert.deepEqual((await before.json()).sources, []);
	assert.equal(fs.existsSync(SOURCE_ORGANIZATION_FILE), false);
	const chat = stores.chatStore.createChat("Unextracted session");
	stores.graphStore.upsertSource({ id: sourceId("Root/empty.md"), filePath: "Root/empty.md", importedAt: "2026-10-30T00:00:00Z" });
	stores.graphStore.appendNode({ id: "n_orphan", name: "Orphan", statement: "A record is missing.", aliases: [], createdAt: "2026-10-30T00:00:00Z", provenance: [{ chatId: "gone", messageId: "m1" }] });
	const { sources } = await (await GET()).json();
	assert.equal(sources.find((s: { id: string }) => s.id === chat.id).label, "Unextracted session");
	assert.equal(sources.find((s: { id: string }) => s.id === chat.id).chatKind, "teach", "absent persisted kind still means teaching");
	assert.equal(sources.find((s: { kind: string }) => s.kind === "notes").label, "empty");
	assert.equal(sources.find((s: { id: string }) => s.id === "gone").kind, "missing");
});

it("GET projects practice kind without removing or rewriting sessions, historical graph contributions or folder placements", async () => {
	const practice = stores.chatStore.createChat("Practice source", "practice");
	stores.graphStore.appendNode({ id: "n_practice", name: "Historical", statement: "Historical practice contribution.", aliases: [], createdAt: "2026-10-30", provenance: [{ chatId: practice.id, messageId: "m" }] });
	const created = await (await change({ action: "create-folder", name: "Practice folder", parentId: null })).json();
	assert.equal((await change({ action: "move", kind: "source", id: practice.id, parentId: created.createdFolderId })).status, 200);
	const bytes = () => Object.fromEntries(fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => {
		const file = path.join(entry.parentPath, entry.name); return [file, fs.readFileSync(file).toString("hex")];
	}));
	const before = bytes();
	const directory = await (await GET()).json();
	assert.deepEqual(directory.sources.find((s: { id: string }) => s.id === practice.id), { id: practice.id, kind: "chat", chatKind: "practice", label: practice.title, createdAt: practice.createdAt });
	assert.equal(directory.organization.placements[practice.id].folderId, created.createdFolderId);
	assert.deepEqual(bytes(), before);
});

it("rename/move operations persist independently without changing source IDs, paths, graph ledgers or usage", async () => {
	const filePath = "Course/Sub/My_Notes.v2.pdf", id = sourceId(filePath);
	sourceDirectory.registerImport(filePath);
	stores.graphStore.upsertSource({ id, filePath, importedAt: "2026-10-30T00:00:00Z", extractions: [] });
	const before = { nodes: stores.graphStore.readNodes(), chains: stores.graphStore.readChains(), source: stores.graphStore.readSources().find((s) => s.id === id) };
	let directory = await (await GET()).json();
	const sub = directory.organization.folders.find((f: { importPath?: string }) => f.importPath === "Course/Sub");
	for (const action of [{ action: "rename-folder", id: sub.id, name: "Renamed directory" }, { action: "move", kind: "folder", id: sub.id, parentId: null }, { action: "rename-source", id, name: "Renamed book" }]) assert.equal((await change(action)).status, 200);
	sourceDirectory.registerImport(filePath);
	sourceDirectory.registerImport("Course/Sub/new.txt");
	directory = await (await GET()).json();
	assert.equal(directory.sources.find((s: { id: string }) => s.id === id).label, "Renamed book");
	assert.equal(directory.organization.placements[sourceId("Course/Sub/new.txt")].folderId, sub.id);
	assert.equal(directory.organization.folders.find((f: { id: string }) => f.id === sub.id).parentId, null);
	assert.deepEqual(stores.graphStore.readNodes(), before.nodes); assert.deepEqual(stores.graphStore.readChains(), before.chains);
	assert.deepEqual(stores.graphStore.readSources().find((s) => s.id === id), before.source);
	assert.ok(fs.existsSync(SOURCE_ORGANIZATION_FILE));
});

it("session rename uses its existing title without activity churn; existing root source placement survives reimport", async () => {
	const chat = stores.chatStore.createChat("Original session");
	const response = await change({ action: "rename-source", id: chat.id, name: "Edited session" }); assert.equal(response.status, 200);
	assert.equal(stores.chatStore.getChat(chat.id)?.title, "Edited session");
	assert.equal(stores.chatStore.getChat(chat.id)?.updatedAt, chat.updatedAt);
	const id = sourceId("Root/empty.md");
	sourceDirectory.registerImport("Root/empty.md");
	assert.equal(stores.sourceOrganizationStore.read().placements[id]?.folderId, null);
	assert.ok(!stores.sourceOrganizationStore.read().folders.some((f) => f.importPath === "Root"));
});

it("server validates cycles, stale sources/parents and nonempty folders, including zero-node files", async () => {
	const created = await (await change({ action: "create-folder", name: "Empty", parentId: null })).json();
	const folder = created.organization.folders.find((f: { name: string }) => f.name === "Empty");
	assert.equal(created.createdFolderId, folder.id, "creation identifies the exact new row, even with duplicate folder names");
	assert.equal((await change({ action: "move", kind: "folder", id: folder.id, parentId: folder.id })).status, 400);
	assert.equal((await change({ action: "move", kind: "source", id: "unknown", parentId: folder.id })).status, 400);
	assert.equal((await change({ action: "move", kind: "source", id: sourceId("Root/empty.md"), parentId: folder.id })).status, 200);
	assert.equal((await change({ action: "delete-folder", id: folder.id })).status, 400);
	assert.equal((await change({ action: "move", kind: "source", id: sourceId("Root/empty.md"), parentId: null })).status, 200);
	assert.equal((await change({ action: "delete-folder", id: folder.id })).status, 200);
});

it("malformed, oversized and failed streams refuse before metadata writes", async () => {
	const before = fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8");
	for (const request of [new Request("http://localhost/api/graph/sources", { method: "POST", body: "{" }), new Request("http://localhost/api/graph/sources", { method: "POST", body: "x".repeat(65537) }), new Request("http://localhost/api/graph/sources", { method: "POST", body: new ReadableStream({ start(c) { c.error(new Error("synthetic broken stream")); } }), duplex: "half" } as RequestInit)]) assert.equal((await POST(request)).status, 400);
	assert.equal(fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8"), before);
});

it("newer/corrupt data refuses reads and writes without overwriting its bytes", async () => {
	const before = fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8");
	try {
		for (const value of ["{", '{"version":2,"folders":[],"placements":{}}']) {
			fs.writeFileSync(SOURCE_ORGANIZATION_FILE, value);
			assert.equal((await GET()).status, 500);
			assert.equal((await change({ action: "create-folder", name: "Do not overwrite", parentId: null })).status, 500);
			assert.equal(fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8"), value);
		}
	} finally { fs.writeFileSync(SOURCE_ORGANIZATION_FILE, before); }
});

it("POST /api/graph/import rejects invalid folderId before worker pool with 0 PDF/import/register work", async () => {
	const realImport = extraction.importNotes;
	const realRegister = sourceDirectory.registerImport;
	let importCalls = 0;
	let registerCalls = 0;
	extraction.importNotes = async () => { importCalls++; return { nodes: 0, chains: 0 }; };
	sourceDirectory.registerImport = () => { registerCalls++; };
	try {
		for (const badFolderId of ["nonexistent_folder", "   "]) {
			const form = new FormData();
			// Include a valid PDF (and an invalid PDF) to prove worker pool / PDF conversion never runs
			form.append("files", new File([tinyPdf([{ runs: [{ text: "Slide 1", x: 72, y: 700 }] }])], "lecture.pdf"));
			form.append("folderId", badFolderId);
			const res = await importPost(new Request("http://localhost/api/graph/import", { method: "POST", body: form }));
			assert.equal(res.status, 400);
			const json = await res.json();
			assert.deepEqual(json.results, []);
			assert.equal(importCalls, 0);
			assert.equal(registerCalls, 0);
		}
	} finally {
		extraction.importNotes = realImport;
		sourceDirectory.registerImport = realRegister;
	}
});

it("POST /api/graph/import with valid folderId places Week 1 imports into separate subject subtrees without cross-subject collision", async () => {
	const bio = (await (await change({ action: "create-folder", name: "BioImport", parentId: null })).json()).createdFolderId as string;
	const phys = (await (await change({ action: "create-folder", name: "PhysImport", parentId: null })).json()).createdFolderId as string;
	const realImport = extraction.importNotes;
	extraction.importNotes = async (_input, onAdmitted) => {
		onAdmitted?.();
		return { nodes: 0, chains: 0 };
	};
	try {
		const uploadTo = (folderId: string, relPath: string, name: string) => {
			const form = new FormData();
			form.append("files", new File(["notes"], name));
			form.append("paths", relPath);
			form.append("folderId", folderId);
			return importPost(new Request("http://localhost/api/graph/import", { method: "POST", body: form }));
		};
		assert.equal((await uploadTo(bio, "Week 1/bio.md", "bio.md")).status, 200);
		assert.equal((await uploadTo(phys, "Week 1/phys.md", "phys.md")).status, 200);

		const org = stores.sourceOrganizationStore.read();
		const bioPlacement = org.placements[sourceId("Week 1/bio.md")]?.folderId;
		const physPlacement = org.placements[sourceId("Week 1/phys.md")]?.folderId;
		assert.ok(bioPlacement && physPlacement);
		assert.notEqual(bioPlacement, physPlacement, "Week 1 folders remain isolated per target subject folder");
		assert.equal(org.folders.find((f) => f.id === bioPlacement)?.parentId, bio);
		assert.equal(org.folders.find((f) => f.id === physPlacement)?.parentId, phys);
	} finally {
		extraction.importNotes = realImport;
	}
});

it("POST /api/graph/import returns 409 folder_deletion_pending during active folder deletion (both pre-validation and registerImport)", async () => {
	// Seed an imported folder so path-derived re-imports reuse it via importPath
	sourceDirectory.registerImport("PurgingNotes/seed.md");
	const seededOrg = stores.sourceOrganizationStore.read();
	const folderId = seededOrg.placements[sourceId("PurgingNotes/seed.md")]?.folderId;
	assert.ok(folderId);
	const scope = folderDeletionScope(sourceDirectory.read(), folderId);
	assert.ok(scope);
	const release = protectFolderScope(folderId, scope);
	const realImport = extraction.importNotes;
	let importCalls = 0;
	extraction.importNotes = async (_input, onAdmitted) => {
		importCalls++;
		onAdmitted?.();
		return { nodes: 0, chains: 0 };
	};
	try {
		// 1. Pre-validation with explicit folderId rejects with 409 before worker pool
		const form1 = new FormData();
		form1.append("files", new File(["notes"], "lecture.md"));
		form1.append("folderId", folderId);
		const res1 = await importPost(new Request("http://localhost/api/graph/import", { method: "POST", body: form1 }));
		assert.equal(res1.status, 409);
		assert.equal((await res1.json()).code, "folder_deletion_pending");
		assert.equal(importCalls, 0);

		// 2. Path-derived import into the deleting imported folder rejects via registerImport with 409
		const form2 = new FormData();
		form2.append("files", new File(["notes"], "lecture.md"));
		form2.append("paths", "PurgingNotes/lecture.md");
		const res2 = await importPost(new Request("http://localhost/api/graph/import", { method: "POST", body: form2 }));
		assert.equal(res2.status, 409);
		assert.equal((await res2.json()).code, "folder_deletion_pending");
	} finally {
		release();
		extraction.importNotes = realImport;
	}
});
