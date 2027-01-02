import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, type TranscriptContext } from "@earendil-works/pi-ai";
import type { SideChatThread } from "../src/core/contracts/chat.ts";
import type { RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";
import { reserveAntigravityUsage } from "../src/agent/antigravity/activity.ts";
import { serializeCitation } from "../src/core/citations.ts";
import { newSideQuestion, newSideThread, parseSideAskInput } from "../src/core/side-chat.ts";
import { withHeldChatRename } from "./helpers/held-chat-rename.ts";

const scratch = mkdtempSync(join(tmpdir(), "lh-agy-side-settle-"));
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "offline-test-presence-only";
writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => rmSync(scratch, { recursive: true, force: true }));
const { chatStore } = await import("../src/store/chats.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { stores: { coverage, graphStore } } = await import("../src/server/stores.ts");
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
 if (method === 'initialize') reply({protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.28'},agentCapabilities:{promptCapabilities:{image:true},mcpCapabilities:{http:true},sessionCapabilities:{resume:{},close:{}}}});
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

test("native side follow-up refuses a held write-ahead rename and preserves the verified prefix", { timeout: 15_000 }, async (t) => {
	const { chat, anchor } = session();
	let launches = 0;
	const run = fixture();
	const side = service(chatStore, (...args) => { launches++; return run(...args); });
	const first = doneFrom(await (await side.ask(chat.id, { anchor, text: "Initial question", quotes: [] })).text());
	assert.equal(first.messages.at(-1)?.error, undefined);
	const ref = chatStore.getSideAntigravityResume(chat.id, first.id);
	assert(ref, "the first run published a verified side reference");
	const file = join(scratch, "chats", `${chat.id}.json`);
	const before = readFileSync(file, "utf8");
	const update = chatStore.updateSideChats;
	let writeAhead = true;
	t.mock.method(chatStore, "updateSideChats", (...args: Parameters<typeof update>) => {
		if (args[0] !== chat.id || !writeAhead) return update(...args);
		writeAhead = false;
		return withHeldChatRename(file, () => update(...args));
	});
	await assert.rejects(async () => {
		const response = await side.ask(chat.id, { threadId: first.id, text: "Follow-up question", quotes: [] });
		await response.text(); // drain on regression, too
	}, { code: "EPERM" });
	assert.equal(writeAhead, false, "the write-ahead attempted to save");
	assert.equal(launches, 1, "no second native process starts");
	assert.equal(readFileSync(file, "utf8"), before);
	assert.deepEqual(chatStore.getSideAntigravityResume(chat.id, first.id), ref);
});

for (const failTerminalWrite of [false, true]) test(`native side ref publication failure keeps text and visible terminal error${failTerminalWrite ? " even when error save fails" : ""}`, { timeout: 15_000 }, async (t) => {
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
	const request = { anchor, text: "Explain this", quotes: [], requestId: "first-side-request" };
	const response = await first.ask(chat.id, request);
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
	assert.deepEqual(first.list(chat.id)!.threads, [completed], "same-service list preserves the known failure");
	assert.deepEqual(doneFrom(await first.watch(chat.id, completed.id).text()), completed, "reattach preserves the known failure");
	assert.deepEqual(doneFrom(await (await first.ask(chat.id, request)).text()), completed, "idempotent ask preserves the known failure");
	// Use the route's actual GET with the projection bound to the fixture's live service.
	t.mock.method(sideChats, "projectThreads", first.projectThreads);
	const projected = await (await getChat(new Request(`http://localhost/api/chats/${chat.id}`), { params: Promise.resolve({ id: chat.id }) })).json();
	assert.deepEqual(projected.sideChats, [completed]);
	assert.deepEqual(first.snapshot(chat.id), raw.sideChats, "the live delivery snapshot stays canonical");
	assert.deepEqual(chatStore.getChat(chat.id), raw, "public projection does not rewrite the record");
	if (failTerminalWrite) {
		assert.deepEqual(first.projectThreads({ ...raw, id: "another-chat" }), raw.sideChats, "a matching thread and answer in another chat cannot inherit the notice");
		assert.deepEqual(first.setOpen(chat.id, completed.id, false), { ...completed, open: false });
		assert.deepEqual(first.setOpen(chat.id, completed.id, true), completed, "open state changes preserve the exact attempt");
		assert.deepEqual(chatStore.getChat(chat.id), raw, "open-state writes never persist the projected error");
	}
	const restarted = service();
	assert.deepEqual(restarted.list(chat.id)!.threads, raw.sideChats, "reads reflect saved failure only; a missing ref alone proves nothing about the old reply");
	assert.deepEqual(doneFrom(await restarted.watch(chat.id, completed.id).text()).messages, raw.sideChats![0]!.messages);
	assert.deepEqual(restarted.snapshot(chat.id), raw.sideChats, "delivery snapshot is canonical");
	assert.deepEqual(chatStore.getChat(chat.id), raw, "restart reads never modify history");
	const next = doneFrom(await (await restarted.ask(chat.id, { threadId: completed.id, text: "Continue with this question", quotes: [] })).text());
	assert.deepEqual(next.messages.slice(0, -2), raw.sideChats![0]!.messages);
	assert.equal(next.messages.at(-1)?.error, undefined);
	assert.deepEqual(first.list(chat.id)!.threads, [next], "superseding the tail retires the live notice");
	assert.deepEqual(first.projectThreads(raw), raw.sideChats, "a retired notice cannot be revived by the old occurrence");
});

test("retry of a live-only native side failure waits for the exact terminal status to persist", { timeout: 15_000 }, async () => {
	const { chat, anchor } = session();
	let failWrites = true;
	let launches = 0;
	const run = fixture();
	const first = service({ ...chatStore, saveSideAntigravityResume: (...args) => {
		if (failWrites && (args[3] || args[4])) throw new Error("fixture side settlement failure");
		chatStore.saveSideAntigravityResume(...args);
	} }, (...args) => { launches++; return run(...args); });
	const failed = doneFrom(await (await first.ask(chat.id, { anchor, text: "Explain this", quotes: [] })).text());
	const raw = chatStore.getChat(chat.id)!;
	const retry = { threadId: failed.id, text: "", quotes: [], retry: true, requestId: "retry-side-request" };
	const refused = await first.ask(chat.id, retry);
	assert.equal(refused.status, 503);
	assert.match((await refused.json()).error, /could not save/i);
	assert.equal(launches, 1, "no second CLI run until the old terminal status is canonical");
	assert.deepEqual(first.list(chat.id)!.threads, [failed], "a refused retry keeps the notice");
	assert.deepEqual(chatStore.getChat(chat.id), raw);
	failWrites = false;
	const retried = doneFrom(await (await first.ask(chat.id, retry)).text());
	assert.equal(launches, 2);
	assert.deepEqual(retried.messages.slice(0, -1), failed.messages, "retry keeps the original attempt and reuses the saved question");
	assert.equal(retried.messages.at(-1)?.error, undefined);
	assert.deepEqual(first.snapshot(chat.id), [retried]);
	assert(chatStore.getSideAntigravityResume(chat.id, failed.id), "retry publishes clean continuation authority");
});

for (const change of ["rewrite", "remove", "delete"] as const) test(`a live-only side failure is retired after ${change}`, { timeout: 15_000 }, async () => {
	const { chat, anchor } = session();
	const first = service({ ...chatStore, saveSideAntigravityResume: (...args) => {
		if (args[3] || args[4]) throw new Error("fixture side settlement failure");
		chatStore.saveSideAntigravityResume(...args);
	} });
	const failed = doneFrom(await (await first.ask(chat.id, { anchor, text: "Explain this", quotes: [] })).text());
	const raw = chatStore.getChat(chat.id)!;
	assert.deepEqual(first.list(chat.id)!.threads, [failed]);
	if (change === "delete") {
		assert(chatStore.deleteChat(chat.id));
		first.stopAll(chat.id); // production session deletion uses this cleanup
	} else {
		chatStore.updateSideChats(chat.id, threads => change === "remove" ? [] : threads.map(thread => ({
			...thread, messages: [...thread.messages.slice(0, -1), { ...thread.messages.at(-1)!, text: "Replacement with the same answer ID and timestamp" }],
		})));
		assert.deepEqual(first.list(chat.id)!.threads, chatStore.getChat(chat.id)!.sideChats ?? []);
	}
	assert.deepEqual(first.projectThreads(raw), raw.sideChats, "observed replacement or removal discards the notice");
});

test("cold metadata and missing refs do not change the side answer in public reads",  { timeout: 15_000 }, async () => {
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
	assert.deepEqual(sideChats.list(chat.id)!.threads, raw.sideChats);
	assert.deepEqual(chatStore.getChat(chat.id), raw);
	setAntigravityModels([engine.model]);
	assert.equal(sideChats.list(chat.id)!.threads[0]!.messages.at(-1)?.error, undefined);
	chatStore.saveSideAntigravityResume(chat.id, completed, ref);
	const stale = chatStore.getChat(chat.id)!;
	const projected = (await (await getChat(new Request(`http://localhost/api/chats/${chat.id}`), { params: Promise.resolve({ id: chat.id }) })).json()).sideChats[0];
	assert.deepEqual(projected, stale.sideChats![0]);
	assert(!JSON.stringify(projected).includes("side-fixture-private-session"));
	const learning = createPluginLearningData({ directory: scratch, chatStore, graphStore, coverage, isBusy: () => false, isCompacting: () => false, readMetadata: () => null, projectSideThreads: sideChats.projectThreads });
	assert.deepEqual(learning.getSession(chat.id)!.sideChats, stale.sideChats);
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
	assert.equal(sideChats.list(chat.id)!.threads[0]!.messages.at(-1)?.error, undefined);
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

test("only a new valid side ask interrupts an Antigravity usage check", async (t) => {
	const { chat, anchor } = session();
	// Select Antigravity for side asks without allowing the production service to launch its CLI.
	settingsStore.writeSettings({
		version: 1,
		antigravity: { enabled: false },
		agent: { models: { sideQuestion: { model: { provider: "antigravity", id: engine.model.id } } } },
	});
	const thread = newSideThread(anchor);
	const question = newSideQuestion("Explain this", []);
	thread.messages = [question, { id: "saved-answer", role: "assistant", text: "Saved answer", at: question.at }];
	chatStore.updateSideChats(chat.id, () => [thread]);
	const quote = serializeCitation({
		version: 1, chatId: chat.id, messageId: "missing-source", text: anchor.blockText,
		start: 0, end: anchor.blockText.length, prefix: "", suffix: "",
	});

	const usage = reserveAntigravityUsage();
	assert.ok(usage);
	t.after(usage.release);
	const ask = (input: object) => sideChats.ask(chat.id, parseSideAskInput({ threadId: thread.id, ...input }));
	const duplicate = await ask({ text: question.text, requestId: question.id });
	assert.equal(duplicate.status, 200);
	assert.deepEqual(doneFrom(await duplicate.text()), thread);
	assert.equal(usage.signal.aborted, false);
	const invalid = await ask({ text: "Why?", quotes: [anchor.blockText], quoteCitations: [quote] });
	assert.equal(invalid.status, 400);
	assert.equal(usage.signal.aborted, false);
	assert.equal((await ask({ retry: true })).status, 409);
	assert.equal(usage.signal.aborted, false);
	assert.deepEqual(chatStore.getChat(chat.id)!.sideChats, [thread]);

	assert.equal((await ask({ text: "A new question" })).status, 503, "the CLI is disabled");
	assert.equal(usage.signal.aborted, true, "valid input takes priority before catalogue discovery");
});
