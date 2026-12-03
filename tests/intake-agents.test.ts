/**
 * The INTAKE session kind (personal memory): its registry, its composed
 * prompt, the memory_commit write path, and the places a session kind is
 * threaded through (creation, the chains inventory, plugin targets).
 * Runs under an isolated LH_DATA_DIR.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-intake-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } = await import("@earendil-works/pi-ai");
import type { PiEngine } from "../src/agent/models.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { MemoryCommitDetails } from "../src/core/memory.ts";
const { MEMORY_DIR } = await import("../config.ts");
const { POST } = await import("../app/api/chats/route.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { memoryStore } = await import("../src/store/memory.ts");
const { applyMemoryOps, emptyMemory, memoryLimits } = await import("../src/core/memory.ts");
const { DEFAULT_PROJECT_ID: D } = await import("../src/core/contracts/projects.ts");
const { intakeTools } = await import("../src/agent/tools/intake.ts");
const { sendToUserApplies } = await import("../src/agent/tools/send-to-user.ts");
const { composeInstructions, createIntakeAgent, CONVERSATION_TOOL_NAMES } = await import("../src/agent/teacher-agent.ts");
const { allSegmentPaths, listSourceSegments } = await import("../src/agent/prompt-segments.ts");
const { isValidSegmentPath } = await import("../src/core/prompt-segments.ts");
const { chainSourceDirectory, emptySourceOrganization } = await import("../src/core/source-organization.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));
afterEach(() => fs.rmSync(MEMORY_DIR, { recursive: true, force: true }));

const NOW = "2026-12-01T00:00:00.000Z";
const memory = { memoryStore, limits: () => memoryLimits(), now: () => NOW };
const ctxOf = (chatId: string) => ({ chatId, chatStore, memory });

function assistantWithCall(id: string, toolName: string, args: unknown): LhMessage {
	return {
		id, role: "assistant",
		content: [{ type: "toolCall", id: `call_${id}`, name: toolName, arguments: args as never }],
		api: "openai-completions", provider: "openrouter", model: "test",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		stopReason: "stop", timestamp: Date.now(),
	} as never;
}

describe("the intake registry", () => {
	it("bare: the interview, the learner-filesystem set and the memory pair — no quizzing, plan or lesson tools", () => {
		const id = chatStore.createChat("registry", "intake").id;
		assert.deepEqual(
			Object.keys(intakeTools(ctxOf(id))).sort(),
			["ask_user_question", "find", "grep", "ls", "memory_commit", "memory_read", "read"],
		);
	});

	it("the pdf job and the map readers compose in when their roots are passed; research does not", () => {
		const id = chatStore.createChat("registry", "intake").id;
		const jobs = { chatId: id, jobStore, spawn: () => {}, searchAvailable: () => true };
		const graph = { chatStore: null as never, graphStore: null as never };
		assert.deepEqual(
			Object.keys(intakeTools({ ...ctxOf(id), jobs, graph })).sort(),
			["ask_user_question", "find", "grep", "list_propositions", "list_sessions", "ls", "memory_commit", "memory_read", "pdf", "read"],
		);
	});

	it("both memory tool names are reserved from plugins", () => {
		for (const name of ["memory_read", "memory_commit"]) assert.ok((CONVERSATION_TOOL_NAMES as readonly string[]).includes(name));
	});
});

describe("the intake prompt", () => {
	it("composes its own base and a curated shared appendix — no teaching base", () => {
		assert.deepEqual(listSourceSegments("intake").map((s) => s.path), [
			"intake/00-base.md",
			"shared/10-voice.md",
			"shared/15-accuracy.md",
			"shared/30-learner-files.md",
			"shared/40-formatting.md",
		]);
		const prompt = composeInstructions("intake");
		assert.ok(prompt.startsWith("# The intake interview"));
		assert.ok(prompt.includes("`memory_commit`"));
		assert.ok(!prompt.includes("# The agent\n"), "the teaching base stays out");
	});

	it("its segments are valid override paths and listed for the routes", () => {
		assert.equal(isValidSegmentPath("intake/00-base.md"), true);
		assert.ok(allSegmentPaths().includes("intake/00-base.md"));
	});

	it("Claude models get the output tool, like the prober", () => {
		assert.equal(sendToUserApplies("intake", { provider: "anthropic", id: "claude-x" }, false), true);
		assert.equal(sendToUserApplies("intake", { provider: "openai", id: "gpt-x" }, false), false);
		assert.equal(sendToUserApplies("practice", { provider: "anthropic", id: "claude-x" }, false), false);
	});
});

describe("memory_commit from an intake session", () => {
	const commit = (id: string, operations: unknown[]) =>
		intakeTools(ctxOf(id)).memory_commit!.execute("call_1", { operations } as never)
			.then((result) => ({ text: result.content.map((c) => ("text" in c ? c.text : "")).join(""), details: result.details as MemoryCommitDetails }));

	it("writes the batch, attributed to the intake session", async () => {
		const id = chatStore.createChat("intake", "intake").id;
		const { text, details } = await commit(id, [
			{ op: "add_entry", topic: "profile", text: "Third-year EE undergraduate" },
			{ op: "create_topic", name: "Goals", description: "Grad-school entrance exam" },
			{ op: "add_entry", topic: "Goals", text: "Sits the maths paper in December 2027" },
		]);
		assert.equal(details.ok, true);
		assert.deepEqual(details.results.map((r) => r.ok), [true, true, true]);
		assert.match(text, /^3 of 3 operation\(s\) applied\./);
		const state = memoryStore.read();
		assert.deepEqual(state.topics.map((t) => t.name), ["Profile", "Goals"]);
		assert.deepEqual(state.topics[0]!.entries[0]!.source, { actor: "intake", chatId: id });
		assert.equal(state.topics[0]!.entries[0]!.createdAt, NOW);
	});

	it("reports rejected operations and still applies the rest", async () => {
		const id = chatStore.createChat("intake", "intake").id;
		const { text, details } = await commit(id, [
			{ op: "add_entry", topic: "Nowhere", text: "x" },
			{ op: "add_entry", topic: "profile", text: "Kept" },
		]);
		assert.deepEqual(details.results.map((r) => r.ok), [false, true]);
		assert.match(text, /REJECTED add_entry: No topic "Nowhere"/);
		assert.equal(memoryStore.read().topics[0]!.entries.length, 1);
	});

	it("a batch that changes nothing writes nothing", async () => {
		const id = chatStore.createChat("intake", "intake").id;
		await commit(id, [{ op: "delete_entry", entry: "e_missing" }]);
		assert.equal(fs.existsSync(path.join(MEMORY_DIR, "memory.json")), false);
	});

	it("is refused while the learner still has a question to answer", async () => {
		const id = chatStore.createChat("intake", "intake").id;
		chatStore.saveMessages(id, [assistantWithCall("m1", "ask_user_question", { question: "Anything wrong?", options: [{ label: "No" }] })]);
		const { text, details } = await commit(id, [{ op: "add_entry", topic: "profile", text: "Too early" }]);
		assert.equal(details.ok, false);
		assert.match(text, /question is still open/i);
		assert.equal(fs.existsSync(path.join(MEMORY_DIR, "memory.json")), false);
	});

	it("an intake may change what the learner wrote, since the learner confirms the draft", async () => {
		const id = chatStore.createChat("intake", "intake").id;
		const seeded = applyMemoryOps(emptyMemory(NOW), [{ op: "add_entry", topic: "profile", text: "Mine" }], { actor: "user", projectId: D, limits: memoryLimits(), now: NOW }).state;
		memoryStore.write(seeded);
		const { details } = await commit(id, [{ op: "update_entry", entry: seeded.topics[0]!.entries[0]!.id, text: "Revised together" }]);
		assert.equal(details.results[0]!.ok, true);
	});

	it("writes into the intake session's project: the Profile is shared, topics are the project's", async () => {
		const id = chatStore.createChat("intake", "intake").id;
		// The default project already has a Goals topic; the physics intake gets its own.
		const seeded = applyMemoryOps(emptyMemory(NOW), [
			{ op: "create_topic", name: "Goals", description: "Grad-school entrance exam" },
			{ op: "add_entry", topic: "Goals", text: "Sits the maths paper in December 2027" },
		], { actor: "intake", projectId: D, limits: memoryLimits(), now: NOW }).state;
		memoryStore.write(seeded);
		// This stage has no API to put a session in a project: the record says physics.
		const physicsStore = { getChat: (chatId: string) => { const record = chatStore.getChat(chatId); return record && { ...record, projectId: "physics" }; } };
		const tools = intakeTools({ chatId: id, chatStore: physicsStore, memory });
		const index = await tools.memory_read!.execute("r", {} as never);
		assert.ok(!index.content.map((c) => ("text" in c ? c.text : "")).join("").includes("Goals"), "it reads the physics view");
		const result = await tools.memory_commit!.execute("call_1", { operations: [
			{ op: "add_entry", topic: "profile", text: "Third-year EE undergraduate" },
			{ op: "create_topic", name: "Goals", description: "Pass the physics olympiad" },
			{ op: "add_entry", topic: "Goals", text: "Olympiad in March" },
			{ op: "add_entry", topic: seeded.topics[1]!.id, text: "Into the default project's Goals" },
		] } as never);
		assert.deepEqual((result.details as MemoryCommitDetails).results.map((r) => r.ok), [true, true, true, false]);
		const state = memoryStore.read();
		assert.deepEqual(state.topics.map((t) => [t.name, t.projectId]), [["Profile", undefined], ["Goals", undefined], ["Goals", "physics"]]);
		assert.deepEqual(state.topics[1]!.entries.map((e) => e.text), ["Sits the maths paper in December 2027"]);
		assert.deepEqual(state.topics[2]!.entries.map((e) => e.text), ["Olympiad in March"]);
		assert.deepEqual(state.topics[0]!.entries[0]!.source, { actor: "intake", chatId: id });
	});
});

describe("the intake agent", () => {
	function scripted(steps: Parameters<ReturnType<typeof createFauxCore>["setResponses"]>[0]) {
		const faux = createFauxCore({});
		faux.setResponses(steps);
		const systems: { content: string; tools: string[] }[] = [];
		const engine: PiEngine = {
			model: faux.getModel(),
			streamFn: (model, context, options) => {
				const system = context.messages[0] as unknown as { content: string; toolsAdded?: { name: string }[] };
				systems.push({ content: system.content, tools: (system.toolsAdded ?? []).map((tool) => tool.name) });
				return faux.streamSimple(model, context, options);
			},
		};
		return { engine, systems };
	}

	it("runs on the intake prompt with the intake registry and commits through the store", async () => {
		const id = chatStore.createChat("intake", "intake").id;
		const { engine, systems } = scripted([
			fauxAssistantMessage([fauxToolCall("memory_commit", { operations: [{ op: "add_entry", topic: "profile", text: "Prefers examples first" }] }, { id: "commit-1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Saved.")]),
		]);
		await createIntakeAgent(ctxOf(id), { engine, chatId: id }).prompt("I study EE.");
		assert.equal(systems[0]!.content, composeInstructions("intake"));
		assert.deepEqual([...systems[0]!.tools].sort(), ["ask_user_question", "find", "grep", "ls", "memory_commit", "memory_read", "read"]);
		assert.equal(memoryStore.read().topics[0]!.entries[0]!.text, "Prefers examples first");
	});

	it("is not a plugin target: contributions are never requested for it", async () => {
		const id = chatStore.createChat("intake", "intake").id;
		const { engine } = scripted([fauxAssistantMessage([fauxText("Hello.")])]);
		let asked = 0;
		await createIntakeAgent(ctxOf(id), {
			engine, chatId: id,
			pluginContributions: () => { asked++; return { instructions: ["plugin text"], tools: [] }; },
		}).prompt("Hi.");
		assert.equal(asked, 0);
	});
});

describe("the intake kind across the app", () => {
	it("createChat stamps it; the list reports it", () => {
		const record = chatStore.createChat("About me", "intake");
		assert.equal(chatStore.getChat(record.id)!.kind, "intake");
		assert.equal(chatStore.listChats().find((c) => c.id === record.id)!.kind, "intake");
	});

	it("POST /api/chats accepts it and stamps no memory snapshot, even with memory populated", async () => {
		memoryStore.write(applyMemoryOps(emptyMemory(NOW), [{ op: "add_entry", topic: "profile", text: "Known" }], { actor: "intake", projectId: D, limits: memoryLimits(), now: NOW }).state);
		const res = await POST(new Request("http://localhost/api/chats", { method: "POST", body: JSON.stringify({ title: "About me", kind: "intake" }) }));
		const record = chatStore.getChat(((await res.json()) as { id: string }).id)!;
		assert.equal(record.kind, "intake");
		assert.equal(record.memorySnapshot, undefined);
	});

	it("an unknown kind still falls back to a teaching session", async () => {
		const res = await POST(new Request("http://localhost/api/chats", { method: "POST", body: JSON.stringify({ title: "x", kind: "review" }) }));
		assert.equal(chatStore.getChat(((await res.json()) as { id: string }).id)!.kind, undefined);
	});

	it("chains browsing hides intake sessions, like practice ones", () => {
		const sources = (["teach", "practice", "intake"] as const).map((chatKind) => ({ id: chatKind, kind: "chat" as const, chatKind, label: chatKind, createdAt: null }));
		const visible = chainSourceDirectory({ organization: emptySourceOrganization(), sources });
		assert.deepEqual(visible.sources.map((s) => s.id), ["teach"]);
	});
});
