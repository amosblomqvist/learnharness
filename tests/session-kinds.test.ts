// Session/record kinds — stage B (owner principles P1–P5 confirmed
// 2026-11-17; raw-transcript refinement of P3 the same day).
//
// The test-only fixture plugin (tests/fixtures/session-kinds-plugin) is the
// verification vehicle: it registers a session kind extracting into its own
// record kind, a session kind extracting into the native graph, and a
// session-kind-scoped instruction. Everything runs offline against an
// isolated data directory and the SDK's in-process faux model.

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { PluginBackendContext, PluginRecordBatch } from "../src/core/plugins.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { SESSION_VIEW_MEDIA_TYPE, unpackSessionMessages } from "../src/core/session-view-messages.ts";
import { createBoundFixtureChat } from "./helpers/bound-chat.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-kinds-"));
const data = path.join(root, "data");
process.env.LH_DATA_DIR = data;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.OPENROUTER_API_KEY = "isolated-presence-only";
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw Error("Unexpected external network"); };
const PLUGIN = "kinds-fixture", LESSON = "kinds-fixture:lesson", GRAPH_LESSON = "kinds-fixture:graph-lesson", NOTEBOOK = "kinds-fixture:notebook";
// The fixture is stored without its dist/ level (dist/ is gitignored repo-wide).
fs.cpSync(path.resolve("tests/fixtures/session-kinds-plugin"), path.join(data, "plugins", PLUGIN, "dist"), { recursive: true });

const { getPluginHost } = await import("../src/server/plugins.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { stores } = await import("../src/server/stores.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { createProberAgent, createTeacherAgent, createPracticeAgent, composeInstructions, composeSessionKindInstructions } = await import("../src/agent/teacher-agent.ts");
const { resolveChatRecord } = await import("../src/server/record-kinds.ts");
const { runRecordExtraction } = await import("../src/server/record-extraction.ts");
const { resolveChatSessionKind, sessionShape, sessionKindStatus, turnPhaseOf } = await import("../src/server/session-kinds.ts");
const { sessionCoverage, deleteChatSession } = await import("../src/server/chats.ts");
const { sideChats } = await import("../src/server/side-chat.ts");
const { rawCoverageSlots, coverageSlots } = await import("../src/core/coverage.ts");
const { preparePluginRecordKind, preparePluginSessionKind, applySessionKindToolDelta } = await import("../src/core/plugin-session-kinds.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const { POST: createChatRoute } = await import("../app/api/chats/route.ts");
const { GET: getChatRoute } = await import("../app/api/chats/[id]/route.ts");

const host = await getPluginHost();
await host.setCommunityEnabled(true);
await host.setEnabled(PLUGIN, true);
const ctx = await host.call(PLUGIN, "context") as PluginBackendContext;
type Control = { fail: boolean; gate: ((batch: PluginRecordBatch) => Promise<void>) | null };
const notebook = async () => await host.call(PLUGIN, "notebook") as Array<{ batchId: string; chatId: string; sessionKindId: string; recordKindId: string; messages: { id: string; role: string }[] }>;
after(async () => { await host.dispose(); globalThis.fetch = realFetch; fs.rmSync(root, { recursive: true, force: true }); });

const assistant = (id: string, text: string) => ({ ...fauxAssistantMessage(text), id }) as unknown as LhMessage;
const user = (id: string, text: string) => ({ ...newUserMessage(text), id }) as LhMessage;
/** A plugin-kind chat with enough raw transcript to cross a 500-token budget. */
function lessonChat(title: string, kind: `${string}:${string}` = LESSON, size = 900) {
	const chat = createBoundFixtureChat(chatStore, host, title, kind);
	chatStore.saveMessages(chat.id, [user(`${chat.id}-u1`, "teach me ".repeat(size / 9)), assistant(`${chat.id}-a1`, "lesson text ".repeat(size / 12)), user(`${chat.id}-u2`, "more please ".repeat(size / 12)), assistant(`${chat.id}-a2`, "x ".repeat(size / 2))]);
	return chatStore.getChat(chat.id)!;
}
async function withPluginDisabled<T>(run: () => Promise<T>): Promise<T> {
	await host.setEnabled(PLUGIN, false);
	try { return await run(); } finally { await host.setEnabled(PLUGIN, true); }
}
const freshContext = async () => await host.call(PLUGIN, "context") as PluginBackendContext;
const freshControl = async () => await host.call(PLUGIN, "control") as Control;

describe("P1 — registration at activation", () => {
	it("validates definitions, namespaces ids, rejects duplicates, and lists live summaries", async () => {
		assert.throws(() => preparePluginSessionKind(PLUGIN, { id: "Bad Id", label: "x", record: "graph", prompts: { prober: "a", teacher: "b" } }), /id/);
		assert.throws(() => preparePluginSessionKind(PLUGIN, { id: "ok", label: "x", record: "vocab", prompts: { prober: "a", teacher: "b" } }), /record/);
		assert.throws(() => preparePluginSessionKind(PLUGIN, { id: "ok", label: "x", record: "graph", prompts: { prober: "a", teacher: " " } }), /prompts/);
		assert.throws(() => preparePluginSessionKind(PLUGIN, { id: "ok", label: "x", record: "graph", prompts: { prober: "a", teacher: "b" }, tools: { teacher: { quiz: "no" as never } } }), /tools/);
		assert.throws(() => preparePluginRecordKind(PLUGIN, { id: "ok", label: "x", chunkTokens: 499, extract() {} }), /500/);
		assert.throws(() => preparePluginRecordKind(PLUGIN, { id: "ok", label: "x" } as never), /extract/);
		assert.equal(preparePluginRecordKind(PLUGIN, { id: "ok", label: "x", extract() {} }).chunkTokens, 4096, "default chunk budget");
		assert.equal(preparePluginSessionKind(PLUGIN, { id: "ok", label: "x", record: "other-plugin:vocab", prompts: { prober: "a", teacher: "b" } }).id, `${PLUGIN}:ok`);
		const live = await freshContext();
		assert.throws(() => live.registerSessionKind({ id: "lesson", label: "dup", record: "graph", prompts: { prober: "a", teacher: "b" } }), /Duplicate/);
		assert.throws(() => live.registerRecordKind({ id: "notebook", label: "dup", extract() {} }), /Duplicate/);
		assert.throws(() => live.registerInstructions({ agents: ["teacher"], sessionKinds: ["Lesson"] as never, text: "x" }), /sessionKinds/);
		const info = host.list().find((plugin) => plugin.id === PLUGIN)!;
		assert.deepEqual(info.sessionKinds?.map(({ id, label, record }) => ({ id, label, record })), [{ id: LESSON, label: "Fixture lesson", record: NOTEBOOK }, { id: GRAPH_LESSON, label: "Fixture graph lesson", record: "graph" }]);
		assert.deepEqual(info.recordKinds?.map(({ id, label }) => ({ id, label })), [{ id: NOTEBOOK, label: "Fixture notebook" }]);
		const off = live.registerSessionKind({ id: "temporary", label: "Temp", record: "graph", prompts: { prober: "a", teacher: "b" } });
		assert.equal(host.resolveSessionKind(`${PLUGIN}:temporary`).status, "available");
		off(); off();
		assert.equal(host.resolveSessionKind(`${PLUGIN}:temporary`).status, "unavailable", "unregister is idempotent and immediate");
	});

	it("a disabled plugin's kinds resolve unavailable and vanish from the listing", async () => {
		await withPluginDisabled(async () => {
			assert.equal(host.resolveSessionKind(LESSON).status, "unavailable");
			assert.equal(host.resolveRecordKind(NOTEBOOK).status, "unavailable");
			assert.equal(host.list().find((plugin) => plugin.id === PLUGIN)!.sessionKinds, undefined);
		});
		assert.equal(host.resolveSessionKind(LESSON).status, "available");
	});

	it("POST /api/chats accepts an active plugin kind and refuses unknown or inactive ones", async () => {
		const post = (kind: unknown) => createChatRoute(new Request("http://fixture/api/chats", { method: "POST", body: JSON.stringify({ title: "Kinds", kind }) }));
		const created = await post(LESSON);
		assert.equal(created.status, 200);
		const { id } = await created.json() as { id: string };
		assert.equal(chatStore.getChat(id)!.kind, LESSON, "the exact namespaced id persists");
		assert.equal((await post("kinds-fixture:missing")).status, 400);
		assert.equal((await post("lesson")).status, 400, "bare names are reserved for native kinds");
		await withPluginDisabled(async () => assert.equal((await post(LESSON)).status, 400));
		const teach = await post("teach");
		assert.equal(chatStore.getChat((await teach.json() as { id: string }).id)!.kind, undefined, "teach stays absent");
	});
});

describe("a session kind declares its shape", () => {
	const practice = (extra: Record<string, unknown> = {}) => ({ id: "drill", label: "Drill", record: "graph", shape: "practice", prompts: { practice: "PRACTICE KIND TEXT" }, ...extra }) as never;

	it("defaults to teaching, accepts practice with prompts.practice and tools.practice, and refuses mixed phases", () => {
		assert.equal(preparePluginSessionKind(PLUGIN, { id: "ok", label: "x", record: "graph", prompts: { prober: "a", teacher: "b" } }).shape, "teaching", "absent shape reads as teaching");
		assert.equal(preparePluginSessionKind(PLUGIN, { id: "ok", label: "x", record: "graph", shape: "teaching", prompts: { prober: "a", teacher: "b" } }).shape, "teaching");
		const prepared = preparePluginSessionKind(PLUGIN, practice({ tools: { practice: { problem: false, research: false } } }));
		assert.equal(prepared.shape, "practice");
		assert.deepEqual(prepared.prompts, { practice: "PRACTICE KIND TEXT" });
		assert.deepEqual(prepared.tools, { practice: { problem: false, research: false } });
		assert.ok(Object.isFrozen(prepared.prompts) && Object.isFrozen(prepared.tools.practice));
		assert.deepEqual(preparePluginSessionKind(PLUGIN, practice({ prompts: { practice: [{ segment: "practice/10-doctrine.md" }] } }), new Set(["practice/10-doctrine.md"])).prompts, { practice: [{ segment: "practice/10-doctrine.md" }] }, "ordered list form");
		assert.throws(() => preparePluginSessionKind(PLUGIN, practice({ shape: "drill" })), /shape/);
		assert.throws(() => preparePluginSessionKind(PLUGIN, practice({ prompts: {} })), /prompts\.practice/);
		assert.throws(() => preparePluginSessionKind(PLUGIN, practice({ prompts: { practice: " " } })), /prompts\.practice/);
		assert.throws(() => preparePluginSessionKind(PLUGIN, practice({ prompts: { practice: "p", teacher: "t" } })), /prompts\.teacher/);
		assert.throws(() => preparePluginSessionKind(PLUGIN, practice({ tools: { practice: { conclude: "no" } } })), /tools\.practice/);
		assert.throws(() => preparePluginSessionKind(PLUGIN, practice({ tools: { teacher: { demo: false } } })), /tools\.teacher/);
		assert.throws(() => preparePluginSessionKind(PLUGIN, { id: "ok", label: "x", record: "graph", prompts: { prober: "a", teacher: "b", practice: "c" } } as never), /prompts\.practice/);
		assert.throws(() => preparePluginSessionKind(PLUGIN, { id: "ok", label: "x", record: "graph", prompts: { prober: "a", teacher: "b" }, tools: { practice: { problem: false } } } as never), /tools\.practice/);
	});

	it("conclude is never removed from a practice kind's tools", () => {
		const tools = [{ name: "problem" }, { name: "conclude" }, { name: "research" }];
		assert.deepEqual(applySessionKindToolDelta(tools, { problem: false, conclude: false }, "practice").map((tool) => tool.name), ["conclude", "research"]);
	});

	it("the live summary carries the shape", async () => {
		const off = (await freshContext()).registerSessionKind(practice());
		try {
			const kinds = host.list().find((plugin) => plugin.id === PLUGIN)!.sessionKinds!;
			assert.deepEqual(kinds.map(({ id, shape }) => ({ id, shape })), [{ id: LESSON, shape: "teaching" }, { id: GRAPH_LESSON, shape: "teaching" }, { id: `${PLUGIN}:drill`, shape: "practice" }]);
		} finally { off(); }
	});

	it("does not project donor group and badge fields in the saved kind's catalog summary", async () => {
		const kind = { id: "plain", label: "Plain", record: "graph", prompts: { prober: "a", teacher: "b" },
			group: { id: "fixture", label: "Fixture", row: "Row", action: "Start" }, badge: "FX" };
		const off = (await freshContext()).registerSessionKind(kind);
		try {
			const kinds = host.list().find((plugin) => plugin.id === PLUGIN)!.sessionKinds!;
			assert.deepEqual(kinds.find(entry => entry.id === `${PLUGIN}:plain`), { id: `${PLUGIN}:plain`, label: "Plain", record: "graph", shape: "teaching" });
		} finally { off(); }
	});
});

describe("one shape resolution drives the turn", () => {
	const DRILL = `${PLUGIN}:drill`;
	const registerDrill = async () => (await freshContext()).registerSessionKind({ id: "drill", label: "Drill", record: "graph", shape: "practice", prompts: { practice: "FIXTURE PRACTICE PHASE" } });

	it("resolves the shape of native, plugin and unavailable kinds, and the turn phase from it", async () => {
		const off = await registerDrill();
		const teach = chatStore.createChat("Teach"), practice = chatStore.createChat("Practice", "practice");
		const lesson = lessonChat("Shape"), drill = createBoundFixtureChat(chatStore, host, "Drill", DRILL);
		try {
			assert.equal(sessionShape(await resolveChatSessionKind(teach)), "teaching");
			assert.equal(sessionShape(await resolveChatSessionKind(practice)), "practice");
			assert.equal(sessionShape(await resolveChatSessionKind(lesson)), "teaching");
			assert.equal(sessionShape(await resolveChatSessionKind(drill)), "practice");
			const probeDone = [{ ...fauxAssistantMessage([fauxToolCall("probe_done", {}, { id: "c" })], { stopReason: "toolUse" }), id: "a1" } as unknown as LhMessage, { role: "toolResult", toolName: "probe_done", toolCallId: "c", content: [], isError: false, id: "t1", timestamp: 0 } as unknown as LhMessage];
			assert.equal(turnPhaseOf("practice", probeDone), "practice", "a practice shape never hands off");
			assert.equal(turnPhaseOf("teaching", []), "probe");
			assert.equal(turnPhaseOf("teaching", probeDone), "teach");
			assert.deepEqual(sessionKindStatus(await resolveChatSessionKind(drill)), { id: DRILL, available: true, shape: "practice", label: "Drill", pluginId: PLUGIN, pluginName: "Session kinds fixture" });
			assert.equal(sessionKindStatus(await resolveChatSessionKind(practice)).shape, "practice");
			assert.equal(sessionKindStatus(await resolveChatSessionKind(lesson)).shape, "teaching");
		} finally { off(); }
		assert.equal(sessionKindStatus(await resolveChatSessionKind(drill)).shape, "practice", "an unavailable bound chat retains its saved shape");
	});

	it("a practice-shaped plugin chat's turn builds the practice phase", { timeout: 10000 }, async () => {
		const off = await registerDrill();
		try {
			const chat = createBoundFixtureChat(chatStore, host, "Drill turn", DRILL);
			chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
			const faux = createFauxCore({});
			faux.setResponses([fauxAssistantMessage("First drill.")]);
			let phase: unknown;
			const response = await handleChatRequest(new Request("http://fixture/api/chat", { method: "POST", body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "Go" } }) }), (options) => {
				phase = options.phase;
				return createPracticeAgent({ chatId: chat.id, chatStore }, { ...options, engine: { model: faux.getModel(), streamFn: faux.streamSimple } });
			});
			assert.equal(response.status, 200, await response.clone().text());
			const turn = runningTurn(chat.id);
			if (turn) await new Response(turn.subscribe()).text();
			assert.equal(phase, "practice");
			assert.ok(chatStore.getChat(chat.id)!.messages.some((message) => JSON.stringify(message).includes("First drill.")));
		} finally { off(); }
	});
});

describe("P2 — the session kind replaces only its phase text and narrows native tools", () => {
	const engine = () => { const faux = createFauxCore({}); return { model: faux.getModel(), streamFn: faux.streamSimple }; };
	const kind = () => {
		const resolved = host.resolveSessionKind(LESSON);
		assert.equal(resolved.status, "available");
		if (resolved.status !== "available") throw Error("unavailable");
		return { id: resolved.definition.id, prompts: resolved.definition.prompts, tools: resolved.definition.tools };
	};

	it("composes shared base → kind phase text → shared appendix, with no native phase fragments", () => {
		const teacherPrompt = composeSessionKindInstructions("teacher", "KIND TEXT");
		const native = composeInstructions("teacher").split("\n\n---\n\n");
		const composed = teacherPrompt.split("\n\n---\n\n");
		assert.equal(composed[0], native[0], "the shared base leads");
		assert.equal(composed[1], "KIND TEXT");
		assert.deepEqual(composed.slice(2), native.slice(native.length - (composed.length - 2)), "the shared appendix closes");
		assert.ok(composed.length < native.length, "the native teacher fragments are replaced");
	});

	it("an ordered prompt recipe keeps exactly the requested text and effective host segments", async () => {
		const segment = "shared/15-accuracy.md";
		const hostText = fs.readFileSync(path.resolve("src/agent/prompts", segment), "utf8").trim();
		const definition = { id: "custom-prompt", label: "Custom prompt", record: "graph", prompts: {
			prober: [{ text: "Only this." }],
			teacher: [{ text: "Before" }, { segment }, { text: "After" }],
		} };
		const off = (await freshContext()).registerSessionKind(definition);
		const override = path.join(data, "prompts", segment);
		try {
			const resolved = host.resolveSessionKind(`${PLUGIN}:custom-prompt`);
			if (resolved.status !== "available" || resolved.definition.shape !== "teaching") throw Error("unavailable");
			definition.prompts.teacher[0]!.text = "Mutation";
			const { prober, teacher } = resolved.definition.prompts;
			assert.equal(composeSessionKindInstructions("prober", prober), "Only this.");
			assert.equal(composeSessionKindInstructions("teacher", teacher), ["Before", hostText, "After"].join("\n\n---\n\n"));
			fs.mkdirSync(path.dirname(override), { recursive: true });
			fs.writeFileSync(override, "Learner override");
			assert.equal(composeSessionKindInstructions("teacher", teacher, { [segment]: true }), "Before\n\n---\n\nLearner override\n\n---\n\nAfter");
			assert.equal(composeSessionKindInstructions("teacher", teacher), ["Before", hostText, "After"].join("\n\n---\n\n"));
		} finally { off(); fs.rmSync(override, { force: true }); }
	});

	it("rejects unknown host segments and malformed or empty recipes at registration", async () => {
		const live = await freshContext();
		for (const invalid of [[{ segment: "shared/99-absent.md" }], [{ segment: "../outside.md" }], [{ text: "x", segment: "shared/15-accuracy.md" }], [{ text: " " }], []]) {
			assert.throws(() => live.registerSessionKind({ id: "invalid-recipe", label: "Invalid", record: "graph", prompts: { prober: "Probe", teacher: invalid } }), /prompts\.teacher/);
		}
	});

	it("builds prober and teacher agents with the kind's prompts, delta and kind-scoped contributions", () => {
		const contributions = host.agentContributions.bind(host);
		const opts = { engine: engine(), chatId: "chat-kind", pluginContributions: contributions, sessionKind: kind(), toolToggles: {} };
		const prober = createProberAgent({ chatId: "chat-kind", chatStore } as never, opts);
		assert.ok(prober.state.systemPrompt.includes("FIXTURE PROBER PHASE"));
		assert.ok(prober.state.systemPrompt.includes("FIXTURE LESSON-ONLY APPENDIX"));
		const proberTools = prober.state.tools.map((tool) => tool.name);
		assert.ok(!proberTools.includes("research"), "the delta removes research");
		assert.ok(proberTools.includes("probe_done"), "probe_done is forced even when the delta says false");
		const teacher = createTeacherAgent({ chatId: "chat-kind", chatStore, jobStore: stores.jobStore, spawn: () => {}, searchAvailable: () => true } as never, opts);
		assert.ok(teacher.state.systemPrompt.includes("FIXTURE TEACHER PHASE"));
		const teacherTools = teacher.state.tools.map((tool) => tool.name);
		assert.ok(!teacherTools.includes("demo"), "the delta removes demo");
		assert.ok(teacherTools.includes("plan_init"), "plan_init is forced");
		// The same plugin's kind-scoped instruction stays out of native teaching.
		const nativeTeacher = createTeacherAgent({ chatId: "chat-native", chatStore, jobStore: stores.jobStore, spawn: () => {}, searchAvailable: () => true } as never, { ...opts, sessionKind: undefined });
		assert.ok(!nativeTeacher.state.systemPrompt.includes("FIXTURE LESSON-ONLY APPENDIX"));
		assert.ok(!nativeTeacher.state.systemPrompt.includes("FIXTURE TEACHER PHASE"));
		assert.ok(nativeTeacher.state.tools.some((tool) => tool.name === "demo"));
	});

	it("the turn pipeline hands the agent factory the resolved kind", { timeout: 10000 }, async () => {
		const chat = createBoundFixtureChat(chatStore, host, "Kind turn", LESSON);
		chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		const faux = createFauxCore({});
		faux.setResponses([fauxAssistantMessage("Hello from the kind.")]);
		let seen: unknown;
		const response = await handleChatRequest(new Request("http://fixture/api/chat", { method: "POST", body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "Hi" } }) }), (options) => {
			seen = options.sessionKind;
			return createProberAgent({ chatId: chat.id, chatStore } as never, { ...options, engine: { model: faux.getModel(), streamFn: faux.streamSimple } });
		});
		assert.equal(response.status, 200, await response.clone().text());
		const turn = runningTurn(chat.id);
		if (turn) await new Response(turn.subscribe()).text();
		assert.deepEqual(seen, kind());
	});
});

describe("P3 — host-chunked raw batches; coverage = what the extractor saw", () => {
	it("raw slots cover every saved message and re-open on content change", () => {
		const chat = lessonChat("Raw slots");
		const raw = rawCoverageSlots(chat.messages);
		assert.equal(raw.length, chat.messages.length, "every message, user turns included");
		const proseTokens = coverageSlots(chat.messages).reduce((n, slot) => n + slot.tokens, 0);
		assert.ok(proseTokens < raw.reduce((n, slot) => n + slot.tokens, 0), "the graph's teacher-prose view is narrower");
		assert.ok(raw.every((slot) => slot.tokens > 0), "every raw message is visible");
		const edited = chat.messages.map((message, i) => i === 0 ? user(message.id, "changed") : message);
		assert.notEqual(rawCoverageSlots(edited)[0]!.fp, raw[0]!.fp);
		assert.equal(rawCoverageSlots(edited)[1]!.fp, raw[1]!.fp);
	});

	it("trigger waits for the budget; a run delivers deterministic raw batches and writes host coverage", async () => {
		const small = lessonChat("Below budget", LESSON, 90);
		let target = await resolveChatRecord(small);
		assert.equal(target.status, "plugin");
		if (target.status !== "plugin") return;
		assert.deepEqual(await runRecordExtraction({ chatStore }, small.id, target, "trigger"), { status: "below-threshold" });
		const chat = lessonChat("Extract me");
		target = (await resolveChatRecord(chat)) as typeof target;
		const control = await freshControl();
		const deliveries: PluginRecordBatch[] = [];
		control.gate = async (batch) => { deliveries.push(batch); };
		try {
			assert.equal((await runRecordExtraction({ chatStore }, chat.id, target, "trigger")).status, "done");
		} finally { control.gate = null; }
		assert.ok(deliveries.length > 1);
		const transcript = deliveries[0]!.context.messages;
		assert.deepEqual(transcript, chat.messages);
		assert.ok(Object.isFrozen(transcript[1]!.content));
		for (const batch of deliveries) {
			assert.equal(batch.context.messages, transcript, "one detached transcript for the run");
			const members: (LhMessage | undefined)[] = batch.context.batchMessageIndexes.map(i => transcript[i]);
			assert.deepEqual(members, batch.messages);
			assert.equal(batch.context.batchMessageFingerprints.length, batch.messages.length);
		}
		const rows = (await notebook()).filter((row) => row.chatId === chat.id);
		assert.ok(rows.length >= 1);
		assert.deepEqual(rows.flatMap((row) => row.messages.map((message) => message.id)), chat.messages.map((message) => message.id), "raw, ordered, unfiltered");
		assert.ok(rows.every((row) => row.sessionKindId === LESSON && row.recordKindId === NOTEBOOK));
		const ledger = path.join(ctx.dataDirectory, "records", "notebook", "coverage.jsonl");
		assert.equal(fs.readFileSync(ledger, "utf8").trim().split("\n").filter((line) => line.includes(chat.id)).length, chat.messages.length);
		assert.deepEqual(await runRecordExtraction({ chatStore }, chat.id, target, "manual"), { status: "nothing" });
		const cov = (await sessionCoverage(chat.id))!;
		assert.equal(cov.uncoveredCount, 0);
		assert.deepEqual(cov.record, { id: NOTEBOOK, label: "Fixture notebook", chunkTokens: 500, available: true, extraction: true });
	});

	it("an edit restored in the same stack revokes the active hook even when it touched only covered context", async () => {
		const chat = lessonChat("Covered prefix", LESSON, 60);
		const target = await resolveChatRecord(chat);
		if (target.status !== "plugin") throw Error("expected plugin record");
		assert.equal((await runRecordExtraction({ chatStore }, chat.id, target, "manual")).status, "done");
		const before = target.coverage.read();
		const next = [...chat.messages, user("new", "only this is uncovered")];
		chatStore.saveMessages(chat.id, next);
		const live = await freshContext(), control = await freshControl();
		let reentrantWrite: Promise<unknown> | undefined;
		control.gate = async (batch) => {
			assert.deepEqual(batch.messages.map(m => m.id), ["new"]);
			batch.signal.addEventListener("abort", () => {
				reentrantWrite = live.storage.withWriteScope(scope => scope.appendJsonl("unwanted.jsonl", ["abort listener"]));
				// Observed below; avoid a separate unhandled rejection on a fault.
				void reentrantWrite.catch(() => {});
			}, { once: true });
			const edited = [user(next[0]!.id, "transient edit"), ...next.slice(1)];
			chatStore.saveMessages(chat.id, edited);
			assert.equal(reentrantWrite, undefined, "the writer must not call plugin listeners on its stack");
			// Attempt publication before the deferred signal event, then restore.
			const write = live.storage.withWriteScope(scope => scope.appendJsonl("unwanted.jsonl", ["late"]));
			chatStore.saveMessages(chat.id, next);
			await assert.rejects(write);
		};
		try {
			const result = await runRecordExtraction({ chatStore }, chat.id, target, "manual");
			assert.equal(result.status, "aborted");
			assert.ok(reentrantWrite);
			await assert.rejects(reentrantWrite);
			assert.deepEqual(target.coverage.read(), before);
			assert.equal(fs.existsSync(path.join(live.dataDirectory, "unwanted.jsonl")), false);
		} finally { control.gate = null; }
		assert.deepEqual(await runRecordExtraction({ chatStore }, chat.id, target, "manual"), { status: "done", batches: 1 });
	});

	it("suffix appends and metadata preserve the lease, and scoped writes do not reread the chat", async () => {
		const chat = lessonChat("Stable prefix", LESSON, 60);
		const target = await resolveChatRecord(chat);
		if (target.status !== "plugin") throw Error("expected plugin record");
		const live = await freshContext(), control = await freshControl();
		const get = chatStore.getChat;
		let reads = 0;
		chatStore.getChat = id => { reads++; return get(id); };
		control.gate = async (batch) => {
			const parse = JSON.parse;
			let decodes = 0;
			JSON.parse = (text, reviver) => {
				if (text.includes(chat.messages[0]!.id)) decodes++;
				return parse(text, reviver);
			};
			try { chatStore.renameChat(chat.id, "Renamed stable prefix"); }
			finally { JSON.parse = parse; }
			assert.equal(decodes, 1, "a watched metadata write does not reparse the saved transcript");
			chatStore.saveMessages(chat.id, [...chat.messages, user("later", "not part of this snapshot")]);
			const prior = reads;
			await live.storage.withWriteScope(scope => {
				for (let i = 0; i < 4; i++) scope.appendJsonl("stable.jsonl", [i]);
			});
			assert.equal(reads, prior);
			assert.ok(!batch.context.messages.some(message => message.id === "later"));
		};
		try { assert.deepEqual(await runRecordExtraction({ chatStore }, chat.id, target, "manual"), { status: "done", batches: 1 }); }
		finally { control.gate = null; chatStore.getChat = get; }
		assert.equal((await sessionCoverage(chat.id))?.uncoveredCount, 1);
	});

	it("a committed edit on the checkpoint fsync seam blocks the final rename", async () => {
		const control = await freshControl();
		const chat = lessonChat("Revoked checkpoint", LESSON, 60);
		const target = await resolveChatRecord(chat);
		if (target.status !== "plugin") throw Error("expected plugin record");
		const before = target.coverage.read();
		const sync = fs.fsyncSync;
		let injected = false;
		control.gate = async () => {
			fs.fsyncSync = (fd) => {
				fs.fsyncSync = sync;
				sync(fd);
				injected = true;
				chatStore.saveMessages(chat.id, chat.messages.slice(1));
			};
		};
		try {
			assert.equal((await runRecordExtraction({ chatStore }, chat.id, target, "manual")).status, "aborted");
			assert.ok(injected);
			assert.deepEqual(target.coverage.read(), before);
		} finally { fs.fsyncSync = sync; control.gate = null; }
	});

	it("a failed chat write closes a watched lease without changing the saved transcript", async () => {
		const control = await freshControl();
		const chat = lessonChat("Failed watched mutation", LESSON, 60);
		const target = await resolveChatRecord(chat);
		if (target.status !== "plugin") throw Error("expected plugin record");
		const before = target.coverage.read();
		const rename = fs.renameSync;
		control.gate = async () => {
			fs.renameSync = () => { throw new Error("injected chat replacement failure"); };
			try { assert.throws(() => chatStore.saveMessages(chat.id, chat.messages.slice(1)), /injected chat replacement failure/); }
			finally { fs.renameSync = rename; }
		};
		try {
			assert.equal((await runRecordExtraction({ chatStore }, chat.id, target, "manual")).status, "aborted");
			assert.deepEqual(chatStore.getChat(chat.id)?.messages, chat.messages);
			assert.deepEqual(target.coverage.read(), before);
		} finally { control.gate = null; }
	});

	it("strict coverage corruption refuses folding without making the chat unreadable", async () => {
		const chat = lessonChat("Unusable coverage", LESSON, 60);
		const target = await resolveChatRecord(chat);
		if (target.status !== "plugin") throw Error("expected plugin record");
		const file = path.join((await freshContext()).dataDirectory, "records", "notebook", "coverage.jsonl");
		const before = fs.readFileSync(file);
		const control = await freshControl();
		let deliveries = 0;
		control.gate = async () => { deliveries++; };
		try {
			fs.writeFileSync(file, '{"corrupt":true}\n');
			assert.equal((await runRecordExtraction({ chatStore }, chat.id, target, "manual")).status, "failed");
			assert.equal(deliveries, 0);
			assert.equal(fs.readFileSync(file, "utf8"), '{"corrupt":true}\n');
			const response = await getChatRoute(new Request(`http://fixture/api/chats/${chat.id}`), { params: Promise.resolve({ id: chat.id }) });
			assert.equal(response.status, 200);
			const view = await response.json() as { messages: unknown; coverage: unknown };
			assert.deepEqual(view.messages, chat.messages);
			assert.equal(view.coverage, null);
			const coverageOnly = await getChatRoute(new Request(`http://fixture/api/chats/${chat.id}?view=coverage`), { params: Promise.resolve({ id: chat.id }) });
			assert.equal(coverageOnly.status, 200, "an unreadable ledger does not make the chat missing");
			assert.deepEqual(await coverageOnly.json(), { coverage: null });
		} finally { control.gate = null; fs.writeFileSync(file, before); }
	});

	it("a rejected extract leaves the batch uncovered and redelivers the same batchId", async () => {
		const chat = lessonChat("Fails once");
		const target = await resolveChatRecord(chat);
		if (target.status !== "plugin") throw Error("expected plugin record");
		const live = await freshControl();
		const delivered: string[] = [];
		live.gate = async (batch) => { delivered.push(batch.batchId); };
		live.fail = true;
		try {
			const failed = await runRecordExtraction({ chatStore }, chat.id, target, "manual");
			assert.equal(failed.status, "failed");
			assert.equal((await sessionCoverage(chat.id))!.coveredCount, 0);
			live.fail = false;
			assert.equal((await runRecordExtraction({ chatStore }, chat.id, target, "manual")).status, "done");
			assert.equal(delivered[0], delivered[1], "redelivery repeats the batchId");
		} finally { live.fail = false; live.gate = null; }
	});

	it("disabling the plugin mid-extract aborts the batch and writes no coverage", async () => {
		const chat = lessonChat("Disabled mid-run");
		const target = await resolveChatRecord(chat);
		if (target.status !== "plugin") throw Error("expected plugin record");
		const control = await freshControl();
		let signal!: AbortSignal;
		let entered!: () => void;
		const started = new Promise<void>((resolve) => { entered = resolve; });
		control.gate = (batch) => { signal = batch.signal; entered(); return new Promise<void>((resolve) => batch.signal.addEventListener("abort", () => resolve(), { once: true })); };
		const run = runRecordExtraction({ chatStore }, chat.id, target, "manual");
		await started;
		await host.setEnabled(PLUGIN, false);
		const outcome = await run;
		await host.setEnabled(PLUGIN, true);
		const live = await freshControl();
		live.gate = null;
		assert.equal(signal.aborted, true);
		assert.equal(outcome.status, "aborted");
		assert.equal((await sessionCoverage(chat.id))!.coveredCount, 0, "nothing marked covered");
	});

	it("batches of one record kind run one at a time across chats", async () => {
		const a = lessonChat("Serial A"), b = lessonChat("Serial B");
		const target = await resolveChatRecord(a), second = await resolveChatRecord(b);
		if (target.status !== "plugin" || second.status !== "plugin") throw Error("expected plugin record");
		const live = await freshControl();
		let active = 0, peak = 0;
		live.gate = async () => { active++; peak = Math.max(peak, active); await new Promise((resolve) => setTimeout(resolve, 15)); active--; };
		try {
			const [ra, rb] = await Promise.all([runRecordExtraction({ chatStore }, a.id, target, "manual"), runRecordExtraction({ chatStore }, b.id, second, "manual")]);
			assert.equal(ra.status, "done"); assert.equal(rb.status, "done");
			assert.equal(peak, 1);
		} finally { live.gate = null; }
	});

	it("a kind naming the graph keeps the native teacher-prose ledger", async () => {
		const chat = lessonChat("Graph lesson", GRAPH_LESSON);
		const target = await resolveChatRecord(chat);
		assert.equal(target.status, "graph");
		assert.equal(target.status === "graph" && target.coverage, stores.coverage);
		const cov = (await sessionCoverage(chat.id))!;
		assert.equal(cov.totalMessages, coverageSlots(chat.messages).length);
	});
});

it("a real extract and purge can use backend storage, but a detached extract cannot write after its hook settles", async () => {
	const live = await freshContext();
	const released = Promise.withResolvers<void>();
	let detached: Promise<void> | undefined;
	const ready = live.registerRecordKind({
		id: "scoped", label: "Scoped record",
		async extract(batch) {
			await live.storage.withWriteScope(scope => scope.appendJsonl("scoped.jsonl", [batch.chatId]));
			detached = released.promise.then(() => live.storage.withWriteScope(scope => scope.appendJsonl("scoped.jsonl", ["detached"])));
		},
		async purge(chatId) {
			await live.storage.withWriteScope(scope => scope.replaceJsonl("scoped.jsonl", scope.readJsonl("scoped.jsonl").filter(row => row !== chatId)));
		},
	});
	const kind = `${PLUGIN}:scoped-lesson` as const;
	const door = live.registerSessionKind({ id: "scoped-lesson", label: "Scoped lesson", record: `${PLUGIN}:scoped`, prompts: { prober: "p", teacher: "t" } });
	try {
		const chat = lessonChat("Scoped storage", kind, 60);
		const target = await resolveChatRecord(chat);
		assert.equal(target.status, "plugin");
		assert.deepEqual(await runRecordExtraction({ chatStore }, chat.id, target, "manual"), { status: "done", batches: 1 });
		assert.deepEqual(await live.storage.withWriteScope(scope => scope.readJsonl("scoped.jsonl")), [chat.id]);
		assert.ok(detached);
		released.resolve();
		await assert.rejects(detached, /no longer authorized/);
		assert.equal((await deleteChatSession(chat.id, "purge")).ok, true);
		assert.deepEqual(await live.storage.withWriteScope(scope => scope.readJsonl("scoped.jsonl")), []);
	} finally { door(); ready(); }
});

describe("P5 — unavailable kinds open read-only and refuse model work honestly", () => {
	it("turns and side questions refuse with 409 before any effect; GET reports availability", async () => {
		const chat = lessonChat("Read-only");
		const before = JSON.stringify(chatStore.getChat(chat.id));
		await withPluginDisabled(async () => {
			assert.equal((await resolveChatSessionKind(chat)).status, "unavailable");
			let built = 0;
			const response = await handleChatRequest(new Request("http://fixture/api/chat", { method: "POST", body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "Hi" } }) }), () => { built++; throw Error("no agent may be built"); });
			assert.equal(response.status, 409);
			const body = await response.json() as { code: string; pluginId: string; pluginName: string };
			assert.equal(body.code, "session-kind-unavailable");
			assert.equal(body.pluginId, PLUGIN);
			assert.equal(body.pluginName, "Session kinds fixture");
			assert.equal(built, 0);
			assert.equal(JSON.stringify(chatStore.getChat(chat.id)), before, "no record effect");
			const side = await sideChats.ask(chat.id, { anchor: { messageId: chat.messages[1]!.id, partId: "p", blockIndex: 0, blockText: "x" }, text: "why?" } as never);
			assert.equal(side.status, 409);
			assert.equal(JSON.stringify(chatStore.getChat(chat.id)), before, "no side thread created");
			const get = await getChatRoute(new Request(`http://fixture/api/chats/${chat.id}`), { params: Promise.resolve({ id: chat.id }) });
			const view = await get.json() as { sessionKind: unknown; coverage: { record: unknown } };
			assert.deepEqual(view.sessionKind, { id: LESSON, available: false, shape: "teaching", pluginId: PLUGIN, pluginName: "Session kinds fixture", reason: "The session kind from the “Session kinds fixture” plugin is unavailable." });
			assert.deepEqual(view.coverage.record, { id: NOTEBOOK, label: null, chunkTokens: null, available: false });
			const packed = await getChatRoute(new Request(`http://fixture/api/chats/${chat.id}`, { headers: { Accept: SESSION_VIEW_MEDIA_TYPE } }), { params: Promise.resolve({ id: chat.id }) });
			const dto = await packed.json();
			assert.equal(packed.status, 200);
			assert.deepEqual({ ...dto, messages: unpackSessionMessages(dto.messages) }, view, "packing preserves unavailable-session projection and metadata");
			assert.ok(!("sessionKindBinding" in dto), "saved authority never crosses the internal transport");
			const coverageOnly = await getChatRoute(new Request(`http://fixture/api/chats/${chat.id}?view=coverage`), { params: Promise.resolve({ id: chat.id }) });
			assert.deepEqual(await coverageOnly.json(), { coverage: view.coverage });
		});
	});

	it("deletion stays model-free and purges the chat's rows from plugin record ledgers, even while disabled", async () => {
		const chat = lessonChat("Delete me");
		const target = await resolveChatRecord(chat);
		if (target.status !== "plugin") throw Error("expected plugin record");
		assert.equal((await runRecordExtraction({ chatStore }, chat.id, target, "manual")).status, "done");
		const file = path.join(ctx.dataDirectory, "records", "notebook", "coverage.jsonl");
		assert.ok(fs.readFileSync(file, "utf8").includes(chat.id));
		await withPluginDisabled(async () => {
			const outcome = await deleteChatSession(chat.id, "preserve");
			assert.equal(outcome.ok, true);
		});
		assert.ok(!fs.readFileSync(file, "utf8").includes(chat.id));
		assert.equal(chatStore.getChat(chat.id), null);
	});
});
