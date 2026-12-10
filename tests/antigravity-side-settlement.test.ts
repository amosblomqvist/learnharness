import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, type TranscriptContext } from "@earendil-works/pi-ai";
import type { SideChatThread } from "../src/core/contracts/chat.ts";
import type { RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";

const scratch = mkdtempSync(join(tmpdir(), "lh-agy-side-settle-"));
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "offline-test-presence-only";
writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => rmSync(scratch, { recursive: true, force: true }));
const { chatStore } = await import("../src/store/chats.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { createSideChatService, sideChats } = await import("../src/server/side-chat.ts");
const { createPluginLearningData } = await import("../src/server/plugin-learning.ts");
const { GET: getChat } = await import("../app/api/chats/[id]/route.ts");
const { modelFromAntigravityOffer, setAntigravityModels } = await import("../src/agent/antigravity/catalog.ts");
const { createAssistantSnapshot } = await import("../src/agent/antigravity/acp-agent.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const { newCompactionMarker } = await import("../src/core/compaction.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const engine = { model: modelFromAntigravityOffer({ id: "side-fixture", name: "Native side fixture" }), level: "off" as const,
	streamFn: () => { throw new Error("Raw inference must not run"); } };
const fixture = (delay = 0): RunAcpBinary => (_args, options) => spawn(process.execPath, ["-e", `
const rl = require('node:readline').createInterface({input:process.stdin});
const send = obj => process.stdout.write(JSON.stringify(obj)+'\\n');
rl.on('line', line => {
 const {id,method} = JSON.parse(line); const reply = result => send({jsonrpc:'2.0',id,result});
 if (method === 'initialize') reply({protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.25'},agentCapabilities:{promptCapabilities:{image:true},mcpCapabilities:{http:true},sessionCapabilities:{resume:{},close:{}}}});
 else if (method === 'session/new' || method === 'session/resume') reply({sessionId:'side-fixture-private-session',configOptions:[{id:'model',type:'select',currentValue:'side-fixture',options:[{value:'side-fixture',name:'Native side fixture'}]}]});
 else if (method === 'session/prompt') {
   send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'side-fixture-private-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Durable native side answer'}}}});
   setTimeout(()=>reply({stopReason:'end_turn',usage:{inputTokens:4,outputTokens:2,totalTokens:6}}),${delay});
 } else if (method === 'session/close') reply({});
});`], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });
function session() {
	const chat = chatStore.createChat("Native side settlement");
	const prose = { ...createAssistantSnapshot(engine.model), id: "lesson", stopReason: "stop" as const, content: [{ type: "text" as const, text: "Public lesson" }] };
	chatStore.saveMessages(chat.id, [newUserMessage("Teach me"), prose]);
	const anchor = { messageId: prose.id, partId: "lesson-t0", blockIndex: 0, blockText: "Public lesson" };
	return { chat, anchor };
}
function service(store = chatStore, runAcp = fixture()) {
	return createSideChatService({ chatStore: store, engineFor: async () => engine, cachedEngineFor: () => engine, instructions: () => "Side instructions", runAcp });
}
function doneFrom(wire: string): SideChatThread {
	const done = wire.split("\n").filter(Boolean).map(line => JSON.parse(line)).find(event => event.type === "done");
	assert(done, wire);
	return done.thread;
}

for (const failTerminalWrite of [false, true]) test(`native side ref publication failure keeps text and visible terminal error${failTerminalWrite ? " even when error save fails" : ""}`, { timeout: 15_000 }, async () => {
	const { chat, anchor } = session();
	let refFault = false;
	const store = { ...chatStore, saveSideAntigravityResume: (...args: Parameters<typeof chatStore.saveSideAntigravityResume>) => {
		if (args[3]) {
			assert.equal(chatStore.getChat(chat.id)!.sideChats![0]!.messages.at(-1)?.text, "Durable native side answer", "answer text landed before ref write");
			refFault = true;
			throw new Error("fixture native side ref write failure");
		}
		if (failTerminalWrite && args[4]) throw new Error("fixture native side error write failure");
		chatStore.saveSideAntigravityResume(...args);
	} };
	const first = service(store);
	const response = await first.ask(chat.id, { anchor, text: "Explain this", quotes: [] });
	const wire = await response.text();
	assert(refFault);
	assert.doesNotMatch(wire, /side-fixture-private-session|antigravityResume/);
	const completed = doneFrom(wire);
	assert.equal(completed.messages.at(-1)?.text, "Durable native side answer");
	assert.match(completed.messages.at(-1)?.error ?? "", /native continuation is not synchronized/);
	const raw = chatStore.getChat(chat.id)!;
	assert.equal(raw.sideChats![0]!.messages.at(-1)?.text, "Durable native side answer");
	assert.equal(!!raw.sideChats![0]!.messages.at(-1)?.error, !failTerminalWrite);
	assert.equal(chatStore.getSideAntigravityResume(chat.id, completed.id), undefined);
	assert.equal(raw.turns?.length, 1, "usage survives continuation failure");
	const restarted = service();
	assert.match(restarted.list(chat.id)!.threads[0]!.messages.at(-1)?.error ?? "", /native continuation is not synchronized/);
	assert.match(doneFrom(await restarted.watch(chat.id, completed.id).text()).messages.at(-1)?.error ?? "", /native continuation is not synchronized/);
	assert.deepEqual(restarted.snapshot(chat.id), raw.sideChats, "delivery snapshot is canonical; only public reads project availability");
	assert.equal((await restarted.ask(chat.id, { threadId: completed.id, text: "Do not replay", quotes: [] })).status, 409);
	assert.deepEqual(chatStore.getChat(chat.id), raw, "restart reads and refused follow-up never modify history");
});

test("valid side reference survives restart and read-only cold metadata; selected override and missing authority project in all public records", { timeout: 15_000 }, async () => {
	const { chat, anchor } = session();
	const completed = doneFrom(await (await service().ask(chat.id, { anchor, text: "Explain", quotes: [] })).text());
	const raw = chatStore.getChat(chat.id)!;
	const ref = chatStore.getSideAntigravityResume(chat.id, completed.id);
	assert(ref);
	assert.equal(completed.messages.at(-1)?.error, undefined);
	assert.deepEqual(service().list(chat.id)!.threads, raw.sideChats);
	// Use the real selected side override, deliberately unlike the main model.
	settingsStore.writeSettings({ version: 1, agent: { models: { sideQuestion: { model: { provider: "antigravity", id: engine.model.id }, thinkingLevel: "off" } } } });
	setAntigravityModels([engine.model]);
	assert.equal(sideChats.list(chat.id)!.threads[0]!.messages.at(-1)?.error, undefined);
	setAntigravityModels([]);
	assert.match(sideChats.list(chat.id)!.threads[0]!.messages.at(-1)?.error ?? "", /model metadata is not available yet/);
	assert.deepEqual(chatStore.getChat(chat.id), raw);
	setAntigravityModels([engine.model]);
	assert.equal(sideChats.list(chat.id)!.threads[0]!.messages.at(-1)?.error, undefined);
	chatStore.saveSideAntigravityResume(chat.id, completed, ref);
	const stale = chatStore.getChat(chat.id)!;
	const projected = (await (await getChat(new Request(`http://localhost/api/chats/${chat.id}`), { params: Promise.resolve({ id: chat.id }) })).json()).sideChats[0];
	assert.match(projected.messages.at(-1).error, /native continuation is not synchronized/);
	assert(!JSON.stringify(projected).includes("side-fixture-private-session"));
	const learning = createPluginLearningData({ directory: scratch, chatStore, graphStore, isBusy: () => false, isCompacting: () => false, readMetadata: () => null, projectSideThreads: sideChats.projectThreads });
	assert.match(learning.getSession(chat.id)!.sideChats![0]!.messages.at(-1)?.error ?? "", /native continuation is not synchronized/);
	assert.deepEqual(chatStore.getChat(chat.id), stale);
	settingsStore.writeSettings({ version: 1, agent: { models: { sideQuestion: { model: { provider: "openai", id: "gpt-4.1" } } } } });
	assert.equal(sideChats.list(chat.id)!.threads[0]!.messages.at(-1)?.error, undefined, "another selected provider can read completed history");
});

test("cold native side continuation metadata never becomes a failed helper delivery in a non-AGY main turn", { timeout: 15_000 }, async () => {
	const { chat, anchor } = session();
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	settingsStore.writeSettings({ version: 1, agent: { models: { sideQuestion: { model: { provider: "antigravity", id: engine.model.id }, thinkingLevel: "off" } } } });
	setAntigravityModels([engine.model]);
	const completed = doneFrom(await (await service().ask(chat.id, { anchor, text: "Explain", quotes: [] })).text());
	const ref = chatStore.getSideAntigravityResume(chat.id, completed.id);
	assert(ref, "real fixture side turn published valid native authority");
	assert.equal(completed.messages.at(-1)?.error, undefined);
	assert.equal(sideChats.list(chat.id)!.threads[0]!.messages.at(-1)?.error, undefined, "warm public side view proves the saved ref");
	setAntigravityModels([]); // cold metadata, but no continuation or answer failure
	assert.match(sideChats.list(chat.id)!.threads[0]!.messages.at(-1)?.error ?? "", /model metadata is not available yet/);
	assert.equal(sideChats.snapshot(chat.id)[0]!.messages.at(-1)?.error, undefined);
	const main = createFauxCore({});
	const contexts: TranscriptContext[] = [];
	main.appendResponses([(context) => { contexts.push(context); return fauxAssistantMessage("Main lesson continues."); }]);
	const response = await handleChatInput(chat.id, { type: "text", text: "Continue the lesson" }, opts => {
		assert.equal(opts.engine?.model.provider, "openrouter", "actual main handler selects non-native provider");
		return createTeacherAgent(undefined, { ...opts, engine: { model: main.getModel(), streamFn: main.streamSimple } });
	});
	assert.equal(response.status, 200, await response.text());
	const turn = runningTurn(chat.id); assert(turn);
	await new Response(turn.subscribe()).text();
	assert.equal(contexts.length, 1);
	const modelContext = JSON.stringify(contexts[0]);
	assert.match(modelContext, /Helper:\\nDurable native side answer/);
	assert.doesNotMatch(modelContext, /helper reply failed|model metadata is not available yet|native continuation is not synchronized/);
	const saved = chatStore.getChat(chat.id)!;
	const helperMarker = saved.messages.find(message => message.role === "custom" && message.customType === "side-question" && message.content.includes("Durable native side answer"));
	assert(helperMarker?.role === "custom");
	const update = (helperMarker.details as { updates: Array<{ role: string; text: string; error?: string }> }).updates[0];
	assert.deepEqual({ role: update?.role, text: update?.text, error: update?.error }, { role: "assistant", text: "Durable native side answer", error: undefined });
	assert.doesNotMatch(helperMarker.content, /failed|incomplete|metadata/);
	assert.deepEqual(chatStore.getSideAntigravityResume(chat.id, completed.id), ref, "main delivery did not invalidate the side authority");
	setAntigravityModels([engine.model]);
	assert.equal(sideChats.list(chat.id)!.threads[0]!.messages.at(-1)?.error, undefined, "hydration restores the original completed side view");
});

async function duringText(response: Response, mutate: () => void): Promise<string> {
	const reader = response.body!.getReader();
	const decoder = new TextDecoder();
	let wire = "", mutated = false;
	for (;;) {
		const { value, done } = await reader.read();
		if (done) break;
		wire += decoder.decode(value, { stream: true });
		if (!mutated && wire.includes('"type":"text","text":"Durable native side answer"')) { mutated = true; mutate(); }
	}
	assert(mutated, wire);
	return wire;
}
for (const change of ["settings", "compaction", "selection", "replacement", "delete"] as const) test(`native side settles safely when parent/thread changes during the answer: ${change}`, { timeout: 15_000 }, async () => {
	const { chat, anchor } = session();
	let selected = engine;
	const svc = createSideChatService({ chatStore, engineFor: async () => engine, cachedEngineFor: () => selected, instructions: () => "Side instructions", runAcp: fixture(200) });
	let original: SideChatThread | undefined;
	let replacement: SideChatThread | undefined;
	const response = await svc.ask(chat.id, { anchor, text: "Explain", quotes: [] });
	const wire = await duringText(response, () => {
		original = chatStore.getChat(chat.id)!.sideChats![0]!;
		if (change === "settings") chatStore.saveSettings(chat.id, { model: { provider: "antigravity", id: engine.model.id }, thinkingLevel: "off" });
		else if (change === "selection") selected = { ...engine, model: modelFromAntigravityOffer({ id: "changed-side-model", name: "Changed model" }) };
		else if (change === "compaction") {
			const messages = chatStore.getChat(chat.id)!.messages;
			chatStore.saveMessages(chat.id,[...messages,newCompactionMarker("summary",{firstKeptMessageId:messages[0]!.id,tokensBefore:1,at:new Date().toISOString()})]);
		} else if (change === "replacement") {
			replacement = { ...original, createdAt: "replacement", messages: [{ ...original.messages[0]!, text: "Replacement question" }] };
			chatStore.updateSideChats(chat.id,()=>[replacement!]);
		} else chatStore.deleteChat(chat.id);
	});
	assert(original);
	assert.equal(chatStore.getSideAntigravityResume(chat.id, original.id),undefined);
	if (change === "settings" || change === "compaction" || change === "selection") {
		const done = doneFrom(wire);
		assert.match(done.messages.at(-1)?.error ?? "", /native continuation is not synchronized/);
		assert.equal(done.messages.at(-1)?.text,"Durable native side answer");
		assert.match(chatStore.getChat(chat.id)!.sideChats![0]!.messages.at(-1)?.error ?? "", /native continuation is not synchronized/);
	} else {
		assert.match(wire,/changed or was removed/);
		if (change === "replacement") assert.deepEqual(chatStore.getChat(chat.id)!.sideChats,[replacement]);
		else assert.equal(chatStore.getChat(chat.id),null);
	}
});
