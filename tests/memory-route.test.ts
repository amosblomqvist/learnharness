/**
 * The personal-memory HTTP surface (app/api/memory/**) and the manager
 * service behind POST /api/memory/instruct, on pi's faux provider. Runs
 * under an isolated LH_DATA_DIR.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-memory-route-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } = await import("@earendil-works/pi-ai");
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { MemoryInstructionResult, MemoryOpResult, MemoryTopic, MemoryView } from "../src/core/memory.ts";
const { MEMORY_DIR, MEMORY_FILE, SETTINGS_FILE } = await import("../config.ts");
const memoryRoute = await import("../app/api/memory/route.ts");
const opsRoute = await import("../app/api/memory/ops/route.ts");
const topicRoute = await import("../app/api/memory/topics/[id]/route.ts");
const instructRoute = await import("../app/api/memory/instruct/route.ts");
const { memoryStore } = await import("../src/store/memory.ts");
const { projectStore } = await import("../src/store/projects.ts");
const { emptyProjects } = await import("../src/core/projects.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { applyMemoryOps, emptyMemory, memoryLimits } = await import("../src/core/memory.ts");
const {
	createMemoryManagerService, memoryInviteDue, memorySpend, projectMemorySnapshot, projectMemoryTopicCount, removeProjectMemory, requestedMemoryProject,
} = await import("../src/server/memory.ts");
const { DEFAULT_PROJECT_ID } = await import("../src/core/contracts/projects.ts");
const { MEMORY_MANAGER_INSTRUCTIONS } = await import("../src/agent/memory-manager.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));
afterEach(() => {
	fs.rmSync(MEMORY_DIR, { recursive: true, force: true });
	fs.rmSync(SETTINGS_FILE, { force: true });
});

const NOW = "2026-12-01T00:00:00.000Z";
// The registry the memory routes check project ids against: the default
// project and "physics" (the file lives outside the memory dir the tests clear).
const registry = emptyProjects();
projectStore.write({
	...registry,
	projects: [
		...registry.projects,
		{ id: "physics", name: "Physics", instructions: "", createdAt: NOW, updatedAt: NOW },
		{ id: "chemistry", name: "Chemistry", instructions: "", createdAt: NOW, updatedAt: NOW },
	],
});
const D = DEFAULT_PROJECT_ID;
const query = (projectId?: string) => (projectId === undefined ? "" : `?projectId=${encodeURIComponent(projectId)}`);
const post = (operations: unknown, projectId?: string) =>
	opsRoute.POST(new Request("http://localhost/api/memory/ops", { method: "POST", body: JSON.stringify({ operations, projectId }) }));
const topicOf = async (id: string, projectId?: string) =>
	topicRoute.GET(new Request(`http://localhost/api/memory/topics/${id}${query(projectId)}`), { params: Promise.resolve({ id }) });
const getView = (projectId?: string) => memoryRoute.GET(new Request(`http://localhost/api/memory${query(projectId)}`));
const clear = (projectId?: string) =>
	memoryRoute.DELETE(new Request("http://localhost/api/memory", { method: "DELETE", body: JSON.stringify(projectId === undefined ? {} : { projectId }) }));

function seed() {
	const { state } = applyMemoryOps(emptyMemory(NOW), [
		{ op: "add_entry", topic: "profile", text: "Third-year EE undergraduate" },
		{ op: "create_topic", name: "Probability", description: "Conditional probability trips them up" },
		{ op: "add_entry", topic: "Probability", text: "Confuses P(A|B) with P(B|A)" },
	], { actor: "intake", projectId: D, limits: memoryLimits(), now: NOW, chatId: "chat_1" });
	memoryStore.write(state);
	return state;
}

/** seed() plus a physics project with its own Probability topic (names may repeat across projects). */
function seedTwoProjects() {
	const { state } = applyMemoryOps(seed(), [
		{ op: "create_topic", name: "Probability", description: "Measurement uncertainty" },
		{ op: "add_entry", topic: "Probability", text: "Propagates errors correctly" },
		{ op: "create_topic", name: "Mechanics", description: "Newton's laws" },
	], { actor: "intake", projectId: "physics", limits: memoryLimits(), now: NOW, chatId: "chat_2" });
	memoryStore.write(state);
	return state;
}

describe("GET /api/memory", () => {
	it("an empty memory: just the Profile row, nothing used, nothing spent", async () => {
		const view = (await (await getView()).json()) as MemoryView;
		assert.deepEqual(view.topics.map((t) => [t.id, t.entryCount]), [["profile", 0]]);
		assert.equal(view.tokens, 0);
		assert.equal(view.limits.capacityTokens, 500_000);
		assert.deepEqual(view.spend, { runs: 0, dollars: 0, unpricedRuns: 0 });
	});

	it("lists topic rows without their entries, and follows the capacity setting", async () => {
		seed();
		settingsStore.writeSettings({ version: 1, memory: { capacityTokens: 20_000 } });
		const view = (await (await getView()).json()) as MemoryView;
		assert.deepEqual(view.topics.map((t) => [t.name, t.entryCount]), [["Profile", 1], ["Probability", 1]]);
		assert.equal(view.limits.capacityTokens, 20_000);
		assert.ok(!JSON.stringify(view).includes("Confuses"));
	});

	it("an unreadable file is a 500 with the reason, never an empty memory", async () => {
		fs.mkdirSync(MEMORY_DIR, { recursive: true });
		fs.writeFileSync(MEMORY_FILE, JSON.stringify({ version: 9 }));
		const res = await getView();
		assert.equal(res.status, 500);
		assert.match(((await res.json()) as { error: string }).error, /invalid or newer/);
	});
});

describe("GET /api/memory per project", () => {
	it("lists the Profile and that project's topics; the size is the whole memory's", async () => {
		const state = seedTwoProjects();
		const physics = (await (await getView("physics")).json()) as MemoryView;
		assert.deepEqual(physics.topics.map((t) => [t.name, t.entryCount]), [["Profile", 1], ["Probability", 1], ["Mechanics", 0]]);
		assert.equal(physics.topics[1]!.id, state.topics[2]!.id, "physics' own Probability, not the default project's");
		assert.equal(physics.entryCount, 2);
		const byDefault = (await (await getView(D)).json()) as MemoryView;
		assert.deepEqual(byDefault.topics.map((t) => t.name), ["Profile", "Probability"]);
		assert.equal(byDefault.topics[1]!.id, state.topics[1]!.id);
		assert.equal(physics.tokens, byDefault.tokens, "both show the whole memory against capacity");
		assert.deepEqual((await (await getView()).json()) as MemoryView, byDefault, "no projectId is the current project (the default)");
		assert.deepEqual(((await (await getView("chemistry")).json()) as MemoryView).topics.map((t) => t.name), ["Profile"]);
	});

	it("404 for a projectId that is not a registered project (as on the graph routes)", async () => {
		for (const bad of ["../x", "Physics", "", "p-aaaaaaaaaaaa"]) assert.equal((await getView(bad)).status, 404, bad);
		assert.deepEqual(await (await getView("p-aaaaaaaaaaaa")).json(), { error: "No such project" });
	});
});

describe("GET /api/memory/topics/[id]", () => {
	it("returns one topic with its entries; 404 for an unknown id", async () => {
		const state = seed();
		const res = await topicOf(state.topics[1]!.id);
		const { topic } = (await res.json()) as { topic: MemoryTopic };
		assert.equal(topic.entries[0]!.text, "Confuses P(A|B) with P(B|A)");
		assert.deepEqual(topic.entries[0]!.source, { actor: "intake", chatId: "chat_1" });
		assert.equal((await topicOf("t_missing")).status, 404);
	});

	it("only within the project's view: another project's topic is a 404, the Profile is everywhere", async () => {
		const state = seedTwoProjects();
		const physicsTopic = state.topics[2]!.id;
		assert.equal((await topicOf(physicsTopic, "physics")).status, 200);
		assert.equal((await topicOf(physicsTopic)).status, 404);
		assert.equal((await topicOf(state.topics[1]!.id, "physics")).status, 404);
		assert.equal((await topicOf("profile", "chemistry")).status, 200);
		assert.equal((await topicOf("profile", "../x")).status, 404);
	});
});

describe("POST /api/memory/ops (the learner's own edits)", () => {
	it("applies as the learner: new and edited entries are marked theirs", async () => {
		const state = seed();
		const entryId = state.topics[1]!.entries[0]!.id;
		const res = await post([
			{ op: "add_entry", topic: "profile", text: "Prefers examples first" },
			{ op: "update_entry", entry: entryId, text: "Mixes up the direction of conditioning" },
		]);
		assert.equal(res.status, 200);
		const body = (await res.json()) as { results: MemoryOpResult[]; memory: MemoryView };
		assert.deepEqual(body.results.map((r) => r.ok), [true, true]);
		assert.equal(body.memory.entryCount, 3);
		const stored = memoryStore.read();
		assert.equal(stored.topics[0]!.entries[1]!.userEdited, true);
		assert.equal(stored.topics[0]!.entries[1]!.source.actor, "user");
		assert.equal(stored.topics[1]!.entries[0]!.userEdited, true);
		assert.equal(stored.topics[1]!.entries[0]!.source.actor, "intake");
	});

	it("a rejected operation is a 200 with the reason, not a 400", async () => {
		const res = await post([{ op: "add_entry", topic: "Nowhere", text: "x" }]);
		assert.equal(res.status, 200);
		const { results } = (await res.json()) as { results: MemoryOpResult[] };
		assert.equal(results[0]!.ok, false);
	});

	it("works in the given project: new topics belong to it, other projects' entries are out of reach", async () => {
		const state = seedTwoProjects();
		const res = await post([
			{ op: "create_topic", name: "Optics", description: "Lenses" },
			{ op: "update_entry", entry: state.topics[1]!.entries[0]!.id, text: "hijacked" },
		], "physics");
		const body = (await res.json()) as { results: MemoryOpResult[]; memory: MemoryView };
		assert.deepEqual(body.results.map((r) => r.ok), [true, false]);
		assert.deepEqual(body.memory.topics.map((t) => t.name), ["Profile", "Probability", "Mechanics", "Optics"]);
		const stored = memoryStore.read();
		assert.equal(stored.topics.at(-1)!.projectId, "physics");
		assert.equal(stored.topics[1]!.entries[0]!.text, "Confuses P(A|B) with P(B|A)");
		assert.equal((await post([{ op: "add_entry", topic: "profile", text: "x" }], "Not An Id")).status, 404);
	});

	it("400 for anything that is not a list of operations", async () => {
		for (const operations of [undefined, [], "add", [null], [{ topic: "profile" }], Array.from({ length: 101 }, () => ({ op: "add_entry" }))]) {
			assert.equal((await post(operations)).status, 400, JSON.stringify(operations)?.slice(0, 40));
		}
	});
});

describe("DELETE /api/memory (Clear project topics)", () => {
	it("deletes the project's topics only: the Profile, other projects and the worker's watermarks stay", async () => {
		const state = seedTwoProjects();
		memoryStore.write({ ...state, sessions: { chat_1: { lastMessageId: "msg_9", at: NOW } } });
		const view = (await (await clear("physics")).json()) as MemoryView;
		assert.deepEqual(view.topics.map((t) => t.id), ["profile"]);
		assert.equal(view.entryCount, 1, "the Profile keeps its entry");
		const stored = memoryStore.read();
		assert.deepEqual(stored.topics.map((t) => t.name), ["Profile", "Probability"]);
		assert.equal(stored.topics[1]!.projectId, undefined, "the default project's topic is untouched");
		assert.deepEqual(stored.sessions, { chat_1: { lastMessageId: "msg_9", at: NOW } });
		assert.equal(stored.createdAt, state.createdAt);
	});

	it("no projectId clears the default project's topics", async () => {
		seedTwoProjects();
		const view = (await (await clear()).json()) as MemoryView;
		assert.deepEqual(view.topics.map((t) => t.id), ["profile"]);
		assert.deepEqual(memoryStore.read().topics.map((t) => [t.name, t.projectId]), [["Profile", undefined], ["Probability", "physics"], ["Mechanics", "physics"]]);
		assert.equal((await clear("../x")).status, 404);
	});

	it("no body at all also means the default project", async () => {
		seedTwoProjects();
		const res = await memoryRoute.DELETE(new Request("http://localhost/api/memory", { method: "DELETE" }));
		assert.equal(res.status, 200);
		assert.deepEqual(memoryStore.read().topics.map((t) => t.name), ["Profile", "Probability", "Mechanics"]);
	});

	it("a body that is not a JSON object is a 400 and deletes nothing", async () => {
		seedTwoProjects();
		const before = memoryStore.read();
		for (const body of ['{"projectId": "physics"', '"physics"', '["physics"]', "null", "3"]) {
			const res = await memoryRoute.DELETE(new Request("http://localhost/api/memory", { method: "DELETE", body }));
			assert.equal(res.status, 400, body);
		}
		assert.deepEqual(memoryStore.read(), before);
	});
});

describe("removeProjectMemory / projectMemoryTopicCount (deleting a project)", () => {
	it("counts, then removes, one project's topics in a single write", () => {
		seedTwoProjects();
		assert.equal(projectMemoryTopicCount("physics"), 2);
		assert.equal(projectMemoryTopicCount(D), 1);
		assert.equal(removeProjectMemory("physics"), 2);
		assert.equal(projectMemoryTopicCount("physics"), 0);
		assert.deepEqual(memoryStore.read().topics.map((t) => t.name), ["Profile", "Probability"]);
	});

	it("a project with no topics writes nothing", () => {
		assert.equal(removeProjectMemory("physics"), 0);
		assert.equal(fs.existsSync(MEMORY_FILE), false);
	});
});

describe("projectMemorySnapshot (session creation and move re-stamping)", () => {
	it("the Profile and that project's index; null while memory is off", () => {
		seedTwoProjects();
		const physics = projectMemorySnapshot("physics", NOW)!;
		assert.equal(physics.at, NOW);
		assert.ok(physics.text.includes("- Probability — Measurement uncertainty (1 entry)"));
		assert.ok(!physics.text.includes("Conditional probability"));
		assert.ok(projectMemorySnapshot(D, NOW)!.text.includes("Conditional probability"));
		settingsStore.writeSettings({ version: 1, memory: { enabled: false } });
		assert.equal(projectMemorySnapshot("physics", NOW), null);
	});
});

describe("requestedMemoryProject", () => {
	it("absent is the current project; a registered project id passes; anything else is refused", () => {
		assert.equal(requestedMemoryProject(undefined), D);
		assert.equal(requestedMemoryProject(null), D);
		assert.equal(requestedMemoryProject("physics"), "physics");
		for (const bad of ["", "../x", "A", 3, {}, "p-aaaaaaaaaaaa"]) assert.equal(requestedMemoryProject(bad), null, JSON.stringify(bad));
		const state = projectStore.read();
		try {
			projectStore.write({ ...state, current: "physics" });
			assert.equal(requestedMemoryProject(undefined), "physics");
		} finally {
			projectStore.write(state);
		}
	});
});

describe("memoryInviteDue (home's intake invitation)", () => {
	const ready = { strong: { model: { provider: "a", id: "s" } }, cheap: { model: { provider: "a", id: "c" } }, vision: { model: { provider: "a", id: "v" } } };

	it("due only with models ready, memory on and empty, and not dismissed", () => {
		assert.equal(memoryInviteDue(), false, "no models yet");
		settingsStore.writeSettings({ version: 1, models: ready });
		assert.equal(memoryInviteDue(), true);
		settingsStore.writeSettings({ version: 1, models: ready, memory: { intakeDismissed: true } });
		assert.equal(memoryInviteDue(), false, "dismissed");
		settingsStore.writeSettings({ version: 1, models: ready, memory: { enabled: false } });
		assert.equal(memoryInviteDue(), false, "memory off");
		settingsStore.writeSettings({ version: 1, models: ready });
		seed();
		assert.equal(memoryInviteDue(), false, "memory already has content");
	});

	it("an unreadable memory file never invites", () => {
		settingsStore.writeSettings({ version: 1, models: ready });
		fs.mkdirSync(MEMORY_DIR, { recursive: true });
		fs.writeFileSync(MEMORY_FILE, "{broken");
		assert.equal(memoryInviteDue(), false);
	});
});

describe("the memory manager (POST /api/memory/instruct)", () => {
	function service(steps: FauxResponseStep[], options: { hold?: Promise<void>; refuse?: Response } = {}) {
		const faux = createFauxCore({});
		faux.setResponses(steps);
		const seen: { system: string; user: string; tools: string[] }[] = [];
		const engine: PiEngine = {
			model: faux.getModel(),
			streamFn: (model, context, opts) => {
				const system = context.messages[0] as unknown as { content: string; toolsAdded?: { name: string }[] };
				const user = context.messages.find((m) => m.role === "user") as unknown as { content: string | { text?: string }[] };
				seen.push({
					system: system.content,
					user: typeof user.content === "string" ? user.content : user.content.map((c) => c.text ?? "").join(""),
					tools: (system.toolsAdded ?? []).map((tool) => tool.name),
				});
				return faux.streamSimple(model, context, opts);
			},
		};
		const manager = createMemoryManagerService({
			memoryStore,
			limits: () => memoryLimits(),
			engineFor: async () => { await options.hold; return options.refuse ?? engine; },
		});
		return { manager, seen, modelId: `${engine.model.provider}:${engine.model.id}` };
	}

	it("carries out one instruction: reads the index, commits, replies, and records what it spent", async () => {
		const state = seed();
		const { manager, seen, modelId } = service([
			fauxAssistantMessage([fauxToolCall("memory_commit", { operations: [
				{ op: "update_entry", entry: state.topics[0]!.entries[0]!.id, text: "Third-year CS undergraduate (switched from EE)" },
			] }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Updated your major to CS.")]),
		]);
		const res = await manager.instruct("  I switched major to CS  ", D);
		assert.equal(res.status, 200);
		const body = (await res.json()) as MemoryInstructionResult;
		assert.equal(body.reply, "Updated your major to CS.");
		assert.deepEqual(body.results.map((r) => r.ok), [true]);
		assert.equal(memoryStore.read().topics[0]!.entries[0]!.text, "Third-year CS undergraduate (switched from EE)");
		// It sees the index with ids, not the topics' entries, and both memory tools.
		assert.equal(seen[0]!.system, MEMORY_MANAGER_INSTRUCTIONS);
		assert.ok(seen[0]!.user.includes(`[${state.topics[1]!.id}] Probability`));
		assert.ok(!seen[0]!.user.includes("Confuses P(A|B)"));
		assert.ok(seen[0]!.user.endsWith("I switched major to CS"));
		assert.deepEqual([...seen[0]!.tools].sort(), ["memory_commit", "memory_read"]);
		const usage = memoryStore.readUsage();
		assert.equal(usage.length, 1);
		assert.equal(usage[0]!.role, "memoryManager");
		assert.equal(usage[0]!.model, modelId);
		assert.equal(usage[0]!.steps.length, 2);
		assert.equal(memorySpend().runs, 1);
	});

	it("may change what the learner wrote: the instruction is theirs", async () => {
		const seeded = applyMemoryOps(emptyMemory(NOW), [{ op: "add_entry", topic: "profile", text: "Mine" }], { actor: "user", projectId: D, limits: memoryLimits(), now: NOW }).state;
		memoryStore.write(seeded);
		const { manager } = service([
			fauxAssistantMessage([fauxToolCall("memory_commit", { operations: [{ op: "delete_entry", entry: seeded.topics[0]!.entries[0]!.id }] }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Removed it.")]),
		]);
		const body = (await (await manager.instruct("delete that", D)).json()) as MemoryInstructionResult;
		assert.equal(body.results[0]!.ok, true);
		assert.equal(memoryStore.read().topics[0]!.entries.length, 0);
	});

	it("a question changes nothing and still answers", async () => {
		seed();
		const before = fs.readFileSync(MEMORY_FILE, "utf8");
		const { manager } = service([fauxAssistantMessage([fauxText("You have one Probability note.")])]);
		const body = (await (await manager.instruct("what do you know about my probability?", D)).json()) as MemoryInstructionResult;
		assert.equal(body.reply, "You have one Probability note.");
		assert.deepEqual(body.results, []);
		assert.equal(fs.readFileSync(MEMORY_FILE, "utf8"), before);
	});

	it("400 for a missing, empty or oversized instruction", async () => {
		const { manager } = service([]);
		for (const instruction of [undefined, "", "   ", 42, "x".repeat(2001)]) {
			assert.equal((await manager.instruct(instruction, D)).status, 400);
		}
		assert.equal(manager.busy(), false);
	});

	it("409 while another instruction is running, then free again", async () => {
		let release!: () => void;
		const hold = new Promise<void>((resolve) => { release = resolve; });
		const { manager } = service([fauxAssistantMessage([fauxText("Done.")])], { hold });
		const first = manager.instruct("one", D);
		assert.equal(manager.busy(), true);
		assert.equal((await manager.instruct("two", "physics")).status, 409, "one at a time across every project");
		release();
		assert.equal((await first).status, 200);
		assert.equal(manager.busy(), false);
	});

	it("a model that is not ready passes its refusal through, spends nothing and frees the service", async () => {
		const { manager } = service([], { refuse: Response.json({ error: "models_not_configured", missing: ["strong"] }, { status: 503 }) });
		const res = await manager.instruct("anything", D);
		assert.equal(res.status, 503);
		assert.equal(manager.busy(), false);
		assert.deepEqual(memoryStore.readUsage(), []);
	});

	it("works in the given project: it sees that project's index and its new topics belong to it", async () => {
		const state = seedTwoProjects();
		const { manager, seen } = service([
			fauxAssistantMessage([fauxToolCall("memory_commit", { operations: [
				{ op: "create_topic", name: "Optics", description: "Lenses and mirrors" },
				{ op: "delete_entry", entry: state.topics[1]!.entries[0]!.id }, // the default project's: out of reach
			] }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Added Optics.")]),
		]);
		const body = (await (await manager.instruct("add an optics topic", "physics")).json()) as MemoryInstructionResult;
		assert.deepEqual(body.results.map((r) => r.ok), [true, false]);
		assert.ok(seen[0]!.user.includes(`[${state.topics[2]!.id}] Probability — Measurement uncertainty`));
		assert.ok(!seen[0]!.user.includes(state.topics[1]!.id), "the default project's topic is not in its index");
		const stored = memoryStore.read();
		assert.equal(stored.topics.at(-1)!.projectId, "physics");
		assert.equal(stored.topics[1]!.entries.length, 1);
	});

	it("the route answers 404 for a projectId that is not a project id, before running anything", async () => {
		const res = await instructRoute.POST(new Request("http://localhost/api/memory/instruct", { method: "POST", body: JSON.stringify({ instruction: "x", projectId: "../x" }) }));
		assert.equal(res.status, 404);
	});

	it("a failed run is a 502 and frees the service", async () => {
		const { manager } = service([]); // the faux provider has no response to give
		const res = await manager.instruct("anything", D);
		assert.equal(res.status, 502);
		assert.equal(manager.busy(), false);
	});
});
