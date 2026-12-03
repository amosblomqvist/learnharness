/**
 * The memory worker (src/agent/subagents/memory-worker.ts): the per-session
 * watermark, batching, the submit loop on pi's faux provider, and what a
 * failed, aborted or unready run leaves behind. Isolated LH_DATA_DIR.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-memory-worker-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } = await import("@earendil-works/pi-ai");
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { MemoryState } from "../src/core/memory.ts";
const { MEMORY_DIR } = await import("../config.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { memoryStore } = await import("../src/store/memory.ts");
const { applyMemoryOps, emptyMemory, memoryLimits } = await import("../src/core/memory.ts");
const { DEFAULT_PROJECT_ID: D } = await import("../src/core/contracts/projects.ts");
const { nativeAnswerContent, newThinkingMessage } = await import("../src/core/native-messages.ts");
const { THINKING_LABEL } = await import("../src/core/contracts/chat.ts");
const { ModelsNotConfiguredError, ProviderKeyMissingError } = await import("../src/core/settings.ts");
const {
	abortMemoryUpdate, createMemoryWorker, memoryBatches, memoryUpdateSettled, unprocessedStart, MEMORY_WORKER_INSTRUCTIONS,
} = await import("../src/agent/subagents/memory-worker.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));
afterEach(() => fs.rmSync(MEMORY_DIR, { recursive: true, force: true }));

/** Older than any session these tests create, so their history is in scope. */
const LONG_AGO = "2000-01-01T00:00:00.000Z";
const BUDGET = 50;

let seq = 0;
const learner = (text: string): LhMessage => ({ id: `u${seq++}`, role: "user", content: text, timestamp: Date.now() } as never);
const tutor = (text: string): LhMessage => ({
	id: `a${seq++}`, role: "assistant", content: [{ type: "text", text }],
	api: "faux", provider: "faux", model: "faux", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "stop", timestamp: Date.now(),
} as never);
/** About 60 tokens: one message already exceeds the 50-token test budget. */
const long = (label: string) => `${label} ${"x".repeat(230)}`;

function seedMemory(createdAt = LONG_AGO): MemoryState {
	const { state } = applyMemoryOps(emptyMemory(createdAt), [
		{ op: "add_entry", topic: "profile", text: "Third-year EE undergraduate" },
		{ op: "create_topic", name: "Probability", description: "Conditional probability trips them up" },
		{ op: "add_entry", topic: "Probability", text: "Confuses P(A|B) with P(B|A)" },
	], { actor: "intake", projectId: D, limits: memoryLimits(), now: createdAt });
	memoryStore.write(state);
	return state;
}

/** seedMemory() plus a physics project's Mechanics topic. */
function seedTwoProjects(): MemoryState {
	const { state } = applyMemoryOps(seedMemory(), [
		{ op: "create_topic", name: "Mechanics", description: "Newton's laws" },
		{ op: "add_entry", topic: "Mechanics", text: "Draws free-body diagrams carefully" },
	], { actor: "intake", projectId: "physics", limits: memoryLimits(), now: LONG_AGO });
	memoryStore.write(state);
	return state;
}

/** The real chat store, with the session's project as `project()` says at
 *  each read (moving a session between projects is not this module's API). */
const inProject = (project: () => string) => ({
	getChat: (id: string) => {
		const record = chatStore.getChat(id);
		return record && { ...record, projectId: project() };
	},
});

function session(messages: LhMessage[], kind?: "practice" | "intake") {
	const chat = chatStore.createChat("Bayes", kind);
	chatStore.saveMessages(chat.id, messages);
	return chat.id;
}

function worker(steps: FauxResponseStep[], overrides: Partial<Parameters<typeof createMemoryWorker>[0]> = {}) {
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
	return {
		seen,
		worker: createMemoryWorker({ chatStore, memoryStore, limits: () => memoryLimits(), getChunkTokens: () => BUDGET, engine, ...overrides }),
	};
}

const submit = (operations: unknown[], id = "s1") =>
	fauxAssistantMessage([fauxToolCall("submit_memory_ops", { operations } as never, { id })], { stopReason: "toolUse" });
const watermark = (chatId: string) => memoryStore.read().sessions[chatId]?.lastMessageId;

describe("unprocessedStart", () => {
	const record = (createdAt: string) => ({ createdAt, messages: [learner("a"), tutor("b"), learner("c")] });

	it("a new session starts from its first message", () => {
		assert.deepEqual(unprocessedStart(record("2026-01-01T00:00:00.000Z"), emptyMemory(LONG_AGO), "c1"), { start: 0 });
	});

	it("a session older than the memory is not replayed: skip to its end", () => {
		const r = record("1999-01-01T00:00:00.000Z");
		assert.deepEqual(unprocessedStart(r, emptyMemory(LONG_AGO), "c1"), { start: 3, skipTo: r.messages[2]!.id });
	});

	it("a watermark resumes after its message", () => {
		const r = record("2026-01-01T00:00:00.000Z");
		const state = { ...emptyMemory(LONG_AGO), sessions: { c1: { lastMessageId: r.messages[0]!.id, at: LONG_AGO } } };
		assert.deepEqual(unprocessedStart(r, state, "c1"), { start: 1 });
	});

	it("a watermark whose message is gone skips to the end instead of re-reading everything", () => {
		const r = record("2026-01-01T00:00:00.000Z");
		const state = { ...emptyMemory(LONG_AGO), sessions: { c1: { lastMessageId: "gone", at: LONG_AGO } } };
		assert.deepEqual(unprocessedStart(r, state, "c1"), { start: 3, skipTo: r.messages[2]!.id });
	});
});

describe("memoryBatches", () => {
	it("fills greedily, never splits a message, and lets an oversized one stand alone", () => {
		const small = () => learner("y".repeat(60)); // ~18 tokens with its label
		const messages = [small(), small(), small(), learner(long("big")), small()];
		const sizes = memoryBatches(messages, BUDGET).map((batch) => batch.length);
		assert.deepEqual(sizes, [2, 1, 1, 1]);
		assert.deepEqual(memoryBatches(messages, BUDGET).flat().map((m) => m.id), messages.map((m) => m.id));
		assert.deepEqual(memoryBatches([], BUDGET), []);
	});

	it("a small final remainder joins the batch before it rather than costing its own run", () => {
		const messages = [learner(long("big")), tutor("ok")];
		assert.deepEqual(memoryBatches(messages, BUDGET).map((batch) => batch.length), [2]);
		assert.deepEqual(memoryBatches([tutor("ok")], BUDGET).map((batch) => batch.length), [1], "a lone small batch stays");
	});
});

describe("the memory worker", () => {
	it("waits until the unprocessed stretch reaches the chunk budget", async () => {
		seedMemory();
		const chatId = session([learner("short"), tutor("short")]);
		const { worker: w, seen } = worker([]);
		assert.deepEqual(await w.run(chatId), { batches: 0, applied: 0 });
		assert.equal(seen.length, 0, "no model call");
		assert.equal(watermark(chatId), undefined);
	});

	it("measures the stretch with the memory token estimate: a short Chinese stretch reaches the budget", async () => {
		seedMemory();
		// 60 CJK characters: 60 tokens here, 15 at a flat four characters a token.
		const chatId = session([learner("我分不清投影和坐标。".repeat(6))]);
		const { worker: w, seen } = worker([submit([])]);
		assert.deepEqual(await w.run(chatId), { batches: 1, applied: 0 });
		assert.equal(seen.length, 1);
	});

	it("processes the stretch, writes as the worker, advances the watermark and records the spend", async () => {
		const state = seedMemory();
		const messages = [learner(long("I think P(A|B) equals P(B|A)")), tutor("Not quite.")];
		const chatId = session(messages);
		const { worker: w, seen } = worker([
			fauxAssistantMessage([fauxToolCall("memory_read", { topic: "Probability" }, { id: "r1" })], { stopReason: "toolUse" }),
			submit([{ op: "add_entry", topic: "Probability", text: "Repeated the inverse-conditional confusion in the Bayes session" }]),
		]);
		assert.deepEqual(await w.run(chatId), { batches: 1, applied: 1 });
		const after = memoryStore.read();
		assert.deepEqual(after.topics[1]!.entries.at(-1)!.source, { actor: "worker", chatId });
		assert.equal(watermark(chatId), messages[1]!.id);
		// It was shown the index with ids and the transcript, not the topics' entries.
		assert.equal(seen[0]!.system, MEMORY_WORKER_INSTRUCTIONS);
		assert.ok(seen[0]!.user.includes(`[${state.topics[1]!.id}] Probability`));
		assert.ok(!seen[0]!.user.includes("Confuses P(A|B) with P(B|A)"));
		assert.ok(seen[0]!.user.includes("[LEARNER] I think P(A|B) equals P(B|A)"));
		assert.ok(seen[0]!.user.includes('session "Bayes"'));
		assert.deepEqual([...seen[0]!.tools].sort(), ["memory_read", "submit_memory_ops"]);
		const usage = memoryStore.readUsage();
		assert.equal(usage.length, 1);
		assert.equal(usage[0]!.role, "memoryWorker");
		assert.equal(usage[0]!.chatId, chatId);
		assert.equal(usage[0]!.steps.length, 2);
	});

	it("reads a learner message with an attached image: its text and an [image] marker, never the image data", async () => {
		seedMemory();
		const withImage = { ...learner(""), content: [{ type: "text", text: long("my sketch of the circuit") }, { type: "image", data: "QkFTRTY0UElYRUxT", mimeType: "image/png" }] } as LhMessage;
		const messages = [withImage, tutor("ok")];
		assert.deepEqual(memoryBatches(messages, BUDGET).map((batch) => batch.length), [2], "sizing it does not throw");
		const chatId = session(messages);
		const { worker: w, seen } = worker([submit([])]);
		assert.deepEqual(await w.run(chatId), { batches: 1, applied: 0 });
		assert.ok(seen[0]!.user.includes(`[LEARNER] ${long("my sketch of the circuit")}\n[image]`));
		assert.ok(!seen[0]!.user.includes("QkFTRTY0UElYRUxT"));
		assert.equal(watermark(chatId), messages[1]!.id);
	});

	it("reads image-bearing answers and practice-thinking notes as [image] markers: the image data neither reaches the worker nor sizes a batch", async () => {
		seedMemory();
		const image = { type: "image" as const, data: "QkFTRTY0UElYRUxT".repeat(500), mimeType: "image/png" };
		const answer = {
			id: `r${seq++}`, role: "toolResult", toolCallId: "q1", toolName: "quiz",
			content: nativeAnswerContent('{"choice":"B"}', { answer: [image] }), isError: false, timestamp: Date.now(),
		} as never as LhMessage;
		const thinking = newThinkingMessage("p1", "my sketch", [image, image]);
		const question = learner(long("then a question"));
		// The answer and the note are a few tokens each, so they share a batch
		// (their base64 would have pushed each past the budget on its own).
		assert.deepEqual(memoryBatches([answer, thinking, question], BUDGET).map((batch) => batch.length), [2, 1]);

		const quiet = session([answer, thinking]);
		assert.deepEqual(await worker([]).worker.run(quiet), { batches: 0, applied: 0 }, "the images alone do not reach the budget");

		const chatId = session([answer, thinking, question]);
		const { worker: w, seen } = worker([submit([], "a"), submit([], "b")]);
		assert.deepEqual(await w.run(chatId), { batches: 2, applied: 0 });
		assert.ok(seen[0]!.user.includes('[RESULT for quiz] {"choice":"B"}\nAnswer images:\n[image]'));
		assert.ok(seen[0]!.user.includes(`[SYSTEM NOTE] ${THINKING_LABEL}:\nmy sketch\n[image]\n[image]`));
		assert.ok(seen.every((call) => !call.user.includes("QkFTRTY0UElYRUxT")), "image data never reaches the worker");
		assert.equal(watermark(chatId), question.id);
	});

	it("an empty submission changes nothing but still advances the watermark", async () => {
		const state = seedMemory();
		const messages = [learner(long("routine")), tutor("ok")];
		const chatId = session(messages);
		const { worker: w } = worker([submit([])]);
		assert.deepEqual(await w.run(chatId), { batches: 1, applied: 0 });
		assert.deepEqual(memoryStore.read().topics, state.topics);
		assert.equal(watermark(chatId), messages[1]!.id);
	});

	it("the next run resumes after the watermark and sees only the new stretch", async () => {
		seedMemory();
		const first = [learner(long("first stretch")), tutor("ok")];
		const chatId = session(first);
		await worker([submit([])]).worker.run(chatId);
		const second = [learner(long("second stretch")), tutor("ok")];
		chatStore.saveMessages(chatId, [...first, ...second]);
		const { worker: w, seen } = worker([submit([])]);
		assert.deepEqual(await w.run(chatId), { batches: 1, applied: 0 });
		assert.ok(seen[0]!.user.includes("second stretch"));
		assert.ok(!seen[0]!.user.includes("first stretch"));
		assert.equal(watermark(chatId), second[1]!.id);
	});

	it("a long stretch is taken in batches, each advancing the watermark", async () => {
		seedMemory();
		const messages = [learner(long("one")), learner(long("two")), learner(long("three"))];
		const chatId = session(messages);
		const { worker: w, seen } = worker([submit([], "a"), submit([], "b"), submit([], "c")]);
		assert.deepEqual(await w.run(chatId), { batches: 3, applied: 0 });
		assert.deepEqual(seen.map((s) => /\] (one|two|three) /.exec(s.user)?.[1]), ["one", "two", "three"]);
		assert.equal(watermark(chatId), messages[2]!.id);
		assert.equal(memoryStore.readUsage().length, 3);
	});

	it("cannot change what the learner wrote; it corrects and resubmits only the rejected operation", async () => {
		const base = seedMemory();
		const mine = base.topics[1]!.entries[0]!.id;
		memoryStore.write(applyMemoryOps(base, [{ op: "update_entry", entry: mine, text: "I know the difference now" }], { actor: "user", projectId: D, limits: memoryLimits(), now: LONG_AGO }).state);
		const chatId = session([learner(long("still mixing them up")), tutor("ok")]);
		const { worker: w, seen } = worker([
			submit([
				{ op: "add_entry", topic: "profile", text: "Works evenings" },
				{ op: "update_entry", entry: mine, text: "Overwritten by the worker" },
			], "a"),
			submit([{ op: "add_entry", topic: "Probability", text: "Later sessions still show the inverse-conditional confusion" }], "b"),
		]);
		assert.deepEqual(await w.run(chatId), { batches: 1, applied: 2 });
		const after = memoryStore.read();
		assert.equal(after.topics[1]!.entries[0]!.text, "I know the difference now");
		assert.equal(after.topics[0]!.entries.at(-1)!.text, "Works evenings");
		assert.equal(after.topics[1]!.entries.length, 2);
		assert.equal(seen.length, 2, "it stopped once a submission came back clean");
	});

	it("a session older than the memory is not replayed: the watermark jumps to its end without a model call", async () => {
		seedMemory("2999-01-01T00:00:00.000Z");
		const messages = [learner(long("old history")), tutor("ok")];
		const chatId = session(messages);
		const { worker: w, seen } = worker([]);
		assert.deepEqual(await w.run(chatId), { batches: 0, applied: 0 });
		assert.equal(seen.length, 0);
		assert.equal(watermark(chatId), messages[1]!.id);
	});

	it("does not start a memory: with nothing in it, the worker does nothing", async () => {
		const chatId = session([learner(long("plenty of text")), tutor("ok")]);
		const { worker: w, seen } = worker([]);
		assert.deepEqual(await w.run(chatId), { batches: 0, applied: 0 });
		assert.equal(seen.length, 0);
		assert.equal(fs.existsSync(path.join(MEMORY_DIR, "memory.json")), false);
	});

	it("works in the session's project: it sees that project's index, cannot reach another's topics, and creates topics there", async () => {
		const state = seedTwoProjects();
		const mechanics = state.topics[2]!;
		const probabilityEntry = state.topics[1]!.entries[0]!.id;
		const chatId = session([learner(long("F = ma, so the box accelerates")), tutor("Right.")]);
		const { worker: w, seen } = worker([
			submit([
				{ op: "add_entry", topic: "Mechanics", text: "Applies Newton's second law without prompting" },
				{ op: "create_topic", name: "Optics", description: "Lenses and mirrors" },
				{ op: "delete_entry", entry: probabilityEntry }, // the default project's: out of reach
			], "a"),
			submit([], "b"),
		], { chatStore: inProject(() => "physics") });
		assert.deepEqual(await w.run(chatId), { batches: 1, applied: 2 });
		assert.ok(seen[0]!.user.includes(`[${mechanics.id}] Mechanics`));
		assert.ok(!seen[0]!.user.includes("Probability"), "the default project's topic is not in its index");
		const after = memoryStore.read();
		assert.equal(after.topics[2]!.entries.at(-1)!.text, "Applies Newton's second law without prompting");
		assert.equal(after.topics.at(-1)!.name, "Optics");
		assert.equal(after.topics.at(-1)!.projectId, "physics");
		assert.equal(after.topics[1]!.entries[0]!.id, probabilityEntry, "the default project's entry is untouched");
	});

	it("reads the session's project before every batch: batches after a move land in the new project", async () => {
		const state = seedTwoProjects();
		const messages = [learner(long("one")), learner(long("two"))];
		const chatId = session(messages);
		const box: { seen?: unknown[] } = {};
		// The session moves to physics once the first batch has called the model.
		const { worker: w, seen } = worker([
			submit([{ op: "add_entry", topic: "Probability", text: "Batch one, in the default project" }], "a"),
			submit([
				{ op: "add_entry", topic: "Probability", text: "No such topic in physics" },
				{ op: "create_topic", name: "Optics", description: "Lenses and mirrors" },
			], "b"),
			submit([], "c"),
		], { chatStore: inProject(() => (box.seen!.length > 0 ? "physics" : D)) });
		box.seen = seen;
		assert.deepEqual(await w.run(chatId), { batches: 2, applied: 2 });
		assert.ok(seen[0]!.user.includes(`[${state.topics[1]!.id}] Probability`));
		assert.ok(!seen[0]!.user.includes("Mechanics"));
		assert.ok(seen[1]!.user.includes(`[${state.topics[2]!.id}] Mechanics`));
		assert.ok(!seen[1]!.user.includes("Probability"));
		const after = memoryStore.read();
		assert.equal(after.topics[1]!.entries.at(-1)!.text, "Batch one, in the default project");
		assert.equal(after.topics.at(-1)!.name, "Optics");
		assert.equal(after.topics.at(-1)!.projectId, "physics");
		assert.equal(watermark(chatId), messages[1]!.id);
	});

	it("starts whenever the whole memory has something, even if the session's project has nothing yet", async () => {
		const { state } = applyMemoryOps(emptyMemory(LONG_AGO), [
			{ op: "create_topic", name: "Probability", description: "Conditional probability trips them up" },
			{ op: "add_entry", topic: "Probability", text: "Confuses P(A|B) with P(B|A)" },
		], { actor: "intake", projectId: D, limits: memoryLimits(), now: LONG_AGO });
		memoryStore.write(state);
		const chatId = session([learner(long("acids and bases")), tutor("ok")]);
		const { worker: w, seen } = worker([
			submit([{ op: "create_topic", name: "Acids", description: "pH and titration" }]),
		], { chatStore: inProject(() => "chemistry") });
		assert.deepEqual(await w.run(chatId), { batches: 1, applied: 1 });
		assert.ok(seen[0]!.user.includes("### Profile\n(empty)\n\n### Topics\n(none yet)"));
		assert.equal(memoryStore.read().topics.at(-1)!.projectId, "chemistry");
	});

	it("ignores intake sessions, which write memory themselves, and feeds on practice sessions", async () => {
		seedMemory();
		const intake = session([learner(long("about me")), tutor("ok")], "intake");
		const quiet = worker([]);
		assert.deepEqual(await quiet.worker.run(intake), { batches: 0, applied: 0 });
		assert.equal(quiet.seen.length, 0);
		const practice = session([learner(long("my attempt")), tutor("ok")], "practice");
		assert.deepEqual(await worker([submit([])]).worker.run(practice), { batches: 1, applied: 0 });
	});

	it("a run that never submits fails and leaves the watermark, so the next trigger retries", async () => {
		seedMemory();
		const chatId = session([learner(long("something")), tutor("ok")]);
		await assert.rejects(worker([fauxAssistantMessage([fauxText("Nothing to do.")])]).worker.run(chatId), /never submitted/);
		assert.equal(watermark(chatId), undefined);
		assert.equal(memoryStore.readUsage().length, 1, "the failed run's spend is still recorded");
		assert.deepEqual(await worker([submit([])]).worker.run(chatId), { batches: 1, applied: 0 });
	});

	it("refuses honestly when its model is not configured or its key is missing, only once there is work", async () => {
		seedMemory();
		const idle = session([learner("short")]);
		const unconfigured = createMemoryWorker({ chatStore, memoryStore, limits: () => memoryLimits(), getChunkTokens: () => BUDGET, engineFor: () => undefined });
		assert.deepEqual(await unconfigured.run(idle), { batches: 0, applied: 0 });
		const chatId = session([learner(long("work to do")), tutor("ok")]);
		await assert.rejects(unconfigured.run(chatId), ModelsNotConfiguredError);
		const { worker: keyless } = worker([], { providerKeyMissing: (provider) => ({ error: "provider_key_missing", provider, slots: ["cheap"], message: "" }) as never });
		await assert.rejects(keyless.run(chatId), ProviderKeyMissingError);
		assert.equal(watermark(chatId), undefined);
	});

	it("is single-flight per session, and a cancelled run leaves the watermark", async () => {
		seedMemory();
		const chatId = session([learner(long("slow")), tutor("ok")]);
		const faux = createFauxCore({});
		faux.setResponses([submit([])]);
		const w = createMemoryWorker({
			chatStore, memoryStore, limits: () => memoryLimits(), getChunkTokens: () => BUDGET,
			engine: { model: faux.getModel(), streamFn: faux.streamSimple },
		});
		const first = w.run(chatId);
		assert.deepEqual(await w.run(chatId), { batches: 0, applied: 0 }, "a second call while one runs is a no-op");
		// The run is registered synchronously; the abort lands before its first model call.
		assert.equal(abortMemoryUpdate(chatId), true);
		await assert.rejects(first, (err: Error) => err.name === "AbortError");
		await memoryUpdateSettled(chatId);
		assert.equal(watermark(chatId), undefined);
		assert.equal(abortMemoryUpdate(chatId), false, "nothing left to cancel");
	});
});
