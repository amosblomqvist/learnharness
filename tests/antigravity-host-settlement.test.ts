import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Agent } from "@earendil-works/pi-agent-core";
import { createFauxCore, createProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { buildSubagentSteer } from "../src/core/contracts.ts";
import { subscribe } from "../src/core/events.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { AntigravityResumeReference } from "../src/core/antigravity-resume.ts";
import type { PluginQuestionSnapshot } from "../src/core/plugin-questions.ts";
import { withHeldChatRename } from "./helpers/held-chat-rename.ts";

const scratch = mkdtempSync(join(tmpdir(), "lh-agy-host-settlement-"));
const oldPath = process.env.PATH;
const path = join(scratch, "bin");
mkdirSync(path);
const log = join(scratch, "calls");
const promptLog = join(scratch, "prompts");
const retryFlag = join(scratch, "native-attempt-failed");
const latePoseText = "Pose with a late same-name tool announcement";
const oversizedPoseText = "Oversized required question details";
const script = join(scratch, "fixture.cjs");
writeFileSync(log, "");
writeFileSync(promptLog, "");
writeFileSync(script, `
const fs = require('node:fs');
const {randomUUID} = require('node:crypto');
const record = s => fs.appendFileSync(${JSON.stringify(log)}, s+'\\n');
if (process.argv.includes('--version')) { record('--version'); console.log('1.5.28'); process.exit(); }
const rl = require('node:readline').createInterface({input:process.stdin});
let server, sessionId, stoppingQuestion, permissionReply;
const send = obj => process.stdout.write(JSON.stringify(obj)+'\\n');
const update = update => send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update}});
const announceQuestion = (toolCallId, rawInput) => update({sessionUpdate:'tool_call',toolCallId,name:'mcp_learnharness_ask_user_question',status:'pending',rawInput});
const finishStoppingQuestion = () => {
 // Cancel is sent only after the MCP response finishes. Wait for the HTTP
 // result too, so no ordering between stdout/stdin and fetch is assumed.
 if (!stoppingQuestion?.cancelled || !stoppingQuestion.finish) return;
 const { args, finish } = stoppingQuestion;
 stoppingQuestion = undefined;
 record('fixture late second tool_call');
 announceQuestion('distinct-second-acp-call', args);
 finish();
};
rl.on('line', async line => {
 const {id,method,params,result} = JSON.parse(line);
 if (!method && id === 'original-question-permission') {
   permissionReply?.(result?.outcome?.optionId === 'allow');
   return;
 }
 record(method === 'session/new' && !params.mcpServers?.length ? 'catalog session/new' : method);
 const reply = result => send({jsonrpc:'2.0',id,result});
 if (method === 'initialize') reply({protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.28'},agentCapabilities:{promptCapabilities:{image:true},mcpCapabilities:{http:true},sessionCapabilities:{resume:{},close:{}}}});
 else if (method === 'session/new' || method === 'session/resume') {
   server = params.mcpServers?.[0];
   if (server) await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id:0,method:'tools/list',params:{}})});
   sessionId = method === 'session/resume' ? params.sessionId : 'fixture-session-' + randomUUID();
   reply({sessionId,configOptions:[{id:'model',type:'select',currentValue:'fixture-model',options:[{value:'fixture-model',name:'Fixture model'}]}]});
 } else if (method === 'session/prompt') {
   const prompt = JSON.stringify(params.prompt);
   fs.appendFileSync(${JSON.stringify(promptLog)}, prompt+'\\n');
   if (prompt.includes('Retriable fixture input') && !fs.existsSync(${JSON.stringify(retryFlag)})) {
     fs.writeFileSync(${JSON.stringify(retryFlag)}, '');
     process.exit(0);
   }
   if (prompt.includes('Retriable fixture input') || prompt.includes('Continuation fixture input')) {
     update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Continued native output'}});
     return reply({stopReason:'end_turn',usage:{inputTokens:4,outputTokens:2,totalTokens:6}});
   }
   if (prompt.includes('Silent empty') || prompt.includes('Silent thinking') || prompt.includes('Silent whitespace')) {
     // Vendor-native tool activity is not an actual authenticated LH call.
     update({sessionUpdate:'tool_call',toolCallId:'native-read',title:'Native read attempt',kind:'read',status:'failed'});
     if (prompt.includes('Silent thinking')) update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'Thinking without a learner reply'}});
     if (prompt.includes('Silent whitespace')) update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'   \\n  '}});
     return reply({stopReason:'end_turn',usage:{inputTokens:4,outputTokens:2,totalTokens:6}});
   }
   if (prompt.includes('Plain answer')) {
     update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Plain teacher output'}});
     return reply({stopReason:'end_turn',usage:{inputTokens:4,outputTokens:2,totalTokens:6}});
   }
   const args = {question:'What next?'};
   if (prompt.includes(${JSON.stringify(oversizedPoseText)})) args.details = 'x'.repeat(200_000);
   if (prompt.includes(${JSON.stringify(latePoseText)})) {
     stoppingQuestion = {args};
     announceQuestion('original-acp-call', args);
     // Await the permission reply on stdio before the HTTP execution. A
     // stdout write alone doesn't prove the host read the original announcement.
     const permitted = await new Promise(resolve => {
       permissionReply = resolve;
       send({jsonrpc:'2.0',id:'original-question-permission',method:'session/request_permission',params:{
         sessionId,toolCall:{toolCallId:'original-acp-call',name:'mcp_learnharness_ask_user_question'},
         options:[{kind:'allow_once',optionId:'allow'}]
       }});
     });
     permissionReply = undefined;
     if (!permitted) return reply({stopReason:'refusal'});
   }
   const response = await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'ask_user_question',arguments:args}})});
   const tool = (await response.json()).result;
   const finish = () => reply({stopReason:tool?.isError?'refusal':'cancelled',usage:{inputTokens:4,outputTokens:2,totalTokens:6}});
   if (stoppingQuestion && tool && !tool.isError) {
     stoppingQuestion.finish = finish;
     finishStoppingQuestion();
   } else finish();
 } else if (method === 'session/cancel' && stoppingQuestion) {
   stoppingQuestion.cancelled = true;
   finishStoppingQuestion();
 } else if (method === 'session/close') reply({});
});
`);
writeFileSync(join(path, "agy"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, { mode: 0o700 });
process.env.PATH = `${path}:${oldPath}`;
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = join(scratch, "auth.json");
writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => { process.env.PATH = oldPath; rmSync(scratch, { recursive: true, force: true }); });

const { settingsStore } = await import("../src/store/settings.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { deliverJobResult, discardChatDeliveries, registerLiveAgent, unregisterLiveAgent } = await import("../src/server/jobs.ts");
const { clearTurnFailure, runningTurn, turnFailure } = await import("../src/server/turn-runs.ts");
const { danglingQuestionOf, pendingQuestionOf, activeProblemOf, newUserMessage, newAnswerResult, newProblemDismissedMarker, pendingPluginQuestionOf, pluginQuestionCallsOf, PRACTICE_PROBLEM_TOOL } = await import("../src/core/native-messages.ts");
const { newSideThread, newSideQuestion, sideChatLessonDocument, sideConversationEntries } = await import("../src/core/side-chat.ts");
const { projectView } = await import("../src/core/view.ts");
const { createPluginLearningData } = await import("../src/server/plugin-learning.ts");
const { stores: { coverage, graphStore } } = await import("../src/server/stores.ts");
const { closeLiveAcpSession } = await import("../src/agent/antigravity/acp-agent.ts");
const { antigravityModels, setAntigravityModels } = await import("../src/agent/antigravity/catalog.ts");
const { refreshAntigravityCatalog } = await import("../src/server/antigravity-config.ts");
const { POST: postChat } = await import("../app/api/chat/route.ts");
const { POST: postSteer } = await import("../app/api/chats/[id]/steer/route.ts");
const { GET: getChat } = await import("../app/api/chats/[id]/route.ts");
const { GET: listChats } = await import("../app/api/chats/route.ts");
const { projectNativePoseMessages } = await import("../src/server/antigravity-pose.ts");
const { newCompactionMarker } = await import("../src/core/compaction.ts");
const { piModels } = await import("../src/agent/models.ts");
settingsStore.writeSettings({ version: 1, antigravity: { enabled: true } });

function newSession(kind?: "practice") {
 const chat = chatStore.createChat("Native host fixture", kind);
 chatStore.saveSettings(chat.id, { model: { provider: "antigravity", id: "fixture-model" }, thinkingLevel: "off" });
 return chat;
}
async function runInput(id: string, input: Parameters<typeof handleChatInput>[1]) {
 const accepted = await handleChatInput(id, input);
 assert.equal(accepted.status, 200, await accepted.text());
 const handle = runningTurn(id);
 assert(handle, "actual server owns the turn");
 return new Response(handle.subscribe()).text();
}
for (const siblingAnswer of [false, true]) test(`native main POST refuses a held write-ahead rename for ${siblingAnswer ? "a partial sibling answer" : "new input"}`, { timeout: 15_000 }, async (t) => {
 const chat = newSession();
 const prior = newUserMessage("Base input");
 const input = siblingAnswer ? questionAnswer("first") : { type: "text" as const, text: "Plain answer after a held rename" };
 const messages = siblingAnswer ? [prior, {
   ...fauxAssistantMessage([
     fauxToolCall("ask_user_question", { question: "What next?" }, { id: "first" }),
     fauxToolCall("ask_user_question", { question: "One more question?" }, { id: "second" }),
   ], { stopReason: "toolUse" }), id: "sibling-pose",
 }] : [prior];
 chatStore.saveMessages(chat.id, messages);
 const thread = newSideThread({ messageId: prior.id, partId: "base", blockIndex: 0, blockText: "Base input" });
 thread.messages.push(newSideQuestion("Prior side question", []));
 chatStore.updateSideChats(chat.id, () => [thread]);
 const reference = { sessionId: "fixture-side", messageCount: 1, fingerprint: "a".repeat(64) };
 chatStore.saveSideAntigravityResume(chat.id, thread, undefined, reference);
 const file = join(scratch, "chats", `${chat.id}.json`);
 const before = readFileSync(file, "utf8");
 const priorPrompts = readFileSync(promptLog, "utf8");
 const save = chatStore.saveMessages;
 let writeAhead = true;
 t.mock.method(chatStore, "saveMessages", (...args: Parameters<typeof save>) => {
   if (args[0] !== chat.id || !writeAhead) return save(...args);
   writeAhead = false;
   return withHeldChatRename(file, () => save(...args));
 });
 const response = await postChat(new Request("http://localhost/api/chat", {
   method: "POST", body: JSON.stringify({ chatId: chat.id, input }),
 }));
 const handle = runningTurn(chat.id);
 if (handle) await new Response(handle.subscribe()).text(); // drain on regression, too
 assert.equal(response.status, 500, await response.text());
 assert.equal(writeAhead, false, "the write-ahead attempted to save");
 assert.equal(readFileSync(file, "utf8"), before, "no input, output or reference change reached disk");
 assert.equal(readFileSync(promptLog, "utf8"), priorPrompts, "no native prompt was sent");
 assert.deepEqual(chatStore.getSideAntigravityResume(chat.id, thread.id), reference);
});

function pose(id: string, text = "Start") {
 return runInput(id, { type: "text", text });
}

const nativeSettings = { model: { provider: "antigravity", id: "fixture-model" }, thinkingLevel: "off" } as const;
const continueText = "Continuation fixture input";
const failedInput = "Retriable fixture input";

async function continueWithNative(id: string, input: Parameters<typeof handleChatInput>[1] = { type: "text", text: continueText }, expectedInput = continueText) {
 const before = readFileSync(promptLog, "utf8").length;
 const wire = await runInput(id, input);
 assert.match(wire, /Continued native output/);
 const sent = readFileSync(promptLog, "utf8").slice(before).trim().split("\n");
 assert.equal(sent.length, 1, "exactly one native prompt for this accepted input");
 assert(sent[0]!.includes(expectedInput));
 const saved = chatStore.getChat(id)!;
 const last = saved.messages.at(-1);
 assert(last?.role === "assistant" && last.stopReason === "stop");
 assert(last.content.some(block => block.type === "text" && block.text === "Continued native output"));
 assert(saved.antigravityResume, "settled continuation publishes its private ref");
 return saved;
}

async function coldNativeRead(id: string) {
 // Simulate process restart at the state boundaries the route reads. The
 // previous ACP child is already disposed, and the chat store reads disk.
 await closeLiveAcpSession(id);
 clearTurnFailure(id);
 settingsStore.writeSettings({ version: 1, antigravity: { enabled: false } });
 await refreshAntigravityCatalog();
 settingsStore.writeSettings({ version: 1, antigravity: { enabled: true } });
}

function questionAnswer(toolCallId: string, text = continueText): Parameters<typeof handleChatInput>[1] {
 return { type: "answer", toolCallId, answer: { kind: "ask", questionText: "What next?", dontKnow: false, answers: [], text, answeredAt: new Date().toISOString() } };
}

async function runOtherModel(id: string, previousRef?: AntigravityResumeReference) {
 const faux = createFauxCore({});
 const provider = "continuation-fixture";
 const model = { ...faux.getModel(), provider, id: "offline" };
 faux.setResponses([fauxAssistantMessage("Other provider’s real saved output")]);
 piModels().setProvider(createProvider({ id: provider, models: [model], auth: { apiKey: { name: "offline", resolve: async () => ({ auth: {} }) } }, api: { stream: faux.streamSimple, streamSimple: faux.streamSimple } }));
 chatStore.saveSettings(id, { model: { provider, id: model.id }, thinkingLevel: "off" });
 assert.deepEqual(chatStore.getChat(id)!.antigravityResume, previousRef, "switching providers preserves the original reference");
 await pose(id, "Other provider’s learner input");
 const saved = chatStore.getChat(id)!;
 assert.deepEqual(saved.antigravityResume, previousRef, "another provider's append-only turn preserves the original reference");
 const last = saved.messages.at(-1);
 assert(last?.role === "assistant" && last.stopReason === "stop");
 assert(last.content.some(block => block.type === "text" && block.text === "Other provider’s real saved output"));
}

for (const initialNative of [false, true]) test(initialNative ? "a native chat continues after switching away, taking a turn, and switching back" : "Antigravity continues a chat started by a different provider", { timeout: 20_000 }, async () => {
 const chat = newSession();
 try {
   if (initialNative) assert.match(await pose(chat.id, "Plain answer before switching"), /Plain teacher output/);
   const originalRef = chatStore.getChat(chat.id)!.antigravityResume;
   assert.equal(!!originalRef, initialNative);
   await runOtherModel(chat.id, originalRef);
   const prior = chatStore.getChat(chat.id)!.messages;
   chatStore.saveSettings(chat.id, nativeSettings);
   assert.deepEqual(chatStore.getChat(chat.id)!.antigravityResume, originalRef);
   const beforeCalls = readFileSync(log, "utf8").length;
   const beforePrompt = readFileSync(promptLog, "utf8").length;
   const saved = await continueWithNative(chat.id);
   const methods = readFileSync(log, "utf8").slice(beforeCalls).split("\n").filter(method => method === "session/new" || method === "session/resume" || method === "session/prompt");
   assert.deepEqual(methods, [initialNative ? "session/resume" : "session/new", "session/prompt"]);
   const prompt = readFileSync(promptLog, "utf8").slice(beforePrompt);
   assert.match(prompt, /Other provider’s learner input/);
   assert.match(prompt, /Other provider’s real saved output/);
   assert.doesNotMatch(prompt, /Plain answer before switching|Plain teacher output/, "do not replay the native prefix already loaded by session/resume");
   assert.equal(prompt.split(continueText).length - 1, 1, "the latest input occurs exactly once");
   assert.deepEqual(saved.messages.slice(0, prior.length), prior, "previous providers’ record stays untouched");
 } finally { await closeLiveAcpSession(chat.id); }
});

for (const change of ["edit", "compaction"] as const) test(`Antigravity continues after saved ${change} invalidates the prior prefix`, { timeout: 20_000 }, async () => {
 const chat = newSession();
 try {
   assert.match(await pose(chat.id, "Plain answer one"), /Plain teacher output/);
   assert.match(await pose(chat.id, "Plain answer two"), /Plain teacher output/);
   const saved = chatStore.getChat(chat.id)!;
   assert(saved.antigravityResume);
   const prior = [...saved.messages];
   if (change === "edit") {
     assert.equal(prior[0]?.role, "user");
     prior[0] = { ...prior[0], content: "Edited original learner text" };
   } else {
     prior.push(newCompactionMarker("Persisted compaction summary", { firstKeptMessageId: prior[2]!.id, tokensBefore: 90000, at: new Date().toISOString() }));
   }
   chatStore.saveMessages(chat.id, prior);
   const continued = await continueWithNative(chat.id);
   assert.deepEqual(continued.messages.slice(0, prior.length), prior);
 } finally { await closeLiveAcpSession(chat.id); }
});

test("fresh main continuation defers unbudgeted optional side exchanges without losing them", { timeout: 20_000 }, async () => {
 const chat = newSession();
 try {
   await pose(chat.id, "Plain answer");
   const reply = chatStore.getChat(chat.id)!.messages.at(-1)!;
   const thread = newSideThread({ messageId: reply.id, partId: `${reply.id}-t0`, blockIndex: 0, blockText: "Plain teacher output" });
   thread.messages.push(newSideQuestion("Deferred side reference", []));
   chatStore.updateSideChats(chat.id, () => [thread]);
   chatStore.saveAntigravityResume(chat.id);
   assert.equal(sideConversationEntries(chatStore.getChat(chat.id)!).length, 1);
   const beforePrompt = readFileSync(promptLog, "utf8").length;
   const saved = await continueWithNative(chat.id);
   assert.doesNotMatch(readFileSync(promptLog, "utf8").slice(beforePrompt), /Deferred side reference/);
   assert.equal(sideConversationEntries(saved).length, 1, "without a synchronized native capacity report the exchange stays pending");
 } finally { await closeLiveAcpSession(chat.id); }
});

test("a main turn settles against its admitted AGY engine even if the picker changes before publication", { timeout: 20_000 }, async () => {
 const chat = newSession();
 const save = chatStore.saveMessages;
 const switchTo = { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "off" } as const;
 chatStore.saveMessages = (id, messages) => {
   save(id, messages);
   if (id === chat.id && messages.some(message => message.role === "assistant")) chatStore.saveSettings(id, switchTo);
 };
 try {
   const wire = await pose(chat.id, "Plain answer");
   assert.match(wire, /Plain teacher output/);
   assert.doesNotMatch(wire, /cannot be safely resumed/);
   const saved = chatStore.getChat(chat.id)!;
   assert.deepEqual(saved.settings, switchTo);
   assert(saved.antigravityResume);
   assert.equal(turnFailure(chat.id), undefined);
 } finally { chatStore.saveMessages = save; await closeLiveAcpSession(chat.id); }
});

test("no automatic fresh fallback after a native prompt is dispatched; an explicit Retry can continue", { timeout: 20_000 }, async () => {
 const chat = newSession();
 try {
   assert.match(await pose(chat.id, "Plain answer"), /Plain teacher output/);
   const before = readFileSync(log, "utf8").length;
   await pose(chat.id, failedInput);
   const attempts = readFileSync(log, "utf8").slice(before).trim().split("\n");
   assert.equal(attempts.filter(method => method === "session/prompt").length, 1);
   assert.equal(attempts.filter(method => method === "session/new" || method === "session/resume").length, 1);
   const failed = chatStore.getChat(chat.id)!;
   assert(failed.messages.some(message => message.role === "assistant" && message.stopReason === "error"));
   const continued = await continueWithNative(chat.id, { type: "retry" }, failedInput);
   assert.deepEqual(continued.messages.slice(0, failed.messages.length), failed.messages, "the failed attempt remains on disk");
 } finally { await closeLiveAcpSession(chat.id); }
});

for (const oversized of [false, true]) test(oversized
 ? "fresh lesson replay refuses an oversized parked steer without consuming it or the saved answer"
 : "fresh lesson replay delivers the answer and an already accepted parked steer exactly once", { timeout: 20_000 }, async (t) => {
 const chat = newSession();
 const call = fauxToolCall("ask_user_question", { question: "Bound question for parked steer fixture" }, { id: "parked-fixture-call" });
 const posed = { ...fauxAssistantMessage([call], { stopReason: "toolUse" }), id: "parked-fixture-pose" };
 // Each input would fit by itself. A background wake must not send the
 // steer with the (now historical) answer dropped to make room.
 const input = { type: "steer", id: "parked-fixture-input", text: "Parked learner steer" + (oversized ? "答".repeat(40_000) : "") };
 const answerText = continueText + (oversized ? "x".repeat(90_000) : "");
 const faux = createFauxCore({});
 const priorAgent = new Agent({ initialState: { model: faux.getModel() }, streamFn: faux.streamSimple });
 const queueCompletion = (label: string) => {
   const job = jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: label });
   const result = { brief: label, sources: [] };
   jobStore.updateJob(job.id, { status: "done", result, activity: "finished", delivery: { kind: "result", status: "pending" } });
   const steer = buildSubagentSteer(job, result);
   return { job, steer, delivery: deliverJobResult(steer) };
 };
 let starts = 0;
 const unsubscribe = subscribe(event => { if (event.type === "turn-started" && event.chatId === chat.id) starts++; });
 try {
   // Model a steer accepted by the previous ordinary run but not delivered
   // before its stopping question. Only the canonical pose survives that run.
   registerLiveAgent(chat.id, priorAgent);
   const ack = await postSteer(new Request("http://localhost/api/chats/fixture/steer", { method: "POST", body: JSON.stringify({ input }) }), { params: Promise.resolve({ id: chat.id }) });
   assert.equal(ack.status, 200, await ack.text());
   const parked = priorAgent.peekQueuedMessages();
   assert.equal(parked.length, 1);
   unregisterLiveAgent(chat.id);
   priorAgent.clearSteeringQueue();
   chatStore.saveMessages(chat.id, [newUserMessage("Earlier learner input"), posed]);

   const completions = oversized ? [queueCompletion("Completed before the answer")] : [];
   const before = readFileSync(promptLog, "utf8").length;
   const wire = await runInput(chat.id, questionAnswer(call.id, answerText));
   const saved = chatStore.getChat(chat.id)!;
   const answers = saved.messages.filter(message => message.role === "toolResult" && message.toolCallId === call.id);
   assert.equal(answers.length, 1, "the learner's answer remains saved");
   assert(JSON.stringify(answers[0]).includes(answerText));
   const sent = readFileSync(promptLog, "utf8").slice(before);
   if (oversized) {
     assert.equal(sent, "", "no native prompt was sent");
     const notice = "This lesson's pending input is too large for Antigravity to resume. Switch this lesson to another provider to continue.";
     assert(wire.includes(notice));

     const save = chatStore.saveMessages;
     const file = join(scratch, "chats", `${chat.id}.json`);
     const held = t.mock.method(chatStore, "saveMessages", (...args: Parameters<typeof save>) =>
       args[0] === chat.id ? withHeldChatRename(file, () => save(...args)) : save(...args));
     try {
       const failed = await handleChatInput(chat.id, { type: "text", text: "Refused explicit write-ahead" });
       assert.equal(failed.status, 500);
       assert.match(await failed.text(), /Your input could not be saved/);
     } finally { held.mock.restore(); }
     assert.deepEqual(chatStore.getChat(chat.id)!.messages, saved.messages, "a reservation is not an admitted explicit turn");

     completions.push(queueCompletion("Completed after the refused explicit write"));
     // Wait beyond the idle pump's poll + grace window for real job delivery.
     await delay(1_500);
     assert.equal(starts, 2, "only the two explicit reservations, no automatic wake");
     assert.equal(readFileSync(promptLog, "utf8").slice(before), "", "no delayed native prompt was sent");
     const raced = await handleChatInput(chat.id, { type: "steers", steers: completions.map(entry => entry.steer) });
     assert.equal(raced.status, 403, "a wake already entering the handler also stays pending");
     const continued = await handleChatInput(chat.id, { type: "continue" });
     assert.equal(continued.status, 403, "an automatic Continue from an older client snapshot is not explicit input");
     assert.equal(await continued.text(), notice);
     assert.deepEqual(chatStore.getChat(chat.id)!.messages, saved.messages);
     assert(!saved.messages.some(message => message.id === input.id));
     for (const { job } of completions) assert.equal(jobStore.getJob(job.id)?.delivery?.status, "pending");
     await runOtherModel(chat.id);
     await Promise.all(completions.map(entry => entry.delivery));
     const recovered = chatStore.getChat(chat.id)!.messages;
     assert.deepEqual(recovered.slice(0, saved.messages.length), saved.messages);
     assert.deepEqual(recovered.filter(message => message.id === input.id), parked, "an explicit switch delivers the identical parked input once");
     for (const { job, steer } of completions) {
       assert.equal(recovered.filter(message => message.id === steer.id).length, 1);
       assert.equal(jobStore.getJob(job.id)?.delivery?.status, "delivered");
     }
     assert.equal(starts, 3, "recovery added only the explicit learner turn");
   } else {
     registerLiveAgent(chat.id, priorAgent);
     assert.match(wire, /Continued native output/);
     assert.equal(sent.trim().split("\n").length, 1);
     assert.match(sent, /Bound question for parked steer fixture/);
     assert.equal(sent.split(continueText).length - 1, 1);
     assert.equal(sent.split(input.text).length - 1, 1);
     assert.equal(saved.messages.filter(message => message.id === input.id).length, 1);
     assert.deepEqual(priorAgent.peekQueuedMessages(), [], "delivered input is not parked again");
   }
 } finally {
   unsubscribe();
   unregisterLiveAgent(chat.id);
   discardChatDeliveries(chat.id);
   clearTurnFailure(chat.id);
   await closeLiveAcpSession(chat.id);
 }
});

test("fresh handoff keeps the entire answered sibling batch even if its assistant prose does not fit", { timeout: 20_000 }, async () => {
 const chat = newSession();
 const firstCall = fauxToolCall("ask_user_question", { question: "First sibling question" }, { id: "sibling-first" });
 const secondCall = fauxToolCall("ask_user_question", { question: "Second sibling question" }, { id: "sibling-second" });
 const firstResult = newAnswerResult(firstCall.id, firstCall.name, { kind: "ask", questionText: "First sibling question", dontKnow: false, answers: [], text: "Already saved sibling answer", answeredAt: new Date().toISOString() });
 const read = fauxToolCall("read", { path: "fixture.txt" }, { id: "sibling-read" });
 const readResult = { id: "read-result", role: "toolResult" as const, toolName: read.name, toolCallId: read.id, isError: false, content: [{ type: "text" as const, text: "Completed work from the same batch" }], timestamp: 0 };
 const unrelated = { ...readResult, id: "wrong-result", toolName: "different_tool", content: [{ type: "text" as const, text: "Unrelated result with the same ID" }] };
 const owner = { ...fauxAssistantMessage([read, firstCall, secondCall], { stopReason: "toolUse" }), id: "sibling-batch" };
 owner.content.unshift({ type: "text", text: "Oversized optional assistant prose ".repeat(9000) });
 try {
   const prior = [newUserMessage("Open two sibling questions"), owner, readResult, unrelated, firstResult];
   chatStore.saveMessages(chat.id, prior);
   const before = readFileSync(promptLog, "utf8").length;
   const continued = await continueWithNative(chat.id, questionAnswer(secondCall.id));
   const wire = readFileSync(promptLog, "utf8").slice(before);
   assert.match(wire, /Second sibling question/);
   assert.match(wire, /First sibling question/);
   assert.match(wire, /Already saved sibling answer/);
   assert.match(wire, /Completed work from the same batch/);
   assert.doesNotMatch(wire, /Oversized optional assistant prose|Unrelated result with the same ID/);
   assert.equal(wire.split(continueText).length - 1, 1);
   assert.deepEqual(continued.messages.slice(0, prior.length), prior);
   assert.equal(continued.messages.filter(message => message.role === "toolResult" && message.toolCallId === secondCall.id).length, 1);
 } finally { await closeLiveAcpSession(chat.id); }
});

test("a cold saved Antigravity question can be answered after losing its native reference", { timeout: 20_000 }, async () => {
 const chat = newSession();
 try {
   await pose(chat.id);
   const prior = chatStore.getChat(chat.id)!;
   const question = danglingQuestionOf(prior.messages);
   assert(question);
   assert(prior.antigravityResume);
   chatStore.saveAntigravityResume(chat.id);
   await coldNativeRead(chat.id);
   const publicChat = await (await getChat(new Request(`http://localhost/api/chats/${chat.id}`), { params: Promise.resolve({ id: chat.id }) })).json();
   assert.equal(danglingQuestionOf(publicChat.messages)?.toolCallId, question.toolCallId);
   const continued = await continueWithNative(chat.id, questionAnswer(question.toolCallId));
   assert.equal(continued.messages.filter(message => message.role === "toolResult" && message.toolCallId === question.toolCallId).length, 1);
 } finally { await closeLiveAcpSession(chat.id); }
});

for (const oversized of [false, true]) test(oversized
 ? "answer to a question recovered from an ambiguous late ACP call refuses an oversized required handoff"
 : "a question survives a different late ACP call with identical input, and is answered in a fresh session after reload", { timeout: 20_000 }, async () => {
 const chat = newSession();
 const read = async () => (await getChat(new Request(`http://localhost/api/chats/${chat.id}`), { params: Promise.resolve({ id: chat.id }) })).json();
 try {
   assert.match(await pose(chat.id, "Plain answer"), /Plain teacher output/);
   const old = chatStore.getChat(chat.id)!;
   assert(old.antigravityResume, "begin from a verified older native session");
   const beforePose = readFileSync(log, "utf8").length;
   const wire = await pose(chat.id, oversized ? `${latePoseText}: ${oversizedPoseText}` : latePoseText);
   assert.equal(wire.match(/unsynchronized|not synchronized|could not be saved/)?.[0], undefined, "the local question settles before answer admission");
   const poseMethods = readFileSync(log, "utf8").slice(beforePose).split("\n")
     .filter(method => ["session/new", "session/resume", "session/prompt", "session/cancel", "fixture late second tool_call", "session/close"].includes(method));
   assert.deepEqual(poseMethods, ["session/resume", "session/prompt", "session/cancel", "fixture late second tool_call", "session/close"]);
   const saved = chatStore.getChat(chat.id)!;
   assert.equal(saved.antigravityResume, undefined, "neither the old ref nor a new ref to that native session survives");
   const question = pendingQuestionOf(saved.messages);
   assert(question);
   assert.equal(question.tool, "ask_user_question");
   assert.deepEqual(question.input, oversized ? { question: "What next?", details: "x".repeat(200_000) } : { question: "What next?" });
   const appended = saved.messages.slice(old.messages.length);
   assert.equal(appended.filter(message => message.role === "assistant").length, 1, "only the executed call is saved");
   assert(!appended.some(message => message.role === "toolResult"), "an unanswered pose never stores a result");

   const beforeRead = readFileSync(promptLog, "utf8");
   const warm = await read();
   assert.deepEqual(pendingQuestionOf(warm.messages), question);
   assert.equal(warm.turnError ?? null, null);
   await coldNativeRead(chat.id);
   const cold = await read();
   assert.deepEqual(pendingQuestionOf(cold.messages), question, "canonical GET leaves this exact occurrence answerable after reload");
   assert.equal(cold.turnError ?? null, null);
   assert.deepEqual(chatStore.getChat(chat.id), saved);
   assert.equal(readFileSync(promptLog, "utf8"), beforeRead, "nothing was sent before an explicit answer");

   const answer = questionAnswer(question.toolCallId);
   assert(answer.type === "answer");
   answer.occurrence = { messageId: question.messageId, contentIndex: question.contentIndex, toolCallId: question.toolCallId, toolName: question.tool };
   const beforeAnswer = readFileSync(log, "utf8").length;
   let answered: NonNullable<ReturnType<typeof chatStore.getChat>>;
   if (oversized) {
     const refusal = await runInput(chat.id, answer);
     assert.match(refusal, /The required Antigravity handoff context does not fit or its pending input is no longer available\. Switch this lesson to another provider to continue\./);
     assert.equal(readFileSync(promptLog, "utf8"), beforeRead, "a required call cannot be trimmed to fit");
     answered = chatStore.getChat(chat.id)!;
     assert.equal(answered.antigravityResume, undefined);
   } else {
     answered = await continueWithNative(chat.id, answer);
     assert.notEqual(answered.antigravityResume!.sessionId, old.antigravityResume.sessionId, "the ref belongs to the fresh native session");
     const blocks = JSON.parse(readFileSync(promptLog, "utf8").slice(beforeRead.length).trim()) as { text?: string }[];
     const text = blocks.map(block => block.text ?? "").join("\n");
     const requiredCall = JSON.stringify({ type: "tool call", id: question.toolCallId, name: question.tool, arguments: question.input });
     assert.equal(text.split(requiredCall).length - 1, 1, "fresh handoff includes the exact saved call once");
     assert.match(text, /\[Tool result for ask_user_question\]/);
     assert.equal(text.split(continueText).length - 1, 1, "the learner's answer is current input, not a replayed attempt");
   }
   const answerMethods = readFileSync(log, "utf8").slice(beforeAnswer).split("\n")
     .filter(method => method === "session/new" || method === "session/resume" || method === "session/prompt");
   assert.deepEqual(answerMethods, oversized ? [] : ["session/new", "session/prompt"]);
   assert.deepEqual(answered.messages.slice(0, saved.messages.length), saved.messages, "the pose and prior history stay untouched");
   const results = answered.messages.filter(message => message.role === "toolResult" && message.toolCallId === question.toolCallId && message.toolName === question.tool);
   assert.equal(results.length, 1, "the exact learner result is durably saved once even when dispatch is refused");
   assert(JSON.stringify(results[0]).includes(continueText));
 } finally { await closeLiveAcpSession(chat.id); }
});

test("a held native settlement write still fails for a question with a late same-name tool announcement", { timeout: 20_000 }, async (t) => {
 const chat = newSession();
 const file = join(scratch, "chats", `${chat.id}.json`);
 const save = chatStore.saveMessages;
 let held = false;
 t.mock.method(chatStore, "saveMessages", (...args: Parameters<typeof save>) => {
   if (args[0] !== chat.id || held || !args[1].some(message => message.role === "assistant" &&
     message.content.some(block => block.type === "toolCall" && block.name === "ask_user_question"))) return save(...args);
   held = true;
   return withHeldChatRename(file, () => save(...args));
 });
 try {
   const before = readFileSync(log, "utf8").length;
   const wire = await pose(chat.id, latePoseText);
   assert.match(wire, /The reply could not be saved\./);
   assert(held, "the fixture refused the actual canonical pose write, not write-ahead input");
   assert.match(readFileSync(log, "utf8").slice(before), /^fixture late second tool_call$/m);
   assert.match(turnFailure(chat.id) ?? "", /The reply could not be saved\./);
   await coldNativeRead(chat.id);
   const publicChat = await (await getChat(new Request(`http://localhost/api/chats/${chat.id}`), { params: Promise.resolve({ id: chat.id }) })).json();
   assert.equal(pendingQuestionOf(publicChat.messages), null, "GET cannot authorize an answer to a pose that did not persist");
   const saved = chatStore.getChat(chat.id)!;
   assert.equal(saved.antigravityResume, undefined);
   assert(!saved.messages.some(message => message.role === "assistant"));
   assert(saved.messages.some(message => message.role === "user"), "write-ahead input remains saved");
 } finally { await closeLiveAcpSession(chat.id); }
});

for (const compacted of [false, true]) test(`explicit Continue sends its saved real learner result once${compacted ? " past a later compaction marker" : ""}`, { timeout: 20_000 }, async () => {
 const chat = newSession();
 try {
   await pose(chat.id);
   const prior = chatStore.getChat(chat.id)!;
   const question = danglingQuestionOf(prior.messages);
   assert(question);
   const answer = questionAnswer(question.toolCallId);
   assert(answer.type === "answer");
   const awaitingReaction = [...prior.messages, newAnswerResult(question.toolCallId, question.tool, answer.answer)];
   if (compacted) {
     awaitingReaction.unshift(newUserMessage("Never repeat this compacted source passage"));
     awaitingReaction.push(newCompactionMarker("Summary retained during explicit Continue", { firstKeptMessageId: prior.messages[0]!.id, tokensBefore: 90000, at: new Date().toISOString() }));
   }
   chatStore.saveMessages(chat.id, awaitingReaction);
   chatStore.saveAntigravityResume(chat.id);
   const beforePrompt = readFileSync(promptLog, "utf8").length;
   const saved = await continueWithNative(chat.id, { type: "continue" });
   const blocks = JSON.parse(readFileSync(promptLog, "utf8").slice(beforePrompt).trim()) as { text?: string }[];
   const prompt = blocks.map(block => block.text ?? "").join("\n");
   assert.match(prompt, /"type":"tool call","id":"[^"]+","name":"ask_user_question"/);
   if (compacted) {
     assert.equal(prompt.split("Summary retained during explicit Continue").length - 1, 1);
     assert.doesNotMatch(prompt, /Never repeat this compacted source passage/);
   }
   assert.equal(prompt.split(continueText).length - 1, 1);
   assert.deepEqual(saved.messages.slice(0, awaitingReaction.length), awaitingReaction);
 } finally { await closeLiveAcpSession(chat.id); }
});

test("a native question settlement double failure stays visible live but the canonical pose can continue cold", { timeout: 20_000 }, async () => {
 const chat = newSession();
 const saveRef = chatStore.saveAntigravityResume;
 const saveMessages = chatStore.saveMessages;
 let refusedErrorWrite = false;
 chatStore.saveAntigravityResume = (id, ref) => {
   if (id === chat.id && ref) throw new Error("fixture failed reference write");
   saveRef(id, ref);
 };
 chatStore.saveMessages = (id, messages) => {
   if (id === chat.id && messages.some(m => m.role === "assistant" && m.stopReason === "error")) {
     refusedErrorWrite = true;
     throw new Error("fixture failed terminal write");
   }
   saveMessages(id, messages);
 };
 const read = async () => (await getChat(new Request(`http://localhost/api/chats/${chat.id}`), { params: Promise.resolve({ id: chat.id }) })).json();
 try {
   try {
     assert.match(await pose(chat.id), /native continuation is not synchronized/);
     assert(refusedErrorWrite);
     assert.match((await read()).turnError, /native continuation is not synchronized/);
   } finally {
     chatStore.saveAntigravityResume = saveRef;
     chatStore.saveMessages = saveMessages;
   }
   const saved = chatStore.getChat(chat.id)!;
   const question = danglingQuestionOf(saved.messages);
   assert(question);
   const live = await read();
   assert.equal(danglingQuestionOf(live.messages), null, "the known failed occurrence is unavailable while the process still knows of the failure");
   assert.equal(saved.antigravityResume, undefined);
   assert.equal(saved.messages.some(m => m.role === "assistant" && m.stopReason === "error"), false);
   assert.equal(saved.messages.some(m => m.role === "toolResult"), false, "settlement does not fabricate a learner result");
   await coldNativeRead(chat.id);
   const cold = await read();
   assert.equal(danglingQuestionOf(cold.messages)?.toolCallId, question.toolCallId);
   assert.equal(cold.turnError ?? null, null);
   const before = readFileSync(log, "utf8").length;
   const continued = await continueWithNative(chat.id, questionAnswer(question.toolCallId));
   assert.doesNotMatch(readFileSync(log, "utf8").slice(before), /^session\/resume$/m, "must not load the failed native session");
   assert.equal(continued.messages.filter(m => m.role === "toolResult" && m.toolCallId === question.toolCallId).length, 1);
 } finally { await closeLiveAcpSession(chat.id); }
});

test("losing native authority does not reopen a superseded question", { timeout: 20_000 }, async () => {
 const chat = newSession();
 try {
   await pose(chat.id);
   const first = danglingQuestionOf(chatStore.getChat(chat.id)!.messages);
   assert(first);
   await continueWithNative(chat.id, questionAnswer(first.toolCallId));
   await pose(chat.id, "Start a different pose");
   chatStore.saveAntigravityResume(chat.id);
   const saved = chatStore.getChat(chat.id)!;
   const current = danglingQuestionOf(saved.messages);
   assert(current);
   assert.notEqual(current.toolCallId, first.toolCallId);
   const publicChat = await (await getChat(new Request(`http://localhost/api/chats/${chat.id}`), { params: Promise.resolve({ id: chat.id }) })).json();
   assert.equal(danglingQuestionOf(publicChat.messages)?.toolCallId, current.toolCallId);
   const stale = await handleChatInput(chat.id, questionAnswer(first.toolCallId));
   assert.equal(stale.ok, false);
   assert.deepEqual(chatStore.getChat(chat.id), saved);
 } finally { await closeLiveAcpSession(chat.id); }
});

test("a copied native ref never loads another main chat’s native session", { timeout: 20_000 }, async () => {
 const source = newSession();
 const target = newSession();
 try {
   assert.match(await pose(source.id, "Plain answer"), /Plain teacher output/);
   const prior = chatStore.getChat(source.id)!;
   assert(prior.antigravityResume);
   chatStore.saveMessages(target.id, prior.messages);
   chatStore.saveAntigravityResume(target.id, prior.antigravityResume);
   const before = readFileSync(log, "utf8").length;
   try { await continueWithNative(target.id); }
   finally { assert.doesNotMatch(readFileSync(log, "utf8").slice(before), /^session\/resume$/m); }
   assert.deepEqual(chatStore.getChat(source.id), prior);
 } finally { await closeLiveAcpSession(source.id); await closeLiveAcpSession(target.id); }
});

for (const [text, kind] of [["Silent empty", undefined], ["Silent thinking", undefined], ["Silent whitespace", "practice"]] as const) test(`main native ${kind ?? "prober"} treats ${text} as a terminal reply error without native authority`, { timeout: 20_000 }, async () => {
 const chat = newSession(kind);
 try {
   // Begin with a proven visible response, then exercise a silent resumed
   // mutation. The old reference must not survive a dispatched native run.
   assert.match(await pose(chat.id, "Plain answer"), /Plain teacher output/);
   assert(chatStore.getChat(chat.id)!.antigravityResume);
   const wire = await pose(chat.id, text);
   assert.match(wire, /Antigravity ended the turn without a reply or question/);
   const saved = chatStore.getChat(chat.id)!;
   const latest = saved.messages.at(-1);
   assert(latest?.role === "assistant" && latest.stopReason === "error");
   assert.equal(latest.errorMessage, "Antigravity ended the turn without a reply or question");
   assert.equal(saved.antigravityResume, undefined);
   assert.equal(danglingQuestionOf(saved.messages), null);
   assert.equal(latest.content.some(block => block.type === "toolCall"), false);
   if (text === "Silent thinking") assert(latest.content.some(block => block.type === "thinking" && block.thinking.includes("Thinking without a learner reply")));
   assert.equal(saved.turns?.length, 2, "native usage remains accounted despite reply error");
   const publicChat = await (await getChat(new Request(`http://localhost/api/chats/${chat.id}`), { params: Promise.resolve({ id: chat.id }) })).json();
   assert.equal(publicChat.messages.at(-1).errorMessage, latest.errorMessage);
   assert.equal(publicChat.messages.at(-1).id, latest.id, "normal persisted error, not an unsynchronized pose marker");
 } finally { await closeLiveAcpSession(chat.id); }
});

test("a silent native answer turn keeps the submitted answer but clears continuation authority", { timeout: 20_000 }, async () => {
 const chat = newSession();
 try {
   await pose(chat.id);
   const prior = chatStore.getChat(chat.id)!;
   const question = danglingQuestionOf(prior.messages);
   assert(question);
   assert(prior.antigravityResume);
   const beforeAnswer = readFileSync(log, "utf8").length;
   const text = "Silent thinking";
   const accepted = await handleChatInput(chat.id, {
     type: "answer", toolCallId: question.toolCallId,
     answer: { kind: "ask", questionText: "What next?", dontKnow: false, answers: [], text, answeredAt: new Date().toISOString() },
   });
   assert.equal(accepted.status, 200, await accepted.text());
   const handle = runningTurn(chat.id);
   assert(handle);
   const wire = await new Response(handle.subscribe()).text();
   assert.match(wire, /Antigravity ended the turn without a reply or question/);
   const sessionCalls = readFileSync(log, "utf8").slice(beforeAnswer).split("\n")
     .filter(method => method === "session/new" || method === "session/resume" || method === "session/prompt");
   assert.deepEqual(sessionCalls, ["session/resume", "session/prompt"]);
   const saved = chatStore.getChat(chat.id)!;
   const latest = saved.messages.at(-1);
   assert(latest?.role === "assistant" && latest.stopReason === "error");
   assert.equal(latest.errorMessage, "Antigravity ended the turn without a reply or question");
   assert.equal(saved.antigravityResume, undefined);
   assert.equal(danglingQuestionOf(saved.messages), null);
   const results = saved.messages.filter(message => message.role === "toolResult" && message.toolCallId === question.toolCallId);
   assert.equal(results.length, 1);
   assert.match(JSON.stringify(results[0]), /Silent thinking/);
 } finally { await closeLiveAcpSession(chat.id); }
});

test("main native visible question and ordinary text still settle successfully", { timeout: 20_000 }, async () => {
 for (const text of ["Start", "Plain answer"]) {
   const chat = newSession();
   try {
     assert.doesNotMatch(await pose(chat.id, text), /Antigravity ended the turn without a reply or question/);
     const saved = chatStore.getChat(chat.id)!;
     assert(saved.antigravityResume);
     if (text === "Start") assert(danglingQuestionOf(saved.messages));
     else assert(saved.messages.some(message => message.role === "assistant" && message.content.some(block => block.type === "text" && block.text === "Plain teacher output")));
   } finally { await closeLiveAcpSession(chat.id); }
 }
});

for (const failTerminalWrite of [false, true]) test(`host settle fails after a real saved AGY question if its reference cannot be written${failTerminalWrite ? " (terminal save also fails)" : ""}`, { timeout: 20_000 }, async () => {
 const chat = newSession();
 const save = chatStore.saveAntigravityResume;
 const saveMessages = chatStore.saveMessages;
 if (failTerminalWrite) chatStore.saveMessages = (id, messages) => {
   if (id === chat.id && messages.some(message => message.role === "assistant" && message.id.startsWith("agy-unsynchronized-"))) throw new Error("fixture terminal write failure");
   saveMessages(id,messages);
 };
 let faulted = false;
 chatStore.saveAntigravityResume = (id, ref) => {
   if (id === chat.id && ref) {
     assert(danglingQuestionOf(chatStore.getChat(id)!.messages), "the historical pose was already durably saved before the ref write");
     faulted = true;
     throw new Error("fixture reference publication failure");
   }
   save(id, ref);
 };
 try {
   const wire = await pose(chat.id);
   assert(faulted);
   assert.match(wire, /native continuation is not synchronized/);
   assert.match(turnFailure(chat.id) ?? "", /native continuation is not synchronized/);
   const saved = chatStore.getChat(chat.id)!;
   assert(saved.messages.some(m => m.role === "assistant" && m.content.some(b => b.type === "toolCall" && b.name === "ask_user_question")));
   assert.equal(saved.antigravityResume, undefined);
   if (failTerminalWrite) {
     const pending = danglingQuestionOf(saved.messages);
     assert(pending,"terminal write failure leaves the raw historical pose intact");
     assert.equal(danglingQuestionOf(projectNativePoseMessages(saved)),null);
     const rejected = await handleChatInput(chat.id,{type:"answer",toolCallId:pending.toolCallId,answer:{} as never});
     assert.equal(rejected.status,409);
     assert.deepEqual(chatStore.getChat(chat.id),saved);
   } else assert.equal(danglingQuestionOf(saved.messages), null);
 } finally { chatStore.saveAntigravityResume = save; chatStore.saveMessages = saveMessages; await closeLiveAcpSession(chat.id); }
});

for (const failTerminalWrite of [false, true]) test(`ordinary native response is preserved but unsuccessful if the resumable reference write fails${failTerminalWrite ? " (terminal save also fails)" : ""}`, { timeout: 20_000 }, async () => {
 const chat = newSession();
 const save = chatStore.saveAntigravityResume;
 const saveMessages = chatStore.saveMessages;
 if (failTerminalWrite) chatStore.saveMessages = (id, messages) => {
   if (id === chat.id && messages.some(message => message.role === "assistant" && message.id.startsWith("agy-unsynchronized-"))) throw new Error("fixture terminal write failure");
   saveMessages(id,messages);
 };
 let faulted = false;
 chatStore.saveAntigravityResume = (id, ref) => {
   if (id === chat.id && ref) { faulted = true; throw new Error("fixture reference publication failure"); }
   save(id, ref);
 };
 try {
   const wire = await pose(chat.id, "Plain answer");
   assert(faulted);
   assert.match(wire, /native continuation is not synchronized/);
   const saved = chatStore.getChat(chat.id)!;
   assert(saved.messages.some(m => m.role === "assistant" && m.content.some(b => b.type === "text" && b.text === "Plain teacher output")));
   assert.equal(saved.antigravityResume, undefined);
   assert.equal(saved.messages.at(-1)?.role, "assistant");
   assert.match(turnFailure(chat.id) ?? "", /cannot be safely resumed/);
   const last = saved.messages.at(-1);
   assert.equal(last?.role === "assistant" && last.stopReason, failTerminalWrite ? "stop" : "error");
   const projected = projectNativePoseMessages(saved);
   const error = projected.at(-1);
   assert(error?.role === "assistant" && error.stopReason === "error");
   assert.match(error.errorMessage ?? "",/cannot be safely resumed/);
   assert.deepEqual(chatStore.getChat(chat.id),saved);
   await coldNativeRead(chat.id);
   assert.equal(projectNativePoseMessages(saved), saved.messages, "after restart only durable errors remain");
 } finally { chatStore.saveAntigravityResume = save; chatStore.saveMessages = saveMessages; await closeLiveAcpSession(chat.id); }
});

test("ordinary native read preserves canonical completed output even after dropping the reference", { timeout: 20_000 }, async () => {
 const chat = newSession();
 try {
   assert.doesNotMatch(await pose(chat.id,"Plain answer"),/cannot be safely resumed/);
   const saved = chatStore.getChat(chat.id)!;
   assert(saved.antigravityResume);
   assert.equal(projectNativePoseMessages(saved),saved.messages);
   chatStore.saveMessages(chat.id,[...saved.messages,newUserMessage("Unsubmitted local delta")]);
   const delta = chatStore.getChat(chat.id)!;
   assert.deepEqual(delta.antigravityResume,saved.antigravityResume);
   assert.equal(projectNativePoseMessages(delta),delta.messages);
   chatStore.saveAntigravityResume(chat.id);
   const stale = chatStore.getChat(chat.id)!;
   assert.equal(projectNativePoseMessages(stale),stale.messages,"a missing hint does not fail prior completed output");
 } finally { await closeLiveAcpSession(chat.id); }
});

test("warm, cold, and missing reference reads preserve the same canonical pending pose", { timeout: 20_000 }, async () => {
 const chat = newSession();
 try {
   const wire = await pose(chat.id);
   assert.doesNotMatch(wire, /native continuation is not synchronized/);
   const saved = chatStore.getChat(chat.id)!;
   const pending = danglingQuestionOf(saved.messages);
   assert(pending); assert(saved.antigravityResume);
   const req = new Request(`http://localhost/api/chats/${chat.id}`);
   const get = () => getChat(req,{params:Promise.resolve({id:chat.id})}).then(r => r.json());
   const list = async () => (await (await listChats()).json()).chats.find((c: {id:string}) => c.id === chat.id);
   assert(danglingQuestionOf((await get()).messages));
   assert.equal((await list()).pendingQuestion, true);
   const catalog = antigravityModels();
   const before = readFileSync(log,"utf8");
   setAntigravityModels([]);
   try {
     const cold = await get();
     assert.equal(danglingQuestionOf(cold.messages)?.toolCallId, pending.toolCallId);
     assert.deepEqual(cold.messages, saved.messages);
     assert.equal((await list()).pendingQuestion,true);
     assert.deepEqual(chatStore.getChat(chat.id),saved);
     assert.equal(readFileSync(log,"utf8"),before,"GET/list must not probe the CLI");
   } finally { setAntigravityModels(catalog); }
   assert.equal(danglingQuestionOf((await get()).messages)?.toolCallId,pending.toolCallId);
   // Drop ordinary process metadata without changing the chat's durable
   // reference; answer admission must hydrate the real catalog before proof.
   settingsStore.writeSettings({ version: 1, antigravity: { enabled: false } });
   await refreshAntigravityCatalog();
   settingsStore.writeSettings({ version: 1, antigravity: { enabled: true } });
   const beforeAnswer = readFileSync(log,"utf8");
   const accepted = await handleChatInput(chat.id,{type:"answer",toolCallId:pending.toolCallId,answer:{kind:"ask",questionText:"What next?",dontKnow:false,answers:[],text:"Go on",answeredAt:new Date().toISOString()}});
   assert.equal(accepted.status,200,await accepted.text());
   const handle = runningTurn(chat.id);
   assert(handle);
   const reaction = await new Response(handle.subscribe()).text();
   assert.doesNotMatch(reaction,/native continuation is not synchronized/);
   assert.match(readFileSync(log,"utf8").slice(beforeAnswer.length),/--version/,"admission refreshed the cold catalog");
   const next = danglingQuestionOf(chatStore.getChat(chat.id)!.messages);
   assert(next);
   chatStore.saveAntigravityResume(chat.id);
   const stale = chatStore.getChat(chat.id)!;
   assert.equal(danglingQuestionOf(projectNativePoseMessages(stale))?.toolCallId,next.toolCallId);
   assert.equal(danglingQuestionOf((await get()).messages)?.toolCallId,next.toolCallId);
   assert.equal((await list()).pendingQuestion,true);
   assert.deepEqual(chatStore.getChat(chat.id),stale,"public projection did not persist a fake error");
 } finally { await closeLiveAcpSession(chat.id); }
});

test("a lost native reference does not change plugin availability or a canonical practice pose", async () => {
 const chat = newSession();
 const learning = createPluginLearningData({ directory: scratch, chatStore, graphStore, coverage, isBusy: () => false, isCompacting: () => false, readMetadata: () => null });
 const get = () => getChat(new Request(`http://localhost/api/chats/${chat.id}`), {params:Promise.resolve({id:chat.id})}).then(r=>r.json());
 const list = async () => (await (await listChats()).json()).chats.find((c: {id:string}) => c.id === chat.id);
 const occurrence = { messageId: "plugin-pose", contentIndex: 0, toolCallId: "call", toolName: "custom_code" };
 const question: PluginQuestionSnapshot = {
   protocolVersion:2, requiresGrading:true, pluginId:"fixture", typeId:"code", label:"Code", variant:"teach", questionId:"question", contractVersion:1,
   occurrence, input:{type:"check",nodeId:"node",question:"Public code question",payload:{private:"SECRET-PAYLOAD"}},
   questionSchema:Type.Object({private:Type.String()}),answerSchema:Type.Object({private:Type.String()}),showThinking:true,requiresAnswerRefinement:false,
 };
 const nativeAssistant = (id:string, call: ReturnType<typeof fauxToolCall>) => ({...fauxAssistantMessage([call],{stopReason:"toolUse"}),id,provider:"antigravity",model:"fixture-model"}) as LhMessage;
 const q = {...nativeAssistant(occurrence.messageId,fauxToolCall(occurrence.toolName,{...question.input} as Parameters<typeof fauxToolCall>[1],{id:occurrence.toolCallId})),lhQuestions:{"0":question}} as LhMessage;
 chatStore.saveMessages(chat.id,[q]);
 const raw = chatStore.getChat(chat.id)!;
 assert(pendingPluginQuestionOf(raw.messages));
 const response = await get();
 const projected = response.messages;
 assert.equal(pendingPluginQuestionOf(projected)?.questionId,question.questionId);
 assert.deepEqual(response.pluginQuestionAvailability,{questionId:question.questionId,status:"unavailable"},"missing plugin not native authority is the reason to refuse answer");
 assert.equal(pluginQuestionCallsOf(projected)[0]?.status,"answerable");
 assert.equal(projectView(projected).flatMap(message=>message.parts).find(part=>part.pluginQuestion)?.state,"input-available");
 assert.equal(pendingPluginQuestionOf((await learning.getSession(chat.id))!.messages)?.questionId,question.questionId);
 assert.match(sideChatLessonDocument(projected),/OPEN question/);
 assert.doesNotMatch(sideChatLessonDocument(projected),/SECRET-PAYLOAD/);
 assert.deepEqual(chatStore.getChat(chat.id),raw,"GET plugin projection never fabricated cancellation or answer");
 const refused = await handleChatInput(chat.id,{type:"plugin-question-answer",questionId:question.questionId,occurrence,answer:{private:"answer"}});
 assert.equal(refused.status,400);
 assert.match(await refused.text(),/Question unavailable/);
 assert.deepEqual(chatStore.getChat(chat.id),raw);

 const problem = nativeAssistant("problem-pose",fauxToolCall(PRACTICE_PROBLEM_TOOL,{statement:"Practice statement",mode:"composition",modelSolution:"SECRET-SOLUTION"},{id:"problem-call"}));
 const ack = {id:"ack",role:"toolResult",toolCallId:"problem-call",toolName:PRACTICE_PROBLEM_TOOL,content:[],details:null,isError:false,timestamp:0} as LhMessage;
 chatStore.saveMessages(chat.id,[problem,ack]);
 const rawProblem = chatStore.getChat(chat.id)!;
 assert(activeProblemOf(rawProblem.messages));
 const projectedProblem = (await get()).messages;
 assert.equal(activeProblemOf(projectedProblem)?.toolCallId,"problem-call");
 assert.equal((await list()).pendingProblem,true);
 assert.equal(activeProblemOf((await learning.getSession(chat.id))!.messages)?.toolCallId,"problem-call");
 assert.equal((await learning.listSessions()).find(c=>c.id===chat.id)!.pendingProblem,true);
 assert.match(sideChatLessonDocument(projectedProblem),/OPEN problem/);
 assert.doesNotMatch(sideChatLessonDocument(projectedProblem),/SECRET-SOLUTION/);
 assert.deepEqual(chatStore.getChat(chat.id),rawProblem);
});

for (const dismissed of [false, true]) test(`practice continues fresh ${dismissed ? "after a silent dismissal" : "on the existing active problem"}`, { timeout: 20_000 }, async () => {
 const chat = newSession("practice");
 const statement = "Practice problem retained in canonical history";
 const problem = { ...fauxAssistantMessage([fauxToolCall(PRACTICE_PROBLEM_TOOL, { statement, mode: "composition", modelSolution: "Committed solution" }, { id: "practice-call" })], { stopReason: "toolUse" }), id: "practice-pose", provider: "antigravity", model: "fixture-model" } as LhMessage;
 const ack = { id: "practice-ack", role: "toolResult", toolCallId: "practice-call", toolName: PRACTICE_PROBLEM_TOOL, content: [], details: null, isError: false, timestamp: 0 } as LhMessage;
 try {
   const prior = [newUserMessage("Practice fixture setup"), problem, ack, ...(dismissed ? [newProblemDismissedMarker("practice-call")] : [])];
   chatStore.saveMessages(chat.id, prior);
   const beforePrompt = readFileSync(promptLog, "utf8").length;
   const saved = await continueWithNative(chat.id, dismissed ? { type: "text", text: continueText } : { type: "thinking", problemCallId: "practice-call", text: continueText });
   const prompt = readFileSync(promptLog, "utf8").slice(beforePrompt);
   assert.match(prompt, new RegExp(statement));
   assert.equal(prompt.split(continueText).length - 1, 1);
   assert.deepEqual(saved.messages.slice(0, prior.length), prior);
   assert.equal(activeProblemOf(saved.messages)?.toolCallId, dismissed ? undefined : "practice-call");
 } finally { await closeLiveAcpSession(chat.id); }
});
