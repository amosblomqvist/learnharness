import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PluginQuestionSnapshot } from "../src/core/plugin-questions.ts";

const scratch = mkdtempSync(join(tmpdir(), "lh-agy-host-settlement-"));
const oldPath = process.env.PATH;
const path = join(scratch, "bin");
mkdirSync(path);
const log = join(scratch, "calls");
const script = join(scratch, "fixture.cjs");
writeFileSync(log, "");
writeFileSync(script, `
const fs = require('node:fs');
const record = s => fs.appendFileSync(${JSON.stringify(log)}, s+'\\n');
if (process.argv.includes('--version')) { record('--version'); console.log('1.5.28'); process.exit(); }
const rl = require('node:readline').createInterface({input:process.stdin});
let server;
const send = obj => process.stdout.write(JSON.stringify(obj)+'\\n');
rl.on('line', async line => {
 const {id,method,params} = JSON.parse(line); record(method);
 const reply = result => send({jsonrpc:'2.0',id,result});
 if (method === 'initialize') reply({protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.28'},agentCapabilities:{promptCapabilities:{image:true},mcpCapabilities:{http:true},sessionCapabilities:{resume:{},close:{}}}});
 else if (method === 'session/new' || method === 'session/resume') {
   server = params.mcpServers?.[0];
   if (server) await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id:0,method:'tools/list',params:{}})});
   reply({sessionId:'fixture-session',configOptions:[{id:'model',type:'select',currentValue:'fixture-model',options:[{value:'fixture-model',name:'Fixture model'}]}]});
 } else if (method === 'session/prompt') {
   const prompt = JSON.stringify(params.prompt);
   if (prompt.includes('Silent empty') || prompt.includes('Silent thinking') || prompt.includes('Silent whitespace')) {
     // Vendor-native tool activity is not an actual authenticated LH call.
     send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'tool_call',toolCallId:'native-read',title:'Native read attempt',kind:'read',status:'failed'}}});
     if (prompt.includes('Silent thinking')) send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'Thinking without a learner reply'}}}});
     if (prompt.includes('Silent whitespace')) send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'   \\n  '}}}});
     return reply({stopReason:'end_turn',usage:{inputTokens:4,outputTokens:2,totalTokens:6}});
   }
   if (prompt.includes('Plain answer')) {
     send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Plain teacher output'}}}});
     return reply({stopReason:'end_turn',usage:{inputTokens:4,outputTokens:2,totalTokens:6}});
   }
   const response = await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'ask_user_question',arguments:{question:'What next?'}}})});
   const tool = (await response.json()).result;
   reply({stopReason:tool?.isError?'refusal':'cancelled',usage:{inputTokens:4,outputTokens:2,totalTokens:6}});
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
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { runningTurn, turnFailure } = await import("../src/server/turn-runs.ts");
const { danglingQuestionOf, activeProblemOf, newUserMessage, pendingPluginQuestionOf, pluginQuestionCallsOf, PRACTICE_PROBLEM_TOOL } = await import("../src/core/native-messages.ts");
const { sideChatLessonDocument } = await import("../src/core/side-chat.ts");
const { projectView } = await import("../src/core/view.ts");
const { createPluginLearningData } = await import("../src/server/plugin-learning.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { closeLiveAcpSession } = await import("../src/agent/antigravity/acp-agent.ts");
const { antigravityModels, setAntigravityModels } = await import("../src/agent/antigravity/catalog.ts");
const { refreshAntigravityCatalog } = await import("../src/server/antigravity-config.ts");
const { GET: getChat } = await import("../app/api/chats/[id]/route.ts");
const { GET: listChats } = await import("../app/api/chats/route.ts");
const { projectNativePoseMessages } = await import("../src/server/antigravity-pose.ts");
settingsStore.writeSettings({ version: 1, antigravity: { enabled: true } });

function newSession(kind?: "practice") {
 const chat = chatStore.createChat("Native host fixture", kind);
 chatStore.saveSettings(chat.id, { model: { provider: "antigravity", id: "fixture-model" }, thinkingLevel: "off" });
 return chat;
}
async function pose(id: string, text = "Start") {
 const accepted = await handleChatInput(id, { type: "text", text });
 assert.equal(accepted.status, 200, await accepted.text());
 const handle = runningTurn(id);
 assert(handle, "actual server owns the turn");
 return new Response(handle.subscribe()).text();
}

const unsupportedShebang = process.platform === "win32" && "POSIX #!/bin/sh agy fixture cannot run directly without a shell on Windows";

for (const [text, kind] of [["Silent empty", undefined], ["Silent thinking", undefined], ["Silent whitespace", "practice"]] as const) test(`main native ${kind ?? "prober"} treats ${text} as a terminal reply error without native authority`, { timeout: 20_000, skip: unsupportedShebang }, async () => {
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

test("a silent native answer turn keeps the submitted answer but clears continuation authority", { timeout: 20_000, skip: unsupportedShebang }, async () => {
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

test("main native visible question and ordinary text still settle successfully", { timeout: 20_000, skip: unsupportedShebang }, async () => {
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

for (const failTerminalWrite of [false, true]) test(`host settle fails after a real saved AGY question if its reference cannot be written${failTerminalWrite ? " (terminal save also fails)" : ""}`, { timeout: 20_000, skip: unsupportedShebang }, async () => {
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

for (const failTerminalWrite of [false, true]) test(`ordinary native response is preserved but unsuccessful if the resumable reference write fails${failTerminalWrite ? " (terminal save also fails)" : ""}`, { timeout: 20_000, skip: unsupportedShebang }, async () => {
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
 } finally { chatStore.saveAntigravityResume = save; chatStore.saveMessages = saveMessages; await closeLiveAcpSession(chat.id); }
});

test("ordinary native read verifies retained prefix with only a local write-ahead delta, and leaves other providers' history alone", { timeout: 20_000, skip: unsupportedShebang }, async () => {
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
   assert.notEqual(projectNativePoseMessages(stale),stale.messages);
   assert.equal(projectNativePoseMessages(stale,null),stale.messages,"another provider does not mask historical completed output");
 } finally { await closeLiveAcpSession(chat.id); }
});

test("warm valid pose, cold read, and invalidated authority use canonical read-only projection and admission", { timeout: 20_000, skip: unsupportedShebang }, async () => {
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
     assert.equal(danglingQuestionOf(cold.messages), null);
     assert.match(cold.messages.at(-1).errorMessage, /model metadata is not available yet/);
     assert.equal((await list()).pendingQuestion,false);
     assert.deepEqual(chatStore.getChat(chat.id),saved);
     assert.equal(readFileSync(log,"utf8"),before,"GET/list must not probe the CLI");
   } finally { setAntigravityModels(catalog); }
   assert(danglingQuestionOf((await get()).messages),"metadata hydration restores valid pose");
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
   assert.equal(danglingQuestionOf(projectNativePoseMessages(stale)),null);
   assert.equal(danglingQuestionOf((await get()).messages),null);
   assert.equal((await list()).pendingQuestion,false);
   assert.deepEqual(chatStore.getChat(chat.id),stale,"public projection did not persist a fake error");
   const rejected = await handleChatInput(chat.id,{type:"answer",toolCallId:next.toolCallId,answer:{} as never});
   assert.equal(rejected.status,409);
   assert.match(await rejected.text(),/native continuation is not synchronized/);
   assert.deepEqual(chatStore.getChat(chat.id),stale,"stale answer never reaches write-ahead or native admission");
 } finally { await closeLiveAcpSession(chat.id); }
});

test("invalid annotated questions and practice poses are historical, not answer authority, in projections", async () => {
 const chat = newSession();
 const learning = createPluginLearningData({ directory: scratch, chatStore, graphStore, isBusy: () => false, isCompacting: () => false, readMetadata: () => null });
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
 const projected = (await get()).messages;
 assert.equal(pendingPluginQuestionOf(projected),undefined);
 assert.equal(pluginQuestionCallsOf(projected)[0]?.status,"failed");
 assert.equal(projectView(projected).flatMap(message=>message.parts).find(part=>part.pluginQuestion)?.state,"output-error","historical card is unavailable, not still preparing");
 assert.equal(pendingPluginQuestionOf((await learning.getSession(chat.id))!.messages),undefined);
 assert.match(sideChatLessonDocument(projected),/UNAVAILABLE question.*native continuation is unavailable/);
 assert.doesNotMatch(sideChatLessonDocument(projected),/SECRET-PAYLOAD|OPEN question/);
 assert.deepEqual(chatStore.getChat(chat.id),raw,"GET plugin projection never fabricated cancellation or answer");
 const refused = await handleChatInput(chat.id,{type:"plugin-question-answer",questionId:question.questionId,occurrence,answer:{private:"answer"}});
 assert.equal(refused.status,409);
 assert.deepEqual(chatStore.getChat(chat.id),raw);

 const problem = nativeAssistant("problem-pose",fauxToolCall(PRACTICE_PROBLEM_TOOL,{statement:"Practice statement",mode:"composition",modelSolution:"SECRET-SOLUTION"},{id:"problem-call"}));
 const ack = {id:"ack",role:"toolResult",toolCallId:"problem-call",toolName:PRACTICE_PROBLEM_TOOL,content:[],details:null,isError:false,timestamp:0} as LhMessage;
 chatStore.saveMessages(chat.id,[problem,ack]);
 const rawProblem = chatStore.getChat(chat.id)!;
 assert(activeProblemOf(rawProblem.messages));
 const projectedProblem = (await get()).messages;
 assert.equal(activeProblemOf(projectedProblem),null);
 assert.equal((await list()).pendingProblem,false);
 assert.equal(activeProblemOf((await learning.getSession(chat.id))!.messages),null);
 assert.equal((await learning.listSessions()).find(c=>c.id===chat.id)!.pendingProblem,false);
 assert.match(sideChatLessonDocument(projectedProblem),/UNAVAILABLE problem.*native continuation is unavailable/);
 assert.doesNotMatch(sideChatLessonDocument(projectedProblem),/SECRET-SOLUTION|OPEN problem/);
 const rejected = await handleChatInput(chat.id,{type:"thinking",problemCallId:"problem-call",text:"Learner thinking"});
 assert.equal(rejected.status,409);
 assert.deepEqual(chatStore.getChat(chat.id),rawProblem);
});
