/**
 * Learner memory in tutoring sessions: a session is born with the memory
 * index (the Profile and one line per topic) stamped on its record, that
 * text composes into the agent's system prompt, and memory_read opens a
 * topic on demand. POST /api/chats runs under an isolated LH_DATA_DIR.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-memory-snapshot-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { createFauxCore, fauxAssistantMessage, fauxText } = await import("@earendil-works/pi-ai");
import type { PiEngine } from "../src/agent/models.ts";
const { MEMORY_DIR, SETTINGS_FILE } = await import("../config.ts");
const { POST } = await import("../app/api/chats/route.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { memoryStore } = await import("../src/store/memory.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { applyMemoryOps, buildMemorySnapshot, emptyMemory, memoryLimits, renderMemoryIndex } = await import("../src/core/memory.ts");
const { DEFAULT_PROJECT_ID: D } = await import("../src/core/contracts/projects.ts");
const { memoryReadTool } = await import("../src/agent/tools/memory.ts");
const { createProberTools, createTeacherTools } = await import("../src/agent/tools.ts");
const { practiceTools } = await import("../src/agent/tools/practice.ts");
const { CONVERSATION_TOOL_NAMES, composeInstructions, createProberAgent } = await import("../src/agent/teacher-agent.ts");
const { WRITABLE_TOOL_KEYS } = await import("../src/core/pending.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));
afterEach(() => {
	fs.rmSync(MEMORY_DIR, { recursive: true, force: true });
	fs.rmSync(SETTINGS_FILE, { force: true });
});

const NOW = "2026-12-01T00:00:00.000Z";

function seedMemory() {
	const { state } = applyMemoryOps(emptyMemory(NOW), [
		{ op: "add_entry", topic: "profile", text: "Third-year EE undergraduate" },
		{ op: "create_topic", name: "Linear Algebra", description: "Solid at computation, weak geometric intuition" },
		{ op: "add_entry", topic: "Linear Algebra", text: "Computes eigenvalues fluently" },
	], { actor: "intake", projectId: D, limits: memoryLimits(), now: NOW });
	memoryStore.write(state);
	return state;
}

/** seedMemory() plus a physics project's topic. */
function seedTwoProjects() {
	const { state } = applyMemoryOps(seedMemory(), [
		{ op: "create_topic", name: "Mechanics", description: "Newton's laws" },
		{ op: "add_entry", topic: "Mechanics", text: "Draws free-body diagrams carefully" },
	], { actor: "intake", projectId: "physics", limits: memoryLimits(), now: NOW });
	memoryStore.write(state);
	return state;
}

/** The memory tools' context in a project (the default one unless named). */
const memoryIn = (projectId: string = D) => ({ memoryStore, projectId: () => projectId });

async function createSession(body: Record<string, unknown>) {
	const res = await POST(new Request("http://localhost/api/chats", { method: "POST", body: JSON.stringify(body) }));
	const { id } = (await res.json()) as { id: string };
	return chatStore.getChat(id)!;
}

const text = (result: { content: { type: string; text?: string }[] }) => result.content.map((c) => c.text ?? "").join("");

describe("POST /api/chats stamps the memory index at birth", () => {
	it("a teaching session and a practice session each carry the snapshot", async () => {
		const state = seedMemory();
		for (const body of [{ title: "Eigenvectors" }, { title: "Drill", kind: "practice" }]) {
			const record = await createSession(body);
			assert.ok(record.memorySnapshot, "snapshot stamped");
			assert.ok(record.memorySnapshot.text.startsWith("## Learner memory (index from "));
			assert.ok(record.memorySnapshot.text.endsWith(renderMemoryIndex(state, D)));
			// The index, not the entries: a topic's content is read on demand.
			assert.ok(!record.memorySnapshot.text.includes("Computes eigenvalues fluently"));
			assert.equal(record.messages.length, 0, "the snapshot is not a transcript message");
		}
	});

	it("an empty memory stamps nothing", async () => {
		assert.equal((await createSession({ title: "Fresh" })).memorySnapshot, undefined);
	});

	it("the index is the session's project's: another project's topics stay out", async () => {
		const state = seedTwoProjects();
		const record = await createSession({ title: "Eigenvectors" });
		assert.ok(record.memorySnapshot!.text.endsWith(renderMemoryIndex(state, D)));
		assert.ok(!record.memorySnapshot!.text.includes("Mechanics"));
	});

	it("an empty view in the session's project stamps nothing, whatever other projects hold", async () => {
		const { state } = applyMemoryOps(emptyMemory(NOW), [
			{ op: "create_topic", name: "Mechanics", description: "Newton's laws" },
			{ op: "add_entry", topic: "Mechanics", text: "Draws free-body diagrams carefully" },
		], { actor: "intake", projectId: "physics", limits: memoryLimits(), now: NOW });
		memoryStore.write(state);
		assert.equal((await createSession({ title: "Default project" })).memorySnapshot, undefined);
	});

	it("memory off stamps nothing", async () => {
		seedMemory();
		settingsStore.writeSettings({ version: 1, memory: { enabled: false } });
		assert.equal((await createSession({ title: "Off" })).memorySnapshot, undefined);
	});

	it("an unreadable memory file does not block starting a session", async () => {
		fs.mkdirSync(MEMORY_DIR, { recursive: true });
		fs.writeFileSync(path.join(MEMORY_DIR, "memory.json"), "{broken");
		const record = await createSession({ title: "Still starts" });
		assert.equal(record.title, "Still starts");
		assert.equal(record.memorySnapshot, undefined);
	});

	it("later memory changes do not rewrite an existing session's snapshot", async () => {
		seedMemory();
		const before = (await createSession({ title: "Frozen" })).memorySnapshot!;
		const { state } = applyMemoryOps(memoryStore.read(), [{ op: "add_entry", topic: "profile", text: "Switched major to CS" }], { actor: "user", projectId: D, limits: memoryLimits(), now: NOW });
		memoryStore.write(state);
		const record = chatStore.listChats().find((c) => c.title === "Frozen")!;
		assert.deepEqual(chatStore.getChat(record.id)!.memorySnapshot, before);
		assert.ok(!("memorySnapshot" in record), "the session list does not carry snapshots");
	});
});

describe("memory_read", () => {
	it("no arguments: the Profile and the topic index", async () => {
		const state = seedMemory();
		const result = await memoryReadTool(memoryIn()).execute("call_1", {} as never);
		assert.equal(text(result), renderMemoryIndex(state, D));
	});

	it("a topic by name or id: its entries, read live", async () => {
		const state = seedMemory();
		const tool = memoryReadTool(memoryIn());
		assert.match(text(await tool.execute("c", { topic: "linear algebra" } as never)), /^### Linear Algebra — .*\n- Computes eigenvalues fluently$/);
		const next = applyMemoryOps(state, [{ op: "add_entry", topic: "Linear Algebra", text: "Confuses rank with dimension" }], { actor: "worker", projectId: D, limits: memoryLimits(), now: NOW }).state;
		memoryStore.write(next);
		assert.ok(text(await tool.execute("c", { topic: state.topics[1]!.id } as never)).includes("Confuses rank with dimension"));
	});

	it("a stale reference answers with the current index", async () => {
		seedMemory();
		assert.match(text(await memoryReadTool(memoryIn()).execute("c", { topic: "Calculus" } as never)), /^No topic "Calculus"\. The current memory:/);
	});

	it("writers get ids and the learner mark; tutors do not", async () => {
		const state = seedMemory();
		const entryId = state.topics[1]!.entries[0]!.id;
		assert.ok(text(await memoryReadTool(memoryIn(), { ids: true }).execute("c", { topic: "Linear Algebra" } as never)).includes(`[${entryId}]`));
		assert.ok(!text(await memoryReadTool(memoryIn()).execute("c", { topic: "Linear Algebra" } as never)).includes(entryId));
	});

	it("reads the project's view only, as the project stands at each call", async () => {
		const state = seedTwoProjects();
		let project = "physics";
		const tool = memoryReadTool({ memoryStore, projectId: () => project });
		const physicsIndex = text(await tool.execute("c", {} as never));
		assert.equal(physicsIndex, renderMemoryIndex(state, "physics"));
		assert.ok(physicsIndex.includes("Mechanics") && !physicsIndex.includes("Linear Algebra"));
		assert.match(text(await tool.execute("c", { topic: state.topics[1]!.id } as never)), /^No topic "t_\w+"\. The current memory:\n\n### Profile/);
		// A moved session reads its new project from the next call on.
		project = D;
		assert.match(text(await tool.execute("c", { topic: "Linear Algebra" } as never)), /- Computes eigenvalues fluently$/);
		assert.match(text(await tool.execute("c", { topic: "Mechanics" } as never)), /^No topic "Mechanics"\./);
	});
});

describe("registration", () => {
	const chatId = () => chatStore.createChat("registry").id;
	const memory = memoryIn();

	it("each tutoring registry gains memory_read only when handed the memory context", () => {
		const id = chatId();
		const prober = { chatId: id, chatStore, deliver: () => {}, jobStore, spawn: () => {} };
		const teacher = { chatId: id, chatStore, jobStore, spawn: () => {} };
		const practice = { chatId: id, chatStore };
		assert.ok(!("memory_read" in createProberTools(prober)));
		assert.ok(!("memory_read" in createTeacherTools(teacher)));
		assert.ok(!("memory_read" in practiceTools(practice)));
		assert.ok("memory_read" in createProberTools({ ...prober, memory }));
		assert.ok("memory_read" in createTeacherTools({ ...teacher, memory }));
		assert.ok("memory_read" in practiceTools({ ...practice, memory }));
	});

	it("it is not a user-toggleable tool, and its name is reserved from plugins", () => {
		assert.ok(!(WRITABLE_TOOL_KEYS as readonly string[]).includes("memory_read"));
		assert.ok((CONVERSATION_TOOL_NAMES as readonly string[]).includes("memory_read"));
	});
});

describe("the snapshot composes into the system prompt", () => {
	function scripted() {
		const faux = createFauxCore({});
		faux.setResponses([fauxAssistantMessage([fauxText("Hello.")])]);
		const prompts: (string | undefined)[] = [];
		const toolNames: string[][] = [];
		const engine: PiEngine = {
			model: faux.getModel(),
			streamFn: (model, context, options) => {
				// The normalized context carries the prompt and the tool
				// declarations on its leading system message.
				const system = context.messages[0] as unknown as { role: string; content: string; toolsAdded?: { name: string }[] };
				prompts.push(system.role === "system" ? system.content : undefined);
				toolNames.push((system.toolsAdded ?? []).map((tool) => tool.name));
				return faux.streamSimple(model, context, options);
			},
		};
		return { engine, prompts, toolNames };
	}

	it("appended after the composed instructions, byte-identical to the stored text", async () => {
		const snapshot = buildMemorySnapshot(seedMemory(), D, NOW)!;
		const id = chatStore.createChat("prompt").id;
		const { engine, prompts, toolNames } = scripted();
		const agent = createProberAgent(
			{ chatId: id, chatStore, deliver: () => {}, jobStore, spawn: () => {}, memory: memoryIn() },
			{ engine, sessionContext: snapshot.text },
		);
		await agent.prompt("I want to learn eigenvectors.");
		assert.equal(prompts[0], `${composeInstructions("prober")}\n\n---\n\n${snapshot.text}`);
		assert.ok(toolNames[0]!.includes("memory_read"));
	});

	it("no session context: the prompt is the composed instructions alone", async () => {
		const id = chatStore.createChat("prompt").id;
		const { engine, prompts, toolNames } = scripted();
		await createProberAgent({ chatId: id, chatStore, deliver: () => {}, jobStore, spawn: () => {} }, { engine }).prompt("Hi.");
		assert.equal(prompts[0], composeInstructions("prober"));
		assert.ok(!toolNames[0]!.includes("memory_read"));
	});
});

describe("sessionProject (how the tutors' memory tools find their project)", () => {
	it("follows the chat record at each call, and falls back to the turn's record, then the default", async () => {
		const { sessionProject } = await import("../src/agent/tools/memory.ts");
		let stored: { projectId?: string } | null = { projectId: "physics" };
		const project = sessionProject({ getChat: () => stored }, "c1", { projectId: "stale" });
		assert.equal(project(), "physics");
		stored = { projectId: "optics" };
		assert.equal(project(), "optics", "a move is seen by the next call");
		stored = {};
		assert.equal(project(), D, "a record without a project is the default project");
		stored = null;
		assert.equal(project(), "stale", "a gone record answers with the turn's record");
		assert.equal(sessionProject({ getChat: () => null }, "c1")(), D);
	});
});
