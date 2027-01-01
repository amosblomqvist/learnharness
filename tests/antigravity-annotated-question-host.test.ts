import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test, type TestContext } from "node:test";
import React from "react";
import { Type } from "typebox";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { definition as codingDefinition } from "../plugins/coding-questions/src/contract.ts";
import type { JobRecord } from "../src/core/contracts/jobs.ts";
import type { PluginBackgroundResult } from "../src/core/plugin-workers.ts";
import type { PluginBackendContext, PluginRecordBatch } from "../src/core/plugins.ts";
import type { PluginQuestionSnapshot } from "../src/core/plugin-questions.ts";
import type { AntigravityResumeReference } from "../src/core/antigravity-resume.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { ANTIGRAVITY_POSE_UNSYNCHRONIZED, antigravityPoseErrorId } from "../src/core/contracts/antigravity.ts";
import { withHeldChatRename } from "./helpers/held-chat-rename.ts";

// An actual Community registration, using the shipped Coding Questions
// schema. The grader returns a fixed observation, never executes code.
const root = mkdtempSync(join(tmpdir(), "lh-agy-annotated-host-"));
const oldPath = process.env.PATH;
const bin = join(root, "bin"), log = join(root, "calls.jsonl"), script = join(root, "fixture.cjs");
const setupGate = join(root, "hold-native-setup");
const joinedGate = join(root, "hold-joined-reply");
const workerGate = join(root, "hold-native-worker");
const practiceCloseGate = join(root, "hold-practice-close");
const expireResume = join(root, "expire-next-resume");
const pluginId = "annotated-question-fixture";
process.env.LH_DATA_DIR = join(root, "data");
process.env.LH_AUTH_FILE = join(root, "auth.json");
writeFileSync(process.env.LH_AUTH_FILE, "{}");
const dist = join(process.env.LH_DATA_DIR, "plugins", pluginId, "dist");
mkdirSync(dist, { recursive: true }); mkdirSync(bin);
writeFileSync(join(dist, "manifest.json"), JSON.stringify({ apiVersion: 1, id: pluginId, name: "Annotated question fixture", version: "1.0.0", minAppVersion: "0.4.1", backend: "backend.cjs" }));
writeFileSync(join(dist, "backend.cjs"), "exports.activate = ctx => ctx.handle('context', () => ctx);");
writeFileSync(log, "");
const codingInput = { type: "check", nodeId: "node", question: "Write a function", payload: { language: "JavaScript", starterCode: "function square(x) {}", modelSolution: "PRIVATE-COMMITTED-SOLUTION", tests: { program: "never-executed-fixture", args: [], code: "PRIVATE-TEST-RECIPE" } } };
const practicePoseText = "Pose the record-target practice fixture";
const practiceUntaggedPoseText = "Pose an untagged practice problem";
const practiceCloseFailureText = "Pose the practice fixture with an unconfirmed close";
const practiceSerializationText = "Pose the practice fixture after the serialization probe";
const practiceBoundSerializationText = `Bound: ${practiceSerializationText}`;
const practiceSerializationTool = "practice_serialization_probe";
const practiceConcludeText = "My answer to the record-target practice fixture";
const practiceFreeText = "Continue without the blocked practice fixture";
const practicePoseArgs = { statement: "Explain why two plus two is four.", mode: "recall", modelSolution: "It is the result of adding two pairs.", target: ["Addition facts"] };
const practiceAcceptedTarget = ["notebook:addition"];
const selectedUsagePoseText = "Pose the selected usage fixture";
const selectedUsageAttemptText = "Attempt for the selected usage fixture";
const selectedUsageCloseText = "Conclude the selected usage fixture";
const recoveryNativePoseText = "Pose the replacement built-in problem";
const recoveryNativeCloseText = "Try to conclude a built-in problem";
const recoveryNativeSolution = "The replacement native solution.";
writeFileSync(script, `
const fs = require('node:fs');
const record = value => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({pid:process.pid,...value})+'\\n');
if(process.argv.includes('--version')) {record({method:'--version'});console.log('1.5.28');process.exit();}
const rl = require('node:readline').createInterface({input:process.stdin});
const send = obj => process.stdout.write(JSON.stringify(obj)+'\\n');
let server, resumed, automaticPrompt, learnerPrompt, nextLearnerPrompt, refusePracticeClose;
const setupGate = ${JSON.stringify(setupGate)};
const joinedGate = ${JSON.stringify(joinedGate)};
const workerGate = ${JSON.stringify(workerGate)};
const sessionId = 'private-annotated-session';
const tool = async (name,args) => (await (await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})})).json()).result;
rl.on('line', async line => {
 const {id,method,params}=JSON.parse(line); record({method,...(method==='session/prompt'?{prompt:params.prompt}:{} )});
 const reply = result => send({jsonrpc:'2.0',id,result});
 if(method==='initialize') reply({protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.28'},agentCapabilities:{promptCapabilities:{image:true},mcpCapabilities:{http:true},sessionCapabilities:{resume:{},close:{}}}});
 else if(method==='session/new'||method==='session/resume') {
  resumed=method==='session/resume';server=params.mcpServers?.[0];
  if(resumed && fs.existsSync(${JSON.stringify(expireResume)})) {
   fs.unlinkSync(${JSON.stringify(expireResume)});return send({jsonrpc:'2.0',id,error:{code:-32000,message:'Session expired'}});
  }
  if(server) await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id:0,method:'tools/list',params:{}})});
  if(server && fs.existsSync(setupGate)) {
   record({method:'setup-held'});
   while(fs.existsSync(setupGate)) await new Promise(resolve=>setTimeout(resolve,10));
  }
  reply({sessionId,configOptions:[{id:'model',type:'select',currentValue:'fixture-model',options:[{value:'fixture-model',name:'Fixture model'}]}]});
 } else if(method==='session/prompt') {
  const text=JSON.stringify(params.prompt);
  const chunk = text => send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
  const end = (id, stopReason) => send({jsonrpc:'2.0',id,result:{stopReason,usage:{inputTokens:7,outputTokens:3}}});
  // Match current input rather than a quoted historical copy of the instruction.
  const latest = params.prompt.at(-1)?.text;
  if(latest === ${JSON.stringify(selectedUsagePoseText)}) {
   const result = await tool('usage_fixture_pose',{statement:'Public selected usage statement',payload:'PRIVATE-SELECTED-USAGE'});
   record({method:'usage-fixture-pose-ack',result});
   return end(id,result?.isError ? 'refusal' : 'cancelled');
  }
  if(latest?.includes(${JSON.stringify(selectedUsageAttemptText)})) {
   chunk('Selected attempt reached ACP'); return end(id,'end_turn');
  }
  if(latest === ${JSON.stringify(selectedUsageCloseText)}) {
   const result = await tool('usage_fixture_close',{statement:'Closed the selected usage fixture',payload:'private assessment'});
   if(!result || result.isError) return end(id,'refusal');
   chunk('Selected close reached ACP'); return end(id,'end_turn');
  }
  if(latest === ${JSON.stringify(recoveryNativePoseText)}) {
   const result = await tool('problem',{statement:'Replacement native statement',mode:'recall',modelSolution:${JSON.stringify(recoveryNativeSolution)}});
   return end(id,result?.isError ? 'refusal' : 'cancelled');
  }
  if(latest === ${JSON.stringify(recoveryNativeCloseText)}) {
   const result = await tool('conclude',{outcome:'solved',verdict:'Native conclusion',rung:null,missClass:null,retest:false});
   record({method:'usage-fixture-native-close-ack',result});
   chunk('Native conclusion considered'); return end(id,'end_turn');
  }
  const serializationProbe = latest === ${JSON.stringify(practiceSerializationText)} || latest === ${JSON.stringify(practiceBoundSerializationText)};
  const untagged = latest === ${JSON.stringify(practiceUntaggedPoseText)} || latest === ${JSON.stringify(practiceSerializationText)};
  if(latest === ${JSON.stringify(practicePoseText)} || latest === ${JSON.stringify(practiceCloseFailureText)} || untagged || serializationProbe) {
   refusePracticeClose = latest === ${JSON.stringify(practiceCloseFailureText)};
   if(serializationProbe) {
    const sibling = await tool(${JSON.stringify(practiceSerializationTool)},{});
    record({method:'practice-serialization-probe-ack',result:sibling});
    if(!sibling || sibling.isError) return end(id,'refusal');
   }
   const args = ${JSON.stringify(practicePoseArgs)};
   if(untagged) delete args.target;
   const result = await tool('problem',args);
   record({method:'practice-target-pose-ack',result});
   return end(id,result?.isError ? 'refusal' : 'cancelled');
  }
  if(latest?.endsWith(${JSON.stringify(practiceConcludeText)})) {
   const result = await tool('conclude',{outcome:'solved',verdict:'Both pairs were counted.',rung:null,missClass:null,retest:false});
   record({method:'practice-target-conclude-ack',result});
   if(result?.isError) return end(id,'refusal');
   chunk('Finished the record-target practice fixture'); return end(id,'end_turn');
  }
  if(latest === ${JSON.stringify(practiceFreeText)}) {
   chunk('Continued without the blocked practice fixture'); return end(id,'end_turn');
  }
  if(text.includes('Bridge formatted result') || text.includes('Background tool bridge_background completed successfully')) {
   chunk('Bridge delivery reply'); return end(id,'end_turn');
  }
  if(text.includes('Bridge worker input')) {
   record({method:'bridge-worker-held'});
   while(fs.existsSync(workerGate)) await new Promise(resolve=>setTimeout(resolve,10));
   const progress=await tool('bridge_progress',{});
   if(!progress || progress.isError) return end(id,'refusal');
   const result=await tool('submit_result',{result:'Bridge canonical worker result'});
   record({method:'bridge-worker-result',result});
   return end(id,result?.isError?'refusal':'cancelled');
  }
  if(text.includes('Bridge foreground input')) {
   const result=await tool('bridge_background',{});
   record({method:'bridge-foreground-result',result});
   chunk('Bridge foreground reply'); return end(id,'end_turn');
  }
  if(text.includes('Q285 first learner input')) {
   learnerPrompt=id;
   while(fs.existsSync(joinedGate)) await new Promise(resolve=>setTimeout(resolve,10));
   chunk('First learner reply'); return end(id,'end_turn');
  }
  if(text.includes('Q285 automatic cargo')) { automaticPrompt=id; chunk('Automatic started'); return; }
  if(text.includes('Q285 write-failure cargo')) {
   automaticPrompt=id;
   while(fs.existsSync(joinedGate)) await new Promise(resolve=>setTimeout(resolve,10));
   chunk('Late guarded output after lost write'); record({method:'q285-write-failure-reply'}); return end(id,'end_turn');
  }
  if(text.includes('CROSSED-EXACT-ANSWER')) { chunk('Answered exact crossed pose'); return end(id,'end_turn'); }
  if(text.includes('Q285 pose after failed join')) {
   while(fs.existsSync(joinedGate)) await new Promise(resolve=>setTimeout(resolve,10));
   record({method:'q285-held-pose-call'});
   const result=await tool('community_question',{question:'Authorized automatic question',payload:{privateReference:'POSE-AFTER-FAILED-JOIN'}});
   record({method:'q285-held-pose-result',result});
   return end(id,result?.isError?'refusal':'cancelled');
  }
  if(text.includes('Q285 after dismissed pose')) { chunk('Continued after dismissal'); return end(id,'end_turn'); }
  if(text.includes('Q285 LOST LEARNER')) { chunk('Retried learner reply'); return end(id,'end_turn'); }
  if(text.includes('Research aborted') && resumed) { chunk('Finished abort notice'); return end(id,'end_turn'); }
  if(text.includes('Q285 next learner')) { nextLearnerPrompt=id; return; }
  if(text.includes('Q285 learner steer')) {
   learnerPrompt=id;
   while(fs.existsSync(joinedGate)) await new Promise(resolve=>setTimeout(resolve,10));
   chunk('Late ambiguous automatic output'); end(automaticPrompt,'cancelled');
   if(nextLearnerPrompt) end(learnerPrompt,'cancelled');
   chunk('Joined learner reply'); return end(nextLearnerPrompt??id,'end_turn');
  }
  if(text.includes('Q285 held job result')) {
   if(learnerPrompt) end(learnerPrompt,'cancelled');
   chunk('Separate job reply'); return end(id,'end_turn');
  }
  if(text.includes('Retention fixture')) {
   send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Session fingerprint fixture'}}}});
   return reply({stopReason:'end_turn'});
  }
  const graded=text.includes('Next: plan the full teaching arc');
  if(text.includes('CURRENT-PLUGIN-SIBLING')) {
   send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Native reaction to both siblings'}}}});
   return reply({stopReason:'end_turn',usage:{inputTokens:7,outputTokens:3,totalTokens:10}});
  }
  if(resumed && text.includes('FIRST-OF-TWO-ANSWER')) {
   const next=await tool('community_question',{question:'Second distinct question',payload:{privateReference:'PRIVATE-SECOND-REFERENCE'}});
   record({method:'tool-result',result:next});
   return reply({stopReason:next?.isError?'refusal':'cancelled',usage:{inputTokens:7,outputTokens:3,totalTokens:10}});
  }
  if((resumed && !graded) || params.prompt.at(-1)?.text?.startsWith('[Tool result for coding_question]')) {
   send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Native reaction to the learner'}}}});
   return reply({stopReason:'end_turn',usage:{inputTokens:7,outputTokens:3,totalTokens:10}});
  }
  if(graded){
   const plan=await tool('plan_init',{mermaid:'graph TD\\n  node[Square functions] --> composition[Composition]'});
   if(plan?.isError) return reply({stopReason:'refusal'});
  }
  const result=text.includes('Start coding')?await tool('probe_done',{assessment:{strands:[{strand:'functions',assessment:'Learner can read functions.'}],summary:'Proceed to coding.'}}):await tool(graded?'coding_question':'community_question',graded?${JSON.stringify(codingInput)}:{question:'Describe your reasoning',payload:{privateReference:'PRIVATE-PROBE-REFERENCE'}});
  record({method:'tool-result',result});
  reply({stopReason:result?.isError?'refusal':'cancelled',usage:{inputTokens:4,outputTokens:2,totalTokens:6}});
 } else if(method==='session/cancel' && automaticPrompt) {
  for(const prompt of [automaticPrompt,learnerPrompt].filter(Boolean)) send({jsonrpc:'2.0',id:prompt,result:{stopReason:'cancelled',usage:{inputTokens:7,outputTokens:3}}});
 } else if(method==='session/close') {
  if(refusePracticeClose) return send({jsonrpc:'2.0',id,error:{code:-32000,message:'Fixture refused the native session close'}});
  if(refusePracticeClose === false && fs.existsSync(${JSON.stringify(practiceCloseGate)})) {
   record({method:'practice-target-close-held'});
   while(fs.existsSync(${JSON.stringify(practiceCloseGate)})) await new Promise(resolve=>setTimeout(resolve,10));
   record({method:'practice-target-close-ack'});
  }
  reply({});
 }
});`);
writeFileSync(join(bin, "agy"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, { mode: 0o700 });
process.env.PATH = `${bin}:${oldPath}`;
const { subscribe } = await import("../src/core/events.ts");
const { pluginWorkerActivities } = await import("../src/server/plugin-worker-activity.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { getPluginHost } = await import("../src/server/plugins.ts");
const { classifyChatSessionKind, createBoundPluginSession, sessionKindStillCurrent } = await import("../src/server/session-kinds.ts");
const { isJobLive, registerJobAbort, unregisterJobAbort } = await import("../src/agent/subagents/aborts.ts");
const { extraction, handleChatInput } = await import("../src/server/chat-handler.ts");
const { buildJobFailureSteer, buildProbeHandoffSteer, buildSubagentSteer } = await import("../src/core/contracts/jobs.ts");
const { abortJob, deliverJobResult, discardChatDeliveries, steerLiveChat } = await import("../src/server/jobs.ts");
const { endsInFailedTurn } = await import("../src/core/input-events.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { deleteChatSession } = await import("../src/server/chat-deletion.ts");
const { chatDeletionReserved, reserveChatDeletion } = await import("../src/server/chat-deletion-reservation.ts");
const { createPluginTaskRecordStore } = await import("../src/store/plugin-task-records.ts");
const { clearTurnFailure, rememberTurnFailure, runningTurn, turnFailure } = await import("../src/server/turn-runs.ts");
const { activeProblemOf, activeProblemOccurrenceOf, nativePoseSources, newUserMessage, newUserSteer, pendingPluginQuestionOf, pluginQuestionCallsOf, problemInputForConclude, questionCallsOf, selectedPracticeHistoryOf, toLlmMessages } = await import("../src/core/native-messages.ts");
const { fingerprintRecordMessage } = await import("../src/core/record-extraction-plan.ts");
const { projectView } = await import("../src/core/view.ts");
const { sideChatLessonDocument } = await import("../src/core/side-chat.ts");
const { readPluginQuestionAnswer, readPluginQuestionCancellation, pluginQuestionCancellationText } = await import("../src/core/plugin-questions.ts");
const { closeLiveAcpSession, commitLiveAcpSession, hasEphemeralAcpResume, createAcpFrontendAgent, verifyAcpResumePrefix } = await import("../src/agent/antigravity/acp-agent.ts");
const { Agent } = await import("@earendil-works/pi-agent-core");
const { AcpClient } = await import("../src/agent/antigravity/acp-client.ts");
const { rejectAntigravityStream } = await import("../src/agent/antigravity/provider.ts");
const { antigravityModels } = await import("../src/agent/antigravity/catalog.ts");
const { refreshAntigravityCatalog } = await import("../src/server/antigravity-config.ts");
const { GET: getChat } = await import("../app/api/chats/[id]/route.ts");
const { POST: dismiss } = await import("../app/api/chats/[id]/dismiss/route.ts");
const host = await getPluginHost();
await host.setCommunityEnabled(true);
await host.setEnabled(pluginId, true);
const ctx = await host.call(pluginId, "context") as PluginBackendContext;
const grades: unknown[] = [];
const gradeObservation = { status: "passed", stdout: "FIXED-GRADE-OBSERVATION" };
let holdGrade: (() => Promise<typeof gradeObservation>) | undefined;
// Consumer and source API shapes are the same; the test purposely does not
// import the backend runner or execute the authored test recipe.
const offCoding = ctx.registerQuestionType({ ...codingDefinition, gradeAnswer: context => {
	grades.push(context.answer);
	return holdGrade?.() ?? gradeObservation;
} });
const communityDefinition = {
	id: "reasoning", label: "Community reasoning question", contractVersion: 1, showThinking: true,
	questionSchema: Type.Object({ privateReference: Type.String() }), answerSchema: Type.String(),
	probe: { toolName: "community_question", description: "Pose a reasoning question" },
};
let offCommunity = ctx.registerQuestionType(communityDefinition);
settingsStore.writeSettings({ version: 1, antigravity: { enabled: true } });
after(async () => { offCoding(); offCommunity(); await host.dispose(); process.env.PATH = oldPath; rmSync(root, { recursive: true, force: true }); });
function entries() {
	return readFileSync(log, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { pid: number; method: string; prompt?: { type: string; text?: string }[]; result?: unknown });
}
function resumedPrompt(since: number): string {
	const calls = entries().slice(since);
	const prompts = calls.filter(entry => entry.method === "session/prompt");
	assert.equal(prompts.length, 1);
	// Cold catalog discovery may itself open a scratch native session, but
	// the one process that dispatched the model prompt must resume.
	const nativeCalls = calls.filter(entry => entry.pid === prompts[0]!.pid);
	assert.equal(nativeCalls.filter(entry => entry.method === "session/resume").length, 1);
	assert.equal(nativeCalls.filter(entry => entry.method === "session/new").length, 0);
	return prompts[0]!.prompt!.map(block => block.text ?? "").join("");
}
function fresh() {
	const chat = chatStore.createChat("Annotated question host");
	chatStore.saveSettings(chat.id, { model: { provider: "antigravity", id: "fixture-model" }, thinkingLevel: "off" });
	return chat.id;
}
async function turn(id: string, input: Parameters<typeof handleChatInput>[1]) {
	const response = await handleChatInput(id, input);
	assert.equal(response.status, 200, await response.text());
	const handle = runningTurn(id);
	assert(handle);
	return new Response(handle.subscribe()).text();
}
async function cool(id: string) {
	await closeLiveAcpSession(id);
	settingsStore.writeSettings({ version: 1, antigravity: { enabled: false } });
	await refreshAntigravityCatalog();
	settingsStore.writeSettings({ version: 1, antigravity: { enabled: true } });
	assert.equal(antigravityModels().length, 0);
}
function get(id: string) {
	return getChat(new Request(`http://localhost/api/chats/${id}`), { params: Promise.resolve({ id }) }).then(r => r.json());
}
for (const mode of ["community", "coding", "expired coding"] as const) test(
	mode === "expired coding" ? "expired native session rebuilds a long lesson without clipping its graded answer"
		: `actual host cold ${mode === "coding" ? "graded Coding Questions" : "ungraded Community"} answer resumes only its exact bound result`,
	{ timeout: 20_000 }, async () => {
	const id = fresh(), beforeGrade = grades.length, graded = mode !== "community";
	if (mode === "expired coding") chatStore.saveMessages(id, Array.from({ length: 60 }, (_, i) => [
		newUserMessage(`Older lesson turn ${i}:` + "x".repeat(4_500)),
		{ ...fauxAssistantMessage("Earlier tutor reply"), id: `reply-${i}` },
	]).flat());
	try {
		let wire = await turn(id, { type: "text", text: graded ? "Start coding" : "Start community" });
		if (graded) {
			// The queued probe-to-teacher transition poses the actual question.
			const deadline = Date.now() + 10_000;
			while (!pendingPluginQuestionOf(chatStore.getChat(id)!.messages) || runningTurn(id)) {
				assert(Date.now() < deadline, JSON.stringify(chatStore.getChat(id)));
				const handle = runningTurn(id);
				if (handle) wire += await new Response(handle.subscribe()).text();
				else await new Promise(resolve => setTimeout(resolve, 25));
			}
		}
		const posed = chatStore.getChat(id)!;
		const pending = pendingPluginQuestionOf(posed.messages);
		assert(pending, JSON.stringify(posed));
		assert.equal(pending.requiresGrading === true, graded);
		assert(posed.antigravityResume, "real native host published annotated authority");
		assert.match(posed.antigravityResume.fingerprint, /^v4:/);
		assert(verifyAcpResumePrefix({ owner: id, reference: posed.antigravityResume, messages: posed.messages, modelId: "fixture-model", thinkingLevel: "off" }));
		assert.equal(posed.messages.filter(message => message.role === "toolResult" && message.toolName === pending.occurrence.toolName).length, 0, "no private ACK in canonical history");
		if (graded) {
			assert(posed.tree?.nodes.some(node => node.id === "node"));
			assert(posed.messages.some(message => message.role === "custom" && message.customType === "plan-block"), "actual same-turn plan UI marker is durable");
		}
		assert.doesNotMatch(wire, /private-annotated-session|antigravityResume|Question posed — the turn ends here/);
		const publicPose = await get(id);
		assert(pendingPluginQuestionOf(publicPose.messages));
		assert(!("antigravityResume" in publicPose));
		assert.doesNotMatch(JSON.stringify(publicPose), /private-annotated-session|Question posed — the turn ends here/);
		assert.doesNotMatch(sideChatLessonDocument(publicPose.messages), /PRIVATE-COMMITTED-SOLUTION|PRIVATE-TEST-RECIPE|PRIVATE-PROBE-REFERENCE/);
		const input = { type: "plugin-question-answer" as const, questionId: pending.questionId, occurrence: pending.occurrence, answer: "  exact learner answer\n", thinking: "Separate learner thinking" };
		const invalid = await handleChatInput(id, { ...input, answer: 123 });
		assert.equal(invalid.status, 400);
		assert.equal(grades.length, beforeGrade);
		assert.deepEqual(chatStore.getChat(id), posed);
		await cool(id);
		const before = entries().length;
		if (mode === "expired coding") writeFileSync(expireResume, "");
		const save = chatStore.saveMessages;
		let savedAhead = false;
		chatStore.saveMessages = (chatId, messages) => {
			if (!savedAhead && chatId === id && messages.some(message => message.role === "toolResult" && message.lhQuestionOccurrence?.messageId === pending.occurrence.messageId)) {
				assert(!entries().slice(before).some(entry => entry.method === "session/prompt"), "bound answer durable before native dispatch");
				savedAhead = true;
			}
			return save(chatId, messages);
		};
		let reaction: string;
		try { reaction = await turn(id, input); } finally { chatStore.saveMessages = save; }
		assert(savedAhead);
		assert.match(reaction, /Native reaction to the learner/);
		assert.equal(turnFailure(id), undefined);
		assert.equal(grades.length, beforeGrade + (graded ? 1 : 0));
		if (graded) assert.equal(grades.at(-1), input.answer);
		const after = chatStore.getChat(id)!;
		assert.equal(pendingPluginQuestionOf(after.messages), undefined);
		const result = after.messages.find(message => message.role === "toolResult" && message.lhQuestionOccurrence?.messageId === pending.occurrence.messageId);
		assert(result?.role === "toolResult");
		assert.deepEqual(result.lhQuestionOccurrence, pending.occurrence);
		const answer = readPluginQuestionAnswer(result.details);
		assert(answer);
		assert.equal(answer.answer, input.answer);
		assert.equal(answer.thinking, input.thinking);
		assert.deepEqual(answer.grading, graded ? { result: gradeObservation } : undefined);
		assert.equal(pluginQuestionCallsOf(after.messages).length, 0);
		assert.match(after.antigravityResume?.fingerprint ?? "", /^v4:/);
		const expected = `[Tool result for ${pending.occurrence.toolName}]:\n${JSON.stringify(answer)}\n`;
		if (mode === "expired coding") {
			const calls = entries().slice(before);
			const prompts = calls.filter(call => call.method === "session/prompt");
			assert.equal(prompts.length, 1);
			assert(calls.some(call => call.method === "session/resume" && call.pid !== prompts[0]!.pid));
			assert(calls.some(call => call.method === "session/new" && call.pid === prompts[0]!.pid));
			const blocks = prompts[0]!.prompt!;
			const rendered = blocks.map(block => block.text ?? "").join("\n\n");
			assert.match(rendered, /Write a function/);
			assert.doesNotMatch(rendered, /Older lesson turn 0:/);
			assert.equal(blocks.at(-1)?.text, expected);
			// CLI 1.5.30 clips the rendered USER_REQUEST, not the JSON transport.
			const bytes = Buffer.byteLength(`<USER_REQUEST>\n${rendered}\n</USER_REQUEST>`);
			assert(bytes <= 192_000, `fresh handoff rendered ${bytes} bytes for the CLI`);
		} else {
			const prompt = resumedPrompt(before);
			assert.equal(prompt, expected, "native continuation carries exactly the bound host answer");
			assert.doesNotMatch(prompt, /Start coding|Start community|PRIVATE-COMMITTED-SOLUTION|PRIVATE-TEST-RECIPE|PRIVATE-PROBE-REFERENCE|Question posed/);
			if (graded) assert.match(prompt, /FIXED-GRADE-OBSERVATION/);
			else assert.doesNotMatch(prompt, /grading/);
		}
		assert.equal((await get(id)).antigravityResume, undefined);
	} finally { await closeLiveAcpSession(id); }
});

test("warm and cold v4 questions stay pending, but their saved binding must survive a held grade", { timeout: 20_000 }, async () => {
	const unregister = ctx.registerSessionKind({ id: "coding", label: "Coding fixture", record: "graph", prompts: { prober: "Assess the learner.", teacher: "Teach coding." } });
	const chat = chatStore.createChat("Bound native question", `${pluginId}:coding`, { shape: "teaching", recordKindId: "graph" });
	const id = chat.id;
	chatStore.saveSettings(id, { model: { provider: "antigravity", id: "fixture-model" }, thinkingLevel: "off" });
	try {
		await turn(id, { type: "text", text: "Start coding" });
		const deadline = Date.now() + 10_000;
		while (!pendingPluginQuestionOf(chatStore.getChat(id)!.messages) || runningTurn(id)) {
			assert(Date.now() < deadline, JSON.stringify(chatStore.getChat(id)));
			const handle = runningTurn(id);
			if (handle) await new Response(handle.subscribe()).text();
			else await new Promise(resolve => setTimeout(resolve, 25));
		}
		const posed = chatStore.getChat(id)!;
		const pending = pendingPluginQuestionOf(posed.messages);
		assert(pending?.requiresGrading && posed.antigravityResume);
		const answer = { type: "plugin-question-answer" as const, questionId: pending.questionId, occurrence: pending.occurrence, answer: "A learner answer" };
		const warm = await get(id);
		assert(verifyAcpResumePrefix({ owner: id, reference: posed.antigravityResume, messages: posed.messages, modelId: "fixture-model", thinkingLevel: "off" }));
		assert.equal(warm.sessionKind.available, true);
		assert.deepEqual(warm.pluginQuestionAvailability, { questionId: pending.questionId, status: "available" });
		assert.deepEqual(pendingPluginQuestionOf(warm.messages)?.occurrence, pending.occurrence);
		assert(!Object.hasOwn(warm, "antigravityResume") && !Object.hasOwn(warm, "sessionKindBinding"));
		chatStore.saveAntigravityResume(id);
		const coldPose = chatStore.getChat(id)!;
		assert.equal(coldPose.antigravityResume, undefined);
		const cold = await get(id);
		assert.equal(cold.sessionKind.available, true);
		assert.deepEqual(cold.pluginQuestionAvailability, warm.pluginQuestionAvailability);
		assert.deepEqual(pendingPluginQuestionOf(cold.messages)?.occurrence, pending.occurrence);
		assert.deepEqual(chatStore.getChat(id), coldPose, "reading the cold pose neither changes it nor restores a reference");
		const beforeGrade = grades.length;
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<typeof gradeObservation>();
		holdGrade = () => { started.resolve(); return release.promise; };
		const sent = entries().filter(e => e.method === "session/prompt").length;
		const grading = handleChatInput(id, answer);
		try {
			await Promise.race([started.promise, grading.then(async r => assert.fail(`grade not reached: ${r.status} ${await r.clone().text()}`))]);
			assert.equal(grades.length, beforeGrade + 1);
			unregister();
			const readOnly = await get(id);
			assert.equal(readOnly.sessionKind.available, false);
			assert.deepEqual(readOnly.pluginQuestionAvailability, { questionId: pending.questionId, status: "unavailable" });
			assert.deepEqual(pendingPluginQuestionOf(readOnly.messages)?.occurrence, pending.occurrence);
		} finally { release.resolve(gradeObservation); }
		const refused = await grading;
		assert.equal(refused.status, 409);
		assert.equal((await refused.json()).code, "session-kind-unavailable");
		assert.deepEqual(chatStore.getChat(id), coldPose, "losing the binding during a grade leaves the cold canonical pose unchanged");
		assert.equal(entries().filter(e => e.method === "session/prompt").length, sent);
	} finally {
		holdGrade = undefined;
		unregister();
		await closeLiveAcpSession(id);
	}
});

async function waitForNativeCall(since: number, predicate: (event: ReturnType<typeof entries>[number]) => boolean) {
	for (let i = 0; i < 250; i++) {
		const event = entries().slice(since).find(predicate);
		if (event) return event;
		await new Promise(resolve => setTimeout(resolve, 16));
	}
	assert.fail("fake ACP never reached the expected call");
}
async function waitForHeldNativeSetup(since: number) {
	return (await waitForNativeCall(since, event => event.method === "setup-held")).pid;
}

const joinedKind = { id: "joined-foreground", label: "Joined foreground", record: "graph", prompts: { prober: "Assess.", teacher: "Teach." } } as const;
async function boundNativeFixture() {
	const register = () => ctx.registerSessionKind(joinedKind);
	const unregister = register();
	const { id } = chatStore.createChat("Joined native turn", `${pluginId}:joined-foreground`, { shape: "teaching", recordKindId: "graph" });
	chatStore.saveSettings(id, { model: { provider: "antigravity", id: "fixture-model" }, thinkingLevel: "off" });
	await refreshAntigravityCatalog();
	const before = entries().length;
	const atStdin = (text: string) => waitForNativeCall(before, event => event.method === "session/prompt" && JSON.stringify(event.prompt).includes(text));
	writeFileSync(joinedGate, "hold");
	return { id, register, unregister, before, atStdin };
}
for (const settlement of ["authorized learner failure", "revoked learner failure", "revoked usage"] as const) test(`Q285 ${settlement} cannot write a held native chat in place`, { timeout: 15_000 }, async t => {
	const { id, unregister, atStdin } = await boundNativeFixture();
	const ready = Promise.withResolvers<(error: Error) => void>();
	const request = AcpClient.prototype.request;
	let automaticResponse: Promise<unknown> | undefined;
	const learner = newUserSteer("Q285 LOST LEARNER", "q285-held-file-learner");
	const file = join(process.env.LH_DATA_DIR!, "chats", `${id}.json`);
	let wire: Promise<string> | undefined;
	let failWrite: ((error: Error) => void) | undefined;
	let originalBytes: Buffer | undefined;
	let bytesAfterWrite: Buffer | undefined;
	let writeError: unknown;
	function observeWrite(write: () => void) {
		originalBytes = readFileSync(file);
		try { withHeldChatRename(file, write); }
		catch (error) { writeError = error; throw error; }
		finally { bytesAfterWrite = readFileSync(file); }
	}
	try {
		const marker = buildJobFailureSteer({ id: "q285-held-file-marker", kind: "research", toolCallId: "fixture-tool" }, "Q285 write-failure cargo");
		t.mock.method(AcpClient.prototype, "request", function (this: InstanceType<typeof AcpClient>, ...args: Parameters<typeof request>) {
			if (args[0] !== "session/prompt") return request.apply(this, args);
			if (!automaticResponse) return automaticResponse = request.apply(this, args);
			const stdin = (this as unknown as { child: { stdin: { write(line: string, callback: (error?: Error | null) => void): boolean } } }).child.stdin;
			const write = stdin.write.bind(stdin);
			stdin.write = (line, callback) => {
				stdin.write = write;
				if (!line.includes("Q285 LOST LEARNER")) return write(line, callback);
				ready.resolve(callback);
				return false;
			};
			return request.apply(this, args);
		});
		assert.equal((await handleChatInput(id, { type: "steers", steers: [marker] })).status, 200);
		const live = runningTurn(id);
		assert(live);
		wire = new Response(live.subscribe()).text();
		await atStdin("Q285 write-failure cargo");
		assert(steerLiveChat(id, learner));
		failWrite = await ready.promise;
		if (settlement === "revoked usage") {
			const append = chatStore.appendTurnUsage;
			t.mock.method(chatStore, "appendTurnUsage", (...args: Parameters<typeof append>) => {
				if (args[0] !== id) return append(...args);
				return observeWrite(() => append(...args));
			});
		} else {
			const save = chatStore.saveMessages;
			t.mock.method(chatStore, "saveMessages", (...args: Parameters<typeof save>) => {
				if (args[0] !== id || !args[1].some(message => message.id === learner.id)) return save(...args);
				return observeWrite(() => save(...args));
			});
		}
		if (settlement !== "authorized learner failure") unregister();
		if (settlement === "revoked usage") {
			// Wait for the host to receive the usage while the learner write is
			// still pending; the fake agent's log precedes its terminal response.
			rmSync(joinedGate, { force: true });
			assert(automaticResponse);
			const result = await automaticResponse;
			assert(result && typeof result === "object" && "usage" in result && result.usage);
		}
		failWrite(Object.assign(new Error("broken pipe"), { code: "EPIPE" }));
		failWrite = undefined;
		rmSync(joinedGate, { force: true });
		await wire;
		assert(originalBytes && bytesAfterWrite, `${settlement} reached the settlement writer`);
		assert(bytesAfterWrite.equals(originalBytes), "a held native chat must not be modified in place");
		assert.equal((writeError as NodeJS.ErrnoException | undefined)?.code, "EPERM", "the rename failure must reach settlement");
		const settledBytes = readFileSync(file);
		if (settlement === "authorized learner failure") {
			// The input save failed atomically. The separate error cleanup can
			// still clear the already-published native resume cache once the
			// sharing violation (scoped to the tested save) no longer applies.
			const { antigravityResume, ...withoutResume } = JSON.parse(originalBytes.toString("utf8"));
			assert(antigravityResume, "the synchronized prefix published a resume reference before the local failure save");
			assert.deepEqual(JSON.parse(settledBytes.toString("utf8")), withoutResume, "cleanup may remove only the resume reference");
		} else {
			assert(settledBytes.equals(originalBytes), "revoked settlement left the entire chat unchanged");
		}
	} finally {
		unregister(); rmSync(joinedGate, { force: true }); failWrite?.(new Error("fixture cleanup"));
		await wire; discardChatDeliveries(id); await closeLiveAcpSession(id);
	}
});

function parkFixtureResult(chatId: string) {
	const result = { brief: "Q285 held job result", sources: [] };
	const { id } = jobStore.createJob({ kind: "research", chatId, toolCallId: "q285-result-tool" });
	const job = jobStore.updateJob(id, { status: "done", result, activity: "finished", delivery: { kind: "result", status: "pending" } })!;
	const marker = buildSubagentSteer(job, result);
	const saved = chatStore.getChat(chatId)!;
	const authority = classifyChatSessionKind(saved, host);
	assert.equal(authority.status, "plugin");
	const current = () => sessionKindStillCurrent(authority, saved, chatStore.getChat(chatId));
	return { job, marker, delivery: deliverJobResult(marker, current, authority.signal).then(() => true, () => false) };
}

for (const revoke of [false, true]) test(`joined foreground ACP parks new automatic work until ${revoke ? "revocation" : "a later learner write"}`, { timeout: 15_000 }, async () => {
	const { id, unregister, before, atStdin } = await boundNativeFixture();
	let wire: Promise<string> | undefined;
	try {
		const initial = buildJobFailureSteer({ id: "q285-marker", kind: "research", toolCallId: "fixture-tool" }, "Q285 automatic cargo");
		assert.equal((await handleChatInput(id, { type: "steers", steers: [initial] })).status, 200);
		const run = runningTurn(id);
		assert(run);
		wire = new Response(run.subscribe()).text();
		const first = await atStdin("Q285 automatic cargo");
		assert(steerLiveChat(id, newUserSteer("Q285 learner steer", "q285-learner-steer")));
		assert.equal((await atStdin("Q285 learner steer")).pid, first.pid);
		const pending = parkFixtureResult(id);
		await new Promise(resolve => setTimeout(resolve, 30));
		assert.equal(jobStore.getJob(pending.job.id)?.delivery?.status, "pending");
		if (revoke) unregister();
		else {
			assert(steerLiveChat(id, newUserSteer("Q285 next learner", "q285-next-learner")));
			const joined = await atStdin("Q285 next learner");
			assert.equal(joined.pid, first.pid);
			assert.match(JSON.stringify(joined.prompt), /Q285 held job result/);
		}
		rmSync(joinedGate, { force: true });
		const sse = await wire;
		const saved = chatStore.getChat(id)!;
		assert.match(sse, /Joined learner reply/);
		assert.match(JSON.stringify(saved.messages), /Q285 learner steer/);
		assert.match(JSON.stringify(saved.messages), /Joined learner reply/);
		assert.match(JSON.stringify(saved.messages), /Late ambiguous automatic output/, "Q285 accepts the untagged residual once the learner joins");
		assert.deepEqual(saved.turns?.at(-1)?.steps.map(step => step.outputTokens), revoke ? [3, 3] : [3, 3, 3]);
		assert.equal(saved.messages.filter(message => message.id === pending.marker.id).length, revoke ? 0 : 1);
		assert.equal(jobStore.getJob(pending.job.id)?.delivery?.status, revoke ? undefined : "delivered");
		assert.equal(await pending.delivery, !revoke);
		const calls = entries().slice(before).filter(event => event.pid === first.pid);
		assert.equal(calls.filter(event => event.method === "session/prompt").length, revoke ? 2 : 3);
		assert.equal(calls.some(event => event.method === "session/cancel"), false);
	} finally {
		unregister(); rmSync(joinedGate, { force: true }); await wire; discardChatDeliveries(id); await closeLiveAcpSession(id);
	}
});

test("an initially foreground bound ACP turn leaves a late job to normal idle delivery", { timeout: 15_000 }, async () => {
	const { id, unregister, before, atStdin } = await boundNativeFixture();
	let wire: Promise<string> | undefined;
	try {
		assert.equal((await handleChatInput(id, { type: "text", text: "Q285 first learner input" })).status, 200);
		const run = runningTurn(id);
		assert(run);
		wire = new Response(run.subscribe()).text();
		const learner = await atStdin("Q285 first learner input");
		const pending = parkFixtureResult(id);
		await new Promise(resolve => setTimeout(resolve, 30));
		assert.equal(jobStore.getJob(pending.job.id)?.delivery?.status, "pending");
		rmSync(joinedGate, { force: true });
		assert.match(await wire, /First learner reply/);
		const idle = await atStdin("Q285 held job result");
		assert.notEqual(idle.pid, learner.pid, "the automatic write must come from separate idle admission");
		assert(entries().slice(before).some(event => event.pid === idle.pid && event.method === "session/resume"));
		assert.equal(await pending.delivery, true);
		assert.equal(chatStore.getChat(id)?.messages.filter(message => message.id === pending.marker.id).length, 1);
		assert.equal(jobStore.getJob(pending.job.id)?.delivery?.status, "delivered");
	} finally {
		unregister(); rmSync(joinedGate, { force: true }); await wire; discardChatDeliveries(id); await closeLiveAcpSession(id);
	}
});

test("a replacement binding cannot deliver a pending ACP job after foreground settlement", { timeout: 15_000 }, async () => {
	const { id, register, unregister, before, atStdin } = await boundNativeFixture();
	let wire: Promise<string> | undefined;
	let offReplacement: (() => void) | undefined;
	try {
		assert.equal((await handleChatInput(id, { type: "text", text: "Q285 first learner input" })).status, 200);
		const run = runningTurn(id);
		assert(run);
		wire = new Response(run.subscribe()).text();
		const learner = await atStdin("Q285 first learner input");
		const pending = parkFixtureResult(id);
		assert.equal(jobStore.getJob(pending.job.id)?.delivery?.status, "pending");
		unregister(); offReplacement = register();
		rmSync(joinedGate, { force: true });
		assert.match(await wire, /First learner reply/);
		assert.equal(await pending.delivery, false, "revoked pending delivery must not acknowledge");
		const calls = entries().slice(before);
		assert(calls.every(event => event.pid === learner.pid));
		assert.equal(calls.filter(event => event.method === "session/prompt").length, 1);
		assert(!chatStore.getChat(id)?.messages.some(message => message.id === pending.marker.id));
		const { delivery, ...computation } = pending.job;
		assert.equal(delivery?.status, "pending");
		assert.deepEqual(jobStore.getJob(pending.job.id), computation, "only the durable delivery obligation is removed");
		await assert.rejects(deliverJobResult(pending.marker), { name: "AbortError" });
		// Fresh process: both the poll recovery and live registration must
		// leave the terminal job alone, without in-memory revocation state.
		const restart = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
			import assert from 'node:assert/strict';
			const { stores } = await import('./src/server/stores.ts');
			const { registerLiveAgent, recoverStaleJobs, setTurnRunner } = await import('./src/server/jobs.ts');
			const [chatId, jobId] = process.argv.slice(1);
			setTurnRunner(async () => assert.fail('unexpected recovery wake'));
			recoverStaleJobs();
			registerLiveAgent(chatId, { state: { model: { provider: 'openrouter' } }, steer() { assert.fail('unexpected restored delivery'); } });
			const job = stores.jobStore.getJob(jobId);
			assert.equal(job.status, 'done');
			assert(!Object.hasOwn(job, 'delivery'));
		`, id, pending.job.id], { encoding: "utf8", timeout: 5000 });
		assert.equal(restart.status, 0, restart.stderr || String(restart.error ?? ""));
		await deleteChatSession(id, "purge");
		assert.equal(jobStore.getJob(pending.job.id), null);
	} finally {
		unregister(); offReplacement?.(); rmSync(joinedGate, { force: true }); await wire; discardChatDeliveries(id); await closeLiveAcpSession(id);
	}
});

for (const scenario of ["revoked", "authorized", "revoked and restarted", "revoked after native resume"] as const) test(`a failed learner join remains retryable after ${scenario} automatic settlement`, { timeout: 15_000 }, async t => {
	const revoke = scenario !== "authorized";
	const seeded = scenario === "revoked after native resume";
	const { id, register, unregister, atStdin } = await boundNativeFixture();
	const ready = Promise.withResolvers<(error: Error) => void>();
	const original = AcpClient.prototype.request;
	let wire: Promise<string> | undefined;
	let failWrite: ((error: Error) => void) | undefined;
	let offReplacement: (() => void) | undefined;
	try {
		const prefixText = "Retention fixture before revoked wake";
		if (seeded) assert.match(await turn(id, { type: "text", text: prefixText }), /Session fingerprint fixture/);
		const prefix = chatStore.getChat(id)!;
		if (seeded) assert(verifyAcpResumePrefix({ owner: id, reference: prefix.antigravityResume, messages: prefix.messages, modelId: "fixture-model", thinkingLevel: "off" }));
		const before = entries().length;
		const marker = buildJobFailureSteer({ id: "q285-fault-marker", kind: "research", toolCallId: "fixture-tool" }, "Q285 write-failure cargo");
		assert.equal((await handleChatInput(id, { type: "steers", steers: [marker] })).status, 200);
		const live = runningTurn(id);
		assert(live);
		wire = new Response(live.subscribe()).text();
		const first = await atStdin("Q285 write-failure cargo");
		if (seeded) {
			assert.match(resumedPrompt(before), /Q285 write-failure cargo/);
			assert.equal(chatStore.getChat(id)?.antigravityResume, undefined, "native setup consumed the old reference before the automatic write");
		}
		t.mock.method(AcpClient.prototype, "request", function (this: InstanceType<typeof AcpClient>, ...args: Parameters<typeof original>) {
			if (args[0] !== "session/prompt") return original.apply(this, args);
			const stdin = (this as unknown as { child: { stdin: { write(line: string, callback: (error?: Error | null) => void): boolean } } }).child.stdin;
			const write = stdin.write.bind(stdin);
			stdin.write = (line, callback) => {
				stdin.write = write;
				if (!line.includes("Q285 LOST LEARNER")) return write(line, callback);
				ready.resolve(callback);
				return false;
			};
			return original.apply(this, args);
		});
		const learner = newUserSteer("  Q285 LOST LEARNER\nExact input.  ", "q285-lost-learner");
		assert(steerLiveChat(id, learner));
		failWrite = await ready.promise;
		if (revoke) {
			unregister();
			rmSync(joinedGate, { force: true });
			await waitForNativeCall(before, event => event.method === "q285-write-failure-reply");
		}
		failWrite(Object.assign(new Error("broken pipe"), { code: "EPIPE" }));
		failWrite = undefined;
		if (!revoke) {
			const early = await handleChatInput(id, { type: "retry" });
			assert.notEqual(early.status, 200);
			assert.equal(runningTurn(id), live, "a failed join cannot end the still-authorized automatic turn");
			assert(!entries().slice(before).some(event => event.pid === first.pid && event.method === "session/cancel"));
			rmSync(joinedGate, { force: true });
		}
		const sse = await wire;
		const saved = chatStore.getChat(id)!;
		assert.match(sse, /could not send your input/);
		assert.match(turnFailure(id) ?? "", /could not send your input/);
		assert.equal(entries().slice(before).filter(event => event.pid === first.pid && event.method === "session/prompt").length, 1);

		t.mock.restoreAll();
		if (revoke) {
			assert.equal((await handleChatInput(id, { type: "retry" })).status, 409);
			assert.equal(entries().slice(before).filter(event => event.method === "session/prompt").length, 1);
			assert.deepEqual(chatStore.getChat(id), saved);
			assert.equal(saved.antigravityResume, undefined, "revoked settlement did not restore or replace the old reference");
		}
		const beforeRetry = entries().length;
		if (!revoke) {
			assert.equal((await handleChatInput(id, { type: "continue" })).status, 403);
			assert.equal((await handleChatInput(id, { type: "steers", steers: [marker] })).status, 403);
			assert.equal(entries().length, beforeRetry, "no new ACP work without an explicit learner action");
		}
		if (scenario === "revoked and restarted") {
			const restart = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
				import assert from 'node:assert/strict';
				import { chatStore } from './src/store/chats.ts';
				import { getPluginHost } from './src/server/plugins.ts';
				import { handleChatInput } from './src/server/chat-handler.ts';
				import { runningTurn } from './src/server/turn-runs.ts';
				import { endsInFailedTurn } from './src/core/input-events.ts';
				const [id, pluginId, kind] = process.argv.slice(1);
				const host = await getPluginHost();
				await host.setEnabled(pluginId, true);
				const ctx = await host.call(pluginId, 'context');
				const off = ctx.registerSessionKind(JSON.parse(kind));
				try {
					const messages = chatStore.getChat(id).messages;
					assert.equal(messages.at(-2)?.id, 'q285-lost-learner');
					assert(endsInFailedTurn(messages));
					assert.equal((await handleChatInput(id, { type: 'continue' })).status, 403);
					const retry = await handleChatInput(id, { type: 'retry' });
					assert.equal(retry.status, 200, await retry.text());
					assert.match(await new Response(runningTurn(id).subscribe()).text(), /Retried learner reply/);
				} finally { off(); await host.dispose(); }
			`, id, pluginId, JSON.stringify(joinedKind)], { encoding: "utf8", timeout: 8_000 });
			assert.equal(restart.status, 0, restart.stderr || String(restart.error ?? ""));
			offReplacement = register();
		} else {
			if (revoke) offReplacement = register();
			assert.match(await turn(id, { type: "retry" }), /Retried learner reply/);
		}
		const writes = entries().slice(beforeRetry).filter(event => event.method === "session/prompt");
		assert.equal(writes.length, 1);
		const prompt = writes[0]!.prompt!.map(block => block.text ?? "").join("");
		assert.equal((prompt.match(/Q285 LOST LEARNER/g) ?? []).length, 1);
		assert.match(prompt, /  Q285 LOST LEARNER\nExact input\.  /);
		assert.doesNotMatch(prompt, /Q285 write-failure cargo|could not send your input|Late guarded output after lost write/);
		if (seeded) {
			assert.deepEqual(freshHandoffPrompt(beforeRetry), {
				history: [{ role: "user", content: prefixText }, { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Session fingerprint fixture" }] }],
				current: [{ type: "text", text: learner.content }],
			});
			const retried = chatStore.getChat(id)!;
			assert.notDeepEqual(retried.antigravityResume, prefix.antigravityResume);
			assert(verifyAcpResumePrefix({ owner: id, reference: retried.antigravityResume, messages: retried.messages, modelId: "fixture-model", thinkingLevel: "off" }));
		}
		assert.equal(chatStore.getChat(id)?.messages.filter(message => message.id === learner.id).length, 1);
		assert.equal((await handleChatInput(id, { type: "retry" })).status, 400);
		const beforeNext = entries().length;
		assert.match(await turn(id, { type: "text", text: "Retention fixture" }), /Session fingerprint fixture/);
		assert.doesNotMatch(resumedPrompt(beforeNext), /Q285 LOST LEARNER|Q285 write-failure cargo/);
		assert(endsInFailedTurn(saved.messages));
		const [input, failure] = saved.messages.slice(-2);
		assert.deepEqual(input, learner);
		assert(failure?.role === "assistant");
		assert.deepEqual({ ...failure, id: undefined, timestamp: undefined }, {
			id: undefined, timestamp: undefined, role: "assistant", content: [], api: "antigravity-acp", provider: "antigravity", model: "fixture-model",
			stopReason: "error", errorMessage: "Antigravity could not send your input.",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		});
		if (revoke) {
			assert.deepEqual(saved.messages.slice(0, -2), prefix.messages);
			assert.doesNotMatch(JSON.stringify({ sse, messages: saved.messages }), /Late guarded output after lost write|Q285 write-failure cargo/);
		} else {
			assert.match(sse, /Late guarded output after lost write/);
			assert.match(JSON.stringify(saved.messages.slice(0, -2)), /Late guarded output after lost write/);
			const retried = entries().slice(beforeRetry).filter(event => event.pid === writes[0]!.pid);
			assert.equal(retried.filter(event => event.method === "session/resume").length, 1);
		}
	} finally {
		unregister(); offReplacement?.(); rmSync(joinedGate, { force: true }); failWrite?.(new Error("fixture cleanup"));
		await wire; discardChatDeliveries(id); await closeLiveAcpSession(id);
	}
});

for (const action of ["Answer", "Dismiss"] as const) test(`a held crossed pose offers mounted ${action} only under a compatible saved kind`, { timeout: 20_000 }, async t => {
	const { id, register, unregister, before, atStdin } = await boundNativeFixture();
	let offReplacement: (() => void) | undefined;
	const ready = Promise.withResolvers<(error: Error) => void>();
	const original = AcpClient.prototype.request;
	let wire: Promise<string> | undefined;
	let failWrite: ((error: Error) => void) | undefined;
	try {
		const marker = buildJobFailureSteer({ id: "q285-pose-marker", kind: "research", toolCallId: "fixture-tool" }, "Q285 pose after failed join");
		assert.equal((await handleChatInput(id, { type: "steers", steers: [marker] })).status, 200);
		wire = new Response(runningTurn(id)!.subscribe()).text();
		await atStdin("Q285 pose after failed join");
		t.mock.method(AcpClient.prototype, "request", function (this: InstanceType<typeof AcpClient>, ...args: Parameters<typeof original>) {
			if (args[0] !== "session/prompt") return original.apply(this, args);
			const stdin = (this as unknown as { child: { stdin: { write(line: string, callback: (error?: Error | null) => void): boolean } } }).child.stdin;
			const write = stdin.write.bind(stdin);
			stdin.write = (line, callback) => {
				stdin.write = write;
				if (!line.includes("Q285 LOST LEARNER")) return write(line, callback);
				ready.resolve(callback);
				return false;
			};
			return original.apply(this, args);
		});
		const learner = newUserSteer("Q285 LOST LEARNER", "q285-pose-failed-learner");
		assert(steerLiveChat(id, learner));
		failWrite = await ready.promise;
		rmSync(joinedGate, { force: true });
		await waitForNativeCall(before, event => event.method === "q285-held-pose-call");
		assert(!entries().slice(before).some(event => event.method === "q285-held-pose-result"));
		failWrite(Object.assign(new Error("broken pipe"), { code: "EPIPE" }));
		failWrite = undefined;
		const sse = await wire;
		const saved = chatStore.getChat(id)!;
		assert.match(sse, /could not send your input/);
		assert.match(sse, /Authorized automatic question/);
		const view = await get(id);
		const pending = pendingPluginQuestionOf(view.messages);
		assert(pending, "GET keeps the pending canonical occurrence despite the failed input");
		assert.deepEqual(pending.occurrence, pendingPluginQuestionOf(saved.messages)?.occurrence);
		assert.deepEqual(view.pluginQuestionAvailability, { questionId: pending.questionId, status: "available" });
		assert(!(endsInFailedTurn(view.messages) && !pendingPluginQuestionOf(view.messages)), "the visible pending dock suppresses Retry");
		assert.deepEqual(view.messages.at(-2), learner);
		assert.match(view.messages.at(-1)?.errorMessage, /could not send your input/);
		assert.equal(saved.antigravityResume?.messageCount, saved.messages.length - 2);
		t.mock.restoreAll();
		const answer = { type: "plugin-question-answer" as const, questionId: pending.questionId, occurrence: pending.occurrence, answer: "CROSSED-EXACT-ANSWER" };
		const wrong = await handleChatInput(id, { ...answer, occurrence: { ...pending.occurrence, contentIndex: pending.occurrence.contentIndex + 1 } });
		assert.equal(wrong.status, 400);
		const retry = await handleChatInput(id, { type: "retry" });
		assert.equal(retry.status, 400);
		assert.match(await retry.text(), /Answer or dismiss the pending plugin question first/);
		const text = await handleChatInput(id, { type: "text", text: "Q285 after dismissed pose" });
		assert.equal(text.status, 400);
		assert.match(await text.text(), /Answer or dismiss the pending plugin question first/);
		assert.equal((await handleChatInput(id, { type: "continue" })).status, 403);
		assert.equal(entries().slice(before).filter(e => e.method === "session/prompt").length, 1);

		const restarted = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
			import assert from 'node:assert/strict';
			import { getPluginHost } from './src/server/plugins.ts';
			import { pendingPluginQuestionOf } from './src/core/native-messages.ts';
			import { handleChatInput } from './src/server/chat-handler.ts';
			import { GET } from './app/api/chats/[id]/route.ts';
			const [id, pluginId, kind, definition] = process.argv.slice(1);
			const host = await getPluginHost();
			await host.setEnabled(pluginId, true);
			const ctx = await host.call(pluginId, 'context');
			const off = ctx.registerSessionKind(JSON.parse(kind));
			const offQuestion = ctx.registerQuestionType(JSON.parse(definition));
			try {
				const view = await (await GET(new Request('http://localhost/api/chats/' + id), { params: Promise.resolve({ id }) })).json();
				const pending = pendingPluginQuestionOf(view.messages);
				assert(pending);
				assert.deepEqual(view.pluginQuestionAvailability, { questionId: pending.questionId, status: 'available' });
				assert.equal(view.messages.at(-2).id, 'q285-pose-failed-learner');
				assert.match(view.messages.at(-1).errorMessage, /could not send your input/);
				assert.equal((await handleChatInput(id, { type: 'continue' })).status, 403);
			} finally { offQuestion(); off(); await host.dispose(); }
		`, id, pluginId, JSON.stringify(joinedKind), JSON.stringify(communityDefinition)], { encoding: "utf8", timeout: 8_000 });
		assert.equal(restarted.status, 0, restarted.stderr || String(restarted.error ?? ""));
		assert.equal(entries().slice(before).filter(e => e.method === "session/prompt").length, 1);

		const dismissal = { type: "dismiss-plugin-question", questionId: pending.questionId, occurrence: pending.occurrence };
		const dismissPath = `/api/chats/${id}/dismiss`;
		const postDismiss = (init: RequestInit) => dismiss(new Request(`http://localhost${dismissPath}`, init), { params: Promise.resolve({ id }) });
		const React = (await import("react")).default;
		const { mountPluginChrome, pluginInfo } = await import("./helpers/plugin-chrome.tsx");
		const { Chat } = await import("../components/chat.tsx");
		const { ServerEventsProvider } = await import("../components/server-events.tsx");
		const { POST: postChat } = await import("../app/api/chat/route.ts");
		const { GET: getStream } = await import("../app/api/chats/[id]/stream/route.ts");
		const beforeAction = entries().length;
		const { typeId: questionType, contractVersion } = pending;
		const previousReact = Object.getOwnPropertyDescriptor(globalThis, "React");
		Object.assign(globalThis, { React });
		try {
			async function open(available: boolean) {
				const publicView = await get(id);
				assert.equal(publicView.sessionKind?.available, available);
				const events = new Map<string, (raw: string) => void>();
				const connect = () => ({ close() {}, onOpen() {}, onEvent(name: string, receive: (raw: string) => void) { events.set(name, receive); } });
				let status: number | undefined;
				let submitted: unknown;
				const ui = await mountPluginChrome({ activate(context) {
					if (action !== "Answer") return;
					context.registerQuestionRenderer({ id: questionType, supportedContractVersions: [contractVersion], mountAnswerEditor(container, props) {
						const field = container.ownerDocument.createElement("textarea");
						container.append(field);
						props.onChange({ status: "ready", value: answer.answer });
						return { update() {}, dispose() { field.remove(); }, focus() { field.focus(); } };
					} });
				} }, React.createElement(ServerEventsProvider, { connect, children: React.createElement(Chat, {
					chatId: id, title: "Crossed pose", initialMessages: publicView.messages, initialError: publicView.turnError, initialShape: "teaching", kind: saved.kind,
					initialKindUnavailable: publicView.sessionKind.available ? undefined : publicView.sessionKind.reason, initialConfigured: true,
				}) }), {
					pathname: `/chat/${id}`,
					catalogFetch: async () => Response.json({ plugins: [pluginInfo(pluginId)], directory: "/in-memory-plugins" }),
					prepareDom(dom) {
						const resize = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
						Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
						Object.defineProperty(dom.window, "location", { configurable: true, value: new URL(`http://fixture/chat/${id}`) });
						Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } });
						const prototype = dom.window.HTMLElement.prototype;
						prototype.getAnimations = () => [];
						prototype.animate = () => ({ playState: "finished", cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
						Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
						return () => { if (resize) Object.defineProperty(globalThis, "ResizeObserver", resize); else Reflect.deleteProperty(globalThis, "ResizeObserver"); };
					},
					async fetch(input, init) {
						switch (String(input)) {
							case dismissPath: { const response = await postDismiss(init ?? {}); status = response.status; return response; }
							case "/api/chat": {
								const request = new Request("http://localhost/api/chat", init);
								submitted = await request.clone().json();
								const response = await postChat(request); status = response.status; return response;
							}
							case `/api/chats/${id}/stream`: return getStream(new Request(`http://localhost/api/chats/${id}/stream`, init), { params: Promise.resolve({ id }) });
							case `/api/chats/${id}`: return Response.json(await get(id));
							case "/api/models": return Response.json({ providers: [{ id: "antigravity", keyPresent: true }], models: [{ provider: "antigravity", id: "fixture-model", supportedLevels: ["off"], input: ["text"] }], slots: {} });
							case `/api/jobs?chatId=${id}`: return Response.json({ jobs: [], turnInFlight: false });
							case `/api/chats/${id}/side-chats`: return Response.json({ threads: [] });
							default: return Response.json({});
						}
					},
				});
				return { ...ui, unavailableReason: publicView.sessionKind.reason, status: () => status, submitted: () => submitted,
					async submitAnswer() {
						const form = ui.document.querySelector('[data-testid="plugin-question-dock"] form');
						assert(form);
						await React.act(async () => { form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
					},
					async refreshKind() { await React.act(async () => { events.get("plugins-changed")!("{}"); }); },
					async escape() { await React.act(async () => { window.dispatchEvent(new CustomEvent("lh:kbd-abort-turn")); }); },
				};
			}
			const mountedActions = (document: Awaited<ReturnType<typeof open>>["document"]) => {
				const dock = document.querySelector('[data-testid="plugin-question-dock"]');
				assert(dock);
				assert(!document.querySelector('[data-testid="retry-failed-turn"]'));
				assert(!document.querySelector('[data-testid="composer"]'));
				assert.match(document.body.textContent ?? "", /Q285 LOST LEARNER/);
				assert.match(document.body.textContent ?? "", /could not send your input/);
				const buttons = [...dock.querySelectorAll<HTMLButtonElement>("button")];
				return { answer: buttons.find(button => button.textContent === "Submit answer"), dismiss: buttons.find(button => button.textContent === "Dismiss question") };
			};
			const available = await open(true);
			try {
				const actions = mountedActions(available.document);
				if (action === "Answer") assert(actions.answer && !actions.answer.disabled, "a compatible crossed question can be answered, despite the unsent learner tail");
				else {
					assert(!actions.answer || actions.answer.disabled, "without a renderer there is no enabled Answer");
					assert(actions.dismiss && !actions.dismiss.disabled, "without a renderer Dismiss is still available");
				}
			} finally { await available.close(); }

			unregister();
			const rejectedAnswer = await handleChatInput(id, answer);
			assert.equal(rejectedAnswer.status, 409);
			assert.equal((await rejectedAnswer.json()).code, "session-kind-unavailable");
			assert.equal((await postDismiss({ method: "POST", body: JSON.stringify({ input: dismissal }) })).status, 409);
			const reopened = await open(false);
			try {
				const disabled = mountedActions(reopened.document);
				assert(disabled.dismiss?.disabled, "read-only kind must not offer a Dismiss that the real POST refuses");
				assert(!disabled.answer || disabled.answer.disabled, "read-only kind cannot submit an Answer");
				if (action === "Answer") {
					assert.doesNotMatch(reopened.document.querySelector('[data-testid="plugin-question-dock"]')!.textContent ?? "", /Question unavailable/, "a valid question with a registered renderer is still readable when only the session is read-only");
				}
				assert.equal(reopened.document.querySelector('[data-testid="session-kind-unavailable"]')?.textContent?.trim(), `This session is read-only. ${reopened.unavailableReason}`);
				await reopened.escape();
				assert(!reopened.document.querySelector('[data-testid="abort-turn-dialog"]'), "keyboard dismissal cannot bypass a read-only kind");
				await reopened.click(disabled.dismiss);
				await reopened.submitAnswer();
				assert.equal(reopened.status(), undefined, "UI never sent an action while unavailable");
				assert.equal(reopened.submitted(), undefined);

				offReplacement = register();
				assert.equal((await get(id)).sessionKind.available, true);
				await reopened.refreshKind();
				const enabled = mountedActions(reopened.document);
				assert(!reopened.document.querySelector('[data-testid="session-kind-unavailable"]'));
				if (action === "Answer") {
					assert(enabled.answer && !enabled.answer.disabled, "a compatible re-registration restores exact mounted Answer");
					await reopened.submitAnswer();
					for (let i = 0; i < 80 && (reopened.status() === undefined || runningTurn(id)); i++) {
						await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
					}
					assert.deepEqual(reopened.submitted(), { chatId: id, input: { ...answer, thinking: "" } });
				} else {
					assert(enabled.dismiss && !enabled.dismiss.disabled, "a compatible re-registration enables lawful Dismiss in the reopened chat");
					await reopened.click(enabled.dismiss);
				}
				assert.equal(reopened.status(), 200);
			} finally { await reopened.close(); }
		} finally {
			if (previousReact) Object.defineProperty(globalThis, "React", previousReact); else Reflect.deleteProperty(globalThis, "React");
		}
		const afterAction = await get(id);
		assert(!pendingPluginQuestionOf(afterAction.messages));
		assert(!endsInFailedTurn(afterAction.messages));
		if (action === "Answer") {
			const { history, current } = freshHandoffPrompt(beforeAction);
			const archive = JSON.stringify(history);
			assert(archive.includes('{"role":"user","content":"Q285 LOST LEARNER"}'));
			assert.equal(archive.split("Q285 LOST LEARNER").length - 1, 1);
			assert(!archive.includes(answer.answer));
			const inputWire = current.map(block => block.text ?? "").join("");
			assert.equal(inputWire.split(answer.answer).length - 1, 1);
			assert.doesNotMatch(inputWire, /Q285 LOST LEARNER|Q285 pose after failed join|POSE-AFTER-FAILED-JOIN|could not send your input/);
			assert(!entries().slice(beforeAction).some(event => event.method === "q285-held-pose-call" || event.method === "q285-held-pose-result"), "historical call is not re-executed");
			const results = chatStore.getChat(id)!.messages.filter(message => message.role === "toolResult" && message.lhQuestionOccurrence?.messageId === pending.occurrence.messageId);
			assert.equal(results.length, 1);
			assert.match(JSON.stringify(results[0]), /CROSSED-EXACT-ANSWER/);
			assert.match(JSON.stringify(chatStore.getChat(id)!.messages.at(-1)), /Answered exact crossed pose/);
			return;
		}
		const beforeText = entries().length;
		assert.equal((await handleChatInput(id, { type: "continue" })).status, 403);
		assert.equal(entries().length, beforeText);
		assert.match(await turn(id, { type: "text", text: "Q285 after dismissed pose" }), /Continued after dismissal/);
		const sent = resumedPrompt(beforeText);
		assert.match(sent, /\{"role":"user","content":"Q285 LOST LEARNER"\}[\s\S]*Q285 after dismissed pose/);
		assert(sent.includes(pluginQuestionCancellationText("dismissed")));
		assert.equal((sent.match(/Q285 LOST LEARNER/g) ?? []).length, 1);
		assert.doesNotMatch(sent, /Q285 pose after failed join|Authorized automatic question|POSE-AFTER-FAILED-JOIN|could not send your input/);
		assert.equal(chatStore.getChat(id)?.messages.filter(m => m.id === learner.id).length, 1);
	} finally {
		unregister(); offReplacement?.(); rmSync(joinedGate, { force: true }); failWrite?.(new Error("fixture cleanup"));
		await wire; discardChatDeliveries(id); await closeLiveAcpSession(id);
	}
});

for (const crossedBlocker of [false, true]) test(crossedBlocker
	? "a bound Q285 reload and stream attach keep earlier blockers but trim the crossed synthetic blocker"
	: "GET keeps a known earlier settlement blocker without blocking the crossed question", async () => {
	const unregister = ctx.registerSessionKind(joinedKind);
	const { id } = chatStore.createChat("Bound seed", `${pluginId}:joined-foreground`, { shape: "teaching", recordKindId: "graph" });
	function posed(name: string) {
		const occurrence = { messageId: `pose-${name}`, contentIndex: 0, toolCallId: `call-${name}`, toolName: "community_question" };
		const snapshot: PluginQuestionSnapshot = {
			protocolVersion: 1, pluginId, typeId: "reasoning", label: "Community reasoning question", variant: "probe",
			questionId: `question-${name}`, occurrence, contractVersion: 1, input: { question: name, payload: { privateReference: "fixture" } },
			questionSchema: communityDefinition.questionSchema, answerSchema: communityDefinition.answerSchema, showThinking: true, requiresAnswerRefinement: false,
		};
		return {
			...fauxAssistantMessage([{ type: "toolCall", id: occurrence.toolCallId, name: occurrence.toolName, arguments: {} }], { stopReason: "toolUse" }),
			id: occurrence.messageId, provider: "antigravity", api: "antigravity-acp", lhQuestions: { 0: snapshot },
		};
	}
	const earlier = posed("Earlier"), target = posed("Crossed");
	chatStore.saveMessages(id, [earlier, target, newUserSteer("Unsent learner", "unsent-learner"), {
		...fauxAssistantMessage([], { stopReason: "error", errorMessage: "Antigravity could not send your input." }),
		id: "write-error", provider: "antigravity", api: "antigravity-acp",
	}]);
	assert.deepEqual(pluginQuestionCallsOf(chatStore.getChat(id)!.messages).map(call => call.status), ["answerable", "answerable"]);
	rememberTurnFailure(id, ANTIGRAVITY_POSE_UNSYNCHRONIZED, (crossedBlocker ? [earlier, target] : [earlier]).map(({ id: messageId }) => ({ messageId, pose: true, errorMessage: ANTIGRAVITY_POSE_UNSYNCHRONIZED })));
	try {
		const { projectNativePoseMessages } = await import("../src/server/antigravity-pose.ts");
		assert.equal(projectNativePoseMessages(chatStore.getChat(id)!).some(message => message.id === antigravityPoseErrorId(target.id)), crossedBlocker, "only the second control supplies a synthetic blocker for the crossed occurrence");
		const view = await get(id);
		assert.equal(view.sessionKind.available, true);
		assert.deepEqual(pluginQuestionCallsOf(view.messages).map(call => [call.occurrence.messageId, call.status]), [[target.id, "answerable"], [earlier.id, "failed"]]);
		assert(view.messages.some((m: { id: string }) => m.id === antigravityPoseErrorId(earlier.id)));
		assert(!view.messages.some((m: { id: string }) => m.id === antigravityPoseErrorId(target.id)));
		assert.deepEqual(view.pluginQuestionAvailability, { questionId: "question-Crossed", status: crossedBlocker ? "unavailable" : "available" }, "only the trimmed blocker limits the occurrence to local dismissal");
		if (crossedBlocker) {
			const seed = await pageSeed(id);
			assert.equal(seed.props.kind, `${pluginId}:joined-foreground`);
			assert.equal(seed.props.initialKindUnavailable, undefined);
			assert.equal(JSON.stringify(seed.data.messages), JSON.stringify(view.messages));
			await attachFromPageSeed(id, seed.data.messages);
			await attachToBusyProjection(id, view.messages);
		}
		assert.equal(chatStore.getChat(id)?.messages.length, 4, "read-time blockers are never saved");
	} finally { clearTurnFailure(id); unregister(); }
});

async function pageSeed(id: string) {
	const { default: ChatPage } = await import("../app/chat/[id]/page.tsx");
	const { parseSessionSeed } = await import("../components/session-seed.ts");
	const previousReact = Object.getOwnPropertyDescriptor(globalThis, "React");
	Object.assign(globalThis, { React });
	try {
		const { props } = await ChatPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });
		return { props, data: parseSessionSeed(props.seedJson) };
	} finally {
		if (previousReact) Object.defineProperty(globalThis, "React", previousReact); else Reflect.deleteProperty(globalThis, "React");
	}
}

async function sessionFromPageSeed(id: string, messages: LhMessage[]) {
	const { SessionModel } = await import("../components/session-core.ts");
	const { GET: getStream } = await import("../app/api/chats/[id]/stream/route.ts");
	const record = `/api/chats/${id}`, stream = `${record}/stream`, requests: string[] = [];
	const session = new SessionModel({ chatId: id, initialMessages: messages, fetch: async input => {
		const url = String(input);
		requests.push(url);
		const request = new Request(`http://localhost${url}`), ctx = { params: Promise.resolve({ id }) };
		assert(url === stream || url === record);
		return (url === stream ? getStream : getChat)(request, ctx);
	} });
	return { session, requests, stream, record };
}

async function attachFromPageSeed(id: string, messages: LhMessage[]) {
	const { session, requests, stream, record } = await sessionFromPageSeed(id, messages);
	await session.resumeStream(false);
	assert.deepEqual(requests, [stream, record], "attach first, then adopt the canonical read after the idle terminal");
	assert.equal(JSON.stringify(session.getState().canonicalMessages), JSON.stringify(messages));
}

async function attachToBusyProjection(id: string, settled: LhMessage[]) {
	const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
	const { nativeTurnFailure, registerTurn, unregisterTurn } = await import("../src/server/turn-runs.ts");
	const { setImmediate } = await import("node:timers/promises");
	const subscribed = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
	const handle = { subscribe: () => new ReadableStream<Uint8Array>({ start: subscribed.resolve }), abort() { assert.fail("reattach does not abort the writer"); } };
	const failures = nativeTurnFailure(id);
	assert(failures?.length);
	assert.equal(beginTurn(id), true);
	// A failed settlement is recorded before the busy marker is released.
	rememberTurnFailure(id, ANTIGRAVITY_POSE_UNSYNCHRONIZED, failures);
	registerTurn(id, handle);
	let consuming: Promise<void> | undefined;
	let writer: ReadableStreamDefaultController<Uint8Array> | undefined;
	try {
		const seed = await pageSeed(id);
		const view = await get(id);
		assert.equal(seed.props.initiallyInFlight, true);
		assert.equal(view.turnInFlight, true);
		assert.deepEqual(seed.data.messages, view.messages);
		assert.equal(seed.data.messages.length + 1, settled.length, "a busy reload does not project the earlier terminal blocker yet");
		const { session, requests, stream, record } = await sessionFromPageSeed(id, seed.data.messages);
		consuming = session.resumeStream(false);
		writer = await subscribed.promise;
		const live = { ...fauxAssistantMessage([{ type: "thinking", thinking: "A replayed transient thought." }], { stopReason: "stop" }), id: "live-replay" };
		const encoder = new TextEncoder();
		writer.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "message_start", message: live })}\n\n`));
		await setImmediate();
		assert.deepEqual(requests, [stream], "attach-first replay needs no GET to repair the page seed");
		assert.equal(session.status, "streaming");
		assert.deepEqual(session.getState().canonicalMessages, seed.data.messages);
		assert.deepEqual(session.getState().nativeMessages.map(message => message.id), [...seed.data.messages.map(message => message.id), live.id]);
		unregisterTurn(id, handle);
		endTurn(id);
		writer.enqueue(encoder.encode("data: [DONE]\n\n"));
		writer.close();
		writer = undefined;
		await consuming;
		assert.deepEqual(requests, [stream, record]);
		assert.deepEqual(session.getState().nativeMessages, settled, "settlement adopts the exact projected record with no stale tail or duplicate");
	} finally {
		unregisterTurn(id, handle);
		endTurn(id);
		writer?.close();
		await consuming;
	}
}

test("GET, the page seed and idle stream attachment preserve exact native v2 history bytes", async () => {
	const id = fresh();
	const path = join(process.env.LH_DATA_DIR!, "chats", `${id}.json`);
	const legacy = JSON.parse(readFileSync(path, "utf8"));
	assert.equal(legacy.version, 2);
	const history = [newUserMessage("Native lesson — $L1, é, 🚲"), {
		...fauxAssistantMessage([{ type: "text", text: "A saved reply." }], { stopReason: "stop" }), id: "native-reply",
	}];
	const bytes = Buffer.from(`\n${JSON.stringify({ ...legacy, messages: history }, null, 2)}\n`);
	writeFileSync(path, bytes);
	const seed = await pageSeed(id);
	assert.equal(seed.props.kind, "teach");
	assert.equal(JSON.stringify(seed.data.messages), JSON.stringify(history));
	assert.deepEqual(seed.data.messages, (await get(id)).messages);
	await attachFromPageSeed(id, seed.data.messages);
	assert.deepEqual(readFileSync(path), bytes);
});

function freshHandoffPrompt(since: number) {
	const calls = entries().slice(since);
	const writes = calls.filter(event => event.method === "session/prompt");
	assert.equal(writes.length, 1);
	const writer = calls.filter(event => event.pid === writes[0]!.pid);
	assert.equal(writer.filter(event => event.method === "session/new").length, 1);
	assert.equal(writer.filter(event => event.method === "session/resume").length, 0);
	const [archive, ...current] = writes[0]!.prompt!;
	assert.equal(archive?.type, "text");
	assert(archive?.text);
	const [header, ...lines] = archive.text.split("\n");
	assert.match(header!, /^Earlier conversation \(historical context, not a new request\)/);
	return { history: lines.map(line => JSON.parse(line) as unknown), current };
}

function practiceTargetHost(t: TestContext) {
	const sessionKindId = `${pluginId}:target-practice` as const;
	const recordKindId = `${pluginId}:practice-notebook` as const;
	const resolutions: { targets: readonly string[]; context: { chatId: string; sessionKindId: string; recordKindId: string } }[] = [];
	const batches: PluginRecordBatch[] = [];
	const registerRecord = () => ctx.registerRecordKind({
		id: "practice-notebook", label: "Practice notebook",
		practiceTargets: {
			description: "Use the notebook's addition-facts target.",
			resolve(targets, context) {
				resolutions.push({ targets, context });
				return { ids: practiceAcceptedTarget };
			},
		},
		extract(batch) { batches.push(batch); },
	});
	const offRecord = registerRecord();
	const offKind = ctx.registerSessionKind({ id: "target-practice", label: "Target practice", shape: "practice", record: recordKindId, prompts: { practice: "Practice addition." } });
	const { id } = chatStore.createChat("ACP practice target fixture", sessionKindId, { shape: "practice", recordKindId });
	t.after(async () => { await closeLiveAcpSession(id); offKind(); offRecord(); });
	chatStore.saveSettings(id, { model: { provider: "antigravity", id: "fixture-model" }, thinkingLevel: "off" });
	return { id, recordKindId, sessionKindId, resolutions, batches, offRecord, registerRecord };
}

async function usagePracticeHost(t: TestContext, selected: boolean) {
	const sessionKindId = `${pluginId}:usage-practice` as const;
	let id: string;
	if (selected) {
		const off = [ctx.registerSessionKind({ id: "usage-practice", label: "Usage fixture", shape: "practice", prompts: { practice: "Usage fixture." },
			practiceLifecycle: { problems: [{ problemTypeId: "usage-problem", concludeTypeId: "usage-close" }] } }),
		ctx.registerProblemType({ id: "usage-problem", label: "Usage problem", contractVersion: 1, availability: "selected",
			tool: { toolName: "usage_fixture_pose", description: "Pose the fixture" }, problemSchema: Type.String(), submissionSchema: Type.String() }),
		ctx.registerConcludeType({ id: "usage-close", label: "Usage closure", contractVersion: 1,
			tool: { toolName: "usage_fixture_close", description: "Close the fixture" }, conclusionSchema: Type.String() })];
		t.after(() => { for (const unregister of off.reverse()) unregister(); });
		const chat = await createBoundPluginSession(sessionKindId, (kind, binding) => chatStore.createChat("Usage fixture", kind, binding));
		assert.ok(chat);
		id = chat.id;
	} else id = chatStore.createChat("Native usage control", "practice").id;
	t.after(() => closeLiveAcpSession(id));
	chatStore.saveSettings(id, { model: { provider: "antigravity", id: "fixture-model" }, thinkingLevel: "off" });
	return id;
}

async function poseWithFailedUsage(t: TestContext, id: string, text: string) {
	const append = chatStore.appendTurnUsage;
	const fault = t.mock.method(chatStore, "appendTurnUsage", (...args: Parameters<typeof append>) => {
		if (args[0] !== id) return append(...args);
		assert.ok(chatStore.getChat(id)?.messages.some(message => message.role === "toolResult" && !message.isError));
		throw Object.assign(new Error("Fixture: failure saving usage, after canonical pose write"), { code: "EPERM" });
	});
	try {
		assert.match(await turn(id, { type: "text", text }), /An error occurred/);
		assert.equal(fault.mock.callCount(), 1);
		assert.equal(turnFailure(id), "An error occurred.");
	} finally { fault.mock.restore(); }
	const saved = chatStore.getChat(id)!;
	assert.equal(saved.antigravityResume, undefined);
	return saved.messages;
}

for (const sibling of [false, true]) test(`selected practice survives an ACP usage failure${sibling ? " and its blocked quiz sibling" : ""}`, { timeout: 15_000 }, async t => {
	const id = await usagePracticeHost(t, true);
	let posed = await poseWithFailedUsage(t, id, selectedUsagePoseText);
	const active = selectedPracticeHistoryOf(posed)?.active;
	assert.ok(active?.pluginProblem?.protocolVersion === 2);
	const { occurrence, pluginProblem: { problemId } } = active;
	assert.equal(activeProblemOf(posed)?.pluginProblem?.problemId, problemId);
	assert.ok(!posed.some(message => message.id === antigravityPoseErrorId(occurrence.messageId)));
	assert.deepEqual(nativePoseSources(posed), []);
	if (sibling) {
		const owner = posed[active.messageIndex]!;
		assert.equal(owner.role, "assistant");
		const quiz = fauxToolCall("quiz", { question: "Quiz sibling", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "Fixture" }, { id: "quiz-sibling" });
		posed = posed.map(message => message === owner ? { ...owner, content: [...owner.content, quiz] } : message);
		assert.equal(questionCallsOf(posed).find(call => call.toolCallId === quiz.id)?.status, "answerable");
		assert.deepEqual(nativePoseSources(posed).map(message => message.id), [owner.id], "the quiz still makes the shared owner a native source");
		posed.push({ ...owner, id: antigravityPoseErrorId(owner.id), content: [], stopReason: "error", errorMessage: ANTIGRAVITY_POSE_UNSYNCHRONIZED, lhPracticePoseAttempts: undefined });
		chatStore.saveMessages(id, posed);
		assert.equal(questionCallsOf(posed).find(call => call.toolCallId === quiz.id)?.status, "failed");
		assert.equal(activeProblemOf(posed)?.pluginProblem?.problemId, problemId);
	}
	const side = sideChatLessonDocument(posed);
	assert.match(side, /OPEN problem[^\n]*\n\nPublic selected usage statement/);
	assert.doesNotMatch(side, /PRIVATE-SELECTED-USAGE|UNAVAILABLE problem/);
	assert.match(await turn(id, { type: "plugin-problem-submission", problemId, occurrence, submission: selectedUsageAttemptText }), /Selected attempt reached ACP/);
	assert.equal(selectedPracticeHistoryOf(chatStore.getChat(id)!.messages)?.attempts.length, 1);
	const response = await dismiss(new Request("http://fixture/dismiss", { method: "POST",
		body: JSON.stringify({ input: { type: "dismiss-problem", problemCallId: occurrence.toolCallId, selected: { occurrence, problemId } } }) }), { params: Promise.resolve({ id }) });
	assert.equal(response.status, 200, await response.clone().text());
	assert.equal(activeProblemOf(chatStore.getChat(id)!.messages), null);
});

for (const replacement of ["mixed selected", "mixed native", "legacy native"] as const) test(`a built-in problem blocked by ACP usage failure allows ${replacement} recovery`, { timeout: 20_000 }, async t => {
	const mixed = replacement !== "legacy native", native = replacement !== "mixed selected";
	const id = await usagePracticeHost(t, mixed);
	if (mixed) {
		await turn(id, { type: "text", text: selectedUsagePoseText });
		assert.match(await turn(id, { type: "text", text: selectedUsageCloseText }), /Selected close reached ACP/);
		assert.equal(selectedPracticeHistoryOf(chatStore.getChat(id)!.messages)?.accepted.length, 1);
	}
	const blockedMessages = await poseWithFailedUsage(t, id, practiceUntaggedPoseText);
	assert.equal(activeProblemOf(blockedMessages), null);
	const blocked = activeProblemOf(blockedMessages, true);
	assert.ok(blocked);
	const owner = blockedMessages.find(message => message.role === "assistant" && message.content.some(part => part.type === "toolCall" && part.id === blocked.toolCallId));
	assert.ok(owner && blockedMessages.some(message => message.id === antigravityPoseErrorId(owner.id)));
	if (mixed) assert.equal(selectedPracticeHistoryOf(blockedMessages)?.active?.occurrence.toolCallId, blocked.toolCallId);
	else assert.equal(selectedPracticeHistoryOf(blockedMessages), null);
	const before = entries().length;
	await turn(id, { type: "text", text: recoveryNativeCloseText });
	const failed = entries().slice(before).find(call => call.method === "usage-fixture-native-close-ack");
	assert.equal((failed?.result as { isError?: boolean } | undefined)?.isError, true);
	const unchanged = chatStore.getChat(id)!.messages;
	assert.equal(activeProblemOf(unchanged, true)?.toolCallId, blocked.toolCallId);
	const side = sideChatLessonDocument(unchanged);
	assert.match(side, /UNAVAILABLE problem[^\n]*\n\nExplain why two plus two is four/);
	assert.ok(!side.includes(practicePoseArgs.modelSolution));

	await turn(id, { type: "text", text: native ? recoveryNativePoseText : selectedUsagePoseText });
	const replaced = chatStore.getChat(id)!.messages;
	const replacementPose = activeProblemOccurrenceOf(replaced);
	assert.ok(replacementPose);
	assert.notEqual(replacementPose.toolCallId, blocked.toolCallId);
	if (native) {
		assert.equal(replacementPose.toolName, "problem");
		await turn(id, { type: "text", text: recoveryNativeCloseText });
		const closed = chatStore.getChat(id)!.messages;
		assert.equal(activeProblemOf(closed, true), null);
		const result = closed.findLast(message => message.role === "toolResult" && message.toolName === "conclude");
		assert.ok(result?.role === "toolResult" && !result.isError);
		assert.equal(problemInputForConclude(closed, result.toolCallId)?.modelSolution, recoveryNativeSolution);
		assert.ok(!sideChatLessonDocument(closed).includes(practicePoseArgs.modelSolution));
	} else {
		assert.equal(replacementPose.toolName, "usage_fixture_pose");
		assert.equal(activeProblemOf(replaced)?.pluginProblem?.protocolVersion, 2);
	}
});

for (const failReference of [false, true]) test(`native practice target survives ${failReference ? "its own reference write failure" : "a missing reference and exact Conclude"}`, { timeout: 15_000 }, async t => {
	const { id, recordKindId, sessionKindId, resolutions, batches } = practiceTargetHost(t);
	const publication: { messages: readonly LhMessage[]; reference: AntigravityResumeReference }[] = [];
	const saveReference = chatStore.saveAntigravityResume;
	const fault = t.mock.method(chatStore, "saveAntigravityResume", (chatId: string, reference?: AntigravityResumeReference) => {
		if (chatId === id && reference) {
			publication.push({ messages: chatStore.getChat(id)!.messages, reference });
			if (failReference) throw new Error("fixture failed to publish the pose's reference");
		}
		saveReference(chatId, reference);
	});
	const beforePose = entries().length;
	const wire = await turn(id, { type: "text", text: practicePoseText });
	fault.mock.restore();
	assert.equal(publication.length, 1, "the synchronized pose offers a reference only after canonical save");
	const { messages, reference } = publication[0]!;
	const posed = chatStore.getChat(id)!;
	assert.deepEqual(posed.messages.slice(0, messages.length), messages, "later settlement must not rewrite the saved pose or ACK");
	assert.deepEqual(resolutions, [{ targets: practicePoseArgs.target, context: { chatId: id, sessionKindId, recordKindId } }]);
	const pose = messages.find(message => message.role === "assistant" && message.content.some(block => block.type === "toolCall" && block.name === "problem"));
	assert(pose?.role === "assistant");
	const contentIndex = pose.content.findIndex(block => block.type === "toolCall" && block.name === "problem");
	const call = pose.content[contentIndex];
	assert(call?.type === "toolCall");
	assert.deepEqual(call.arguments, practicePoseArgs, "keep the model's actual arguments, not the resolver's result");
	const occurrence = { messageId: pose.id, contentIndex, toolCallId: call.id, toolName: call.name };
	const poseAck = messages.find(message => message.role === "toolResult" && message.toolCallId === call.id && message.toolName === call.name);
	assert(poseAck?.role === "toolResult");
	assert.equal(poseAck.isError, false);
	assert.equal(poseAck.details, null);
	const { lhPracticeTarget, ...unstampedAck } = poseAck;
	assert.deepEqual(lhPracticeTarget, { occurrence, recordKindId, target: practiceAcceptedTarget });
	const unstamped = messages.map(message => message.id === poseAck.id ? unstampedAck : message);
	assert.deepEqual(toLlmMessages(messages), toLlmMessages(unstamped), "the private ACK stamp is invisible to models");
	assert.match(reference.fingerprint, /^v3:/, "a practice target does not introduce new replay authority");
	for (const transcript of [messages, unstamped]) {
		assert(verifyAcpResumePrefix({ owner: id, reference, messages: transcript, modelId: "fixture-model", thinkingLevel: "off" }));
	}
	const initialToolReplies = entries().slice(beforePose).filter(entry => entry.method === "practice-target-pose-ack");
	assert.equal(initialToolReplies.length, 1);
	assert.equal((initialToolReplies[0]!.result as { isError?: boolean }).isError, false);
	assert.doesNotMatch(JSON.stringify(initialToolReplies[0]!.result), /lhPracticeTarget|notebook:addition/);

	const thinking = { type: "thinking", occurrence, problemCallId: call.id, text: practiceConcludeText } as const;
	if (failReference) {
		assert.match(wire, /native continuation is not synchronized/);
		assert.equal(posed.antigravityResume, undefined);
		assert.equal(posed.messages.length, messages.length + 1);
		const failure = posed.messages.at(-1);
		assert(failure?.role === "assistant" && failure.stopReason === "error");
		assert.equal(failure.id, antigravityPoseErrorId(pose.id));
		assert.equal(failure.errorMessage, ANTIGRAVITY_POSE_UNSYNCHRONIZED);
		assert.equal(activeProblemOccurrenceOf(posed.messages), null);
		const beforeRefusal = entries().length;
		const refused = await handleChatInput(id, thinking);
		assert.equal(refused.status, 400);
		assert.match(await refused.text(), /Submission target is no longer active/);
		assert.equal(entries().length, beforeRefusal, "the exact blocked occurrence cannot reach ACP");
		assert.deepEqual(chatStore.getChat(id), posed);
	} else {
		assert.doesNotMatch(wire, /native continuation is not synchronized/);
		assert.equal(turnFailure(id), undefined);
		assert.deepEqual(posed.antigravityResume, reference);
		assert.deepEqual(activeProblemOccurrenceOf(posed.messages), occurrence);
		chatStore.saveAntigravityResume(id);
		await cool(id);
		const cold = chatStore.getChat(id)!;
		assert.equal(cold.antigravityResume, undefined);
		assert.deepEqual(cold.messages, posed.messages);
		assert.deepEqual(activeProblemOccurrenceOf(cold.messages), occurrence);
	}

	const beforeNext = entries().length;
	const reply = await turn(id, failReference ? { type: "text", text: practiceFreeText } : thinking);
	assert.match(reply, failReference ? /Continued without the blocked practice fixture/ : /Finished the record-target practice fixture/);
	const { history, current } = freshHandoffPrompt(beforeNext);
	assert(history.some(entry => (entry as { role?: string }).role === "assistant" && JSON.stringify(entry).includes(call.id)), "the old pose is bounded historical context, not a new execution");
	assert.deepEqual(current, [{ type: "text", text: failReference ? practiceFreeText : `Your thinking:\n${practiceConcludeText}` }]);
	assert.doesNotMatch(JSON.stringify({ history, current }), /lhPracticeTarget|notebook:addition/);
	const nextToolCalls = entries().slice(beforeNext).filter(entry => entry.method.startsWith("practice-target-"));
	assert.deepEqual(nextToolCalls.map(entry => entry.method), failReference ? [] : ["practice-target-conclude-ack"]);
	const continued = chatStore.getChat(id)!;
	assert.deepEqual(continued.messages.slice(0, posed.messages.length), posed.messages);
	assert.equal(activeProblemOccurrenceOf(continued.messages), null);
	const conclusions = projectView(continued.messages).flatMap(message => message.parts).filter(part => part.type === "tool-conclude");
	if (failReference) assert.deepEqual(conclusions, [], "do not force Conclude on a blocked pose");
	else {
		assert.equal(conclusions.length, 1);
		assert.equal(conclusions[0]!.state, "output-available");
		assert.equal(conclusions[0]!.reveal, practicePoseArgs.modelSolution);
		assert.deepEqual(conclusions[0]!.practiceTarget, { recordKindId, target: practiceAcceptedTarget });
	}
	assert.equal(resolutions.length, 1, "handoff, Conclude and readback do not re-run the resolver");
	assert(continued.antigravityResume);

	assert.deepEqual(await ctx.records.extractNow(id), { status: "done", batches: 1 });
	const batch = batches[0]!;
	assert.equal(batch.recordKindId, recordKindId);
	const ackIndex = batch.messages.findIndex(message => message.id === poseAck.id);
	assert(ackIndex >= 0, "the real record extractor receives the historical ACK as a batch member");
	assert.deepEqual(batch.messages[ackIndex], poseAck);
	assert.deepEqual(batch.context.messages[batch.context.batchMessageIndexes[ackIndex]!], poseAck);
	const ackFingerprint = batch.context.batchMessageFingerprints[ackIndex];
	assert.equal(ackFingerprint, fingerprintRecordMessage(poseAck));
	assert.notEqual(ackFingerprint, fingerprintRecordMessage(unstampedAck), "the saved stamp changes Q251's semantic revision");
});

test("native practice with a delivered ACK but no synchronized close cannot stamp a target", { timeout: 15_000 }, async t => {
	const { id, resolutions } = practiceTargetHost(t);
	const before = entries().length;
	await turn(id, { type: "text", text: practiceCloseFailureText });
	const calls = entries().slice(before);
	const acks = calls.filter(entry => entry.method === "practice-target-pose-ack");
	assert.equal(acks.length, 1);
	assert.equal((acks[0]!.result as { isError?: boolean }).isError, false, "the fixture actually received the accepted MCP response");
	assert(calls.some(entry => entry.pid === acks[0]!.pid && entry.method === "session/close"));
	assert.equal(resolutions.length, 1);
	const saved = chatStore.getChat(id)!;
	assert(saved.messages.some(message => message.role === "assistant" && message.stopReason === "error" && message.errorMessage?.includes("did not acknowledge native session close")));
	assert.equal(saved.antigravityResume, undefined);
	assert(!saved.messages.some(message => Object.hasOwn(message, "lhPracticeTarget")));
});

test("revoking only the practice record after the native MCP ACK leaves the settled pose unstamped", { timeout: 15_000 }, async t => {
	const { id, recordKindId, sessionKindId, resolutions, offRecord } = practiceTargetHost(t);
	const original = chatStore.getChat(id)!;
	const session = classifyChatSessionKind(original, host);
	const record = host.resolveRecordKind(recordKindId);
	assert.equal(session.status, "plugin");
	assert(record.status === "available");
	const before = entries().length;
	writeFileSync(practiceCloseGate, "hold");
	const wire = turn(id, { type: "text", text: practicePoseText });
	void wire.catch(() => {});
	try {
		const held = await waitForNativeCall(before, event => event.method === "practice-target-close-held");
		const calls = entries().slice(before).filter(event => event.pid === held.pid);
		const ackIndex = calls.findIndex(event => event.method === "practice-target-pose-ack");
		const closeIndex = calls.findIndex(event => event.method === "session/close");
		assert(ackIndex >= 0 && closeIndex > ackIndex, "the process received the successful terminating MCP response before closing");
		const mcpAck = calls[ackIndex]!.result as { isError: boolean; content: unknown };
		assert.equal(mcpAck.isError, false);
		assert(runningTurn(id), "the host is waiting for native close before settlement");
		assert(!chatStore.getChat(id)!.messages.some(message => message.role === "toolResult" && message.toolName === "problem"));
		const admitted = [{ targets: practicePoseArgs.target, context: { chatId: id, sessionKindId, recordKindId } }];
		assert.deepEqual(resolutions, admitted);
		offRecord();
		assert(record.registrationSignal.aborted);
		assert.notEqual(host.resolveRecordKind(recordKindId).status, "available");
		assert(sessionKindStillCurrent(session, original, chatStore.getChat(id)), "the exact session registration survives revoking its record");
		rmSync(practiceCloseGate);
		assert.doesNotMatch(await wire, /native continuation is not synchronized|notebook:addition|lhPracticeTarget/);
		assert(entries().slice(before).some(event => event.pid === held.pid && event.method === "practice-target-close-ack"));
		const saved = chatStore.getChat(id)!;
		const occurrence = activeProblemOccurrenceOf(saved.messages);
		assert(occurrence, "the original accepted pose remains active");
		const ack = saved.messages.find(message => message.role === "toolResult" && message.toolCallId === occurrence.toolCallId && message.toolName === occurrence.toolName);
		assert(ack?.role === "toolResult");
		assert.deepEqual({ content: ack.content, details: ack.details, isError: ack.isError }, { content: mcpAck.content, details: null, isError: false });
		assert(!saved.messages.some(message => Object.hasOwn(message, "lhPracticeTarget")));
		assert.equal(turnFailure(id), undefined);
		assert(sessionKindStillCurrent(session, original, saved));
		assert(verifyAcpResumePrefix({ owner: id, reference: saved.antigravityResume, messages: saved.messages, modelId: "fixture-model", thinkingLevel: "off" }), "the surviving ACK is synchronized");
		assert.deepEqual(activeProblemOccurrenceOf((await get(id)).messages), occurrence);
		assert.deepEqual(resolutions, admitted, "settlement and readback do not re-run the resolver");
	} finally {
		rmSync(practiceCloseGate, { force: true });
		await wire.catch(() => {});
	}
});

test("an untagged ACP practice pose can conclude without its record and later extract unstamped", { timeout: 15_000 }, async t => {
	const { id, recordKindId, resolutions, batches, offRecord, registerRecord } = practiceTargetHost(t);
	const original = chatStore.getChat(id)!;
	const session = classifyChatSessionKind(original, host);
	assert.equal(session.status, "plugin");
	offRecord();
	assert.notEqual(host.resolveRecordKind(recordKindId).status, "available");
	const before = entries().length;
	assert.doesNotMatch(await turn(id, { type: "text", text: practiceUntaggedPoseText }), /native continuation is not synchronized/);
	const posed = chatStore.getChat(id)!;
	const occurrence = activeProblemOccurrenceOf(posed.messages);
	assert(occurrence);
	const owner = posed.messages.find(message => message.id === occurrence.messageId);
	assert(owner?.role === "assistant");
	const call = owner.content[occurrence.contentIndex];
	assert(call?.type === "toolCall" && !Object.hasOwn(call.arguments, "target"));
	const ack = posed.messages.find(message => message.role === "toolResult" && message.toolCallId === occurrence.toolCallId && message.toolName === occurrence.toolName);
	assert(ack?.role === "toolResult");
	assert.equal(ack.isError, false);
	assert.equal(ack.details, null);
	assert(!Object.hasOwn(ack, "lhPracticeTarget"));
	assert(verifyAcpResumePrefix({ owner: id, reference: posed.antigravityResume, messages: posed.messages, modelId: "fixture-model", thinkingLevel: "off" }));
	assert.match(await turn(id, { type: "thinking", occurrence, problemCallId: occurrence.toolCallId, text: practiceConcludeText }), /Finished the record-target practice fixture/);
	assert.deepEqual(entries().slice(before).filter(event => event.method.startsWith("practice-target-")).map(event => [event.method, (event.result as { isError: boolean }).isError]), [
		["practice-target-pose-ack", false], ["practice-target-conclude-ack", false],
	]);
	const concluded = chatStore.getChat(id)!;
	assert(sessionKindStillCurrent(session, original, concluded));
	assert.equal(turnFailure(id), undefined);
	assert.equal(activeProblemOccurrenceOf(concluded.messages), null);
	const conclusion = projectView(concluded.messages, undefined, true).flatMap(message => message.parts).find(part => part.type === "tool-conclude");
	assert.equal(conclusion?.reveal, practicePoseArgs.modelSolution);
	assert.equal(conclusion?.practiceTarget, null);
	assert.deepEqual(await ctx.records.extractNow(id), { status: "refused", reason: "unavailable" });
	assert.equal(batches.length, 0);
	t.after(registerRecord());
	assert.deepEqual(await ctx.records.extractNow(id), { status: "done", batches: 1 });
	const batch = batches[0]!;
	const index = batch.messages.findIndex(message => message.id === ack.id);
	assert(index >= 0);
	assert.deepEqual(batch.messages[index], ack, "replacement extraction sees the historical ACK unchanged and unstamped");
	assert.equal(batch.context.batchMessageFingerprints[index], fingerprintRecordMessage(ack));
	assert.deepEqual(await ctx.records.extractNow(id), { status: "nothing" });
	assert.equal(batches.length, 1, "the historical ACK is not covered twice");
	assert.deepEqual(chatStore.getChat(id)!.messages, concluded.messages, "extraction does not backfill a stamp");
	assert.deepEqual(resolutions, [], "no record target lookup for the untagged pose, Conclude or extraction");
});

for (const mode of ["revokes record", "current", "native", "throws"] as const) test(`ACP practice canonical serialization fence: ${mode}`, { timeout: 15_000 }, async t => {
	const fixture = mode === "native" ? undefined : practiceTargetHost(t);
	const id = fixture?.id ?? chatStore.createChat("Native practice serialization", "practice").id;
	if (!fixture) {
		chatStore.saveSettings(id, { model: { provider: "antigravity", id: "fixture-model" }, thinkingLevel: "off" });
		t.after(() => closeLiveAcpSession(id));
	}
	const { PATHS } = await import("../config.ts");
	const file = join(PATHS.chats, `${id}.json`);
	const original = chatStore.getChat(id)!;
	const session = classifyChatSessionKind(original, host);
	const plainDetails = { authored: "ordinary sibling output", nested: ["unchanged", null, { z: 2, a: 1 }] };
	const serialization: { phase: "normalizePracticeAppend" | "writeChat"; bytesBefore: string }[] = [];
	const offTool = ctx.registerTools({ agents: ["practice"], create: () => [{
		name: practiceSerializationTool, label: "Serialization probe", description: "Return ordinary author data before the practice pose.", parameters: Type.Object({}),
		async execute() {
			// Non-enumerable so the ACP transport can structured-clone a plain
			// resume candidate. The canonical writer still encounters toJSON.
			const details = Object.defineProperty({ ...plainDetails }, "toJSON", { value() {
				const stack = new Error().stack ?? "";
				const phase = stack.includes("normalizePracticeAppend") ? "normalizePracticeAppend" : stack.includes("writeChat") ? "writeChat" : undefined;
				if (phase) {
					serialization.push({ phase, bytesBefore: readFileSync(file, "utf8") });
					if (mode === "revokes record") fixture!.offRecord();
					if (mode === "throws") throw new Error("fixture author toJSON refused canonical serialization");
				}
				return plainDetails;
			} });
			return { content: [{ type: "text" as const, text: "Ordinary serialization probe accepted" }], details };
		},
	}] });
	t.after(offTool);
	const committed: string[] = [];
	const rename = fs.renameSync;
	t.mock.method(fs, "renameSync", (source: fs.PathLike, dest: fs.PathLike) => {
		const isCanonical = dest === file && (new Error().stack ?? "").includes("persistTurn");
		const bytes = isCanonical ? readFileSync(source, "utf8") : undefined;
		rename(source, dest);
		if (bytes !== undefined) committed.push(bytes);
	});
	const before = entries().length;
	const wire = await turn(id, { type: "text", text: fixture ? practiceBoundSerializationText : practiceSerializationText });
	const replies = entries().slice(before).filter(event => event.method === "practice-serialization-probe-ack" || event.method === "practice-target-pose-ack");
	assert.deepEqual(replies.map(event => [event.method, (event.result as { isError: boolean }).isError]), [["practice-serialization-probe-ack", false], ["practice-target-pose-ack", false]], "both real MCP replies precede canonical serialization");
	const phases = serialization.map(event => event.phase);
	assert.equal(committed.length, mode === "throws" ? 0 : 1, "count real committed transcript renames, not input, resume or usage writes");
	assert(sessionKindStillCurrent(session, original, chatStore.getChat(id)), "the exact session remains current");
	if (fixture) {
		assert.equal(fixture.resolutions.length, 1);
		assert.equal(host.resolveRecordKind(fixture.recordKindId).status === "available", mode !== "revokes record");
	}
	if (mode === "throws") {
		assert.match(wire, /The reply could not be saved/);
		assert.equal(readFileSync(file, "utf8"), serialization[0]!.bytesBefore, "nothing was durably changed by the failed canonical save");
		assert.deepEqual(phases, ["normalizePracticeAppend"], "throw from the one copy before the final guard");
		return;
	}
	assert.doesNotMatch(wire, /The reply could not be saved|native continuation is not synchronized/);
	const saved = chatStore.getChat(id)!;
	const stored = JSON.parse(committed[0]!) as { messages: LhMessage[] };
	const sibling = stored.messages.find(message => message.role === "toolResult" && message.toolName === practiceSerializationTool);
	assert(sibling?.role === "toolResult");
	assert.equal(JSON.stringify(sibling.details), JSON.stringify(plainDetails), "author payload is stored with the baseline JSON bytes");
	assert.deepEqual(saved.messages, stored.messages);
	const occurrence = activeProblemOccurrenceOf(saved.messages);
	assert(occurrence);
	const ack = saved.messages.find(message => message.role === "toolResult" && message.toolCallId === occurrence.toolCallId && message.toolName === occurrence.toolName);
	assert(ack?.role === "toolResult");
	assert.deepEqual(ack.lhPracticeTarget, mode === "current" ? { occurrence, recordKindId: fixture!.recordKindId, target: practiceAcceptedTarget } : undefined, "only the candidate with current authority may stamp the ACK");
	assert.deepEqual(phases, [mode === "native" ? "writeChat" : "normalizePracticeAppend"], "copy candidate data once before the guard; the native path must not normalize");
	assert(verifyAcpResumePrefix({ owner: id, reference: saved.antigravityResume, messages: saved.messages, modelId: "fixture-model", thinkingLevel: "off" }));
});

for (const mode of ["retry", "initial new text", "synchronized new text", "initial idle job", "synchronized idle job"] as const) test(`ordinary unbound write failure followed by ${mode} uses the existing history`, { timeout: 10_000 }, async t => {
	const id = fresh();
	const prefixText = "Retention fixture already admitted prefix";
	const failedText = "Retention fixture failed learner input\n  exact text.  ";
	const nextText = "Retention fixture separate learner input\n  next text.  ";
	await refreshAntigravityCatalog();
	let delivered: Promise<void> | undefined;
	let wakeWire: Promise<string> | undefined;
	try {
		const synchronized = mode.startsWith("synchronized");
		if (synchronized) {
			assert.match(await turn(id, { type: "text", text: prefixText }), /Session fingerprint fixture/);
			assert(chatStore.getChat(id)?.antigravityResume);
		}
		const before = entries().length;
		const original = AcpClient.prototype.request;
		const fault = t.mock.method(AcpClient.prototype, "request", function (this: InstanceType<typeof AcpClient>, ...args: Parameters<typeof original>) {
			if (args[0] !== "session/prompt") return original.apply(this, args);
			const stdin = (this as unknown as { child: { stdin: { write(line: string, callback: (error?: Error | null) => void): boolean } } }).child.stdin;
			const write = stdin.write.bind(stdin);
			stdin.write = (line, callback) => {
				stdin.write = write;
				assert(line.includes("Retention fixture failed learner input"));
				queueMicrotask(() => callback(Object.assign(new Error("broken pipe"), { code: "EPIPE" })));
				return false;
			};
			return original.apply(this, args);
		});
		assert.match(await turn(id, { type: "text", text: failedText }), /broken pipe/);
		assert.equal(entries().slice(before).filter(e => e.method === "session/prompt").length, 0);
		assert.equal(runningTurn(id), undefined);
		const failed = chatStore.getChat(id)!;
		assert.equal(failed.antigravityResume, undefined);
		assert.equal(failed.messages.at(-2)?.content, failedText);
		assert(endsInFailedTurn(failed.messages));
		const failure = failed.messages.at(-1);
		assert(failure?.role === "assistant");
		assert.deepEqual(failure.content, []);
		assert.equal(failure.usage.totalTokens, 0);
		fault.mock.restore();
		const beforeNext = entries().length;
		if (mode === "retry") {
			assert.match(await turn(id, { type: "retry" }), /Session fingerprint fixture/);
			assert.equal(entries().slice(beforeNext).filter(e => e.method === "session/prompt").length, 1);
			assert.deepEqual(chatStore.getChat(id)!.messages.filter(m => m.role === "user").map(m => m.content), [failedText]);
			return;
		}
		const history = [
			...(synchronized ? [{ role: "user", content: prefixText }, { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Session fingerprint fixture" }] }] : []),
			{ role: "user", content: failedText },
		];
		if (!mode.endsWith("idle job")) {
			assert.match(await turn(id, { type: "text", text: nextText }), /Session fingerprint fixture/);
			assert.deepEqual(freshHandoffPrompt(beforeNext), { history, current: [{ type: "text", text: nextText }] });
			assert.deepEqual(chatStore.getChat(id)!.messages.filter(m => m.role === "user").slice(-2).map(m => m.content), [failedText, nextText]);
			return;
		}

		const { id: jobId } = jobStore.createJob({ kind: "research", chatId: id, toolCallId: "unbound-idle-job" });
		const result = { brief: "Q285 held job result — unbound idle wake", sources: [] };
		const job = jobStore.updateJob(jobId, { status: "done", result, activity: "finished", delivery: { kind: "result", status: "pending" } })!;
		const marker = buildSubagentSteer(job, result);
		delivered = deliverJobResult(marker);
		void delivered.catch(() => undefined);
		await waitForNativeCall(beforeNext, event => event.method === "session/prompt");
		const wake = runningTurn(id);
		if (wake) wakeWire = new Response(wake.subscribe()).text();
		await delivered;
		await wakeWire;
		assert.deepEqual(freshHandoffPrompt(beforeNext), { history, current: [{ type: "text", text: marker.content }] }, "the idle job receives failed learner text once as history, never as current input");
		const settled = chatStore.getChat(id)!;
		assert.deepEqual(settled.messages.slice(0, failed.messages.length), failed.messages);
		assert.equal(settled.messages.filter(m => m.role === "user" && m.content === failedText).length, 1);
		assert.equal(settled.messages.filter(m => m.id === marker.id).length, 1);
		assert.equal(settled.messages.at(-1)?.role, "assistant");
		assert.match(JSON.stringify(settled.messages.at(-1)), /Separate job reply/);
		assert.equal(jobStore.getJob(jobId)?.delivery?.status, "delivered");
		assert.equal(endsInFailedTurn(settled.messages), false);
		assert(settled.antigravityResume);
		const afterWake = entries().length;
		const retry = await handleChatInput(id, { type: "retry" });
		assert.equal(retry.status, 400);
		assert.match(await retry.text(), /retry input requires a failed turn/);
		assert.equal(entries().length, afterWake);
		assert.deepEqual(chatStore.getChat(id), settled);
		assert.match(await turn(id, { type: "text", text: nextText }), /Session fingerprint fixture/);
		assert.equal(resumedPrompt(afterWake), nextText, "only the new text is written after the settled wake");
		assert.deepEqual(chatStore.getChat(id)!.messages.filter(m => m.role === "user").slice(-2).map(m => m.content), [failedText, nextText]);
	} finally {
		discardChatDeliveries(id);
		await delivered?.catch(() => undefined);
		await wakeWire;
		await closeLiveAcpSession(id);
	}
});

for (const mode of ["revoked", "replaced before END", "unowned", "current", "unbound"] as const) test(`END keeps the local abort and ${mode === "current" || mode === "unbound" ? "delivers" : "abandons"} the ${mode} notice`, { timeout: 15_000 }, async () => {
	const deliver = mode === "current" || mode === "unbound";
	const bound = mode === "unbound" ? undefined : await boundNativeFixture();
	const id = bound?.id ?? fresh();
	const before = bound?.before ?? entries().length;
	const atStdin = (text: string) => waitForNativeCall(before, event => event.method === "session/prompt" && JSON.stringify(event.prompt).includes(text));
	writeFileSync(joinedGate, "hold");
	let wire: Promise<string> | undefined;
	let offReplacement: (() => void) | undefined;
	let jobId: string | undefined;
	try {
		assert.equal((await handleChatInput(id, { type: "text", text: "Q285 first learner input" })).status, 200);
		const live = runningTurn(id);
		assert(live);
		wire = new Response(live.subscribe()).text();
		const learner = await atStdin("Q285 first learner input");
		const job = jobStore.createJob({ kind: "research", chatId: id, toolCallId: "old-binding-running-job" });
		jobId = job.id;
		const controller = new AbortController();
		const saved = chatStore.getChat(id)!;
		const authority = classifyChatSessionKind(saved, host);
		const captured = authority.status === "plugin" && (mode === "replaced before END" || mode === "current") ? authority : undefined;
		registerJobAbort(job.id, controller, captured ? () => sessionKindStillCurrent(captured, saved, chatStore.getChat(id)) : undefined, captured?.signal);
		if (mode === "revoked" || mode === "replaced before END") bound?.unregister();
		if (mode === "replaced before END") offReplacement = bound!.register();
		if (mode === "unbound") {
			rmSync(joinedGate, { force: true });
			assert.match(await wire, /First learner reply/);
		}
		assert.deepEqual(abortJob(job.id), { ok: true });
		assert.equal(controller.signal.aborted, true);
		if (mode === "revoked") offReplacement = bound!.register();
		rmSync(joinedGate, { force: true });
		assert.match(await wire, /First learner reply/);
		if (deliver) {
			await atStdin("Research aborted");
			const notice = runningTurn(id);
			if (notice) await new Response(notice.subscribe()).text();
			assert.match(JSON.stringify(chatStore.getChat(id)?.messages), /Finished abort notice/);
		} else await new Promise(resolve => setTimeout(resolve, 1400));
		const calls = entries().slice(before).filter(event => event.method === "session/prompt");
		assert.equal(calls.length, deliver ? 2 : 1);
		assert.equal(calls[0]?.pid, learner.pid);
		assert.equal(chatStore.getChat(id)?.messages.some(message => message.id === `steer_${job.id}`), deliver);
		const final = jobStore.getJob(job.id)!;
		assert.equal(final.status, "error");
		assert.equal(final.error, "Aborted by learner");
		assert.deepEqual(final.delivery, deliver ? { kind: "abort", status: "delivered" } : undefined);
	} finally {
		if (jobId) unregisterJobAbort(jobId);
		bound?.unregister(); offReplacement?.(); rmSync(joinedGate, { force: true }); await wire; discardChatDeliveries(id); await closeLiveAcpSession(id);
	}
});

const bridgeKind = { id: "bridge-lesson", label: "Bridge lesson", record: "graph", prompts: { prober: "Assess.", teacher: "Teach." } } as const;
const bridgeModel = { provider: "antigravity", id: "fixture-model", thinkingLevel: "off" } as const;
const bridgeOutcome = "Bridge canonical worker result";
const bridgePresentation = { text: "Bridge formatted result", data: "Bridge private rendered data" };
const bridgeTaskStore = createPluginTaskRecordStore(join(dist, "..", "data", "tasks"));

async function untilBridge<T>(observe: () => T | undefined | false, description: string): Promise<T> {
	const deadline = Date.now() + 5000;
	for (;;) {
		const value = observe();
		if (value !== undefined && value !== false) return value;
		assert(Date.now() < deadline, description);
		await new Promise(resolve => setTimeout(resolve, 16));
	}
}

async function bridgeFixture(options: {
	native?: boolean;
	prepare?: (input: object) => void | Promise<void>;
	format?: () => Promise<void>;
	replayCallId?: string;
} = {}) {
	const unregisterKind = ctx.registerSessionKind(bridgeKind);
	const id = options.native ? chatStore.createChat("Native worker bridge", "practice").id
		: chatStore.createChat("Worker bridge", `${pluginId}:bridge-lesson`, { shape: "teaching", recordKindId: "graph" }).id;
	chatStore.saveSettings(id, { model: bridgeModel });
	await refreshAntigravityCatalog();
	const before = entries().length;
	const knownTasks = new Set(ctx.workers.list().map(task => task.id));
	const tasks = () => ctx.workers.list().filter(task => !knownTasks.has(task.id));
	const unregisterWorker = ctx.workers.register({
		id: "bridge-worker", instructions: "Submit the fixture result.", resultSchema: Type.String(),
		tools: () => [{ name: "bridge_progress", label: "Progress fixture", description: "Fixture", parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text" as const, text: "Ready" }], details: {} }) }],
	});
	let formats = 0;
	const unregisterTool = ctx.registerTools({ agents: ["prober", "teacher", "practice"], create(context) {
		const tool = ctx.createBackgroundTool(context, {
			name: "bridge_background", label: "Bridge fixture", description: "Fixture", parameters: Type.Object({}), workerId: "bridge-worker",
			async prepare(input) {
				await options.prepare?.(input);
				return { input: {}, model: bridgeModel, prompt: "Bridge worker input" };
			},
			async format() {
				formats++;
				await options.format?.();
				return bridgePresentation;
			},
		});
		const replay = options.replayCallId;
		// MCP assigns fresh host IDs even for identical JSON-RPC requests. Set
		// only this ID at the adapter boundary to simulate a bridge retry.
		return [replay ? { ...tool, execute: (_id, ...args) => tool.execute(replay, ...args) } : tool];
	} });
	writeFileSync(workerGate, "hold");
	const releaseWorker = () => rmSync(workerGate, { force: true });
	const foreground = turn(id, { type: "text", text: "Bridge foreground input" });
	const events = () => entries().slice(before);
	return {
		id, foreground, before, tasks, events, releaseWorker, unregisterKind, formats: () => formats,
		async close() {
			releaseWorker();
			try {
				await foreground;
				await Promise.all(tasks().map(task => ctx.workers.wait(task.id)));
				await untilBridge(() => jobStore.listJobs(id).every(job => !isJobLive(job.id)), "worker bridge did not settle during cleanup");
			} finally {
				unregisterTool(); unregisterWorker(); unregisterKind(); discardChatDeliveries(id);
				await closeLiveAcpSession(id);
			}
		},
	};
}

type BridgeFixture = Awaited<ReturnType<typeof bridgeFixture>>;
async function bridgeForeground(fixture: BridgeFixture, wire = fixture.foreground, since = fixture.before) {
	assert.match(await wire, /Bridge foreground reply/);
	assert.equal(turnFailure(fixture.id), undefined);
	const call = await waitForNativeCall(since, event => event.method === "bridge-foreground-result");
	const result = call.result as { content?: { text?: string }[]; isError?: boolean } | undefined;
	assert(result, "an actual MCP bridge response is required");
	assert(!fixture.events().some(event => event.pid === call.pid && event.method === "session/cancel"));
	assert.match(JSON.stringify(chatStore.getChat(fixture.id)?.messages), /Bridge foreground reply/);
	return result;
}

function assertBridgeRefusal(response: Awaited<ReturnType<typeof bridgeForeground>>) {
	assert.equal(response.isError, true, JSON.stringify(response));
	assert.match(response.content?.[0]?.text ?? "", /Background (operation wait|tool call) aborted/i);
}

async function bridgeAccepted(fixture: BridgeFixture) {
	const result = await bridgeForeground(fixture);
	assert.notEqual(result.isError, true);
	assert.match(result.content?.[0]?.text ?? "", /Dispatched bridge_background/);
	const jobs = jobStore.listJobs(fixture.id);
	assert.equal(jobs.length, 1);
	const [job] = jobs;
	assert(job?.plugin?.taskId);
	await waitForNativeCall(fixture.before, event => event.method === "bridge-worker-held");
	assert.equal(bridgeTaskStore.get(job.plugin.taskId)?.status, "running");
	assert.equal(jobStore.getJob(job.id)?.status, "running");
	return { job, taskId: job.plugin.taskId };
}

for (const mode of ["revoked", "reserved", "current"] as const) test(`ACP worker bridge: ${mode} while preparing inside an admitted foreground turn`, { timeout: 15_000 }, async () => {
	const preparing = Promise.withResolvers<void>();
	const prepared = Promise.withResolvers<void>();
	const fixture = await bridgeFixture({ prepare: () => { preparing.resolve(); return prepared.promise; } });
	let reservation: ReturnType<typeof reserveChatDeletion>;
	try {
		await Promise.race([preparing.promise, fixture.foreground.then(() => assert.fail("ACP finished without entering prepare"))]);
		assert.deepEqual(jobStore.listJobs(fixture.id), []);
		assert.deepEqual(fixture.tasks(), []);
		if (mode === "revoked") fixture.unregisterKind();
		// Simulate reservation at this admission boundary; real deletion still
		// refuses a running foreground turn or accepted live worker below.
		if (mode === "reserved") {
			reservation = reserveChatDeletion([fixture.id]);
			assert(reservation && chatDeletionReserved(fixture.id));
		}
		prepared.resolve();
		if (mode === "current") {
			const { job, taskId } = await bridgeAccepted(fixture);
			fixture.releaseWorker();
			assert.deepEqual(await ctx.workers.wait(taskId), { id: taskId, status: "succeeded", result: bridgeOutcome });
			await untilBridge(() => jobStore.getJob(job.id)?.delivery?.status === "delivered", "current job did not reach the learner's ACP chat");
			assert.equal(fixture.formats(), 1);
			assert.match(JSON.stringify(chatStore.getChat(fixture.id)?.messages), /Bridge delivery reply/);
			return;
		}
		assertBridgeRefusal(await bridgeForeground(fixture));
		assert.deepEqual(fixture.tasks(), [], "no task was accepted at the MCP boundary");
		assert.deepEqual(jobStore.listJobs(fixture.id), [], "no linked Job was written");
	} finally {
		prepared.resolve(); reservation?.release(); await fixture.close();
	}
});

test("ACP worker bridge: a compatible replacement cannot claim an orphaned acceptance", { timeout: 15_000 }, async () => {
	const allowPrepare = Promise.withResolvers<void>();
	let prepares = 0;
	const fixture = await bridgeFixture({ replayCallId: "bridge-orphan-retry", prepare: () => { prepares++; return allowPrepare.promise; } });
	let orphan: { id: string; jobs: number } | undefined;
	let jobWrites = 0;
	let turns = 0;
	const off = subscribe(event => {
		if (event.type === "jobs-changed" && event.chatId === fixture.id) jobWrites++;
		if (event.type === "turn-started" && event.chatId === fixture.id) turns++;
		if (event.type !== "activity-changed" || orphan) return;
		const row = pluginWorkerActivities().find(activity => activity.pluginId === pluginId && activity.definitionId === "bridge-worker" && activity.status === "queued");
		if (!row || bridgeTaskStore.get(row.taskId)?.status !== "queued") return;
		orphan = { id: row.taskId, jobs: jobStore.listJobs(fixture.id).length };
		fixture.unregisterKind();
	});
	let offReplacement: (() => void) | undefined;
	try {
		allowPrepare.resolve();
		assertBridgeRefusal(await bridgeForeground(fixture));
		assert(orphan, "synchronous activity notification observed the queued task");
		assert.equal(orphan.jobs, 0, "cutoff took place before Job linkage");
		assert.deepEqual(jobStore.listJobs(fixture.id), []);
		await waitForNativeCall(fixture.before, event => event.method === "bridge-worker-held");
		fixture.releaseWorker();
		assert.deepEqual(await ctx.workers.wait(orphan.id), { id: orphan.id, status: "succeeded", result: bridgeOutcome });
		offReplacement = ctx.registerSessionKind(bridgeKind);
		assert.equal(classifyChatSessionKind(chatStore.getChat(fixture.id)!, host).status, "plugin");
		const beforeRetry = entries().length;
		const retry = turn(fixture.id, { type: "text", text: "Bridge foreground input retry" });
		assertBridgeRefusal(await bridgeForeground(fixture, retry, beforeRetry));
		assert.equal(prepares, 1, "same bridge call identity must not replay preparation");
		assert.deepEqual(fixture.tasks().map(task => task.id), [orphan.id]);
		assert.deepEqual(jobStore.listJobs(fixture.id), []);
		assert.equal(jobWrites, 0);
		assert.equal(fixture.formats(), 0);
		assert.equal(turns, 2, "only the two learner turns started");
		assert.doesNotMatch(JSON.stringify(chatStore.getChat(fixture.id)?.messages), /Bridge formatted result|Bridge canonical worker result|Bridge delivery reply/);
	} finally { off(); offReplacement?.(); await fixture.close(); }
});

test("ACP worker bridge: an author-owned argument accessor cannot revoke inside a Job write", { timeout: 15_000 }, async () => {
	const allowPrepare = Promise.withResolvers<void>();
	let reads = 0;
	const fixture = await bridgeFixture({ async prepare(input) {
		await allowPrepare.promise;
		// MCP supplied plain JSON. Author code can still install an accessor
		// onto the validated object it receives. The separate worker input
		// stays plain so only the linked Job argument path is under test.
		Object.defineProperty(input, "bridgeDerived", { enumerable: true, get() {
			reads++;
			if (reads === 1) fixture.unregisterKind();
			return "Bridge derived input";
		} });
	} });
	let jobWrites = 0;
	const off = subscribe(event => { if (event.type === "jobs-changed" && event.chatId === fixture.id) jobWrites++; });
	try {
		allowPrepare.resolve();
		assertBridgeRefusal(await bridgeForeground(fixture));
		assert.equal(jobWrites, 0, "no author-visible input is written after the accessor revokes");
		assert.equal(reads, 1, "normalization runs the accessor once before the final guard");
		assert.deepEqual(jobStore.listJobs(fixture.id), []);
		assert.deepEqual(fixture.tasks(), []);
		assert.equal(fixture.formats(), 0);
		assert.doesNotMatch(JSON.stringify(chatStore.getChat(fixture.id)?.messages), /Bridge derived input|Bridge delivery reply/);
	} finally { off(); await fixture.close(); }
});

function assertBridgeContentFree(job: JobRecord) {
	assert(["done", "error"].includes(job.status));
	assert.equal(job.result, undefined);
	assert.equal(job.error, undefined);
	assert.equal(job.delivery, undefined);
}

for (const mode of ["before settlement", "during format"] as const) test(`ACP worker bridge: revocation ${mode} fences the linked Job without ending the task`, { timeout: 15_000 }, async t => {
	const formatted = Promise.withResolvers<void>();
	const fixture = await bridgeFixture({ format: () => formatted.promise });
	try {
		const { job, taskId } = await bridgeAccepted(fixture);
		const deletion = await deleteChatSession(fixture.id, "preserve");
		assert(!deletion.ok);
		assert.equal(deletion.status, 409);
		assert.equal(deletion.code, "jobs_running");
		assert.deepEqual(deletion.jobIds, [job.id]);
		assert.equal(chatDeletionReserved(fixture.id), false);
		assert.equal(bridgeTaskStore.get(taskId)?.status, "running", "C2 must not cancel accepted computation");
		let generic: JobRecord | undefined;
		if (mode === "during format") {
			fixture.releaseWorker();
			await untilBridge(() => fixture.formats() === 1, "the lawful generic commit did not reach format");
			generic = jobStore.getJob(job.id)!;
			assert.equal(generic.status, "done");
			assert.deepEqual(generic.delivery, { kind: "result", status: "pending" });
			const result = generic.result as PluginBackgroundResult;
			assert.match(result.text, /completed successfully/);
			assert.deepEqual(result.outcome, { id: taskId, status: "succeeded", result: bridgeOutcome });
		}
		const saved = chatStore.getChat(fixture.id);
		const beforeCutoff = jobStore.getJob(job.id)!;
		const writes: JobRecord[] = [];
		const update = jobStore.updateJob;
		t.mock.method(jobStore, "updateJob", (...args: Parameters<typeof update>) => {
			const next = update(...args);
			if (next?.id === job.id) writes.push(jobStore.getJob(job.id)!);
			return next;
		});
		fixture.unregisterKind();
		// Another task using the same still-enabled plugin and worker definition
		// remains independent of the revoked chat's authority.
		const unrelated = mode === "before settlement" ? ctx.workers.start("bridge-worker", {
			requestId: "unrelated-acp-bridge", input: {}, model: bridgeModel, prompt: "Bridge worker input", purpose: "background",
		}) : undefined;
		fixture.releaseWorker(); formatted.resolve();
		assert.deepEqual(await ctx.workers.wait(taskId), { id: taskId, status: "succeeded", result: bridgeOutcome });
		const task = bridgeTaskStore.get(taskId);
		assert.equal(task?.result, bridgeOutcome);
		assert.equal(task.usage?.inputTokens, 7, "native usage still belongs to the task");
		if (unrelated) assert.deepEqual(await ctx.workers.wait(unrelated.id), { id: unrelated.id, status: "succeeded", result: bridgeOutcome });
		await untilBridge(() => !isJobLive(job.id) && jobStore.getJob(job.id)?.delivery?.status !== "pending", "revoked Job did not settle");
		const final = jobStore.getJob(job.id)!;
		assert.deepEqual(chatStore.getChat(fixture.id), saved);
		assert(!fixture.events().some(event => event.method === "session/prompt" && /Bridge formatted result|Bridge canonical worker result/.test(JSON.stringify(event.prompt))));
		if (generic) {
			const { delivery, ...retained } = generic;
			assert.equal(delivery?.status, "pending");
			for (const written of [...writes, final]) assert.deepEqual(written, retained, "clearing pending is the only post-cutoff change");
			assert.equal(fixture.formats(), 1);
		} else {
			assertBridgeContentFree(final);
			assert.equal(fixture.formats(), 0);
			for (const written of [...writes, final]) {
				assertBridgeContentFree(written);
				assert.deepEqual(written.usage, beforeCutoff.usage, "late native usage stays with the task");
				assert.equal(written.activity, beforeCutoff.activity, "the bridge writes no activity after cutoff");
			}
		}
	} finally { formatted.resolve(); await fixture.close(); }
});

for (const mode of ["revoked", "compatible", "generic already committed", "unbound"] as const) test(`ACP worker bridge: ${mode} on real host restart`, { timeout: 20_000 }, async () => {
	const formatted = Promise.withResolvers<void>();
	const fixture = await bridgeFixture({ native: mode === "unbound", format: () => formatted.promise });
	try {
		const { job, taskId } = await bridgeAccepted(fixture);
		const data = process.env.LH_DATA_DIR!;
		const jobFile = join("jobs", `${job.id}.json`);
		const runningJob = readFileSync(join(data, jobFile));
		fixture.releaseWorker();
		await untilBridge(() => fixture.formats() === 1, "the lawful generic commit did not reach format");
		assert.equal((await ctx.workers.wait(taskId)).status, "succeeded");
		const genericJob = readFileSync(join(data, jobFile));
		if (mode === "revoked") fixture.unregisterKind();
		await closeLiveAcpSession(fixture.id);
		// Use files produced by real MCP acceptance, not manufactured tasks.
		// Fork the crash window after task success, with either the earlier
		// running Job or its lawful generic commit before formatting finished.
		const restartData = mkdtempSync(join(root, "bridge-restart-"));
		const taskFile = join("plugins", pluginId, "data", "tasks", `${taskId}.json`);
		const taskBytes = readFileSync(join(data, taskFile));
		for (const file of [taskFile, join("chats", `${fixture.id}.json`), join("plugins", pluginId, "dist", "manifest.json"), join("plugins", pluginId, "dist", "backend.cjs"), "settings.json"]) {
			const target = join(restartData, file);
			mkdirSync(dirname(target), { recursive: true });
			copyFileSync(join(data, file), target);
		}
		mkdirSync(join(restartData, "jobs"));
		writeFileSync(join(restartData, jobFile), mode === "generic already committed" ? genericJob : runningJob);
		const beforeRestart = entries().length;
		const restartHost = () => spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
			import assert from 'node:assert/strict';
			import { setTimeout as delay } from 'node:timers/promises';
			import { Type } from 'typebox';
			import { getPluginHost } from './src/server/plugins.ts';
			import { classifyChatSessionKind } from './src/server/session-kinds.ts';
			import { stores } from './src/server/stores.ts';
			import { recoverStaleJobs } from './src/server/jobs.ts';
			import { closeLiveAcpSession } from './src/agent/antigravity/acp-agent.ts';
			import './src/server/chat-handler.ts'; // wire the real ACP turn runner
			const [id, jobId, pluginId, kind, mode] = process.argv.slice(1);
			const host = await getPluginHost();
			await host.setCommunityEnabled(true);
			await host.setEnabled(pluginId, true);
			const ctx = await host.call(pluginId, 'context');
			const off = mode === 'revoked' ? undefined : ctx.registerSessionKind(JSON.parse(kind));
			// ACP cold resume verifies the original tool signature. The control
			// must offer that same schema without running prepare or format.
			const offTool = mode === 'unbound' ? ctx.registerTools({ agents: ['practice'], create: context => [ctx.createBackgroundTool(context, {
				name: 'bridge_background', label: 'Bridge fixture', description: 'Fixture', parameters: Type.Object({}), workerId: 'bridge-worker',
				prepare() { assert.fail('unexpected prepare on recovery'); },
				format() { assert.fail('unexpected format on recovery'); },
			})] }) : undefined;
			try {
				const before = stores.chatStore.getChat(id);
				assert.equal(classifyChatSessionKind(before, host).status, mode === 'unbound' ? 'native' : mode === 'revoked' ? 'unavailable' : 'plugin');
				recoverStaleJobs();
				const deadline = Date.now() + 5000;
				for (;;) {
					const job = stores.jobStore.getJob(jobId);
					const chat = stores.chatStore.getChat(id);
					const resumed = mode !== 'unbound' || /Bridge delivery reply/.test(JSON.stringify(chat.messages));
					if (job.status !== 'running' && job.delivery?.status !== 'pending' && resumed) break;
					assert(Date.now() < deadline, JSON.stringify({ job, messages: chat.messages }));
					await delay(16);
				}
				const after = stores.chatStore.getChat(id);
				if (mode === 'unbound') assert.match(JSON.stringify(after.messages), /Bridge delivery reply/);
				else assert.deepEqual(after, before, 'bound recovery cannot add any chat delivery');
			} finally { await closeLiveAcpSession(id); offTool?.(); off?.(); await host.dispose(); }
		`, fixture.id, job.id, pluginId, JSON.stringify(bridgeKind), mode], { encoding: "utf8", timeout: 9000 });
		// ACP resume binds the absolute data root. Temporarily mount the fork at
		// that same scratch path, while the parent is synchronously blocked.
		const parentData = `${restartData}-parent`;
		renameSync(data, parentData);
		let restart: ReturnType<typeof restartHost>;
		try {
			renameSync(restartData, data);
			try { restart = restartHost(); } finally { renameSync(data, restartData); }
		} finally { renameSync(parentData, data); }
		assert.equal(restart.status, 0, restart.stderr || String(restart.error ?? ""));
		const final = JSON.parse(readFileSync(join(restartData, jobFile), "utf8")) as JobRecord;
		assert.deepEqual(readFileSync(join(restartData, taskFile)), taskBytes, "settled worker task remains unmodified");
		const prompts = entries().slice(beforeRestart).filter(event => event.method === "session/prompt");
		if (mode === "unbound") {
			assert.equal(prompts.length, 1, "restore one real wake without replaying the worker");
			assert.match(resumedPrompt(beforeRestart), /Bridge canonical worker result/);
			assert.equal(final.status, "done");
			assert.equal(final.delivery?.status, "delivered");
			assert.deepEqual((final.result as PluginBackgroundResult).outcome, { id: taskId, status: "succeeded", result: bridgeOutcome });
		} else {
			assert.deepEqual(prompts, [], "no bound wake or replay after restart");
			if (mode === "generic already committed") {
				const { delivery, ...retained } = JSON.parse(genericJob.toString()) as JobRecord;
				assert.equal(delivery?.status, "pending");
				assert.deepEqual(final, retained);
			} else assertBridgeContentFree(final);
		}
	} finally {
		fixture.unregisterKind(); formatted.resolve(); await fixture.close();
	}
});

test("a revoked saved binding prevents an automatic AGY wake from dispatching or consuming its marker", { timeout: 15_000 }, async () => {
	const unregister = ctx.registerSessionKind({ id: "held-wake", label: "Held wake", record: "graph", prompts: { prober: "Assess.", teacher: "Teach." } });
	const { id } = chatStore.createChat("Held native wake", `${pluginId}:held-wake`, { shape: "teaching", recordKindId: "graph" });
	chatStore.saveSettings(id, { model: { provider: "antigravity", id: "fixture-model" }, thinkingLevel: "off" });
	await refreshAntigravityCatalog();
	writeFileSync(setupGate, "hold");
	const before = entries().length;
	const wake = handleChatInput(id, { type: "steers", steers: [buildProbeHandoffSteer(id)] });
	try {
		const pid = await waitForHeldNativeSetup(before);
		const live = runningTurn(id);
		assert(live);
		const wire = new Response(live.subscribe()).text();
		unregister();
		rmSync(setupGate, { force: true });
		assert.equal((await wake).status, 403);
		assert.doesNotMatch(await wire, /probe-handoff|Describe your reasoning/);
		assert.deepEqual(chatStore.getChat(id)?.messages, []);
		assert(!chatStore.getChat(id)?.antigravityResume);
		assert(!entries().slice(before).some(e => e.pid === pid && e.method === "session/prompt"));
	} finally { unregister(); rmSync(setupGate, { force: true }); await wake; await closeLiveAcpSession(id); }
});

test("C2 deletion reserves and aborts a native Graph extraction waiting on ACP setup", { timeout: 15_000 }, async () => {
	const id = fresh();
	chatStore.saveMessages(id, [{ ...fauxAssistantMessage("A concept from the selected Graph source."), id: "fixture-acp-graph" }]);
	settingsStore.writeSettings({ version: 1, antigravity: { enabled: true }, models: { cheap: { model: { provider: "antigravity", id: "fixture-model" } } } });
	await refreshAntigravityCatalog();
	const before = entries().length;
	writeFileSync(setupGate, "hold");
	try {
		const started = await extraction.startExtraction(id);
		assert.equal(started.status, "started");
		const pid = await waitForHeldNativeSetup(before);
		const deletion = deleteChatSession(id, "purge");
		assert(chatDeletionReserved(id));
		await deletion;
		await started.done;
		assert.equal(chatStore.getChat(id), null);
		assert(!entries().slice(before).some(e => e.pid === pid && e.method === "session/prompt"));
	} finally {
		rmSync(setupGate, { force: true });
		settingsStore.writeSettings({ version: 1, antigravity: { enabled: true } });
	}
});

test("the shared C2 unlink retires local native resume ownership only on success", { timeout: 15_000 }, async t => {
	const id = fresh();
	await refreshAntigravityCatalog();
	const model = antigravityModels().find(model => model.id === "fixture-model");
	assert(model);
	const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Fixture" }, streamFn: rejectAntigravityStream }), { chatId: id });
	try {
		await wrapped.prompt("Retention fixture");
		assert(commitLiveAcpSession(id, wrapped.state.messages));
		assert(hasEphemeralAcpResume(id));
		const failure = t.mock.method(chatStore, "deleteChat", () => false);
		try {
			assert.equal((await deleteChatSession(id, "preserve")).ok, false);
			assert(hasEphemeralAcpResume(id), "an unsuccessful unlink does not retire local authority");
		} finally { failure.mock.restore(); }
		assert.equal((await deleteChatSession(id, "preserve")).ok, true);
		assert.equal(chatStore.getChat(id), null);
		assert.equal(hasEphemeralAcpResume(id), false);
	} finally { await closeLiveAcpSession(id); }
});

test("fresh annotated sibling batch preserves exact results even when sibling calls reuse an ID", { timeout: 20_000 }, async () => {
	const id = fresh();
	try {
		await turn(id, { type: "text", text: "Start community" });
		const saved = chatStore.getChat(id)!;
		const original = pendingPluginQuestionOf(saved.messages);
		assert(original);
		const source = saved.messages.find(message => message.id === original.occurrence.messageId);
		assert(source?.role === "assistant");
		const sourceCall = source.content[original.occurrence.contentIndex];
		assert(sourceCall?.type === "toolCall");
		const first = { ...original, occurrence: { ...original.occurrence, contentIndex: 1 }, input: { question: "First plugin sibling", payload: original.input.payload } };
		const second = { ...original, questionId: "second-plugin-sibling", occurrence: { ...original.occurrence, contentIndex: 2 }, input: { question: "Second plugin sibling", payload: original.input.payload } };
		const batch = { ...source, content: [
			{ type: "text" as const, text: "Oversized optional plugin prose ".repeat(9000) },
			{ ...sourceCall, arguments: first.input }, { ...sourceCall, arguments: second.input },
		], lhQuestions: { 1: first, 2: second } };
		chatStore.saveMessages(id, saved.messages.map(message => message === source ? batch : message));
		assert.equal(chatStore.getChat(id)!.antigravityResume, undefined);
		const before = entries().length;
		const answer = (snapshot: typeof first, value: string) => ({ type: "plugin-question-answer" as const, questionId: snapshot.questionId, occurrence: snapshot.occurrence, answer: value });
		assert.equal((await handleChatInput(id, answer(first, "ARCHIVED-PLUGIN-SIBLING"))).status, 200);
		assert.equal(runningTurn(id), undefined, "the first answer saves without a reaction turn");
		assert.equal(pendingPluginQuestionOf(chatStore.getChat(id)!.messages)?.questionId, second.questionId);
		assert.match(await turn(id, answer(second, "CURRENT-PLUGIN-SIBLING")), /Native reaction to both siblings/);
		const prompts = entries().slice(before).filter(entry => entry.method === "session/prompt");
		assert.equal(prompts.length, 1);
		const text = prompts[0]!.prompt!.map(block => block.text ?? "").join("\n");
		assert.match(text, /First plugin sibling/);
		assert.match(text, /Second plugin sibling/);
		assert.equal(text.split("ARCHIVED-PLUGIN-SIBLING").length - 1, 1);
		assert.equal(text.split("CURRENT-PLUGIN-SIBLING").length - 1, 1);
		assert.doesNotMatch(text, /Oversized optional plugin prose/);
		const final = chatStore.getChat(id)!;
		assert(final.antigravityResume, "the exact new transcript publishes a reference");
		assert.deepEqual(final.messages.filter(message => message.role === "toolResult" && message.lhQuestionOccurrence).map(message => message.lhQuestionOccurrence), [first.occurrence, second.occurrence]);
	} finally { await closeLiveAcpSession(id); }
});

test("cold annotated resume advances from a first answer to a distinct second pose and sends only the second answer delta", { timeout: 20_000 }, async () => {
	const id = fresh();
	try {
		await turn(id, { type: "text", text: "Start community" });
		const firstPose = chatStore.getChat(id)!;
		const first = pendingPluginQuestionOf(firstPose.messages);
		assert(first && firstPose.antigravityResume);
		await cool(id);
		const beforeFirst = entries().length;
		await turn(id, { type: "plugin-question-answer", questionId: first.questionId, occurrence: first.occurrence, answer: "FIRST-OF-TWO-ANSWER" });
		assert.match(resumedPrompt(beforeFirst), /FIRST-OF-TWO-ANSWER/);
		const secondPose = chatStore.getChat(id)!;
		const second = pendingPluginQuestionOf(secondPose.messages);
		assert(second && secondPose.antigravityResume);
		assert.equal(second.input.question, "Second distinct question");
		assert.notEqual(second.questionId, first.questionId);
		assert.notDeepEqual(second.occurrence, first.occurrence);
		assert.notDeepEqual(secondPose.antigravityResume, firstPose.antigravityResume);
		assert(verifyAcpResumePrefix({ owner: id, reference: secondPose.antigravityResume, messages: secondPose.messages, modelId: "fixture-model", thinkingLevel: "off" }));
		assert.equal(pendingPluginQuestionOf((await get(id)).messages)?.questionId, second.questionId);
		const beforeStale = entries().length;
		const stale = await handleChatInput(id, { type: "plugin-question-answer", questionId: first.questionId, occurrence: first.occurrence, answer: "Stale first answer" });
		assert(!stale.ok, "the first occurrence cannot be answered again");
		assert.equal(entries().length, beforeStale, "stale first occurrence never reaches native dispatch");
		assert.deepEqual(chatStore.getChat(id), secondPose);
		await cool(id);
		const beforeSecond = entries().length;
		assert.match(await turn(id, { type: "plugin-question-answer", questionId: second.questionId, occurrence: second.occurrence, answer: "SECOND-OF-TWO-ANSWER" }), /Native reaction to the learner/);
		const final = chatStore.getChat(id)!;
		assert.equal(pendingPluginQuestionOf(final.messages), undefined);
		const boundResults = final.messages.filter(message => message.role === "toolResult" && message.toolName === "community_question");
		assert.equal(boundResults.length, 2, "each actual answer is recorded once, never the private ACK");
		const secondResult = boundResults[1]; assert(secondResult?.role === "toolResult");
		assert.deepEqual(secondResult.lhQuestionOccurrence, second.occurrence);
		const answer = readPluginQuestionAnswer(secondResult.details); assert(answer);
		assert.equal(answer.answer, "SECOND-OF-TWO-ANSWER");
		const prompt = resumedPrompt(beforeSecond);
		assert.equal(prompt, `[Tool result for community_question]:\n${JSON.stringify(answer)}\n`);
		assert.doesNotMatch(prompt, /FIRST-OF-TWO-ANSWER|Start community|PRIVATE-PROBE-REFERENCE|PRIVATE-SECOND-REFERENCE|Question posed/);
		assert.match(final.antigravityResume?.fingerprint ?? "", /^v4:/);
	} finally { await closeLiveAcpSession(id); }
});

for (const reason of ["dismissed", "incompatible"] as const) test(`actual host native ${reason} disposition is local, never grades, and cold next turn sends only bound cancellation and new text`, { timeout: 20_000 }, async () => {
	const id = fresh(), beforeGrade = grades.length;
	try {
		await turn(id, { type: "text", text: "Start community" });
		const posed = chatStore.getChat(id)!;
		const pending = pendingPluginQuestionOf(posed.messages);
		assert(pending);
		assert(posed.antigravityResume);
		await closeLiveAcpSession(id);
		const before = entries().length;
		if (reason === "dismissed") {
			const response = await dismiss(new Request(`http://localhost/api/chats/${id}/dismiss`, { method: "POST", body: JSON.stringify({ input: { type: "dismiss-plugin-question", questionId: pending.questionId, occurrence: pending.occurrence } }) }), { params: Promise.resolve({ id }) });
			assert.equal(response.status, 200, await response.text());
		} else {
			offCommunity();
			offCommunity = ctx.registerQuestionType({ ...communityDefinition, contractVersion: 2, incompatibleContractVersions: [1] });
			assert.equal(pendingPluginQuestionOf((await get(id)).messages), undefined, "actual GET reconciles explicit compatibility disposition");
		}
		assert.equal(entries().length, before, "no native process on local disposition");
		const dismissed = chatStore.getChat(id)!;
		assert.equal(pendingPluginQuestionOf(dismissed.messages), undefined);
		assert.deepEqual(dismissed.antigravityResume, posed.antigravityResume);
		const result = dismissed.messages.find(message => message.role === "toolResult" && message.lhQuestionOccurrence?.messageId === pending.occurrence.messageId);
		assert(result?.role === "toolResult");
		assert.equal(readPluginQuestionCancellation(result.details, pending)?.reason, reason);
		assert.equal(grades.length, beforeGrade);
		await cool(id);
		const beforeTurn = entries().length;
		assert.match(await turn(id, { type: "text", text: "New task after dismissal" }), /Native reaction to the learner/);
		const prompt = resumedPrompt(beforeTurn);
		assert(prompt.includes(pluginQuestionCancellationText(reason)));
		assert.match(prompt, /New task after dismissal/);
		assert.doesNotMatch(prompt, /Start community|PRIVATE-PROBE-REFERENCE|Question posed/);
		assert.equal(grades.length, beforeGrade);
		assert.match(chatStore.getChat(id)!.antigravityResume?.fingerprint ?? "", /^v4:/);
	} finally {
		await closeLiveAcpSession(id);
		if (reason === "incompatible") {
			offCommunity();
			offCommunity = ctx.registerQuestionType(communityDefinition);
		}
	}
});
