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
const { memoryStore } = await import("../src/store/memory.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { applyMemoryOps, emptyMemory, memoryLimits } = await import("../src/core/memory.ts");
const { createMemoryManagerService, memoryInviteDue, memorySpend } = await import("../src/server/memory.ts");
const { MEMORY_MANAGER_INSTRUCTIONS } = await import("../src/agent/memory-manager.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));
afterEach(() => {
	fs.rmSync(MEMORY_DIR, { recursive: true, force: true });
	fs.rmSync(SETTINGS_FILE, { force: true });
});

const NOW = "2026-12-01T00:00:00.000Z";
const post = (operations: unknown) =>
	opsRoute.POST(new Request("http://localhost/api/memory/ops", { method: "POST", body: JSON.stringify({ operations }) }));
const topicOf = async (id: string) => topicRoute.GET(new Request("http://localhost/x"), { params: Promise.resolve({ id }) });

function seed() {
	const { state } = applyMemoryOps(emptyMemory(NOW), [
		{ op: "add_entry", topic: "profile", text: "Third-year EE undergraduate" },
		{ op: "create_topic", name: "Probability", description: "Conditional probability trips them up" },
		{ op: "add_entry", topic: "Probability", text: "Confuses P(A|B) with P(B|A)" },
	], { actor: "intake", limits: memoryLimits(), now: NOW, chatId: "chat_1" });
	memoryStore.write(state);
	return state;
}

describe("GET /api/memory", () => {
	it("an empty memory: just the Profile row, nothing used, nothing spent", async () => {
		const view = (await (await memoryRoute.GET()).json()) as MemoryView;
		assert.deepEqual(view.topics.map((t) => [t.id, t.entryCount]), [["profile", 0]]);
		assert.equal(view.tokens, 0);
		assert.equal(view.limits.capacityTokens, 500_000);
		assert.deepEqual(view.spend, { runs: 0, dollars: 0, unpricedRuns: 0 });
	});

	it("lists topic rows without their entries, and follows the capacity setting", async () => {
		seed();
		settingsStore.writeSettings({ version: 1, memory: { capacityTokens: 20_000 } });
		const view = (await (await memoryRoute.GET()).json()) as MemoryView;
		assert.deepEqual(view.topics.map((t) => [t.name, t.entryCount]), [["Profile", 1], ["Probability", 1]]);
		assert.equal(view.limits.capacityTokens, 20_000);
		assert.ok(!JSON.stringify(view).includes("Confuses"));
	});

	it("an unreadable file is a 500 with the reason, never an empty memory", async () => {
		fs.mkdirSync(MEMORY_DIR, { recursive: true });
		fs.writeFileSync(MEMORY_FILE, JSON.stringify({ version: 9 }));
		const res = await memoryRoute.GET();
		assert.equal(res.status, 500);
		assert.match(((await res.json()) as { error: string }).error, /invalid or newer/);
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

	it("400 for anything that is not a list of operations", async () => {
		for (const operations of [undefined, [], "add", [null], [{ topic: "profile" }], Array.from({ length: 101 }, () => ({ op: "add_entry" }))]) {
			assert.equal((await post(operations)).status, 400, JSON.stringify(operations)?.slice(0, 40));
		}
	});
});

describe("DELETE /api/memory", () => {
	it("deletes every topic and entry but keeps the worker's watermarks", async () => {
		const state = seed();
		memoryStore.write({ ...state, sessions: { chat_1: { lastMessageId: "msg_9", at: NOW } } });
		const view = (await (await memoryRoute.DELETE()).json()) as MemoryView;
		assert.deepEqual(view.topics.map((t) => t.id), ["profile"]);
		assert.equal(view.entryCount, 0);
		const stored = memoryStore.read();
		assert.deepEqual(stored.sessions, { chat_1: { lastMessageId: "msg_9", at: NOW } });
		assert.equal(stored.createdAt, state.createdAt);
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
		const res = await manager.instruct("  I switched major to CS  ");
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
		const seeded = applyMemoryOps(emptyMemory(NOW), [{ op: "add_entry", topic: "profile", text: "Mine" }], { actor: "user", limits: memoryLimits(), now: NOW }).state;
		memoryStore.write(seeded);
		const { manager } = service([
			fauxAssistantMessage([fauxToolCall("memory_commit", { operations: [{ op: "delete_entry", entry: seeded.topics[0]!.entries[0]!.id }] }, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Removed it.")]),
		]);
		const body = (await (await manager.instruct("delete that")).json()) as MemoryInstructionResult;
		assert.equal(body.results[0]!.ok, true);
		assert.equal(memoryStore.read().topics[0]!.entries.length, 0);
	});

	it("a question changes nothing and still answers", async () => {
		seed();
		const before = fs.readFileSync(MEMORY_FILE, "utf8");
		const { manager } = service([fauxAssistantMessage([fauxText("You have one Probability note.")])]);
		const body = (await (await manager.instruct("what do you know about my probability?")).json()) as MemoryInstructionResult;
		assert.equal(body.reply, "You have one Probability note.");
		assert.deepEqual(body.results, []);
		assert.equal(fs.readFileSync(MEMORY_FILE, "utf8"), before);
	});

	it("400 for a missing, empty or oversized instruction", async () => {
		const { manager } = service([]);
		for (const instruction of [undefined, "", "   ", 42, "x".repeat(2001)]) {
			assert.equal((await manager.instruct(instruction)).status, 400);
		}
		assert.equal(manager.busy(), false);
	});

	it("409 while another instruction is running, then free again", async () => {
		let release!: () => void;
		const hold = new Promise<void>((resolve) => { release = resolve; });
		const { manager } = service([fauxAssistantMessage([fauxText("Done.")])], { hold });
		const first = manager.instruct("one");
		assert.equal(manager.busy(), true);
		assert.equal((await manager.instruct("two")).status, 409);
		release();
		assert.equal((await first).status, 200);
		assert.equal(manager.busy(), false);
	});

	it("a model that is not ready passes its refusal through, spends nothing and frees the service", async () => {
		const { manager } = service([], { refuse: Response.json({ error: "models_not_configured", missing: ["strong"] }, { status: 503 }) });
		const res = await manager.instruct("anything");
		assert.equal(res.status, 503);
		assert.equal(manager.busy(), false);
		assert.deepEqual(memoryStore.readUsage(), []);
	});

	it("a failed run is a 502 and frees the service", async () => {
		const { manager } = service([]); // the faux provider has no response to give
		const res = await manager.instruct("anything");
		assert.equal(res.status, 502);
		assert.equal(manager.busy(), false);
	});
});
