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
const { extraction, stores } = await import("../src/server/index.ts");
const { createExtractionPipeline, NotesImportError, extractionStatuses } = await import("../src/agent/subagents/extraction.ts");
const { DELETE: deleteSources } = await import("../app/api/graph/sources/route.ts");
const { POST: abortActivity } = await import("../app/api/activity/abort/route.ts");
const { providerKeyMissing } = await import("../src/core/settings.ts");
const { validNotesPath } = await import("../lib/notes-import-limits.ts");
const original = extraction.importNotes;
after(() => { extraction.importNotes = original; });
function sourceId(filePath: string) {
	return `src_${createHash("sha256").update(filePath).digest("hex").slice(0, 12)}`;
}
function request(names: string[], paths?: unknown[], text = "notes") {
	const form = new FormData();
	for (const name of names) form.append("files", new File([text], name));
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

it("whitespace-only segments are rejected while ordinary spaced names remain valid", () => {
	for (const path of [" /notes.md", "a/\u00a0/b.md", "a/\t/b.md", "a/ \u3000 /b.md", "a/  /notes.md"]) {
		assert.equal(validNotesPath(path, path.split("/").at(-1)!), false, JSON.stringify(path));
	}
	for (const path of ["Folder/Week 1/notes.md", "a/b\u00a0c/notes.md", "loose notes.md"]) {
		assert.equal(validNotesPath(path, path.split("/").at(-1)!), true, JSON.stringify(path));
	}
});

it("all unsafe/mismatched paths are refused before the pipeline or organizational writes", async () => {
	let calls = 0;
	extraction.importNotes = async () => { calls++; return { nodes: 0, chains: 0 }; };
	const before = stores.sourceOrganizationStore.read();
	for (const paths of [["../notes.md"], ["/notes.md"], ["C:/notes.md"], ["a\\notes.md"], ["a//notes.md"], ["a/./notes.md"], ["a/\u0001notes.md"], [" /notes.md"], ["a/\u00a0/b.md"], ["a/\t/b.md"], ["a/ \u3000 /notes.md"], ["wrong.md"], ["notes.md", "extra.md"], [42], ["a/" + "x".repeat(1024) + "/notes.md"]]) {
		assert.equal((await POST(request(["notes.md"], paths))).status, 400, String(paths));
	}
	assert.equal(calls, 0); assert.deepEqual(stores.sourceOrganizationStore.read(), before);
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

for (const outcome of ["aborted", "aborted-rejected", "refused", "failed", "completed"] as const) it(`async catalog preparation: ${outcome}, with one source claim and no pre-admission writes`, async () => {
	const filePath = `Preflight/${outcome}/notes.md`;
	const id = sourceId(filePath);
	const cancel = outcome === "aborted" || outcome === "aborted-rejected";
	if (cancel) {
		// A re-import of an existing source must also be visible to deletion guards.
		stores.graphStore.upsertSource({ id, filePath, importedAt: "2026-10-30T00:00:00Z" });
	}
	const beforeSources = stores.graphStore.readSources();
	const beforeOrg = stores.sourceOrganizationStore.read();
	const beforeCoverage = stores.graphStore.readCoverage();
	let release!: () => void;
	let reject!: (error: Error) => void;
	const gate = new Promise<void>((resolve, fail) => { release = resolve; reject = fail; });
	let entered!: () => void;
	const started = new Promise<void>(resolve => { entered = resolve; });
	let prepares = 0, resolves = 0, calls = 0;
	let configured = outcome !== "refused";
	let firstStageRun: ReturnType<typeof extractionStatuses>[number] | undefined;
	const stages = fauxStages(() => {
		calls++;
		firstStageRun ??= extractionStatuses().find(run => run.chatId === id);
	});
	const pipeline = createExtractionPipeline({ chatStore: stores.chatStore, graphStore: stores.graphStore,
		getChunkTokens: () => 2,
		prepareStages: () => { if (++prepares === 1) { entered(); return gate; } return Promise.resolve(); },
		stageProvider: () => configured ? "synthetic-notes-provider" : undefined,
		engineFor: role => { resolves++; return stages(role); },
	});
	extraction.importNotes = pipeline.importNotes;
	const text = "first chunk\nsecond chunk";
	const first = POST(request(["notes.md"], [filePath], text)).then(async response => (await response.json()).results[0]);
	let queued: ReturnType<typeof extractionStatuses>[number] | undefined;
	try {
		await Promise.race([started, first.then(() => { throw new Error("Import settled before entering preparation"); })]);
		queued = extractionStatuses().find(run => run.chatId === id);
		assert.ok(queued);
		assert.equal(queued.phase, "queued");
		assert.equal(queued.kind, "notes");
		assert.equal(queued.label, filePath);
		assert.equal(resolves, 0, "readiness waits for preparation");
		assert.equal(calls, 0);
		assert.deepEqual(stores.graphStore.readSources(), beforeSources);
		assert.deepEqual(stores.sourceOrganizationStore.read(), beforeOrg);
		const duplicate = await POST(request(["notes.md"], [filePath]));
		assert.equal((await duplicate.json()).results[0].outcome, "busy");
		assert.equal(prepares, 1, "the duplicate cannot enter its own preparation");
		if (cancel) {
			const deletion = await deleteSources(new Request("http://localhost/api/graph/sources", { method: "DELETE",
				body: JSON.stringify({ sourceIds: [id], folderIds: [], deleteSessions: false }) }));
			assert.equal(deletion.status, 409);
			assert.equal((await deletion.json()).code, "extraction_running");
			const abort = await abortActivity(new Request("http://localhost/api/activity/abort", { method: "POST",
				body: JSON.stringify({ kind: "extraction", id }) }));
			assert.equal(abort.status, 200);
			assert.equal(queued.controller.signal.aborted, true);
			assert.ok(extractionStatuses().some(run => run.chatId === id), "claim remains visible until preparation settles");
		}
		assert.deepEqual(stores.graphStore.readSources(), beforeSources);
		assert.deepEqual(stores.sourceOrganizationStore.read(), beforeOrg);
	} finally {
		if (outcome === "failed" || outcome === "aborted-rejected") reject(new Error("synthetic private catalog detail"));
		else release();
		await first;
	}
	const result = await first;
	assert.equal(extractionStatuses().some(run => run.chatId === id), false);
	if (outcome === "completed") {
		assert.equal(result.outcome, "completed");
		assert.equal(firstStageRun?.startedAt, queued?.startedAt);
		assert.equal(firstStageRun?.controller, queued?.controller);
		assert.deepEqual(firstStageRun?.part, { i: 1, n: 2 });
		assert.equal(stores.graphStore.readSources().find(source => source.id === id)?.extractions?.length, 2, "only actual chunks have usage records");
		assert.ok(stores.sourceOrganizationStore.read().placements[id]);
		return;
	}
	assert.equal(result.outcome, cancel ? "aborted" : "failed");
	if (outcome === "refused") assert.equal(result.code, "models_not_configured");
	else assert.deepEqual(result.stats, { nodes: 0, chains: 0 });
	assert.doesNotMatch(result.error, /synthetic private catalog detail/);
	assert.equal(resolves, 0);
	assert.equal(calls, 0);
	assert.deepEqual(stores.graphStore.readSources(), beforeSources);
	assert.deepEqual(stores.sourceOrganizationStore.read(), beforeOrg);
	assert.deepEqual(stores.graphStore.readCoverage(), beforeCoverage);
	configured = true;
	const retry = await POST(request(["notes.md"], [filePath]));
	assert.equal((await retry.json()).results[0].outcome, "completed", "claim and preparation row were released");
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
