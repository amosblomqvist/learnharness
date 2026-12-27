import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Type } from "typebox";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";
import type { PluginAgentSnapshot } from "../src/core/plugin-agents.ts";
import type { PluginHostDependencies } from "../src/server/plugin-host.ts";

const scratch = mkdtempSync(join(tmpdir(), "lh-agy-app-contracts-"));
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = join(scratch, "auth.json");
after(() => rmSync(scratch, { recursive: true, force: true }));
const { createProberAgent, createPracticeAgent, createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { runSubagent } = await import("../src/agent/subagents/pi-run.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { runPdfReaderAgent } = await import("../src/agent/subagents/pdf-reader.ts");
const { createPluginAgentService } = await import("../src/agent/plugin-agents.ts");
const { createPluginWorkerService } = await import("../src/agent/plugin-workers.ts");
const { createPluginAgentRecordStore } = await import("../src/store/plugin-agent-records.ts");
const { createPluginTaskRecordStore } = await import("../src/store/plugin-task-records.ts");
const { streamSideAnswer } = await import("../src/agent/side-chat.ts");
const { createSideChatService } = await import("../src/server/side-chat.ts");
const { createPluginHost } = await import("../src/server/plugin-host.ts");
const { ensureCompacted, kickCompaction } = await import("../src/server/compaction.ts");
const { modelFromAntigravityOffer, setAntigravityModels } = await import("../src/agent/antigravity/catalog.ts");
const { closeLiveAcpSession, commitLiveAcpSession, createAssistantSnapshot, verifyAcpResumePrefix } = await import("../src/agent/antigravity/acp-agent.ts");
const { preparePluginQuestionAnswer, preparePluginQuestionDismissal } = await import("../src/server/plugin-questions.ts");
const { PATHS } = await import("../config.ts");
const { danglingQuestionOf, newUserMessage, newPlanBlockMessage, pendingPluginQuestionOf, selectedPracticeHistoryOf, toLlmMessages } = await import("../src/core/native-messages.ts");
const { preparePluginQuestionType } = await import("../src/core/plugin-questions.ts");
const { runPiTurn } = await import("../src/server/pi/ui-stream.ts");
const { pluginQuestionLedgerFor } = await import("../src/agent/plugin-question-tools.ts");
const { NativeConfirmedInputs } = await import("../src/server/pi/native-confirmed-inputs.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { persistTurn, normalizePracticeAppend } = await import("../src/server/turn-service.ts");
const { preparePluginSessionKind } = await import("../src/core/plugin-session-kinds.ts");
const { preparePluginConcludeType, preparePluginProblemType } = await import("../src/core/plugin-problems.ts");
const { registerLiveAgent, unregisterLiveAgent, steerLiveChat, reconcileUserSteers, discardChatDeliveries } = await import("../src/server/jobs.ts");

const engine = {
	model: modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" }),
	level: "off" as const,
	streamFn: () => { throw new Error("Native ACP must not run Pi inference"); },
};
setAntigravityModels([engine.model]);

const fixtureScript = (promptProgram: string) => `
const rl = require('node:readline').createInterface({ input: process.stdin });
let server;
let resumed=false;
const sessionId = 'fixture-session';
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
const reply = (id,result) => send({ jsonrpc:'2.0', id, result });
async function tool(name,args,id) {
  const response=await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}})});
  return (await response.json()).result;
}
rl.on('line', async line => {
  const request = JSON.parse(line);
  if (request.method === 'initialize') reply(request.id,{protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.28'},agentCapabilities:{promptCapabilities:{image:true},mcpCapabilities:{http:true},sessionCapabilities:{resume:{},close:{}}}});
  else if (request.method === 'session/new' || request.method === 'session/resume') {
    resumed=request.method==='session/resume';
    server=request.params.mcpServers[0];
    if (server) await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id:0,method:'tools/list',params:{}})});
    reply(request.id,{sessionId,configOptions:[{id:'model',type:'select',currentValue:'gemini-4-neon',options:[{value:'gemini-4-neon',name:'Gemini Neon'}]}]});
  } else if (request.method === 'session/close') reply(request.id,{});
  else if (request.method === 'session/prompt') {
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

for (const availability of [undefined, "selected"] as const) test(`native ${availability ?? "additive"} quiz binds the occurrence ledger, closes tool admission and counts aggregate usage once`, { timeout: 15_000 }, async () => {
	const chatId = `agy-plugin-question-${availability ?? "additive"}`;
	let ordinaryExecutions = 0;
	const usages: number[] = [];
	const input = newUserMessage("Start");
	const dispatched: (readonly LhMessage[])[] = [];
	const definition = preparePluginQuestionType({ id: "code", label: "Code", contractVersion: 1, showThinking: true, availability,
		questionSchema: Type.Object({ privateReference: Type.String() }), answerSchema: Type.String(),
		probe: { toolName: "plugin_code", description: "Pose a code question." } });
	const agent = createProberAgent({ chatId } as never, {
		chatId, engine, runAcp, messages: [input], onUsage: usage => usages.push(usage.totalTokens),
		onNativePromptDispatched: messages => dispatched.push(messages as readonly LhMessage[]),
		pluginContributions: () => ({ instructions: [], tools: [{ name: "ordinary", label: "ordinary", description: "Ordinary tool", parameters: Type.Object({}), execute: async () => { ordinaryExecutions++; return { details: null, content: [] }; } }],
			questionTypes: [{ pluginId: "fixture", definition, variant: "probe", signal: new AbortController().signal, requireActive() {} }] }),
	});
	try {
		const ledger = pluginQuestionLedgerFor(agent);
		assert(ledger, "ledger belongs to the agent registered with the app");
		let actualAckVerified = false;
		agent.subscribe(event => {
			if (event.type !== "tool_execution_end" || event.toolName !== "plugin_code") return;
			const assistant = agent.state.messages.at(-1);
			assert(assistant?.role === "assistant");
			const call = assistant.content.find(block => block.type === "toolCall");
			assert(call?.type === "toolCall");
			assert(ledger.attestNativeAck(assistant, call, event.result));
			assert.equal(ledger.attestNativeAck(assistant, call, { ...event.result, details: {} }), undefined, "lookalike ACK has no ledger identity");
			assert.equal(ledger.attestNativeAck({ ...assistant }, call, event.result), undefined, "another assistant epoch cannot reuse the ACK");
			assert.equal(ledger.attestNativeAck(assistant, { ...call }, event.result), undefined, "another call object cannot reuse the ACK");
			actualAckVerified = true;
		});
		let canonical: LhMessage[] = [];
		const handle = runPiTurn({ agent, onFinish: messages => { canonical = messages as LhMessage[]; } });
		const wire = await new Response(handle.subscribe()).text();
		await agent.waitForIdle();
		const pending = pendingPluginQuestionOf(canonical);
		assert(pending, "native validated call produces a canonical question occurrence");
		assert.equal(pending.protocolVersion, availability === "selected" ? 3 : 1);
		assert.equal(pending.input.question, "Write a value.");
		assert.equal(pending.occurrence.toolName, "plugin_code");
		assert.equal(ordinaryExecutions, 0, "successful question stops subsequent tool admission");
		assert.equal(canonical.filter(message => message.role === "toolResult").length, 0, "temporary native acknowledgement is not stored");
		assert(!wire.includes('"type":"tool_execution_end"'), "temporary acknowledgement is not projected to wire");
		assert.deepEqual(usages, [16], "only actual native prompt aggregate usage is counted");
		assert.equal(dispatched.length, 1);
		assert(dispatched[0]!.some(message => message.id === input.id), "dispatch reports its own assembled source context");
		assert(actualAckVerified);
		// persistTurn may append this UI-only marker after the final pose.
		canonical.push(newPlanBlockMessage("fixture-plan-init", {}));
		const reference = commitLiveAcpSession(chatId, canonical);
		assert(reference?.fingerprint.startsWith("v4:"), "only the actual ledger ACK is omitted from the synchronized prefix");
		const verify = (messages: LhMessage[], owner = chatId, ref = reference) => verifyAcpResumePrefix({ owner, reference: ref, messages, modelId: engine.model.id, thinkingLevel: engine.level });
		assert(verify(canonical));
		assert(!verify(canonical, "another-chat"));
		for (const change of [{ questionId: "changed" }, { label: "changed" }, { contractVersion: 2 }, { input: { ...pending.input, payload: { privateReference: "edited" } } }]) {
			const altered = structuredClone(canonical);
			const saved = altered.find(message => message.id === pending.occurrence.messageId)!;
			saved.lhQuestions![String(pending.occurrence.contentIndex)] = { ...pending, ...change };
			assert(!verify(altered), "v4 binds host authority even when native-facing call arguments did not change");
		}
		// An exact OLD v3 digest over the same model-only projection must not
		// authorize this annotated history (not merely a wrong version label).
		const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value, (_key, entry) => entry && typeof entry === "object" && !Array.isArray(entry) ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry)).digest("hex");
		const [, promptHash, toolsHash] = reference!.fingerprint.split(":");
		const cwd = join(tmpdir(), `lh-agy-acp-${createHash("sha256").update(JSON.stringify([PATHS.data, chatId])).digest("hex")}`);
		const oldProjection = toLlmMessages(canonical).map(message => { if (message.role !== "assistant") return message; const { usage: _usage, ...rest } = message; return rest; });
		const oldRef = { ...reference!, fingerprint: `v3:${promptHash}:${toolsHash}:${hash({ version: 3, chatId, sessionId: reference!.sessionId, cwd, model: engine.model.id, thinking: engine.level, promptHash, toolsHash, messageCount: canonical.length, messages: oldProjection })}` };
		assert(!verify(canonical, chatId, oldRef));
		const answer = preparePluginQuestionAnswer({ id: chatId, messages: canonical }, { type: "plugin-question-answer", questionId: pending.questionId, occurrence: pending.occurrence, answer: "Learner answer", thinking: "Learner thinking", images: { answer: [{ type: "image", mimeType: "image/png", data: "AQ==" }] } }, () => ({ status: "available", definition, signal: new AbortController().signal, requireActive() {} }))[0]!;
		const disposition = preparePluginQuestionDismissal({ messages: canonical }, { type: "dismiss-plugin-question", questionId: pending.questionId, occurrence: pending.occurrence })[0]!;
		const forged = [
			{ ...answer, lhQuestionOccurrence: { ...pending.occurrence, messageId: "wrong" } },
			{ ...answer, content: [{ type: "text" as const, text: "Changed model-facing answer" }] },
			{ ...answer, details: {} },
			{ ...disposition, content: [{ type: "text" as const, text: "Pretend learner answer" }] },
		] as LhMessage[];
		for (const [ref, delta] of [[oldRef, [answer]], ...forged.map(entry => [reference!, [entry]]), [reference!, [answer, answer]]] as [typeof oldRef, LhMessage[]][]) {
			let spawns = 0;
			const resumed = createProberAgent({ chatId } as never, {
				chatId, engine, runAcp: () => { spawns++; throw new Error("must not spawn"); }, messages: [...canonical, ...delta],
				acpResume: { resume: ref, invalidateResume() {} },
				pluginContributions: () => ({ instructions: [], tools: [], questionTypes: [{ pluginId: "fixture", definition, variant: "probe", signal: new AbortController().signal, requireActive() {} }] }),
			});
			await resumed.continue();
			const last = resumed.state.messages.at(-1);
			assert(last?.role === "assistant" && last.stopReason === "error");
			assert.match(last.errorMessage ?? "", /saved session does not match/);
			assert.equal(spawns, 0);
		}
		const answered = createProberAgent({ chatId } as never, {
			chatId, engine, runAcp: runFixture(`
				const payload=JSON.stringify(request.params.prompt);
				if(!resumed || !payload.includes('Learner answer') || !payload.includes('Learner thinking') || !request.params.prompt.some(block=>block.type==='image'&&block.data==='AQ==') || payload.includes('Question posed') || payload.includes('Interrupted') || payload.includes('Write a value.')) return reply(request.id,{stopReason:'refusal'});
				send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Answered'}}}});
				reply(request.id,{stopReason:'end_turn'});
			`), messages: [...canonical, answer], acpResume: { resume: reference!, invalidateResume() {} },
			pluginContributions: () => ({ instructions: [], tools: [], questionTypes: [{ pluginId: "fixture", definition, variant: "probe", signal: new AbortController().signal, requireActive() {} }] }),
		});
		let nextCanonical: LhMessage[] = [];
		const answeredHandle = runPiTurn({ agent: answered, onFinish: messages => { nextCanonical = messages as LhMessage[]; } });
		await new Response(answeredHandle.subscribe()).text();
		await answered.waitForIdle();
		const terminal = nextCanonical.at(-1);
		assert(terminal?.role === "assistant" && terminal.stopReason === "stop");
		const nextRef = commitLiveAcpSession(chatId, nextCanonical);
		assert(nextRef?.fingerprint.startsWith("v4:"));
		assert(verify(nextCanonical, chatId, nextRef));
		const edited = structuredClone(nextCanonical);
		const editedAnswer = edited.find(message => message.id === answer.id)!;
		assert(editedAnswer.lhQuestionOccurrence);
		delete editedAnswer.lhQuestionOccurrence;
		assert(!verify(edited, chatId, nextRef), "v4 binds the actual saved answer occurrence as well as the posed annotation");
	} finally { await closeLiveAcpSession(chatId); }
});

test("native annotated candidate cannot be committed with a different or missing saved ledger pose", { timeout: 15_000 }, async () => {
	const definition = preparePluginQuestionType({ id: "code", label: "Code", contractVersion: 1, showThinking: false,
		questionSchema: Type.Object({ privateReference: Type.String() }), answerSchema: Type.String(),
		probe: { toolName: "plugin_code", description: "Pose a code question" } });
	for (const variation of ["edited-snapshot", "missing-snapshot", "extra-ack"] as const) {
		const chatId = `agy-annotated-commit-${variation}`;
		const agent = createProberAgent({ chatId } as never, {
			chatId, engine, runAcp, messages: [newUserMessage("Start")],
			pluginContributions: () => ({ instructions: [], tools: [], questionTypes: [{ pluginId: "fixture", definition, variant: "probe", signal: new AbortController().signal, requireActive() {} }] }),
		});
		try {
			let canonical: LhMessage[] = [];
			const handle = runPiTurn({ agent, onFinish: messages => { canonical = structuredClone(messages as LhMessage[]); } });
			await new Response(handle.subscribe()).text();
			await agent.waitForIdle();
			const pending = pendingPluginQuestionOf(canonical);
			assert(pending);
			const saved = canonical.find(message => message.id === pending.occurrence.messageId)!;
			if (variation === "edited-snapshot") saved.lhQuestions![String(pending.occurrence.contentIndex)] = { ...pending, questionId: "forged" };
			else if (variation === "missing-snapshot") delete saved.lhQuestions;
			else canonical.push({ ...agent.state.messages.at(-1), id: "old-ack" } as LhMessage);
			assert.equal(commitLiveAcpSession(chatId, canonical), undefined, "candidate may omit exactly its proven ACK only for the same host snapshot");
		} finally { await closeLiveAcpSession(chatId); }
	}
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

for (const drop of [false, true]) test(`native selected practice ${drop ? "does not publish an aborted close before the response" : "publishes a delivered close even when later prose fails"}`, { timeout: 15_000 }, async () => {
	const owner = "fixture", kind = preparePluginSessionKind(owner, { id: "practice", label: "Fixture practice", shape: "practice", prompts: { practice: "Fixture prompt" },
		practiceLifecycle: { problems: [{ problemTypeId: "pose", concludeTypeId: "end" }] } });
	const chat = chatStore.createChat("Exact native close", "practice");
	const live = { signal: new AbortController().signal, requireActive() {} };
	const end = { ...live, pluginId: owner, definition: preparePluginConcludeType({ id: "end", label: "End", contractVersion: 1,
		tool: { toolName: "fixture_end", description: "End the saved pose" }, conclusionSchema: Type.String() }) };
	const pose = { ...live, pluginId: owner, conclude: end, definition: preparePluginProblemType({ id: "pose", label: "Pose", availability: "selected", contractVersion: 1,
		tool: { toolName: "fixture_pose", description: "Pose a practice problem" }, problemSchema: Type.String(), submissionSchema: Type.String() }) };
	const make = (messages: LhMessage[], runAcp: RunAcpBinary, pending: boolean) => createPracticeAgent({ chatId: chat.id, chatStore,
		practiceTargetSource: { authority: () => "session" } }, { chatId: chat.id, engine, runAcp, messages,
		acpResume: { invalidateResume() {}, historyHandoff: { inputStart: messages.length - 1, tutoringReplay: true } },
		sessionKind: { id: kind.id, prompts: kind.prompts, selected: kind },
		pluginContributions: () => ({ instructions: [], tools: [], problemTypes: pending ? [] : [pose], concludeTypes: [end] }),
	});
	const settle = async (agent: ReturnType<typeof make>, prefix: LhMessage[]) => {
		const handle = runPiTurn({ agent, onFinish: (messages, aborted, _targets, selected) => {
			const before = messages.slice(prefix.length), plain = normalizePracticeAppend(before);
			selected?.stamp(prefix, before, plain);
			persistTurn(chatStore, chat.id, prefix.length, [...prefix, ...plain], aborted);
		} });
		await new Response(handle.subscribe()).text();
		return chatStore.getChat(chat.id)!.messages;
	};
	try {
		const posed = await settle(make([newUserMessage("Start")], runFixture(`
			await tool('fixture_pose',{statement:'Native pose',payload:'fixture-secret'},1);
			reply(request.id,{stopReason:'cancelled'});
		`), false), []);
		assert.equal(selectedPracticeHistoryOf(posed)?.active?.pluginProblem?.protocolVersion, 2, JSON.stringify(posed));
		await closeLiveAcpSession(chat.id);
		const agent = make([...posed, newUserMessage("My attempt")], runFixture(`
			const result=await tool('fixture_end',{statement:'Native conclusion',payload:'private-assessment'},2);
			if(result?.isError) return reply(request.id,{stopReason:'refusal'});
			send({jsonrpc:'2.0',id:request.id,error:{code:-32603,message:'Prose failed after close response'}});
		`), true);
		let locallyExecuted = false;
		agent.subscribe(event => {
			if (event.type !== "tool_execution_end" || event.toolName !== "fixture_end") return;
			assert.equal(event.isError, false);
			locallyExecuted = true;
			if (drop) agent.abort(); // after local tool completion, before MCP serializes its ACK
		});
		const closed = await settle(agent, posed);
		assert.ok(locallyExecuted, JSON.stringify({ closed, tools: agent.state.tools.map(t => t.name) }));
		const history = selectedPracticeHistoryOf(closed)!;
		assert.equal(history.accepted.length, drop ? 0 : 1, JSON.stringify(closed));
		assert.equal(!!history.active, drop);
		if (!drop) assert.equal(history.accepted[0]!.close.input.statement, "Native conclusion");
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

test("native history never runs LearnHarness summarization at preflight or settle", async () => {
	const chat = chatStore.createChat("Native compaction");
	const messages = [newUserMessage("History that native AGY owns ".repeat(10_000))];
	chatStore.saveMessages(chat.id, messages);
	let summaries = 0;
	const deps = { chatStore, engine, modelId: `${engine.model.provider}:${engine.model.id}`, kind: "teach" as const,
		thresholdTokens: 1, systemPromptTokens: 1, summarize: async () => { summaries++; throw new Error("must not summarize native history"); } };
	await ensureCompacted(deps, chat.id);
	kickCompaction(() => deps, chat.id);
	assert.equal(summaries, 0);
	assert.deepEqual(chatStore.getChat(chat.id)?.messages, messages);
});

test("ordinary managed plugin agent resumes exact native prefix with only new input", { timeout: 15_000 }, async () => {
	const usages: number[] = [];
	let runs = 0;
	const run = runFixture(`
		const payload=JSON.stringify(request.params.prompt);
		if(resumed ? (!payload.includes('Second task')||payload.includes('First task')) : !payload.includes('First task')) return reply(request.id,{stopReason:'refusal'});
		await tool('ordinary',{},1);
		send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:resumed?'Second answer':'First answer'}}}});
		reply(request.id,{stopReason:'end_turn',usage:{inputTokens:12,outputTokens:4,totalTokens:16}});
	`);
	const storeDirectory = join(scratch, "plugin-agents");
	const makeService = () => createPluginAgentService({ store: createPluginAgentRecordStore(storeDirectory), engineFor: () => engine, runAcp: run, onUsage: (_model, usage) => usages.push(usage.totalTokens) });
	let service = makeService();
	const model = { provider: engine.model.provider, id: engine.model.id };
	const definition = { id: "native-managed", instructions: "Fixture managed agent", model, tools: [ordinaryTool(() => runs++)] };
	service.register(definition);
	const session = service.create("native-managed");
	const settle = () => new Promise<ReturnType<typeof service.get>>(resolve => {
		const unsubscribe = service.subscribe(session.id, snapshot => {
			if (snapshot.status !== "running") { queueMicrotask(() => { unsubscribe(); resolve(snapshot); }); }
		});
	});
	try {
		await service.send(session.id, "First task", { requestId: "one" });
		const first = await settle();
		assert.equal(first.status, "idle");
		assert.equal(first.messages.at(-1)?.role, "assistant");
		assert(!JSON.stringify(first).includes("antigravityResume"));
		assert(createPluginAgentRecordStore(storeDirectory).get(session.id)?.antigravityResume);
		await service.dispose();
		service = makeService();
		service.register(definition);
		assert(!JSON.stringify(service.list()).includes("antigravityResume"));
		await service.send(session.id, "Second task", { requestId: "two" });
		const second = await settle();
		assert.equal(second.status, "idle", second.error);
		assert.equal(runs, 2);
		assert.deepEqual(usages, [16, 16]);
		const last = second.messages.at(-1);
		assert(last?.role === "assistant" && last.content.some(block => block.type === "text" && block.text === "Second answer"));
	} finally { await service.dispose(); }
});

test("native plugin authority belongs to its service even for identical loaded record IDs and history", { timeout: 15_000 }, async () => {
	const storeA = createPluginAgentRecordStore(join(scratch, "plugin-scope-a"));
	const storeB = createPluginAgentRecordStore(join(scratch, "plugin-scope-b"));
	const definition = { id: "scope", instructions: "Same instructions", model: { provider: engine.model.provider, id: engine.model.id } };
	const seed = createPluginAgentService({ store: storeA, engineFor: () => engine });
	seed.register(definition);
	const { id } = seed.create(definition.id);
	await seed.dispose();
	const run = runFixture(`
		send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:resumed?'Own resumed answer':'Initial answer'}}}});
		reply(request.id,{stopReason:'end_turn'});
	`);
	const a = createPluginAgentService({ store: storeA, engineFor: () => engine, runAcp: run });
	a.register(definition);
	const settle = (service: typeof a, recordId = id) => new Promise<ReturnType<typeof a.get>>(resolve => {
		const unsubscribe = service.subscribe(recordId, snapshot => {
			if (snapshot.status !== "running") queueMicrotask(() => { unsubscribe(); resolve(snapshot); });
		});
	});
	try {
		await a.send(id, "Initial task", { requestId: "one" });
		assert.equal((await settle(a)).status, "idle");
		storeB.save(storeA.get(id)!); // exact durable copy, including local ID
		let spawnsB = 0;
		const b = createPluginAgentService({ store: storeB, engineFor: () => engine, runAcp: (...args) => { spawnsB++; return run(...args); } });
		const unregisterB = b.register(definition);
		try {
			const copied = storeB.get(id)!;
			await b.send(id, "Continue the copied conversation", { requestId: "other" });
			const done = await settle(b);
			assert.equal(done.status, "idle", done.error);
			const reply = done.messages.at(-1);
			assert.ok(reply?.role === "assistant" && reply.content.some(block => block.type === "text" && block.text === "Initial answer"), "another namespace must not restore A's native session");
			assert.deepEqual(storeB.get(id)?.messages.slice(0, -2), copied.messages);
			assert.deepEqual(storeA.get(id), copied, "copy continuation cannot mutate the source");
			assert.equal(spawnsB, 1);
			unregisterB();
		} finally { await b.dispose(); }
		await a.send(id, "Only A can resume", { requestId: "two" });
		const resumed = await settle(a);
		assert.equal(resumed.status, "idle", resumed.error);
		const last = resumed.messages.at(-1);
		assert(last?.role === "assistant" && last.content.some(block => block.type === "text" && block.text === "Own resumed answer"));
		const original = storeA.get(id)!;
		assert(original.antigravityResume);
		await a.dispose();
		const copiedId = "copied-record";
		storeA.save({ ...original, id: copiedId });
		const recreated = createPluginAgentService({ store: storeA, engineFor: () => engine, runAcp: run });
		recreated.register(definition);
		try {
			await recreated.send(copiedId, "Continue another local record", { requestId: "three" });
			const done = await settle(recreated, copiedId);
			assert.equal(done.status, "idle", done.error);
			const reply = done.messages.at(-1);
			assert.ok(reply?.role === "assistant" && reply.content.some(block => block.type === "text" && block.text === "Initial answer"), "another record must not restore the source native session");
			storeA.save({ ...original, messages: [{ role: "user", content: "Rewritten history", timestamp: 0 }, ...original.messages.slice(1)] });
			assert.equal(storeA.get(id)?.antigravityResume, undefined, "rewrite retires stored reference");
			await assert.rejects(recreated.send(id, "Stale writer", { requestId: "stale" }), /record changed or was removed/);
			rmSync(join(scratch, "plugin-scope-a", `${copiedId}.json`));
			await assert.rejects(recreated.send(copiedId, "Deleted record", { requestId: "deleted" }), /record changed or was removed/);
			assert.equal(storeA.get(copiedId), null);
		} finally { await recreated.dispose(); }
	} finally { await a.dispose(); }
});

test("native managed input-tool pause retains only the exact canonical occurrence and resumes validated learner answer", { timeout: 15_000 }, async () => {
	let siblingRuns = 0;
	const run = runFixture(`
		const payload=JSON.stringify(request.params.prompt);
		if(!resumed && !payload.includes('Approved')) {
			await tool('ask',{label:'Choose'},1);
			await tool('ordinary',{},2);
			return reply(request.id,{stopReason:'cancelled',usage:{inputTokens:8,outputTokens:2,totalTokens:10}});
		}
		if(!payload.includes('Approved') || resumed && payload.includes('Start input task')) return reply(request.id,{stopReason:'refusal'});
		send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Validated choice received'}}}});
		reply(request.id,{stopReason:'end_turn',usage:{inputTokens:8,outputTokens:2,totalTokens:10}});
	`);
	const store = createPluginAgentRecordStore(join(scratch, "plugin-input"));
	let enabled = true;
	let denyPrepared = false;
	let selections = 0;
	let spawns = 0;
	let failAnswerCommit = false;
	const stagedStore = { ...store, save: (record: Parameters<typeof store.save>[0]) => {
		if (failAnswerCommit && store.get(record.id)?.antigravityResume && !record.antigravityResume && record.status === "running" && !record.pending.length) throw new Error("Native answer atomic save unavailable");
		store.save(record);
	} };
	const makeService = () => createPluginAgentService({ store: stagedStore, engineFor: () => {
		selections++;
		if (!enabled || denyPrepared && selections % 2 === 0) throw new Error("Native opt-in disabled");
		return engine;
	}, runAcp: (...args) => { spawns++; return run(...args); } });
	let service = makeService();
	const model = { provider: engine.model.provider, id: engine.model.id };
	const definition = { id: "native-input", instructions: "Fixture input agent", model, tools: [
		{ name: "ask", kind: "input" as const, description: "Ask", parameters: Type.Object({ label: Type.String() }), resultSchema: Type.String(),
			formatResult: (value: unknown) => ({ content: value === "empty image" ? [{ type: "image" as const, data: "", mimeType: "image/png" }] : [{ type: "text" as const, text: String(value) }], details: null }) },
		ordinaryTool(() => siblingRuns++),
	] };
	let unregister = service.register(definition);
	const session = service.create(definition.id);
	const settle = () => new Promise<ReturnType<typeof service.get>>(resolve => {
		const unsubscribe = service.subscribe(session.id, snapshot => {
			if (snapshot.status !== "running") queueMicrotask(() => { unsubscribe(); resolve(snapshot); });
		});
	});
	try {
		await service.send(session.id, "Start input task", { requestId: "one" });
		const paused = await settle();
		assert.equal(paused.status, "waiting", paused.error);
		assert.equal(paused.pending.length, 1);
		assert.equal(siblingRuns, 0);
		assert.equal(paused.messages.filter(message => message.role === "toolResult").length, 0, "native acknowledgement stays runtime-only");
		const pending = paused.pending[0]!;
		await assert.rejects(service.answer(session.id, "wrong-id", "Approved", { requestId: "wrong" }), /Pending input not found/);
		await assert.rejects(service.answer(session.id, pending.toolCallId, 42, { requestId: "bad" }), /Invalid answer/);
		await assert.rejects(service.answer(session.id, pending.toolCallId, "empty image", { requestId: "empty" }), /explicit learner answer/);
		enabled = false;
		await assert.rejects(service.answer(session.id, pending.toolCallId, "Approved", { requestId: "two" }), /opt-in disabled/);
		assert.deepEqual(service.get(session.id), paused, "disabled admission does not consume occurrence or request ID");
		enabled = true;
		// First selection succeeds but runtime preparation refuses before any
		// native mutation. This must preserve the same answer authority too.
		selections = 0;
		denyPrepared = true;
		await assert.rejects(service.answer(session.id, pending.toolCallId, "Approved", { requestId: "two" }), /opt-in disabled/);
		assert.deepEqual(service.get(session.id), paused);
		assert.equal(spawns, 1);
		denyPrepared = false;
		const durablePaused = store.get(session.id)!;
		assert(durablePaused.antigravityResume);
		failAnswerCommit = true;
		await assert.rejects(service.answer(session.id, pending.toolCallId, "Approved", { requestId: "two" }), /atomic save unavailable/);
		assert.deepEqual(store.get(session.id), durablePaused, "failed atomic acceptance does not consume native authority or answer");
		assert.equal(spawns, 1);
		await service.dispose();
		failAnswerCommit = false;
		service = makeService();
		unregister = service.register(definition);
		assert(!JSON.stringify(service.get(session.id)).includes("antigravityResume"));
		await service.answer(session.id, pending.toolCallId, "Approved", { requestId: "two" });
		const done = await settle();
		assert.equal(done.status, "idle", done.error);
		assert.equal(done.pending.length, 0);
		assert.equal(done.messages.filter(message => message.role === "toolResult").length, 1, "only the validated actual answer persists");
		const last = done.messages.at(-1);
		assert(last?.role === "assistant" && last.content.some(block => block.type === "text" && block.text === "Validated choice received"));
		const stale = service.create(definition.id);
		await service.send(stale.id, "Start input task", { requestId: "one" });
		const stalePaused = await new Promise<ReturnType<typeof service.get>>(resolve => {
			const unsubscribe = service.subscribe(stale.id, snapshot => {
				if (snapshot.status !== "running") queueMicrotask(() => { unsubscribe(); resolve(snapshot); });
			});
		});
		assert.equal(stalePaused.status, "waiting");
		unregister();
		assert.equal(store.get(stale.id)?.antigravityResume, undefined, "explicit unregister invalidates only the native ref");
		service.register(definition);
		assert.deepEqual(service.get(stale.id), stalePaused);
		await service.answer(stale.id, stalePaused.pending[0]!.toolCallId, "Approved", { requestId: "registered-again" });
		const settledAgain = await new Promise<ReturnType<typeof service.get>>(resolve => {
			const unsubscribe = service.subscribe(stale.id, snapshot => {
				if (snapshot.status !== "running") queueMicrotask(() => { unsubscribe(); resolve(snapshot); });
			});
		});
		assert.equal(settledAgain.status, "idle", settledAgain.error);
		assert.equal(settledAgain.pending.length, 0);
	} finally { await service.dispose(); }
});

test("real plugin host disposal keeps a synchronized native pending input across host restart", { timeout: 15_000 }, async () => {
	const directory = join(scratch, "native-host-plugins");
	const plugin = "fixture-agy-host";
	const packageDirectory = join(directory, plugin, "dist");
	mkdirSync(packageDirectory, { recursive: true });
	writeFileSync(join(packageDirectory, "manifest.json"), JSON.stringify({ apiVersion: 1, id: plugin, name: "Native host fixture", version: "1.0.0", minAppVersion: "0.3.0", backend: "backend.cjs" }));
	writeFileSync(join(packageDirectory, "backend.cjs"), `exports.activate = ctx => {
		ctx.cleanup(ctx.agents.register({ id: 'managed', instructions: 'Native host fixture', model: ${JSON.stringify({ provider: engine.model.provider, id: engine.model.id })}, tools: [{name:'ask',kind:'input',description:'Ask',parameters:{type:'object',properties:{},additionalProperties:false},resultSchema:{type:'string'}}] }));
		ctx.handle('create', () => ctx.agents.create('managed'));
		ctx.handle('get', input => ctx.agents.get(input.id));
		ctx.handle('send', input => ctx.agents.send(input.id,'Host start',{requestId:'first'}));
		ctx.handle('answer', input => ctx.agents.answer(input.id,input.toolCallId,'Host reply',{requestId:'answer'}));
	};`);
	let spawned = 0;
	const run = runFixture(`
		if(!resumed) { await tool('ask',{},1); return reply(request.id,{stopReason:'cancelled'}); }
		const payload=JSON.stringify(request.params.prompt);
		if(!payload.includes('Host reply')||payload.includes('Host start')) return reply(request.id,{stopReason:'refusal'});
		send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Host resumed'}}}});
		reply(request.id,{stopReason:'end_turn'});
	`);
	const activationSignals: AbortSignal[] = [];
	let recordStore: ReturnType<typeof createPluginAgentRecordStore>;
	const createServices: PluginHostDependencies["createServices"] = ({ dataDirectory, signal }) => {
		activationSignals.push(signal);
		recordStore = createPluginAgentRecordStore(join(dataDirectory, "agents"));
		const agents = createPluginAgentService({ store: recordStore, engineFor: () => engine, signal, runAcp: (...args) => { spawned++; return run(...args); } });
		return { agents, workers: createPluginWorkerService({ store: createPluginTaskRecordStore(join(dataDirectory, "tasks")), engineFor: () => engine, signal }),
			learning: {} as ReturnType<PluginHostDependencies["createServices"]>["learning"], inference: {} as ReturnType<PluginHostDependencies["createServices"]>["inference"],
			createBackgroundTool() { throw new Error("Unexpected background tool"); } };
	};
	const makeHost = () => createPluginHost({ directory, appVersion: "0.3.7", createServices });
	let host = makeHost();
	const get = async (id: string) => await host.call(plugin, "get", { id }) as PluginAgentSnapshot;
	const settle = async (id: string) => {
		for (let i = 0; i < 300; i++) {
			const snapshot = await get(id);
			if (snapshot.status !== "running") return snapshot;
			await new Promise(resolve => setTimeout(resolve, 10));
		}
		throw new Error("Native host fixture did not settle");
	};
	try {
		await host.setCommunityEnabled(true);
		await host.setEnabled(plugin, true);
		const created = await host.call(plugin, "create") as PluginAgentSnapshot;
		await host.call(plugin, "send", { id: created.id });
		const paused = await settle(created.id);
		assert.equal(paused.status, "waiting", paused.error);
		assert.equal(paused.pending.length, 1);
		const durable = recordStore!.get(created.id)!;
		assert(durable.antigravityResume);
		await host.dispose();
		assert.equal(activationSignals[0]?.aborted, true);
		assert.deepEqual(recordStore!.get(created.id), durable, "actual host signal + reverse registered cleanups retain idle native reference");
		host = makeHost();
		await host.initialize();
		assert.equal(host.list()[0]?.status, "active", host.list()[0]?.error);
		assert.equal(activationSignals.length, 2);
		assert.equal(spawned, 1, "activation itself never replays native history");
		assert.deepEqual(JSON.parse(JSON.stringify(await get(created.id))), JSON.parse(JSON.stringify(paused)));
		await host.call(plugin, "answer", { id: created.id, toolCallId: paused.pending[0]!.toolCallId });
		const done = await settle(created.id);
		assert.equal(done.status, "idle", done.error);
		assert.equal(done.pending.length, 0);
		assert.equal(spawned, 2);
		assert(!JSON.stringify(done).includes("antigravityResume"));
		const last = done.messages.at(-1);
		assert(last?.role === "assistant" && last.content.some(block => block.type === "text" && block.text === "Host resumed"));
	} finally { await host.dispose(); }
});

test("native plugin output without a continuation candidate retains partial output and reports error", { timeout: 15_000 }, async () => {
	const store = createPluginAgentRecordStore(join(scratch, "plugin-length"));
	const service = createPluginAgentService({ store, engineFor: () => engine, runAcp: runFixture(`
		send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Partial plugin output'}}}});
		reply(request.id,{stopReason:'max_tokens'});
	`) });
	service.register({ id: "managed", instructions: "Native length fixture", model: { provider: engine.model.provider, id: engine.model.id } });
	const session = service.create("managed");
	try {
		await service.send(session.id, "Start", { requestId: "one" });
		const settled = await new Promise<PluginAgentSnapshot>(resolve => {
			const unsubscribe = service.subscribe(session.id, snapshot => { if (snapshot.status !== "running") queueMicrotask(() => { unsubscribe(); resolve(snapshot); }); });
		});
		assert.equal(settled.status, "error");
		assert.match(settled.error ?? "", /could not synchronize.*continuation/);
		assert.match(JSON.stringify(settled.messages), /Partial plugin output/);
		assert.equal(store.get(session.id)?.antigravityResume, undefined);
	} finally { await service.dispose(); }
});

test("native managed posed input survives EOF as durable non-answerable occurrence and visible error", { timeout: 15_000 }, async () => {
	const store = createPluginAgentRecordStore(join(scratch, "plugin-stop-eof"));
	const service = createPluginAgentService({ store, engineFor: () => engine, runAcp: runFixture(`
		await tool('ask',{},1);
		process.exit(0);
	`) });
	service.register({ id: "managed", instructions: "Native stop failure fixture", model: { provider: engine.model.provider, id: engine.model.id }, tools: [
		{ name: "ask", kind: "input", description: "Ask", parameters: Type.Object({}), resultSchema: Type.String() },
	] });
	const session = service.create("managed");
	try {
		await service.send(session.id, "Start", { requestId: "one" });
		const settled = await new Promise<PluginAgentSnapshot>(resolve => {
			const unsubscribe = service.subscribe(session.id, snapshot => { if (snapshot.status !== "running") queueMicrotask(() => { unsubscribe(); resolve(snapshot); }); });
		});
		assert.equal(settled.status, "error");
		assert.match(settled.error ?? "", /did not confirm.*cannot be safely resumed/);
		assert.equal(settled.pending.length, 1);
		assert(settled.messages.some(message => message.role === "assistant" && message.content.some(block => block.type === "toolCall" && block.name === "ask")));
		assert.equal(settled.messages.filter(message => message.role === "toolResult").length, 0);
		assert.equal(store.get(session.id)?.antigravityResume, undefined);
		await assert.rejects(service.answer(session.id, settled.pending[0]!.toolCallId, "Answer", { requestId: "answer" }), /not a settled, verifiable occurrence/);
		assert.deepEqual(service.get(session.id), settled);
	} finally { await service.dispose(); }
});

test("native plugin worker uses host task checkpoints, request admission and actual aggregate usage", { timeout: 15_000 }, async () => {
	let toolRuns = 0;
	const accounted: number[] = [];
	const store = createPluginTaskRecordStore(join(scratch, "plugin-workers"));
	const service = createPluginWorkerService({ store, engineFor: () => engine,
		onUsage: (_model, usage) => accounted.push(usage.totalTokens), runAcp: runFixture(`
			await tool('ordinary',{},1);
			await tool('submit_result',{result:{answer:'done'}},2);
			await tool('ordinary',{},3);
			reply(request.id,{stopReason:'cancelled',usage:{inputTokens:12,outputTokens:4,totalTokens:16}});
		`) });
	service.register({ id: "native-worker", instructions: "Fixture worker", resultSchema: Type.Object({ answer: Type.String() }), tools: () => [ordinaryTool(() => toolRuns++)] });
	try {
		const task = service.start("native-worker", { requestId: "native-task", input: {}, prompt: "Do the task", model: { provider: engine.model.provider, id: engine.model.id }, purpose: "background" });
		const outcome = await service.wait(task.id);
		assert.equal(outcome.status, "succeeded");
		// A caller may immediately dispose after wait returns. Native success
		// is durable early, but wait cannot truncate terminal accounting.
		await service.dispose();
		assert.deepEqual(accounted, [16]);
		assert.equal(toolRuns, 1);
		const usage = store.get(task.id)?.usage;
		assert.equal(usage?.steps, 1, "one aggregate report, not one fabricated call per tool");
		assert.equal(usage.inputTokens, 12);
		assert.equal(usage.outputTokens, 4);
	} finally { await service.dispose(); }
});

test("native side question is one fresh managed task, never assistant transcript replay", { timeout: 15_000 }, async () => {
	const seen: string[] = [];
	const params = { engine, instructions: "Answer this side question.", onText: (text: string) => seen.push(text), turns: [{ role: "user" as const, text: "Actual side learner task with quoted excerpt" }] };
	const result = await streamSideAnswer({ ...params, runAcp: runFixture(`
		if (server || resumed || !JSON.stringify(request.params.prompt).includes('Actual side learner task')) return reply(request.id,{stopReason:'refusal'});
		send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Side answer'}}}});
		reply(request.id,{stopReason:'end_turn',usage:{inputTokens:12,outputTokens:4,totalTokens:16}});
	`) });
	assert.equal(result.outcome, "done");
	assert.equal(result.text, "Side answer");
	assert.equal(result.usage?.totalTokens, 16);
	assert.equal(seen.at(-1), "Side answer");
	const followup = await streamSideAnswer({ ...params, turns: [...params.turns, { role: "assistant", text: "Old answer" }, { role: "user", text: "Followup" }], runAcp: () => { throw new Error("must not spawn"); } });
	assert.equal(followup.outcome, "error");
	assert.match(followup.errorMessage ?? "", /synchronized native side thread/);
});

test("native side blank completion reports failure, preserves usage and never publishes a resume", { timeout: 15_000 }, async () => {
	const runAcp = runFixture(`
		send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'   '}}}});
		reply(request.id,{stopReason:'end_turn',usage:{inputTokens:12,outputTokens:4,totalTokens:16}});
	`);
	const result = await streamSideAnswer({ engine, instructions: "Answer briefly.", turns: [{ role: "user", text: "Side question" }], runAcp });
	assert.equal(result.outcome, "error");
	assert.equal(result.text, "");
	assert.equal(result.usage?.totalTokens, 16);
	const service = createSideChatService({ chatStore, engineFor: async () => engine, instructions: () => "Answer briefly.", runAcp });
	const chat = chatStore.createChat("Blank native side answer");
	const prose = { ...createAssistantSnapshot(engine.model), id: "blank-lesson", stopReason: "stop" as const, content: [{ type: "text" as const, text: "A teaching passage" }] };
	chatStore.saveMessages(chat.id, [newUserMessage("Teach me"), prose]);
	const anchor = { messageId: prose.id, partId: `${prose.id}-t0`, blockIndex: 0, blockText: "A teaching passage" };
	await (await service.ask(chat.id, { anchor, text: "Side question", quotes: [] })).text();
	const thread = chatStore.getChat(chat.id)!.sideChats![0]!;
	assert.match(thread.messages.at(-1)?.error ?? "", /empty response/i);
	assert.equal(thread.messages.at(-1)?.text, "");
	assert.equal(chatStore.getSideAntigravityResume(chat.id, thread.id), undefined);
	assert.equal(chatStore.getChat(chat.id)?.turns?.length, 1);
	const blankLength = await streamSideAnswer({
		engine,
		instructions: "Answer briefly.",
		turns: [{ role: "user", text: "Side question" }],
		runAcp: runFixture(`
			send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'   '}}}});
			reply(request.id,{stopReason:'max_tokens',usage:{inputTokens:12,outputTokens:4,totalTokens:16}});
		`),
	});
	assert.equal(blankLength.outcome, "error");
	assert.equal(blankLength.text, "");
	assert.match(blankLength.errorMessage ?? "", /output limit before producing a response/i);
	assert.equal(blankLength.usage?.totalTokens, 16);
});

test("native side output limit saves the partial failure without preventing the next question", { timeout: 15_000 }, async () => {
	let spawned = 0;
	const run = runFixture(`
		const followup=JSON.stringify(request.params.prompt).includes('Latest separate question');
		send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:followup?'New side answer':'Partial side output'}}}});
		reply(request.id,{stopReason:followup?'end_turn':'max_tokens',usage:{inputTokens:12,outputTokens:4,totalTokens:16}});
	`);
	const service = createSideChatService({ chatStore, engineFor: async () => engine, instructions: () => "Native side length fixture", runAcp: (...args) => { spawned++; return run(...args); } });
	const chat = chatStore.createChat("Native side length");
	const prose = { ...createAssistantSnapshot(engine.model), id: "length-lesson-prose", stopReason: "stop" as const, content: [{ type: "text" as const, text: "A teaching passage" }] };
	chatStore.saveMessages(chat.id, [newUserMessage("Teach me"), prose]);
	const anchor = { messageId: prose.id, partId: `${prose.id}-t0`, blockIndex: 0, blockText: "A teaching passage" };
	const wire = await (await service.ask(chat.id, { anchor, text: "Side question", quotes: [] })).text();
	assert.match(wire, /Partial side output/);
	assert.match(wire, /output limit/);
	const thread = chatStore.getChat(chat.id)!.sideChats![0]!;
	assert.equal(thread.messages.at(-1)?.text, "Partial side output");
	assert.match(thread.messages.at(-1)?.error ?? "", /output limit/);
	assert.equal(chatStore.getSideAntigravityResume(chat.id, thread.id), undefined);
	assert.equal(chatStore.getChat(chat.id)?.turns?.length, 1, "provider-reported usage stays recorded on a partial answer");
	const followup = await service.ask(chat.id, { threadId: thread.id, text: "Latest separate question", quotes: [] });
	assert.equal(followup.status, 200);
	assert.match(await followup.text(), /New side answer/);
	assert.equal(spawned, 2);
	assert.deepEqual(chatStore.getChat(chat.id)!.sideChats![0]!.messages.slice(0, -2), thread.messages);
});

test("native side-thread reference survives service restart, binds owner and sends only the new question", { timeout: 15_000 }, async () => {
	let spawned = 0;
	const run = runFixture(`
		const payload=JSON.stringify(request.params.prompt);
		const continued = ['Wrong owner', 'Wrong thread', 'After rewrite'].some(input => payload.includes(input));
		if(continued) {
			if(resumed) return reply(request.id,{stopReason:'refusal'});
		} else if(!resumed) {
			if(!payload.includes('Original lesson document')||!payload.includes('First side question')||!payload.includes('Initial working')) return reply(request.id,{stopReason:'refusal'});
		} else {
			if(!payload.includes('Follow-up side question')||!payload.includes('New quote')||!payload.includes('Current working')||payload.includes('Original lesson document')||payload.includes('First side question')||payload.includes('Initial working')||payload.includes('First native answer')) return reply(request.id,{stopReason:'refusal'});
		}
		send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:continued?'New native answer':resumed?'Follow-up native answer':'First native answer'}}}});
		reply(request.id,{stopReason:'end_turn',usage:{inputTokens:12,outputTokens:4,totalTokens:16}});
	`);
	let failInvalidation = false;
	const sideStore = { ...chatStore, saveSideAntigravityResume: (...args: Parameters<typeof chatStore.saveSideAntigravityResume>) => {
		if (failInvalidation && args[2] && !args[3]) throw new Error("Native side invalidation unavailable");
		chatStore.saveSideAntigravityResume(...args);
	} };
	const makeService = () => createSideChatService({ chatStore: sideStore, engineFor: async () => engine, cachedEngineFor: () => engine, instructions: () => "SIDE INSTRUCTIONS", runAcp: (...args) => { spawned++; return run(...args); } });
	let service = makeService();
	const chat = chatStore.createChat("Native side persistence");
	const prose = { ...createAssistantSnapshot(engine.model), id: "lesson-prose", stopReason: "stop" as const, content: [{ type: "text" as const, text: "Original lesson document" }] };
	chatStore.saveMessages(chat.id, [newUserMessage("Teach me"), prose]);
	const anchor = { messageId: prose.id, partId: `${prose.id}-t0`, blockIndex: 0, blockText: "Original lesson document" };
	const firstWire = await (await service.ask(chat.id, { anchor, text: "First side question", quotes: ["Original quote"], working: "Initial working" })).text();
	assert.match(firstWire, /First native answer/);
	assert(!firstWire.includes("antigravityResume"));
	const first = chatStore.getChat(chat.id)!.sideChats![0]!;
	const reference = chatStore.getSideAntigravityResume(chat.id, first.id);
	assert(reference, "canonical first side turn committed a private native reference");
	assert.equal(reference.messageCount, 2);
	assert(!JSON.stringify(chatStore.getChat(chat.id)).includes("antigravityResume"));
	assert(!JSON.stringify(service.list(chat.id)).includes(reference.sessionId));
	assert(!JSON.stringify(service.snapshot(chat.id)).includes(reference.sessionId));
	assert(!(await service.watch(chat.id, first.id).text()).includes(reference.sessionId));
	service = makeService(); // fresh host service, durable owner remains stable
	failInvalidation = true;
	const refusedWire = await (await service.ask(chat.id, { threadId: first.id, text: "Follow-up side question", quotes: ["New quote"], working: "Current working" })).text();
	assert.match(refusedWire, /Native side invalidation unavailable/);
	assert.equal(spawned, 1, "durable invalidation is a native mutation barrier");
	assert.deepEqual(chatStore.getSideAntigravityResume(chat.id, first.id), reference);
	failInvalidation = false;
	const nextWire = await (await service.ask(chat.id, { threadId: first.id, retry: true, text: "", quotes: [], working: "Current working" })).text();
	assert.match(nextWire, /Follow-up native answer/);
	const second = chatStore.getChat(chat.id)!.sideChats![0]!;
	const secondRef = chatStore.getSideAntigravityResume(chat.id, first.id);
	assert.equal(secondRef?.messageCount, 5, "failed local answer stays in durable history, never native replay");
	assert.equal(second.messages.at(-1)?.text, "Follow-up native answer");
	assert.equal(spawned, 2);
	// An exact copied prefix/reference must not authorize another chat or thread.
	const wrongChat = chatStore.createChat("Copied side owner");
	chatStore.updateSideChats(wrongChat.id, () => [second]);
	chatStore.saveSideAntigravityResume(wrongChat.id, second, undefined, secondRef);
	const wrongResponse = await makeService().ask(wrongChat.id, { threadId: second.id, text: "Wrong owner", quotes: [] });
	assert.equal(wrongResponse.status, 200);
	assert.match(await wrongResponse.text(), /New native answer/);
	assert.deepEqual(chatStore.getChat(wrongChat.id)!.sideChats![0]!.messages.slice(0, -2), second.messages);
	assert.equal(makeService().list(wrongChat.id)!.threads[0]!.messages.at(-1)?.error, undefined);
	assert.equal(spawned, 3);
	const wrongThread = { ...second, id: "copied-thread" };
	chatStore.updateSideChats(chat.id, threads => [...threads, wrongThread]);
	chatStore.saveSideAntigravityResume(chat.id, wrongThread, undefined, secondRef);
	const wrongThreadResponse = await makeService().ask(chat.id, { threadId: wrongThread.id, text: "Wrong thread", quotes: [] });
	assert.equal(wrongThreadResponse.status, 200);
	assert.match(await wrongThreadResponse.text(), /New native answer/);
	assert.equal(spawned, 4);
	assert.deepEqual(chatStore.getSideAntigravityResume(chat.id, first.id), secondRef);
	chatStore.updateSideChats(chat.id, threads => threads.map(thread => thread.id === first.id ? { ...thread, messages: thread.messages.map((message, i) => i === 0 ? { ...message, text: "Rewritten" } : message) } : thread));
	assert.equal(chatStore.getSideAntigravityResume(chat.id, first.id), undefined);
	const rewritten = await service.ask(chat.id, { threadId: first.id, text: "After rewrite", quotes: [] });
	assert.equal(rewritten.status, 200);
	assert.match(await rewritten.text(), /New native answer/);
	assert(chatStore.deleteChat(chat.id));
	assert.equal(chatStore.getSideAntigravityResume(chat.id, first.id), undefined);
});

for (const lateWork of [false, true]) test(`native teacher stop-tool ${lateWork ? "late work" : "EOF"} preserves historical pose and streams terminal error without answerable dock`, { timeout: 15_000 }, async () => {
	const chat = chatStore.createChat("Native teacher unconfirmed question");
	const initial = newUserMessage("Start");
	const agent = createTeacherAgent(undefined, { chatId: chat.id, engine, messages: [initial], runAcp: runFixture(`
		await tool('ask_user_question',{question:'What next?'},1);
		${lateWork ? `send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'late native output'}}}}); reply(request.id,{stopReason:'cancelled'});` : "process.exit(0);"}
	`) });
	try {
		const handle = runPiTurn({ agent, onFinish: (messages, aborted) => { persistTurn(chatStore, chat.id, 0, messages, aborted); } });
		const wire = await new Response(handle.subscribe()).text();
		await agent.waitForIdle();
		assert.match(wire, lateWork ? /unsynchronized native session.*cannot be safely resumed/ : /did not confirm.*cannot be safely resumed/);
		const saved = chatStore.getChat(chat.id)!;
		assert(saved.messages.some(message => message.role === "assistant" && message.content.some(block => block.type === "toolCall" && block.name === "ask_user_question")));
		assert.equal(saved.messages.filter(message => message.role === "toolResult").length, 0, "synthetic successful acknowledgement remains absent");
		const last = saved.messages.at(-1);
		assert(last?.role === "assistant" && last.stopReason === "error");
		assert.match(last.errorMessage ?? "", /cannot be safely resumed/);
		assert.equal(danglingQuestionOf(saved.messages), null, "historical question is not misleadingly answerable after uncertain native close");
		assert.equal(commitLiveAcpSession(chat.id, saved.messages), undefined);
	} finally { await closeLiveAcpSession(chat.id); }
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
