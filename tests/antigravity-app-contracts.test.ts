import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Type } from "typebox";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";

const scratch = mkdtempSync(join(tmpdir(), "lh-agy-app-contracts-"));
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = join(scratch, "auth.json");
after(() => rmSync(scratch, { recursive: true, force: true }));
const { createProberAgent, createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
const { runSubagent } = await import("../src/agent/subagents/pi-run.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { runPdfReaderAgent } = await import("../src/agent/subagents/pdf-reader.ts");
const { modelFromAntigravityOffer } = await import("../src/agent/antigravity/catalog.ts");
const { closeLiveAcpSession, commitLiveAcpSession } = await import("../src/agent/antigravity/acp-agent.ts");
const { newUserMessage, pendingPluginQuestionOf } = await import("../src/core/native-messages.ts");
const { preparePluginQuestionType } = await import("../src/core/plugin-questions.ts");
const { runPiTurn } = await import("../src/server/pi/ui-stream.ts");
const { pluginQuestionLedgerFor } = await import("../src/agent/plugin-question-tools.ts");
const { NativeConfirmedInputs } = await import("../src/server/pi/native-confirmed-inputs.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { persistTurn } = await import("../src/server/turn-service.ts");
const { registerLiveAgent, unregisterLiveAgent, steerLiveChat, reconcileUserSteers, discardChatDeliveries } = await import("../src/server/jobs.ts");

const engine = {
	model: modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" }),
	level: "off" as const,
	streamFn: () => { throw new Error("Native ACP must not run Pi inference"); },
};

const fixtureScript = (promptProgram: string) => `
const rl = require('node:readline').createInterface({ input: process.stdin });
let server;
const sessionId = 'fixture-session';
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
const reply = (id,result) => send({ jsonrpc:'2.0', id, result });
async function tool(name,args,id) {
  const response=await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}})});
  return (await response.json()).result;
}
rl.on('line', async line => {
  const request = JSON.parse(line);
  if (request.method === 'initialize') reply(request.id,{protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.16'},agentCapabilities:{promptCapabilities:{image:true},mcpCapabilities:{http:true},sessionCapabilities:{resume:{}}}});
  else if (request.method === 'session/new' || request.method === 'session/resume') {
    server=request.params.mcpServers[0];
    reply(request.id,{sessionId,configOptions:[{id:'model',type:'select',currentValue:'gemini-4-neon',options:[{value:'gemini-4-neon',name:'Gemini Neon'}]}]});
  } else if (request.method === 'session/prompt') {
    ${promptProgram}
  }
});`;
const runFixture = (program: string): RunAcpBinary => (_args, options) => spawn(process.execPath, ["-e", fixtureScript(program)], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });
const runAcp = runFixture(`
    const result=await tool('plugin_code',{question:'Write a value.',payload:{privateReference:'fixture-secret'}},1);
    if (result?.isError) return reply(request.id,{stopReason:'refusal'});
    // The host must close this run's tool admission at the successful pose.
    await tool('ordinary',{},2);
    reply(request.id,{stopReason:'cancelled',usage:{inputTokens:12,outputTokens:4,totalTokens:16}});
`);

test("native teacher binds plugin question occurrence ledger before execution, closes tool admission and counts aggregate usage once", { timeout: 15_000 }, async () => {
	const chatId = "agy-plugin-question";
	let ordinaryExecutions = 0;
	const usages: number[] = [];
	const input = newUserMessage("Start");
	const dispatched: (readonly LhMessage[])[] = [];
	const definition = preparePluginQuestionType({ id: "code", label: "Code", contractVersion: 1, showThinking: true,
		questionSchema: Type.Object({ privateReference: Type.String() }), answerSchema: Type.String(),
		probe: { toolName: "plugin_code", description: "Pose a code question." } });
	const agent = createProberAgent({ chatId } as never, {
		chatId, engine, runAcp, messages: [input], onUsage: usage => usages.push(usage.totalTokens),
		onNativePromptDispatched: messages => dispatched.push(messages as readonly LhMessage[]),
		pluginContributions: () => ({ instructions: [], tools: [{ name: "ordinary", label: "ordinary", description: "Ordinary tool", parameters: Type.Object({}), execute: async () => { ordinaryExecutions++; return { details: null, content: [] }; } }],
			questionTypes: [{ pluginId: "fixture", definition, variant: "probe", signal: new AbortController().signal, requireActive() {} }] }),
	});
	try {
		assert(pluginQuestionLedgerFor(agent), "ledger belongs to the agent registered with the app");
		let canonical: LhMessage[] = [];
		const handle = runPiTurn({ agent, onFinish: messages => { canonical = messages as LhMessage[]; } });
		const wire = await new Response(handle.subscribe()).text();
		await agent.waitForIdle();
		const pending = pendingPluginQuestionOf(canonical);
		assert(pending, "native validated call produces a canonical question occurrence");
		assert.equal(pending.input.question, "Write a value.");
		assert.equal(pending.occurrence.toolName, "plugin_code");
		assert.equal(ordinaryExecutions, 0, "successful question stops subsequent tool admission");
		assert.equal(canonical.filter(message => message.role === "toolResult").length, 0, "temporary native acknowledgement is not stored");
		assert(!wire.includes('"type":"tool_execution_end"'), "temporary acknowledgement is not projected to wire");
		assert.deepEqual(usages, [16], "only actual native prompt aggregate usage is counted");
		assert.equal(dispatched.length, 1);
		assert(dispatched[0]!.some(message => message.id === input.id), "dispatch reports its own assembled source context");
		assert.equal(commitLiveAcpSession(chatId, canonical), undefined, "a plugin occurrence's canonical transcript cannot inherit a mismatched native acknowledgement prefix");
	} finally { await closeLiveAcpSession(chatId); }
});

const ordinaryTool = (execute: () => void) => ({
	name: "ordinary", label: "Ordinary", description: "Fixture tool", parameters: Type.Object({}),
	execute: async () => { execute(); return { content: [{ type: "text" as const, text: "ok" }], details: null }; },
});

for (const stopRule of ["cap", "shouldStop"] as const) {
	test(`native runSubagent stops host tool admission at ${stopRule} and prepares each observable continuation`, { timeout: 15_000 }, async () => {
		let requests = 0;
		let executions = 0;
		const preparedAtExecution: number[] = [];
		const steps: number[] = [];
		const usages: number[] = [];
		const result = await runSubagent([ordinaryTool(() => { executions++; preparedAtExecution.push(requests); })], {
			engine, systemPrompt: "Fixture worker", prompt: "Perform the task",
			...(stopRule === "cap" ? { maxTurns: 2 } : { shouldStop: (_message, results) => results.some(result => !result.isError) }),
			beforeRequest: () => { requests++; },
			onAssistantMessage: (_message, step) => steps.push(step),
			onUsage: usage => usages.push(usage.totalTokens),
			runAcp: runFixture(`
				await tool('ordinary',{},1);
				await tool('ordinary',{},2);
				await tool('ordinary',{},3);
				reply(request.id,{stopReason:'cancelled',usage:{inputTokens:12,outputTokens:4,totalTokens:16}});
			`),
		});
		const expected = stopRule === "cap" ? 2 : 1;
		assert.equal(executions, expected, "no admitted sibling after stop boundary");
		assert.equal(requests, expected, "next native step prepared before next host execution");
		assert.deepEqual(preparedAtExecution, Array.from({ length: expected }, (_, index) => index + 1));
		assert.deepEqual(steps, preparedAtExecution);
		assert.equal(result.newMessages.filter(message => message.role === "toolResult").length, expected);
		assert.deepEqual(usages, [16], "usage represents the reported native prompt, not invented model requests");
	});
}

const assessment = { strands: [{ strand: "derivative", assessment: "Floor: secants. Ceiling: limits untested." }], summary: "Begin with tangent slope." };

test("successful native probe_done queues a single handoff and closes host tool admission", { timeout: 15_000 }, async () => {
	const chat = chatStore.createChat("Probe stop");
	let handoffs = 0;
	let ordinary = 0;
	const agent = createProberAgent({ chatId: chat.id, chatStore, jobStore, deliver: () => { handoffs++; }, spawn: () => {} }, {
		chatId: chat.id, engine,
		pluginContributions: () => ({ instructions: [], tools: [ordinaryTool(() => ordinary++)], questionTypes: [] }),
		runAcp: runFixture(`
			await tool('probe_done',{assessment:${JSON.stringify(assessment)}},1);
			await tool('ordinary',{},2);
			reply(request.id,{stopReason:'cancelled'});
		`),
	});
	try {
		await agent.prompt("Here is my answer.");
		assert.equal(handoffs, 1);
		assert.equal(ordinary, 0);
		const result = agent.state.messages.find(message => message.role === "toolResult" && message.toolName === "probe_done");
		assert(result?.role === "toolResult" && !result.isError);
		assert.deepEqual(result.details, { ok: true });
	} finally { await closeLiveAcpSession(chat.id); }
});

test("successful native practice problem pose stops the run", { timeout: 15_000 }, async () => {
	const chat = chatStore.createChat("Practice stop", "practice");
	let ordinary = 0;
	const agent = createPracticeAgent({ chatId: chat.id, chatStore }, {
		chatId: chat.id, engine,
		pluginContributions: () => ({ instructions: [], tools: [ordinaryTool(() => ordinary++)], questionTypes: [] }),
		runAcp: runFixture(`
			await tool('problem',{statement:'Compute 2+2.',mode:'recall',modelSolution:'4'},1);
			await tool('ordinary',{},2);
			reply(request.id,{stopReason:'cancelled'});
		`),
	});
	try {
		await agent.prompt("Give me a problem.");
		assert.equal(ordinary, 0);
		assert(agent.state.messages.some(message => message.role === "assistant" && message.content.some(content => content.type === "toolCall" && content.name === "problem")));
		const result = agent.state.messages.find(message => message.role === "toolResult" && message.toolName === "problem");
		assert(result?.role === "toolResult" && !result.isError);
	} finally { await closeLiveAcpSession(chat.id); }
});

test("native PDF reader receives page images and counts consulted pages through MCP", { timeout: 15_000 }, async () => {
	const pages: number[] = [];
	const usages: number[] = [];
	const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
	const result = await runPdfReaderAgent({ path: join(import.meta.dirname, "fixtures", "sample-3page.pdf"), question: "Read page two." }, {
		engine, onUsage: usage => usages.push(usage.totalTokens),
		headless: { renderPdfPages: async (_path: string, requested: number[]) => { pages.push(...requested); return requested.map(page => ({ page, png })); } } as never,
		runAcp: runFixture(`
			const rendered=await tool('pdf_render',{pages:'2',dpi:100},1);
			if (!rendered?.content.some(block=>block.type==='image')) return reply(request.id,{stopReason:'refusal'});
			send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Page two read. (p. 2)\\nPages consulted: 2'}}}});
			reply(request.id,{stopReason:'end_turn',usage:{inputTokens:12,outputTokens:4,totalTokens:16}});
		`),
	});
	assert.deepEqual(pages, [2]);
	assert.deepEqual(result.pagesRead, [2]);
	assert.deepEqual(result.pagesConsulted, [2]);
	assert.match(result.brief, /Page two read\./);
	assert.deepEqual(usages, [16]);
});

test("native teacher validates the actual drained initial context and refuses before starting ACP", async () => {
	const initial = newUserMessage("Start");
	const queued = newUserMessage("Queued reference material");
	let started = 0;
	let dispatched = 0;
	const agent = createProberAgent({ chatId: "agy-local-refusal" } as never, {
		engine, messages: [initial], runAcp: () => { started++; throw new Error("must not spawn"); },
		onNativePromptDispatched: () => { dispatched++; },
		validateContext: messages => {
			assert(messages.includes(queued), "queued steering joined context before validation");
			throw new Error("Local context refused");
		},
	});
	agent.steer(queued);
	let canonical: LhMessage[] = [];
	const handle = runPiTurn({ agent, onFinish: messages => { canonical = messages as LhMessage[]; } });
	await new Response(handle.subscribe()).text();
	await agent.waitForIdle();
	assert.equal(started, 0);
	assert.equal(dispatched, 0, "refused context must not admit tentative side references");
	assert.equal(canonical.at(-1)?.role, "assistant");
	const last = canonical.at(-1);
	assert(last?.role === "assistant" && last.stopReason === "error" && last.errorMessage === "Local context refused");
});

test("a live composer steer refused before native dispatch is not persisted and is handed to the next run only once", async () => {
	const chat = chatStore.createChat("Steer test");
	const initial = newUserMessage("Initial learner input");
	const queued = newUserMessage("Queued learner steer");
	chatStore.saveMessages(chat.id, [initial]);
	const delivery = new NativeConfirmedInputs([initial]);
	const agent = createProberAgent({ chatId: chat.id } as never, {
		engine, chatId: chat.id, messages: [initial],
		onNativePromptDispatched: messages => delivery.notePrompt(messages),
		validateContext() { throw new Error("Local refusal"); },
		runAcp: () => { throw new Error("must not start"); },
	});
	try {
		registerLiveAgent(chat.id, agent);
		assert(steerLiveChat(chat.id, queued));
		const handle = runPiTurn({ agent, onFinish: (messages, aborted) => {
			persistTurn(chatStore, chat.id, 1, messages.filter(message => delivery.retain(message)), aborted);
			unregisterLiveAgent(chat.id);
			reconcileUserSteers(chat.id, chatStore.getChat(chat.id)!.messages);
		} });
		await new Response(handle.subscribe()).text();
		await agent.waitForIdle();
		const saved = chatStore.getChat(chat.id)!.messages;
		assert(saved.some(message => message.id === initial.id), "write-ahead input remains durable on refusal");
		assert(!saved.some(message => message.id === queued.id), "unsent live steer is not durable delivery");
		const next = createProberAgent({ chatId: chat.id } as never, { engine, chatId: chat.id, messages: saved });
		registerLiveAgent(chat.id, next);
		registerLiveAgent(chat.id, next);
		assert.equal(next.peekQueuedMessages().filter(message => (message as LhMessage).id === queued.id).length, 1);
	} finally {
		unregisterLiveAgent(chat.id);
		discardChatDeliveries(chat.id);
		await closeLiveAcpSession(chat.id);
	}
});

test("native teacher does not mutate a native session when durable invalidation fails", async () => {
	let starts = 0;
	const agent = createProberAgent({ chatId: "agy-invalidation-failure" } as never, {
		chatId: "agy-invalidation-failure", engine, messages: [newUserMessage("Start")],
		acpResume: { resume: { sessionId: "private", messageCount: 1, fingerprint: "a".repeat(64) },
			invalidateResume() { throw new Error("Durable invalidation failed"); } },
		runAcp: () => { starts++; throw new Error("must not spawn"); },
	});
	await agent.continue();
	assert.equal(starts, 0);
	const last = agent.state.messages.at(-1);
	assert(last?.role === "assistant" && last.stopReason === "error" && last.errorMessage === "Durable invalidation failed");
});
