/**
 * Per-project graphs: every project's extraction reads and writes only its
 * own directory (the default project's data/graph, others'
 * data/projects/<id>/graph), the run registry tells two projects' runs of
 * the same source apart, and a chat that left the pipeline's project
 * mid-run merges nothing. Real fs stores under an isolated LH_DATA_DIR;
 * faux model engines.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-project-graph-"));
process.env.LH_DATA_DIR = TMP;
process.env.LH_AUTH_FILE = path.join(TMP, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

import type { PiEngine } from "../src/agent/models.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
const { graphPaths } = await import("../config.ts");
const { projectStore } = await import("../src/store/projects.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { graphStoreFor } = await import("../src/server/stores.ts");
const { activityFeed } = await import("../src/server/observability.ts");
const { commitPositions } = await import("../src/server/commit-positions.ts");
const { writeRenderSettings } = await import("../src/store/render-settings.ts");
const { abortExtraction, createExtractionPipeline, extractionStatuses, NotesImportError } = await import("../src/agent/subagents/extraction.ts");
const { deleteGraphNode, graphCosts } = await import("../src/server/graph.ts");
const { sessionCoverage } = await import("../src/server/chats.ts");
const statusRoute = await import("../app/api/graph/status/route.ts");
const abortRoute = await import("../app/api/activity/abort/route.ts");

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const A = "default";
const B = "p-bbbbbbbbbbbb";
projectStore.write({ version: 1, current: A, projects: [{ id: B, name: "B", instructions: "", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }] });

function fauxEngine(steps: FauxResponseStep[]): PiEngine {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}
function submitModel(name: string, input: unknown, gate?: Promise<void>): PiEngine {
	return fauxEngine([
		async () => {
			if (gate) await gate;
			return fauxAssistantMessage([fauxToolCall(name, input as ToolCall["arguments"], { id: `${name}-call` })], { stopReason: "toolUse" });
		},
	]);
}
const NO_LINKS = { links: [], edges: [] };

function teachingChat(projectId: string): string {
	const chat = chatStore.createChat("Chain rule", undefined, projectId);
	const assistant = (id: string, text: string) => ({
		id, role: "assistant", content: [{ type: "text", text }], api: "openai-completions", provider: "openrouter", model: "test",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "stop", timestamp: Date.now(),
	}) as unknown as LhMessage;
	chatStore.saveMessages(chat.id, [
		{ id: "u1", role: "user", content: "teach me", timestamp: Date.now() } as unknown as LhMessage,
		assistant("a1", "The chain rule composes rates of change along a path."),
	]);
	return chat.id;
}
const CHAT_FINDINGS = {
	propositions: [{ id: "p1", name: "Chain rule", statement: "The chain rule multiplies local rates.", aliases: [], messageId: "a1" }],
	chains: [],
};
const NOTES_FINDINGS = {
	propositions: [{ id: "p1", name: "Vim normal mode", statement: "Vim starts in Normal mode.", aliases: [] }],
	chains: [],
};

/** Every file under a directory with its bytes' hash — the "untouched" pin. */
function digest(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (d: string) => {
		for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
			const p = path.join(d, entry.name);
			if (entry.isDirectory()) walk(p);
			else out[path.relative(dir, p)] = createHash("sha256").update(fs.readFileSync(p)).digest("hex");
		}
	};
	if (fs.existsSync(dir)) walk(dir);
	return out;
}

function seedDefaultGraph(): void {
	graphStoreFor(A).appendNode({ id: "n_home", name: "Home", statement: "Home holds.", aliases: [], createdAt: "2026-01-01T00:00:00.000Z", provenance: [{ chatId: "src_home", messageId: "m" }] });
	graphStoreFor(A).upsertSource({ id: "src_home", filePath: "home.md", importedAt: "2026-01-01T00:00:00.000Z" });
}

afterEach(() => assert.equal(extractionStatuses().length, 0, "no run leaks past a test"));

describe("two projects, two graphs", () => {
	it("extracting a session of project B writes only B's directory; project A's files are byte-identical", async () => {
		seedDefaultGraph();
		const before = digest(graphPaths(A).dir);
		const chatId = teachingChat(B);
		const pipeline = createExtractionPipeline({ chatStore, graphStore: graphStoreFor(B), projectId: B, extractor: submitModel("submit_findings", CHAT_FINDINGS), auditor: submitModel("submit_review", NO_LINKS) });
		const stats = await pipeline.runExtraction(chatId);
		assert.equal(stats.nodes, 1);
		assert.deepEqual(digest(graphPaths(A).dir), before, "nothing in project A changed");
		assert.deepEqual(graphStoreFor(B).readNodes().map((n) => n.name), ["Chain rule"]);
		assert.ok(fs.existsSync(graphPaths(B).format), "B's directory carries its own format stamp");
		assert.ok(graphStoreFor(B).readCoverage().every((row) => row.chatId === chatId));
		assert.deepEqual(graphStoreFor(A).readCoverage(), []);
		assert.equal(sessionCoverage(chatId)!.coveredCount, 1, "coverage reads the session's own project");
		assert.equal(graphCosts(A).runs.length, 0, "A's costs never count B's session");
		assert.equal(graphCosts(B).runs.length, 1, "B's costs count its session's run");
	});

	it("a pipeline refuses a session of another project", async () => {
		const chatId = teachingChat(A);
		const pipeline = createExtractionPipeline({ chatStore, graphStore: graphStoreFor(B), projectId: B, extractor: submitModel("submit_findings", CHAT_FINDINGS), auditor: submitModel("submit_review", NO_LINKS) });
		await assert.rejects(pipeline.runExtraction(chatId), /belongs to another project/);
		assert.equal(graphStoreFor(B).readCoverage().some((row) => row.chatId === chatId), false);
	});

	it("a session moved away mid-run merges nothing into the old project's graph", async () => {
		const chatId = teachingChat(A);
		const nodesBefore = graphStoreFor(A).readNodes().length;
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const pipeline = createExtractionPipeline({ chatStore, graphStore: graphStoreFor(A), projectId: A, extractor: submitModel("submit_findings", CHAT_FINDINGS, gate), auditor: submitModel("submit_review", NO_LINKS) });
		const run = pipeline.runExtraction(chatId);
		chatStore.moveChat(chatId, { projectId: B });
		release();
		assert.deepEqual(await run, { nodes: 0, chains: 0 }, "the merge seam aborts: nothing merged");
		assert.equal(graphStoreFor(A).readNodes().length, nodesBefore);
		assert.equal(graphStoreFor(A).readCoverage().some((row) => row.chatId === chatId), false, "nothing checkpointed");
	});

	it("the same notes path imports into two projects at once: neither is busy, aborting one leaves the other", async () => {
		let releaseB!: () => void;
		const gateB = new Promise<void>((resolve) => { releaseB = resolve; });
		const hangA = fauxEngine([
			(_context, options) => new Promise((resolve) => {
				const signal = options?.signal;
				if (signal?.aborted) return resolve(fauxAssistantMessage("late"));
				signal?.addEventListener("abort", () => resolve(fauxAssistantMessage("late")), { once: true });
			}),
		]);
		const inA = createExtractionPipeline({ chatStore, graphStore: graphStoreFor(A), projectId: A, extractor: hangA, auditor: submitModel("submit_review", NO_LINKS) });
		const inB = createExtractionPipeline({ chatStore, graphStore: graphStoreFor(B), projectId: B, extractor: submitModel("submit_findings", NOTES_FINDINGS, gateB), auditor: submitModel("submit_review", NO_LINKS) });
		const file = { filePath: "Course/vim.md", text: "Vim starts in Normal mode." };
		const a = inA.importNotes(file);
		const b = inB.importNotes(file);
		const runs = extractionStatuses();
		assert.equal(runs.length, 2, "two runs, one per project");
		assert.deepEqual(new Set(runs.map((r) => r.projectId)), new Set([A, B]));
		assert.equal(runs[0]!.chatId, runs[1]!.chatId, "the same source id in both");
		const sourceId = runs[0]!.chatId;

		// The dock's abort names the project: only A's run stops.
		const res = await abortRoute.POST(new Request("http://localhost", { method: "POST", body: JSON.stringify({ kind: "extraction", id: sourceId, projectId: A }) }));
		assert.equal(res.status, 200);
		await assert.rejects(a, (error) => error instanceof NotesImportError && error.outcome === "aborted");
		assert.deepEqual(extractionStatuses().map((r) => r.projectId), [B], "B's run is untouched");
		const status = (await (await statusRoute.GET(new Request(`http://localhost/api/graph/status?projectId=${B}`))).json()) as { runs: { chatId: string }[] };
		assert.deepEqual(status.runs.map((r) => r.chatId), [sourceId]);
		const statusA = (await (await statusRoute.GET(new Request("http://localhost/api/graph/status"))).json()) as { runs: unknown[] };
		assert.deepEqual(statusA.runs, [], "status is per project");
		releaseB();
		assert.equal((await b).nodes, 1);
		assert.deepEqual(graphStoreFor(B).readSources().map((s) => s.filePath), ["Course/vim.md"]);
		assert.equal(graphStoreFor(A).readSources().some((s) => s.filePath === "Course/vim.md"), true, "A kept its source record (its run aborted)");
		assert.equal(abortExtraction(sourceId, B), false, "nothing left to abort");
		assert.equal((await abortRoute.POST(new Request("http://localhost", { method: "POST", body: JSON.stringify({ kind: "extraction", id: sourceId, projectId: "../x" }) }))).status, 400);
	});

	it("node deletion is blocked only by runs in the node's own project", () => {
		graphStoreFor(B).appendNode({ id: "n_b_only", name: "B", statement: "B.", aliases: [], createdAt: "2026-01-01T00:00:00.000Z", provenance: [{ chatId: "src_b", messageId: "m" }] });
		const g = globalThis as { __lhExtractionRuns?: unknown };
		const saved = g.__lhExtractionRuns;
		try {
			const run = (projectId: string) => [`${projectId}/chat_x`, { chatId: "chat_x", projectId, kind: "chat", phase: "extracting", startedAt: 1, usage: {}, controller: new AbortController() }];
			g.__lhExtractionRuns = { running: new Map([run(A)] as never), inFlight: new Set(), lastStartedAt: 0 };
			const outcome = deleteGraphNode(B, "n_b_only");
			assert.equal(outcome.ok, true, "a run in A does not block B");
			g.__lhExtractionRuns = { running: new Map([run(B)] as never), inFlight: new Set(), lastStartedAt: 0 };
			assert.deepEqual(deleteGraphNode(B, "n_missing"), { ok: false, status: 409, code: "extraction_running", error: "An extraction is running — try again when it finishes" });
		} finally { g.__lhExtractionRuns = saved; }
	});
});

describe("per-directory graph-family rules", () => {
	it("render settings stay global in the default directory; positions are per project", () => {
		writeRenderSettings({});
		assert.ok(fs.existsSync(path.join(graphPaths(A).dir, "render-settings.json")));
		assert.equal(fs.existsSync(path.join(graphPaths(B).dir, "render-settings.json")), false);
		graphStoreFor(B).appendNode({ id: "n_pos", name: "Pos", statement: "Pos.", aliases: [], createdAt: "2026-01-01T00:00:00.000Z", provenance: [{ chatId: "src_pos", messageId: "m" }] });
		const aBefore = digest(graphPaths(A).dir);
		assert.deepEqual(Object.keys(commitPositions(B, { n_pos: { x: 3, y: 4 } })), ["n_pos"]);
		assert.ok(graphStoreFor(B).readPositions().n_pos, "B has the position");
		assert.deepEqual(graphStoreFor(A).readPositions().n_pos, undefined);
		assert.deepEqual(digest(graphPaths(A).dir), aBefore, "A's files untouched by B's positions");
	});

	it("a newer format stamp in one project's directory refuses only that project", () => {
		const C = "p-cccccccccccc";
		fs.mkdirSync(graphPaths(C).dir, { recursive: true });
		fs.writeFileSync(graphPaths(C).format, JSON.stringify({ version: 999 }));
		assert.throws(() => graphStoreFor(C).readNodes(), /format version 999/);
		assert.doesNotThrow(() => graphStoreFor(A).readNodes());
	});

	it("the legacy-ledger purge runs only on the default directory", () => {
		const D = "p-dddddddddddd";
		fs.mkdirSync(graphPaths(D).dir, { recursive: true });
		fs.writeFileSync(path.join(graphPaths(D).dir, "edges.jsonl"), "");
		graphStoreFor(D).readNodes();
		assert.ok(fs.existsSync(path.join(graphPaths(D).dir, "edges.jsonl")), "a project directory's file is not purged");
	});
});

describe("activity feed across projects", () => {
	it("lists every project's runs, each with its project and a project-unique row id", () => {
		const g = globalThis as { __lhExtractionRuns?: unknown };
		const saved = g.__lhExtractionRuns;
		try {
			const run = (projectId: string) => [`${projectId}/src_same`, { chatId: "src_same", projectId, kind: "notes", phase: "extracting", startedAt: 1, usage: {}, controller: new AbortController() }];
			g.__lhExtractionRuns = { running: new Map([run(A), run(B)] as never), inFlight: new Set(), lastStartedAt: 0 };
			const feed = activityFeed(B);
			assert.deepEqual(feed.extractions.map((e) => e.projectId).sort(), [A, B].sort());
			assert.equal(new Set(feed.extractions.map((e) => e.id)).size, 2, "same source, two rows");
			assert.equal(feed.graphRevision, activityFeed(B).graphRevision);
		} finally { g.__lhExtractionRuns = saved; }
	});
});
