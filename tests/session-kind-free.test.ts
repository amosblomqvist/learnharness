import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { LhMessage, PluginBackendContext, PluginFreeSessionKindDefinition, PluginRecordBatch } from "../src/core/index.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-kind-free-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.OPENROUTER_API_KEY = "isolated-presence-only";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const originalFetch = globalThis.fetch;
const noNetwork = async () => { throw Error("No network in free session tests"); };
globalThis.fetch = noNetwork;
const owner = "free-owner", other = "free-other", id = `${owner}:chat` as const;
for (const pluginId of [owner, other]) {
	const dir = path.join(root, "data", "plugins", pluginId, "dist");
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ apiVersion: 1, id: pluginId, name: pluginId, version: "1.0.0", minAppVersion: "0.4.1", backend: "backend.cjs" }));
	fs.writeFileSync(path.join(dir, "backend.cjs"), 'exports.activate = ctx => ctx.handle("context", () => ctx);');
}
const { getPluginHost } = await import("../src/server/plugins.ts");
const { POST: createChat } = await import("../app/api/chats/route.ts");
const { GET: readChat, DELETE: deleteChat } = await import("../app/api/chats/[id]/route.ts");
const { POST: askSide } = await import("../app/api/chats/[id]/side-chats/route.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn, turnFailure } = await import("../src/server/turn-runs.ts");
const { createFreeAgent, composeInstructions, composeSessionKindInstructions } = await import("../src/agent/teacher-agent.ts");
const { preparePluginSessionKind } = await import("../src/core/plugin-session-kinds.ts");
const { savedSessionKindBinding } = await import("../src/core/session-kinds.ts");
const { classifyChatSessionKind, turnPhaseOf } = await import("../src/server/session-kinds.ts");
const { stores: { chatStore, jobStore } } = await import("../src/server/stores.ts");
const { newUserMessage, danglingQuestionOf } = await import("../src/core/native-messages.ts");
const host = await getPluginHost();
await host.setCommunityEnabled(true);
for (const pluginId of [owner, other]) await host.setEnabled(pluginId, true);
const ctx = await host.call(owner, "context") as PluginBackendContext;
const outsider = await host.call(other, "context") as PluginBackendContext;
after(async () => { await host.dispose(); globalThis.fetch = originalFetch; fs.rmSync(root, { recursive: true, force: true }); });

const definition = { id: "chat", shape: "free", label: "Conversation", prompts: { free: "THE FREE KIND PROMPT" } } satisfies PluginFreeSessionKindDefinition;
const request = (url: string, method: string, body?: unknown) => new Request(`http://fixture${url}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
async function create() {
	const response = await createChat(request("/api/chats", "POST", { kind: id }));
	assert.equal(response.status, 200);
	const { id: chatId } = await response.json() as { id: string };
	return chatStore.getChat(chatId)!;
}
const paramsFor = (chatId: string) => ({ params: Promise.resolve({ id: chatId }) });
const post = (chatId: string, input: unknown) => handleChatRequest(request("/api/chat", "POST", { chatId, input }));
const tool = (name: string) => ({ name, label: name, description: "Fixture", parameters: Type.Object({}), execute: async () => ({ content: [], details: null }) });
const ordinary = ["ask_user_question", "demo", "find", "grep", "grep_sessions", "ls", "pdf", "query_sessions", "read", "research", "show_image", "visual"];

test("free definitions require only the free prompt and reject other lifecycle or phase fields", () => {
	assert.deepEqual(preparePluginSessionKind(owner, definition).tools, { free: {} });
	for (const invalid of [
		{ prompts: {} }, { prompts: { free: "ok", prober: "not run" } }, { tools: { teacher: {} } },
		{ tools: { free: { ask_user_question: "no" } } }, { quizTypes: ["quiz"] },
		{ practiceLifecycle: { problems: [{ problemTypeId: "pose", concludeTypeId: "close" }] } },
	]) assert.throws(() => preparePluginSessionKind(owner, { ...definition, ...invalid } as PluginFreeSessionKindDefinition));
	const override = path.join(process.env.LH_DATA_DIR!, "prompts", "system-prompt.md");
	fs.mkdirSync(path.dirname(override), { recursive: true });
	fs.writeFileSync(override, "LEARNER BASE OVERRIDE");
	try {
		assert.equal(composeSessionKindInstructions("free", definition.prompts.free), `${composeInstructions("teacher").split("\n\n---\n\n")[0]}\n\n---\n\nTHE FREE KIND PROMPT`);
		assert.equal(composeSessionKindInstructions("free", definition.prompts.free, { "system-prompt.md": true }), "LEARNER BASE OVERRIDE\n\n---\n\nTHE FREE KIND PROMPT");
		assert.equal(composeSessionKindInstructions("free", [{ text: "Only this" }], { "system-prompt.md": true }), "Only this");
		assert.equal(composeSessionKindInstructions("free", [{ text: "First" }, { segment: "system-prompt.md" }], { "system-prompt.md": true }), "First\n\n---\n\nLEARNER BASE OVERRIDE");
	} finally { fs.rmSync(override); }
});

test("free tools start on, allow kind opt-outs and respect both user and evidence gates", () => {
	const faux = createFauxCore({});
	const base = { chatId: "fixture-free", chatStore, jobStore, spawn() {} };
	const build = (delta = {}, toolToggles = {}, hasMemory = true) => createFreeAgent(base, {
		chatId: base.chatId, engine: { model: faux.getModel(), streamFn: faux.streamSimple },
		sessionKind: { id, tools: { free: delta } }, toolToggles,
		...(hasMemory ? { sessionMemory: { query() { assert.fail("fixture is loadout only"); }, grep() { assert.fail("fixture is loadout only"); } } } : {}),
	}).state.tools.map(tool => tool.name).sort();
	assert.deepEqual(build(), ordinary);
	assert.deepEqual(build({ show_image: false, grep_sessions: false, ask_user_question: false, demo: true }, { demo: false, pdf: false }),
		["find", "grep", "ls", "query_sessions", "read", "research", "visual"]);
	assert.deepEqual(build({ query_sessions: true, grep_sessions: true }, { query_sessions: false }), ordinary.filter(name => !name.endsWith("_sessions")));
	assert.deepEqual(build({}, {}, false), ordinary.filter(name => !name.endsWith("_sessions")));
});

test("a saved free kind dispatches its ordinary loadout from the first turn and can ask an ungraded question", async () => {
	const off = [
		ctx.registerSessionKind(definition),
		ctx.registerTools({ agents: ["free"], create: () => [tool("own_free_tool")] }),
		outsider.registerTools({ agents: ["free"], sessionKinds: [id], create: context => {
			assert.equal(context.agent, "free"); assert.equal(context.sessionKindId, id); assert.ok(Object.isFrozen(context));
			return [tool("other_free_tool")];
		} }),
		outsider.registerTools({ agents: ["prober", "teacher", "practice"], create: () => [tool("not_free")] }),
		outsider.registerTools({ agents: ["free"], sessionKinds: [`${owner}:elsewhere`], create: () => [tool("wrong_kind")] }),
		outsider.registerInstructions({ agents: ["free"], sessionKinds: [id], text: "OTHER FREE INSTRUCTION" }),
		outsider.registerInstructions({ agents: ["teacher"], text: "NATIVE-ONLY INSTRUCTION" }),
		outsider.registerQuestionType({ id: "quiz", label: "Quiz", contractVersion: 1, questionSchema: Type.String(), answerSchema: Type.String(), showThinking: false,
			sessionKinds: [id], probe: { toolName: "plugin_probe", description: "Quiz" }, teach: { toolName: "plugin_quiz", description: "Quiz" } }),
		outsider.registerProblemType({ id: "pose", label: "Problem", contractVersion: 1, problemSchema: Type.Object({}), submissionSchema: Type.String(),
			tool: { toolName: "plugin_problem", description: "Problem" } }),
	];
	try {
		const chat = await create();
		assert.equal(chat.version, 3);
		assert.deepEqual(chat.sessionKindBinding, { shape: "free" });
		assert.equal(savedSessionKindBinding({ ...chat, sessionKindBinding: { shape: "free", lifecycle: "selected" } }), null);
		assert.equal(host.list().find(plugin => plugin.id === owner)?.sessionKinds?.[0]?.shape, "free");
		const model = { provider: "openrouter", id: "z-ai/glm-5.3-flash" };
		chatStore.saveSettings(chat.id, { model });
		const question = "Which example would help?";
		let calls = 0;
		globalThis.fetch = async (input, init) => {
			const outgoing = new Request(input, init);
			assert.equal(outgoing.url, "https://openrouter.ai/api/v1/chat/completions");
			const body = await outgoing.json() as { messages: { role: string; content: string }[]; tools: { function: { name: string } }[] };
			calls++;
			if (calls <= 2) {
				const prompt = composeSessionKindInstructions("free", definition.prompts.free);
				assert.equal(body.messages.find(message => message.role === "system")?.content, `${prompt}\n\n---\n\nOTHER FREE INSTRUCTION`);
				assert.deepEqual(body.tools.map(entry => entry.function.name).sort(), [...ordinary, "other_free_tool", "own_free_tool"].sort());
			} else {
				assert.equal(calls, 3, "only one side answer");
				assert.match(JSON.stringify(body.messages), /An ordinary free reply/);
				assert.match(JSON.stringify(body.messages), /Why this example\?/);
			}
			if (calls === 2) assert.match(JSON.stringify(body.messages), /Diagrams/);
			const delta = calls === 1 ? { tool_calls: [{ index: 0, id: "free_ask", type: "function", function: { name: "ask_user_question", arguments: JSON.stringify({ question }) } }] }
				: { content: calls === 2 ? "An ordinary free reply." : "An ordinary side reply." };
			const events = [
				{ id: `offline-${calls}`, object: "chat.completion.chunk", created: 1, model: model.id, choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
				{ choices: [{ index: 0, delta: {}, finish_reason: calls === 1 ? "tool_calls" : "stop" }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } },
			];
			return new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
		};
		const first = await post(chat.id, { type: "text", text: "Hello" });
		assert.equal(first.status, 200);
		const firstTurn = runningTurn(chat.id);
		if (firstTurn) await new Response(firstTurn.subscribe()).text();
		const pending = danglingQuestionOf(chatStore.getChat(chat.id)!.messages);
		assert.equal(pending?.tool, "ask_user_question", turnFailure(chat.id));
		assert.equal(calls, 1);
		const second = await post(chat.id, { type: "answer", toolCallId: pending.toolCallId,
			answer: { kind: "ask", questionText: question, dontKnow: false, answers: [], text: "Diagrams", answeredAt: new Date().toISOString() } });
		assert.equal(second.status, 200);
		const secondTurn = runningTurn(chat.id);
		if (secondTurn) await new Response(secondTurn.subscribe()).text();
		const settled = chatStore.getChat(chat.id)!;
		assert.equal(calls, 2);
		const reply = settled.messages.find(message => message.role === "assistant" && message.content.some(part => part.type === "text" && part.text === "An ordinary free reply."));
		assert.ok(reply, turnFailure(chat.id));
		assert.equal(settled.tree, undefined);
		assert.equal(danglingQuestionOf(settled.messages), null);
		const sideUrl = `/api/chats/${chat.id}/side-chats`;
		const sideInput = { anchor: { messageId: reply.id, partId: `${reply.id}-t0`, blockIndex: 0, blockText: "An ordinary free reply." }, text: "Why this example?" };
		const explained = await askSide(request(sideUrl, "POST", sideInput), paramsFor(chat.id));
		assert.equal(explained.status, 200);
		assert.match(await explained.text(), /An ordinary side reply/);
		const saved = chatStore.getChat(chat.id)!;
		assert.deepEqual(saved.messages, settled.messages, "the side answer doesn't change main history");
		assert.equal((await post(chat.id, { type: "next" })).status, 400);
		const probe = fauxToolCall("probe_done", {}, { id: "old-probe" });
		const probeHistory: LhMessage[] = [{ ...fauxAssistantMessage([probe], { stopReason: "toolUse" }), id: "probe" },
			{ role: "toolResult", id: "probe-result", toolCallId: probe.id, toolName: probe.name, content: [], isError: false, timestamp: 0 }];
		assert.equal(turnPhaseOf("free", probeHistory), "free");
		assert.equal(turnPhaseOf("teaching", probeHistory), "teach");
		assert.deepEqual(host.agentContributions({ chatId: chat.id, sessionKindId: "teach", agent: "teacher" }, []).instructions, ["NATIVE-ONLY INSTRUCTION"]);
		off[0]!();
		const status = (await (await readChat(request(`/api/chats/${chat.id}`, "GET"), paramsFor(chat.id))).json()).sessionKind;
		assert.equal(status.shape, "free"); assert.equal(status.available, false);
		assert.equal((await post(chat.id, { type: "text", text: "No model work" })).status, 409);
		const side = await askSide(request(sideUrl, "POST", sideInput), paramsFor(chat.id));
		assert.equal(side.status, 409);
		assert.equal(calls, 3);
		assert.deepEqual(chatStore.getChat(chat.id), saved);
		const replacement = ctx.registerSessionKind({ id: "chat", label: "Wrong shape", prompts: { prober: "probe", teacher: "teach" } });
		try { assert.equal(classifyChatSessionKind(saved, host).status, "unavailable"); } finally { replacement(); }
	} finally { for (const stop of off) stop(); globalThis.fetch = noNetwork; }
});

test("a free kind can extract into its bound record, or omit it without a graph fallback", async () => {
	let batch: PluginRecordBatch | undefined;
	const record = `${owner}:record`;
	const offRecord = ctx.registerRecordKind({ id: "record", label: "Record", extract(value) { batch = value; } });
	const withRecord = ctx.registerSessionKind({ ...definition, record });
	try {
		const chat = await create();
		assert.deepEqual(chat.sessionKindBinding, { shape: "free", recordKindId: record });
		const messages = [newUserMessage("Earlier raw exchange")];
		chatStore.saveMessages(chat.id, messages);
		assert.deepEqual(await ctx.records.extractNow(chat.id), { status: "done", batches: 1 });
		assert.deepEqual(batch?.context.messages, messages);
		assert.deepEqual(batch?.messages, messages);
		assert.equal(batch?.sessionKindId, id);
		assert.equal(batch?.recordKindId, record);
		withRecord();
		const preserved = await deleteChat(request(`/api/chats/${chat.id}?mode=preserve`, "DELETE"), paramsFor(chat.id));
		assert.equal(preserved.status, 200);
		assert.equal((await preserved.json()).report.chats[0].coverage.removedRows, 1);
	} finally { withRecord(); }
	const noRecord = ctx.registerSessionKind(definition);
	try {
		const chat = await create();
		assert.deepEqual(await ctx.records.extractNow(chat.id), { status: "refused", reason: "not-own-record" });
		const response = await readChat(request(`/api/chats/${chat.id}`, "GET"), paramsFor(chat.id));
		assert.equal((await response.json()).coverage, null);
		assert.equal((await deleteChat(request(`/api/chats/${chat.id}?mode=purge`, "DELETE"), paramsFor(chat.id))).status, 200);
		assert.equal(chatStore.getChat(chat.id), null);
	} finally { noRecord(); offRecord(); }
});
