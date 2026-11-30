import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-import-paths-"));
process.env.LH_DATA_DIR = root; process.env.LH_AUTH_FILE = path.join(root, "auth.json"); fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { POST } = await import("../app/api/graph/import/route.ts");
const { extraction, stores } = await import("../src/server/index.ts");
const { createExtractionPipeline, NotesImportError } = await import("../src/agent/subagents/extraction.ts");
const { ProviderKeyMissingError } = await import("../src/core/settings.ts");
const original = extraction.importNotes;
after(() => { extraction.importNotes = original; });
function sourceId(filePath: string) {
	return `src_${createHash("sha256").update(filePath).digest("hex").slice(0, 12)}`;
}
function request(names: string[], paths?: unknown[]) {
	const form = new FormData();
	for (const name of names) form.append("files", new File(["notes"], name));
	for (const p of paths ?? []) form.append("paths", typeof p === "string" ? p : new Blob(["not a path"]));
	return new Request("http://localhost/api/graph/import", { method: "POST", body: form });
}

it("folder-relative identity separates duplicate basenames and builds nested organization", async () => {
	const called: string[] = [];
	extraction.importNotes = async ({ filePath }) => {
		called.push(filePath);
		stores.graphStore.upsertSource({ id: sourceId(filePath), filePath, importedAt: "2026-10-30T00:00:00Z" });
		return { nodes: 0, chains: 0 };
	};
	const paths = ["Course/Week 1/same.md", "Course/Week 2/same.md"];
	const response = await POST(request(["same.md", "same.md"], paths)); assert.equal(response.status, 200);
	assert.deepEqual(called, paths);
	const { results } = await response.json();
	assert.deepEqual(results.map((r: { filePath: string }) => r.filePath).sort(), [...paths].sort());
	assert.deepEqual(stores.sourceOrganizationStore.read().folders.map((f) => f.importPath), ["Course", "Course/Week 1", "Course/Week 2"]);
	assert.equal(Object.keys(stores.sourceOrganizationStore.read().placements).length, 2);
});

it("Chromium full relative multipart filenames and ordinary basename requests both remain valid", async () => {
	const called: string[] = [];
	extraction.importNotes = async ({ filePath }) => { called.push(filePath); return { nodes: 0, chains: 0 }; };
	assert.equal((await POST(request(["Folder/Sub/notes.txt"], ["Folder/Sub/notes.txt"]))).status, 200);
	assert.equal((await POST(request(["loose.md"]))).status, 200);
	assert.deepEqual(called, ["Folder/Sub/notes.txt", "loose.md"]);
});

it("all unsafe/mismatched paths are refused before the pipeline or organizational writes", async () => {
	let calls = 0;
	extraction.importNotes = async () => { calls++; return { nodes: 0, chains: 0 }; };
	const before = stores.sourceOrganizationStore.read();
	for (const paths of [["../notes.md"], ["/notes.md"], ["C:/notes.md"], ["a\\notes.md"], ["a//notes.md"], ["a/./notes.md"], ["a/\u0001notes.md"], ["wrong.md"], ["notes.md", "extra.md"], [42], ["a/" + "x".repeat(1024) + "/notes.md"]]) {
		assert.equal((await POST(request(["notes.md"], paths))).status, 400, String(paths));
	}
	assert.equal(calls, 0); assert.deepEqual(stores.sourceOrganizationStore.read(), before);
});

it("refused or busy imports do not persist phantom sources or organization folders", async () => {
	const beforeSources = stores.graphStore.readSources();
	const beforeOrg = stores.sourceOrganizationStore.read();

	const unconfigured = createExtractionPipeline({ chatStore: stores.chatStore, graphStore: stores.graphStore });
	extraction.importNotes = unconfigured.importNotes;
	const r1 = await POST(request(["notes.md"], ["Refused/Unconfigured/notes.md"]));
	assert.equal(r1.status, 200);
	const body1 = await r1.json();
	assert.equal(body1.results[0].code, "models_not_configured");
	assert.deepEqual(stores.graphStore.readSources(), beforeSources);
	assert.deepEqual(stores.sourceOrganizationStore.read(), beforeOrg);

	extraction.importNotes = async () => { throw new ProviderKeyMissingError("openai", ["cheap"]); };
	const r2 = await POST(request(["notes.md"], ["Refused/Keyless/notes.md"]));
	assert.equal((await r2.json()).results[0].code, "provider_key_missing");
	assert.deepEqual(stores.sourceOrganizationStore.read(), beforeOrg);

	extraction.importNotes = async () => { throw new NotesImportError("busy", { nodes: 0, chains: 0 }, "busy"); };
	const r3 = await POST(request(["notes.md"], ["Refused/Busy/notes.md"]));
	assert.equal((await r3.json()).results[0].outcome, "busy");
	assert.deepEqual(stores.sourceOrganizationStore.read(), beforeOrg);

	// When extraction fails after source registration (e.g., partial merge), placement IS retained.
	extraction.importNotes = async ({ filePath }) => {
		stores.graphStore.upsertSource({ id: sourceId(filePath), filePath, importedAt: "2026-10-30T00:00:00Z" });
		throw new NotesImportError("partial", { nodes: 1, chains: 0 }, "chunk 2 failed");
	};
	const r4 = await POST(request(["notes.md"], ["Partial/Sub/notes.md"]));
	assert.equal((await r4.json()).results[0].outcome, "partial");
	assert.ok(stores.sourceOrganizationStore.read().folders.some((f) => f.importPath === "Partial/Sub"));
	assert.ok(!stores.sourceOrganizationStore.read().folders.some((f) => f.importPath?.startsWith("Refused")));
});

it("a legacy source without an organization record stays at root when reimported", async () => {
	const filePath = "Legacy/Old/notes.md";
	const source = { id: sourceId(filePath), filePath, importedAt: "2026-10-30T00:00:00Z" };
	stores.graphStore.upsertSource(source);
	extraction.importNotes = async () => {
		stores.graphStore.upsertSource({ ...source, importedAt: "2026-11-30T00:00:00Z" });
		return { nodes: 0, chains: 0 };
	};
	const response = await POST(request(["notes.md"], [filePath]));
	assert.equal((await response.json()).results[0].ok, true);
	const organization = stores.sourceOrganizationStore.read();
	assert.equal(organization.placements[source.id]!.folderId, null);
	assert.ok(!organization.folders.some((folder) => folder.importPath?.startsWith("Legacy")));
});
