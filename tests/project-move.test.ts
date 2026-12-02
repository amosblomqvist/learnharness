/**
 * Moving a session to another project (POST /api/chats/:id/move): the old
 * project loses the session's contributions (propositions another source
 * supports stay), its coverage and its folder placement; the record takes
 * the new project with re-stamped snapshots; only a teaching session starts
 * re-extracting, and only in the new project. Isolated LH_DATA_DIR.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-project-move-"));
process.env.LH_DATA_DIR = TMP;
process.env.LH_AUTH_FILE = path.join(TMP, "auth.json");

import type { GraphNode } from "../src/core/contracts.ts";
const { chatStore } = await import("../src/store/chats.ts");
const { projectStore } = await import("../src/store/projects.ts");
const { memoryStore } = await import("../src/store/memory.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { graphStoreFor, sourceOrganizationStoreFor } = await import("../src/server/stores.ts");
const { extractionFor } = await import("../src/server/chat-handler.ts");
const { moveChatToProject } = await import("../src/server/project-move.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { subscribe } = await import("../src/core/events.ts");
const { applyMemoryOps, emptyMemory, memoryLimits } = await import("../src/core/memory.ts");
const moveRoute = await import("../app/api/chats/[id]/move/route.ts");

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const A = "default";
const B = "p-bbbbbbbbbbbb";
const C = "p-cccccccccccc";
const NOW = "2026-01-01T00:00:00.000Z";

/** Re-extraction starts recorded per project instead of running models. */
const started: { projectId: string; chatId: string }[] = [];
for (const projectId of [A, B, C]) {
	extractionFor(projectId).runExtraction = async (chatId) => {
		started.push({ projectId, chatId });
		return { nodes: 0, chains: 0 };
	};
}

beforeEach(() => {
	for (const name of fs.readdirSync(TMP)) fs.rmSync(path.join(TMP, name), { recursive: true, force: true });
	fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}\n");
	projectStore.write({
		version: 1, current: A, projects: [
			{ id: B, name: "Analog", instructions: "Tong Shibai, exam level", createdAt: NOW, updatedAt: NOW },
			{ id: C, name: "Plain", instructions: "", createdAt: NOW, updatedAt: NOW },
		],
	});
	started.length = 0;
});

const node = (id: string, sources: string[]): GraphNode =>
	({ id, name: id, statement: `${id} holds.`, aliases: [], createdAt: NOW, provenance: sources.map((chatId) => ({ chatId, messageId: "m" })) });

/** A session of project A with traces in A's graph: a proposition only it
 *  supports, one shared with an imported note, a chain, coverage and a
 *  checkpoint, and a folder placement. */
function seed(kind?: "practice" | "intake") {
	const chat = chatStore.createChat("Op-amps", kind, A);
	chatStore.saveMemorySnapshot(chat.id, { at: NOW, text: "## Learner memory (old project)" });
	const graph = graphStoreFor(A);
	graph.upsertSource({ id: "src_book", filePath: "book.md", importedAt: NOW });
	graph.appendNode(node("n_only", [chat.id]));
	graph.appendNode(node("n_shared", [chat.id, "src_book"]));
	graph.appendNode(node("n_book", ["src_book"]));
	graph.appendChain({ id: "c1", premises: ["n_only"], conclusion: "n_shared", provenance: [{ chatId: chat.id, messageId: "m" }], createdAt: NOW });
	graph.appendCoverage({ chatId: chat.id, fp: "fp1", tokens: 10, foldedAt: NOW });
	graph.appendCoverage({ chatId: "src_book", fp: "fp2", tokens: 5, foldedAt: NOW });
	graph.appendCheckpoint({ chatId: chat.id, foldedAt: NOW });
	sourceOrganizationStoreFor(A).write({
		version: 1,
		folders: [{ id: "f1", name: "Week 1", parentId: null, createdAt: NOW }],
		placements: { [chat.id]: { folderId: "f1" }, src_book: { folderId: "f1" } },
	});
	return chat.id;
}

describe("moving a teaching session", () => {
	it("purges its traces from the old project, re-stamps the record and starts extraction in the new one", async () => {
		const chatId = seed();
		const events: string[] = [];
		const off = subscribe((event) => events.push(event.type));
		let outcome;
		try { outcome = await moveChatToProject(chatId, { projectId: B }); } finally { off(); }
		assert.ok(outcome.ok && outcome.moved);
		assert.equal(outcome.from, A);
		assert.equal(outcome.to, B);
		assert.deepEqual(outcome.stats, { nodesRemoved: 1, chainsRemoved: 1, coverageRemoved: 1, checkpointsRemoved: 1 });

		const graph = graphStoreFor(A);
		assert.deepEqual(graph.readNodes().map((n) => n.id).sort(), ["n_book", "n_shared"], "only the session's own proposition goes");
		assert.deepEqual(graph.readNodes().find((n) => n.id === "n_shared")!.provenance.map((p) => p.chatId), ["src_book"]);
		assert.deepEqual(graph.readChains(), []);
		assert.deepEqual(graph.readCoverage().map((row) => row.chatId), ["src_book"], "its coverage resets");
		assert.deepEqual(graph.readCheckpoints(), []);
		assert.deepEqual(Object.keys(sourceOrganizationStoreFor(A).read().placements), ["src_book"], "it leaves the old project's folders");
		assert.deepEqual(sourceOrganizationStoreFor(B).read().placements, {}, "it arrives unfiled");

		const record = chatStore.getChat(chatId)!;
		assert.equal(record.projectId, B);
		assert.equal(record.projectInstructions?.text, "Tong Shibai, exam level", "the new project's instructions");
		assert.equal(record.memorySnapshot, undefined, "re-stamped from today's memory: empty memory, no snapshot");
		assert.deepEqual(graphStoreFor(B).readNodes(), [], "nothing is copied: B learns it by re-extraction");
		assert.deepEqual(started, [{ projectId: B, chatId }]);
		assert.ok(events.includes("chats-changed") && events.includes("sources-changed"));
	});

	it("into a project without instructions the frozen instructions go; memory re-stamps when there is some", async () => {
		const { state } = applyMemoryOps(emptyMemory(NOW), [{ op: "add_entry", topic: "profile", text: "EE undergraduate" }], { actor: "intake", projectId: A, limits: memoryLimits(), now: NOW });
		memoryStore.write(state);
		const chatId = seed();
		await moveChatToProject(chatId, { projectId: B });
		assert.ok(chatStore.getChat(chatId)!.projectInstructions);
		const outcome = await moveChatToProject(chatId, { projectId: C });
		assert.ok(outcome.ok && outcome.moved && outcome.from === B);
		const record = chatStore.getChat(chatId)!;
		assert.equal(record.projectId, C);
		assert.equal("projectInstructions" in record, false);
		assert.match(record.memorySnapshot!.text, /^## Learner memory \(index from /);
		assert.match(record.memorySnapshot!.text, /EE undergraduate/);
	});

	it("the new project's own topics enter the re-stamped index; the old project's stay behind", async () => {
		const { state } = applyMemoryOps(emptyMemory(NOW), [
			{ op: "create_topic", name: "OldTopic", description: "only in A" },
			{ op: "add_entry", topic: "OldTopic", text: "A fact about A" },
		], { actor: "intake", projectId: A, limits: memoryLimits(), now: NOW });
		const both = applyMemoryOps(state, [
			{ op: "create_topic", name: "NewTopic", description: "only in B" },
			{ op: "add_entry", topic: "NewTopic", text: "A fact about B" },
		], { actor: "intake", projectId: B, limits: memoryLimits(), now: NOW }).state;
		memoryStore.write(both);
		const chatId = seed();
		await moveChatToProject(chatId, { projectId: B });
		const text = chatStore.getChat(chatId)!.memorySnapshot!.text;
		assert.match(text, /NewTopic/);
		assert.doesNotMatch(text, /OldTopic/);
	});

	it("moving into its own project changes nothing", async () => {
		const chatId = seed();
		const before = fs.readFileSync(path.join(TMP, "chats", `${chatId}.json`), "utf8");
		const outcome = await moveChatToProject(chatId, { projectId: A });
		assert.ok(outcome.ok && !outcome.moved);
		assert.equal(fs.readFileSync(path.join(TMP, "chats", `${chatId}.json`), "utf8"), before);
		assert.equal(graphStoreFor(A).readNodes().length, 3);
		assert.deepEqual(started, []);
	});

	it("graph extraction off: the move stands, nothing starts", async () => {
		settingsStore.writeSettings({ version: 1, graph: { enabled: false } });
		const chatId = seed();
		const outcome = await moveChatToProject(chatId, { projectId: B });
		assert.ok(outcome.ok && outcome.moved && !outcome.extractionStarted);
		assert.deepEqual(started, []);
	});
});

describe("practice and intake sessions move but are never extracted", () => {
	for (const kind of ["practice", "intake"] as const) {
		it(kind, async () => {
			const chatId = seed(kind);
			const outcome = await moveChatToProject(chatId, { projectId: B });
			assert.ok(outcome.ok && outcome.moved);
			assert.equal(chatStore.getChat(chatId)!.projectId, B);
			assert.deepEqual(started, []);
		});
	}
});

describe("gates", () => {
	it("409 while a turn runs or its extraction runs; nothing is touched", async () => {
		const chatId = seed();
		assert.ok(beginTurn(chatId));
		try {
			const outcome = await moveChatToProject(chatId, { projectId: B });
			assert.equal(outcome.ok, false);
			assert.equal(!outcome.ok && outcome.status, 409);
			assert.equal(!outcome.ok && outcome.code, "turn_in_flight");
		} finally { endTurn(chatId); }

		const g = globalThis as { __lhExtractionRuns?: unknown };
		const saved = g.__lhExtractionRuns;
		try {
			g.__lhExtractionRuns = { running: new Map([[`${A}/${chatId}`, { chatId, projectId: A, kind: "chat", phase: "extracting", startedAt: 1, usage: {}, controller: new AbortController() }]]), inFlight: new Set(), lastStartedAt: 0 };
			const outcome = await moveChatToProject(chatId, { projectId: B });
			assert.equal(!outcome.ok && outcome.code, "extraction_running");
		} finally { g.__lhExtractionRuns = saved; }
		assert.equal(chatStore.getChat(chatId)!.projectId, A);
		assert.equal(graphStoreFor(A).readNodes().length, 3);
	});

	it("409 jobs_running while a background job runs; the record and graph stay", async () => {
		const chatId = seed();
		const { jobStore } = await import("../src/store/jobs.ts");
		const job = jobStore.createJob({ kind: "research", chatId, toolCallId: "tc_move_gate" });
		try {
			const outcome = await moveChatToProject(chatId, { projectId: B });
			assert.equal(!outcome.ok && outcome.status, 409);
			assert.equal(!outcome.ok && outcome.code, "jobs_running");
		} finally { jobStore.updateJob(job.id, { status: "done" }); }
		assert.equal(chatStore.getChat(chatId)!.projectId, A);
		assert.equal(graphStoreFor(A).readNodes().length, 3);
	});

	it("the route: 400 bad body, 404 unknown session or project, 200 with the outcome", async () => {
		const chatId = seed();
		const post = (id: string, body: string) => moveRoute.POST(new Request(`http://localhost/api/chats/${id}/move`, { method: "POST", body }), { params: Promise.resolve({ id }) });
		assert.equal((await post(chatId, "{")).status, 400);
		assert.equal((await post(chatId, JSON.stringify({}))).status, 400);
		assert.equal((await post(chatId, JSON.stringify({ projectId: "p-nopenopenope" }))).status, 404);
		assert.equal((await post("chat_missing", JSON.stringify({ projectId: B }))).status, 404);
		const res = await post(chatId, JSON.stringify({ projectId: B }));
		assert.equal(res.status, 200);
		const body = (await res.json()) as { ok: boolean; moved: boolean; from: string; to: string };
		assert.deepEqual([body.ok, body.moved, body.from, body.to], [true, true, A, B]);
	});
});
