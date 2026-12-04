import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-import-paths-"));
process.env.LH_DATA_DIR = root; process.env.LH_AUTH_FILE = path.join(root, "auth.json"); fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { POST } = await import("../app/api/graph/import/route.ts");
const { extractionFor, graphStoreFor, sourceOrganizationStoreFor, stores: serverStores } = await import("../src/server/index.ts");
const { createExtractionPipeline, NotesImportError } = await import("../src/agent/subagents/extraction.ts");
const { providerKeyMissing } = await import("../src/core/settings.ts");
// The graph and its folders are per project; these tests run in the default one.
const extraction = extractionFor("default");
const stores = { chatStore: serverStores.chatStore, graphStore: graphStoreFor("default"), sourceOrganizationStore: sourceOrganizationStoreFor("default") };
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

function fauxStages(beforeCall?: () => void | Promise<void>) {
	return (role: string) => {
		const faux = createFauxCore({});
		faux.setResponses([async () => {
			await beforeCall?.();
			return fauxAssistantMessage([role === "extractor"
				? fauxToolCall("submit_findings", { propositions: [], chains: [] })
				: fauxToolCall("submit_review", { links: [] })], { stopReason: "toolUse" });
		}]);
		return { model: faux.getModel(), streamFn: faux.streamSimple };
	};
}

it("folder-relative identity separates duplicate basenames and builds nested organization", async () => {
	const called: string[] = [];
	extraction.importNotes = async ({ filePath }, onAdmitted) => {
		onAdmitted?.();
		called.push(filePath);
		stores.graphStore.upsertSource({ id: sourceId(filePath), filePath, importedAt: "2026-10-30T00:00:00Z" });
		return { nodes: 0, chains: 0 };
	};
	const paths = ["Course/Week 1/same.md", "Course/Week 2/same.md"];
	const response = await POST(request(["same.md", "same.md"], paths)); assert.equal(response.status, 200);
	assert.deepEqual(called, paths);
	const { results } = await response.json();
	assert.deepEqual(results.map((r: { filePath: string }) => r.filePath).sort(), [...paths].sort());
	assert.deepEqual(sourceOrganizationStoreFor("default").read().folders.map((f) => f.importPath), ["Course", "Course/Week 1", "Course/Week 2"]);
	assert.equal(Object.keys(sourceOrganizationStoreFor("default").read().placements).length, 2);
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
	const before = sourceOrganizationStoreFor("default").read();
	for (const paths of [["../notes.md"], ["/notes.md"], ["C:/notes.md"], ["a\\notes.md"], ["a//notes.md"], ["a/./notes.md"], ["a/\u0001notes.md"], ["wrong.md"], ["notes.md", "extra.md"], [42], ["a/" + "x".repeat(1024) + "/notes.md"]]) {
		assert.equal((await POST(request(["notes.md"], paths))).status, 400, String(paths));
	}
	assert.equal(calls, 0); assert.deepEqual(sourceOrganizationStoreFor("default").read(), before);
});

it("readiness refusals neither persist phantom records nor change an existing source", async () => {
	const legacyPath = "Refused/Legacy/notes.md";
	stores.graphStore.upsertSource({ id: sourceId(legacyPath), filePath: legacyPath, importedAt: "2026-10-30T00:00:00Z" });
	const beforeSources = stores.graphStore.readSources();
	const beforeOrg = stores.sourceOrganizationStore.read();

	const unconfigured = createExtractionPipeline({ chatStore: stores.chatStore, graphStore: stores.graphStore });
	extraction.importNotes = unconfigured.importNotes;
	const r1 = await POST(request(["notes.md", "notes.md"], ["Refused/Unconfigured/notes.md", legacyPath]));
	assert.equal(r1.status, 200);
	const body1 = await r1.json();
	assert.equal(body1.results.length, 2);
	for (const result of body1.results) assert.equal(result.code, "models_not_configured");
	assert.deepEqual(stores.graphStore.readSources(), beforeSources);
	assert.deepEqual(stores.sourceOrganizationStore.read(), beforeOrg);

	let calls = 0;
	const keyless = createExtractionPipeline({ chatStore: stores.chatStore, graphStore: stores.graphStore,
		engineFor: fauxStages(() => { calls++; }), providerKeyMissing: () => providerKeyMissing("openai", ["cheap"]) });
	extraction.importNotes = keyless.importNotes;
	const r2 = await POST(request(["notes.md", "notes.md"], ["Refused/Keyless/notes.md", legacyPath]));
	assert.equal(r2.status, 200);
	const body2 = await r2.json();
	assert.equal(body2.results.length, 2);
	for (const result of body2.results) assert.equal(result.code, "provider_key_missing");
	assert.equal(calls, 0);
	assert.deepEqual(stores.graphStore.readSources(), beforeSources);
	assert.deepEqual(stores.sourceOrganizationStore.read(), beforeOrg);
});

for (const viaRoute of [true, false]) it(`busy import is write-free while a ${viaRoute ? "route" : "direct"} import is held in inference`, async () => {
	const filePath = viaRoute ? "Live/Sub/notes.md" : "Busy/Legacy/notes.md";
	let release!: () => void;
	let entered!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	const started = new Promise<void>((resolve) => { entered = resolve; });
	let calls = 0;
	const pipeline = createExtractionPipeline({ chatStore: stores.chatStore, graphStore: stores.graphStore,
		engineFor: fauxStages(async () => { if (++calls === 1) { entered(); await gate; } }) });
	extraction.importNotes = pipeline.importNotes;
	const first = viaRoute
		? POST(request(["notes.md"], [filePath])).then(async (response) => { assert.equal((await response.json()).results[0].outcome, "completed"); })
		: pipeline.importNotes({ filePath, text: "notes" });
	try {
		await Promise.race([started, first.then(() => { throw new Error("Import finished before entering inference"); })]);
		const beforeSources = stores.graphStore.readSources();
		const beforeOrg = stores.sourceOrganizationStore.read();
		assert.ok(beforeSources.some((source) => source.id === sourceId(filePath)));
		if (viaRoute) {
			const folder = beforeOrg.folders.find((f) => f.importPath === "Live/Sub");
			assert.ok(folder, "accepted imports have their nested placement before inference completes");
			assert.equal(beforeOrg.placements[sourceId(filePath)]?.folderId, folder.id);
		} else {
			assert.equal(beforeOrg.placements[sourceId(filePath)], undefined, "direct import represents a legacy source without placement");
		}
		const duplicate = await POST(request(["notes.md"], [filePath]));
		assert.equal(duplicate.status, 200);
		assert.equal((await duplicate.json()).results[0].outcome, "busy");
		assert.equal(calls, 1, "only the held import reached inference");
		assert.deepEqual(stores.graphStore.readSources(), beforeSources);
		assert.deepEqual(stores.sourceOrganizationStore.read(), beforeOrg);
	} finally {
		release();
		await first;
	}
});

it("organization failure returns per-file failures before source writes or model calls, and allows retry", async () => {
	const beforeSources = stores.graphStore.readSources();
	const beforeOrg = stores.sourceOrganizationStore.read();
	let calls = 0;
	extraction.importNotes = createExtractionPipeline({ chatStore: stores.chatStore, graphStore: stores.graphStore,
		engineFor: fauxStages(() => { calls++; }) }).importNotes;
	const write = stores.sourceOrganizationStore.write;
	const paths = ["Broken/Sub/notes.md", "Broken/Other/notes.md"];
	stores.sourceOrganizationStore.write = () => { throw new Error("synthetic organization write failure"); };
	try {
		const response = await POST(request(["notes.md", "notes.md"], paths));
		assert.equal(response.status, 200);
		const { results } = await response.json();
		assert.equal(results.length, 2);
		for (const result of results) {
			assert.equal(result.outcome, "failed");
			assert.match(result.error, /synthetic organization write failure/);
		}
		assert.equal(calls, 0);
		assert.deepEqual(stores.graphStore.readSources(), beforeSources);
		assert.deepEqual(stores.sourceOrganizationStore.read(), beforeOrg);
	} finally { stores.sourceOrganizationStore.write = write; }
	const retry = await POST(request(["notes.md", "notes.md"], paths));
	const { results } = await retry.json();
	assert.ok(results.every((r: { outcome: string }) => r.outcome === "completed"));
	assert.ok(calls > 0);
});

for (const outcome of ["partial", "aborted"] as const) it(`a ${outcome} admitted import retains placement`, async () => {
	const filePath = `${outcome}/Sub/notes.md`;
	extraction.importNotes = async ({ filePath }, onAdmitted) => {
		onAdmitted?.();
		stores.graphStore.upsertSource({ id: sourceId(filePath), filePath, importedAt: "2026-10-30T00:00:00Z" });
		throw new NotesImportError(outcome, { nodes: 1, chains: 0 }, "incomplete import");
	};
	const response = await POST(request(["notes.md"], [filePath]));
	assert.equal((await response.json()).results[0].outcome, outcome);
	const organization = stores.sourceOrganizationStore.read();
	const folder = organization.folders.find((f) => f.importPath === `${outcome}/Sub`);
	assert.ok(folder);
	assert.equal(organization.placements[sourceId(filePath)]?.folderId, folder.id);
});

it("a legacy source without an organization record stays at root when reimported", async () => {
	const filePath = "Legacy/Old/notes.md";
	const source = { id: sourceId(filePath), filePath, importedAt: "2026-10-30T00:00:00Z" };
	stores.graphStore.upsertSource(source);
	extraction.importNotes = async (_, onAdmitted) => {
		onAdmitted?.();
		stores.graphStore.upsertSource({ ...source, importedAt: "2026-11-30T00:00:00Z" });
		return { nodes: 0, chains: 0 };
	};
	const response = await POST(request(["notes.md"], [filePath]));
	assert.equal((await response.json()).results[0].ok, true);
	const organization = stores.sourceOrganizationStore.read();
	assert.equal(organization.placements[source.id]!.folderId, null);
	assert.ok(!organization.folders.some((folder) => folder.importPath?.startsWith("Legacy")));
});
