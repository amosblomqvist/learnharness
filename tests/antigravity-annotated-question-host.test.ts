import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Type } from "typebox";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { definition as codingDefinition } from "../plugins/coding-questions/src/contract.ts";
import type { PluginBackendContext } from "../src/core/plugins.ts";

// An actual Community registration, using the shipped Coding Questions
// schema. The grader returns a fixed observation, never executes code.
const root = mkdtempSync(join(tmpdir(), "lh-agy-annotated-host-"));
const oldPath = process.env.PATH;
const bin = join(root, "bin"), log = join(root, "calls.jsonl"), script = join(root, "fixture.cjs");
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
writeFileSync(script, `
const fs = require('node:fs');
const record = value => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({pid:process.pid,...value})+'\\n');
if(process.argv.includes('--version')) {record({method:'--version'});console.log('1.5.28');process.exit();}
const rl = require('node:readline').createInterface({input:process.stdin});
const send = obj => process.stdout.write(JSON.stringify(obj)+'\\n');
let server, resumed;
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
  reply({sessionId,configOptions:[{id:'model',type:'select',currentValue:'fixture-model',options:[{value:'fixture-model',name:'Fixture model'}]}]});
 } else if(method==='session/prompt') {
  const text=JSON.stringify(params.prompt);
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
 } else if(method==='session/close') reply({});
});`);
writeFileSync(join(bin, "agy"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, { mode: 0o700 });
process.env.PATH = `${bin}:${oldPath}`;
const { settingsStore } = await import("../src/store/settings.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { getPluginHost } = await import("../src/server/plugins.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { runningTurn, turnFailure } = await import("../src/server/turn-runs.ts");
const { newUserMessage, pendingPluginQuestionOf, pluginQuestionCallsOf } = await import("../src/core/native-messages.ts");
const { sideChatLessonDocument } = await import("../src/core/side-chat.ts");
const { readPluginQuestionAnswer, readPluginQuestionCancellation, pluginQuestionCancellationText } = await import("../src/core/plugin-questions.ts");
const { closeLiveAcpSession, verifyAcpResumePrefix } = await import("../src/agent/antigravity/acp-agent.ts");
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
// Consumer and source API shapes are the same; the test purposely does not
// import the backend runner or execute the authored test recipe.
const offCoding = ctx.registerQuestionType({ ...codingDefinition, gradeAnswer: context => {
	grades.push(context.answer);
	return gradeObservation;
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
