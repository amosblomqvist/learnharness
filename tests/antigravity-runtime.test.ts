import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import test from "node:test";
import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { askUserQuestionTool } from "../src/agent/tools.ts";
import { newAnswerResult } from "../src/core/native-messages.ts";
import { newCompactionMarker } from "../src/core/compaction.ts";
import { createAcpFrontendAgent, closeLiveAcpSession, commitLiveAcpSession, type AcpFrontendOptions, type RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";
import { modelFromAntigravityOffer } from "../src/agent/antigravity/catalog.ts";
import { streamAntigravity, createAntigravityStream } from "../src/agent/antigravity/stream.ts";

const model = modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" });
const offer = { configOptions: [{ id: "model", type: "select", currentValue: model.id, options: [{ value: model.id, name: model.name }] }] };
type Request = { id?: number; method: string; params?: Record<string, unknown> };
function fakeAgy(handle: (message: Request, respond: (result: unknown, id?: number) => void, update: (update: unknown, sessionId?: string) => void) => void | Promise<void>, sessionId = "native-session", initialize = true) {
	const observed: Request[] = [];
	const events = new EventEmitter();
	let processes = 0;
	let killed = 0;
	const run: RunAcpBinary = () => {
		processes++;
		const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
		const rl = createInterface({ input: stdin, crlfDelay: Infinity });
		const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, exitCode: null, signalCode: null, kill: () => {
			killed++;
			child.exitCode = 0 as never;
			rl.close(); stdout.end(); stderr.end(); child.emit("close", 0, null); return true;
		} });
		const send = (message: unknown) => { if (!stdout.destroyed && !stdout.writableEnded) stdout.write(`${JSON.stringify(message)}\n`); };
		rl.on("line", line => {
			const message = JSON.parse(line) as Request;
			observed.push(message);
			events.emit(message.method, message);
			const respond = (result: unknown, id = message.id) => send({ jsonrpc: "2.0", id, result });
			const update = (update: unknown, id = sessionId) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: id, update } });
			if (message.method === "initialize") { if (initialize) respond({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.16" } }); }
			else if (message.method === "session/new") respond({ sessionId, ...offer });
			else void Promise.resolve(handle(message, respond, update)).catch(error => send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: String(error) } }));
		});
		return child as unknown as ChildProcessWithoutNullStreams;
	};
	return { run, observed, events, processes: () => processes, killed: () => killed };
}
function agent(options: AcpFrontendOptions, messages: AgentMessage[] = [], systemPrompt = "Tutor") {
	return createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt, messages, thinkingLevel: "off" }, streamFn: streamAntigravity, steeringMode: "all" }), options);
}
const user = (content: string): AgentMessage => ({ role: "user", timestamp: Date.now(), content });
const text = (text: string) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const transcript = (messages: readonly AgentMessage[]) => messages.filter(message => message.role !== "system");
const prompts = (fixture: ReturnType<typeof fakeAgy>) => fixture.observed.filter(request => request.method === "session/prompt");

// AGY native steer: original request's response ends only that request, not
// the run. Await listeners and expose the same state/signal/queue contract.
test("native steering uses a second ACP prompt and settles on its own response", { timeout: 5000 }, async () => {
	let original: number | undefined;
	let completeSteer: (() => void) | undefined;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		if (original === undefined) { original = message.id; update(text("initial")); }
		else {
			respond({ stopReason: "cancelled", usage: { inputTokens: 3, outputTokens: 1 } }, original);
			update(text("wrong-session"), "other-session");
			update(text("corrected"));
			completeSteer = () => respond({ stopReason: "end_turn", usage: { inputTokens: 4, outputTokens: 2 } });
		}
	});
	const usage: number[] = [];
	const dispatches: (readonly AgentMessage[])[] = [];
	const wrapped = agent({ runAcp: fixture.run, onUsage: value => usage.push(value.totalTokens), onPromptDispatched: messages => dispatches.push(messages) });
	const events: string[] = [];
	let initialSeen!: () => void;
	const first = new Promise<void>(resolve => { initialSeen = resolve; });
	let finishListener!: () => void;
	const listenerGate = new Promise<void>(resolve => { finishListener = resolve; });
	let agentEnd!: () => void;
	const end = new Promise<void>(resolve => { agentEnd = resolve; });
	wrapped.subscribe(async event => {
		events.push(event.type);
		if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta" && event.assistantMessageEvent.delta === "initial") initialSeen();
		if (event.type === "agent_end") { agentEnd(); await listenerGate; }
	});
	const running = wrapped.prompt("initial input");
	await first;
	assert.equal(wrapped.state.isStreaming, true);
	const second = once(fixture.events, "session/prompt");
	wrapped.steer(user("correction"));
	await second;
	assert.deepEqual(prompts(fixture)[1]?.params?.prompt, [{ type: "text", text: "correction" }]);
	assert.equal(events.includes("agent_end"), false);
	assert.ok(completeSteer);
	completeSteer();
	await end;
	assert.equal(wrapped.state.isStreaming, true, "awaited agent_end listeners retain liveness");
	finishListener();
	await running;
	await wrapped.waitForIdle();
	assert.equal(wrapped.state.isStreaming, false);
	assert.equal(events.filter(event => event === "agent_end").length, 1);
	assert.deepEqual(usage, [4, 6]);
	assert.equal(dispatches.length, 2);
	assert.doesNotMatch(JSON.stringify(dispatches[0]), /correction/);
	assert.match(JSON.stringify(dispatches[1]), /correction/);
	const messages = transcript(wrapped.state.messages);
	assert.deepEqual(messages.map(message => message.role), ["user", "assistant", "user", "assistant"]);
	const last = messages.at(-1);
	assert.ok(last?.role === "assistant");
	assert.deepEqual(last.content, [{ type: "text", text: "corrected" }]);
});

test("native session resume requires a durable, exact synchronized projection and sends only the append", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/resume") respond(offer);
		if (message.method === "session/prompt") { update(text("answer")); update({ sessionUpdate: "usage_update", size: 1000, used: 120 }); respond({ stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } }); }
	});
	const chatId = "runtime-resume-test";
	try {
		const first = agent({ chatId, runAcp: fixture.run });
		await first.prompt("one");
		const saved = transcript(first.state.messages);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.ok(reference);
		assert.equal(reference.messageCount, 2);
		assert.match(reference.fingerprint, /^[a-f0-9]{64}$/);
		const assistant = saved.at(-1) as { cliContextUsed?: number; cliContextWindow?: number };
		assert.equal(assistant.cliContextUsed, 120);
		assert.equal(assistant.cliContextWindow, 1000);
		await closeLiveAcpSession(chatId);
		let invalidated = false;
		const second = agent({ chatId, runAcp: fixture.run, resume: reference, invalidateResume: () => { invalidated = true; } }, [...saved, user("two")]);
		await second.continue();
		assert.equal(invalidated, true);
		assert.equal(fixture.observed.filter(request => request.method === "session/resume").length, 1);
		assert.deepEqual(prompts(fixture).at(-1)?.params?.prompt, [{ type: "text", text: "two" }]);
		const savedSecond = transcript(second.state.messages);
		const next = commitLiveAcpSession(chatId, savedSecond);
		assert.ok(next);
		const third = agent({ chatId, runAcp: fixture.run, resume: next, invalidateResume: () => {} }, [...savedSecond, user("three")]);
		await third.continue();
		assert.equal(fixture.processes(), 2, "unchanged authoritative prefix keeps live process warm");
		assert.deepEqual(prompts(fixture).at(-1)?.params?.prompt, [{ type: "text", text: "three" }]);
		const thirdSaved = transcript(third.state.messages);
		const thirdRef = commitLiveAcpSession(chatId, thirdSaved);
		assert.ok(thirdRef);
		const edited = [...thirdSaved];
		edited[0] = { ...edited[0] as Extract<AgentMessage, { role: "user" }>, content: "edited" };
		const fourth = agent({ chatId, runAcp: fixture.run, resume: thirdRef, invalidateResume: () => {} }, [...edited, user("four")]);
		await fourth.continue();
		assert.equal(fixture.processes(), 3);
		assert.equal(fixture.observed.filter(request => request.method === "session/resume").length, 1, "edited prefix must not resume");
		assert.match(JSON.stringify(prompts(fixture).at(-1)?.params?.prompt), /edited/);
		const fourthSaved = transcript(fourth.state.messages);
		const fourthRef = commitLiveAcpSession(chatId, fourthSaved);
		assert.ok(fourthRef);
		const fifth = agent({ chatId, runAcp: fixture.run, resume: fourthRef, invalidateResume: () => {} }, [...fourthSaved, user("phase changed")], "New teacher instructions");
		await fifth.continue();
		assert.equal(fixture.processes(), 4, "changed tutor phase/prompt requires a fresh native context");
		assert.equal(fixture.observed.filter(request => request.method === "session/resume").length, 1);
		assert.match(JSON.stringify(prompts(fixture).at(-1)?.params?.prompt), /edited.*phase changed/);
		const fifthSaved = transcript(fifth.state.messages).map((message, i) => ({ ...message, id: `saved-${i}` }));
		const fifthRef = commitLiveAcpSession(chatId, fifthSaved);
		assert.ok(fifthRef);
		const compact = newCompactionMarker("Earlier learning summarized.", { firstKeptMessageId: fifthSaved.at(-2)!.id, tokensBefore: 1000, at: new Date().toISOString() });
		const sixth = agent({ chatId, runAcp: fixture.run, resume: fifthRef, invalidateResume: () => {} }, [...fifthSaved, compact, user("post compaction")], "New teacher instructions");
		await sixth.continue();
		assert.equal(fixture.processes(), 5, "compaction invalidates native prefix, even when appended to durable history");
		assert.equal(fixture.observed.filter(request => request.method === "session/resume").length, 1);
		const prompt = JSON.stringify(prompts(fixture).at(-1)?.params?.prompt);
		assert.match(prompt, /Earlier learning summarized.*post compaction/);
		assert.doesNotMatch(prompt, /edited/);
	} finally { await closeLiveAcpSession(chatId); }
});

test("a builtin posed question resumes with only its actual learner answer, not a second tool response", { timeout: 5000 }, async () => {
	let promptId: number | undefined;
	let turns = 0;
	const fixture = fakeAgy(async (message, respond, update) => {
		if (message.method === "session/cancel") { respond({ stopReason: "cancelled", usage: { inputTokens: 10, outputTokens: 2 } }, promptId); return; }
		if (message.method !== "session/prompt") return;
		if (++turns === 1) {
			promptId = message.id;
			const servers = fixture.observed.find(request => request.method === "session/new")?.params?.mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>;
			const server = servers[0]!;
			const response = await fetch(server.url, { method: "POST", headers: { "Content-Type": "application/json", ...Object.fromEntries(server.headers.map(header => [header.name, header.value])) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_user_question", arguments: { question: "What next?" } } }) });
			const json = await response.json();
			assert.equal(json.result.isError, false);
		} else { update(text("Acknowledged")); respond({ stopReason: "end_turn" }); }
	});
	const chatId = "runtime-quiz-test";
	const build = (options: AcpFrontendOptions, messages: AgentMessage[] = []) => createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", messages, tools: [askUserQuestionTool], thinkingLevel: "off" }, streamFn: streamAntigravity }), options);
	try {
		const first = build({ chatId, runAcp: fixture.run });
		await first.prompt("Ask me a question");
		const canonical = transcript(first.state.messages).filter(message => message.role !== "toolResult").map((message, i) => ({ ...message, id: `fixture_${i}` }));
		const assistant = canonical.at(-1);
		assert.ok(assistant?.role === "assistant");
		const call = assistant.content.find(block => block.type === "toolCall");
		assert.ok(call?.type === "toolCall");
		const reference = commitLiveAcpSession(chatId, canonical);
		assert.ok(reference, "only the transient question acknowledgment differs from canonical history");
		const answer = newAnswerResult(call.id, call.name, { kind: "ask", questionText: "What next?", text: "Continue learning", dontKnow: false, answers: [], answeredAt: new Date().toISOString() });
		const second = build({ chatId, runAcp: fixture.run, resume: reference, invalidateResume: () => {} }, [...canonical, answer]);
		await second.continue();
		assert.equal(fixture.processes(), 1);
		const prompt = JSON.stringify(prompts(fixture).at(-1)?.params?.prompt);
		assert.match(prompt, /Continue learning/);
		assert.doesNotMatch(prompt, /Ask me a question|Question posed|Interrupted/);
		assert.equal(fixture.observed.filter(request => request.method === "session/cancel").length, 1);
	} finally { await closeLiveAcpSession(chatId); }
});

test("failed native resume is surfaced without replaying or issuing a prompt", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/resume") throw new Error("Session expired");
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	});
	const chatId = "runtime-expired-test";
	try {
		const first = agent({ chatId, runAcp: fixture.run });
		await first.prompt("one");
		const saved = transcript(first.state.messages);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.ok(reference);
		await closeLiveAcpSession(chatId);
		let invalidated = false;
		const second = agent({ chatId, runAcp: fixture.run, resume: reference, invalidateResume: () => { invalidated = true; } }, [...saved, user("two")]);
		await second.continue();
		assert.equal(invalidated, true);
		const final = second.state.messages.at(-1);
		assert.ok(final?.role === "assistant");
		assert.equal(final.stopReason, "error");
		assert.match(final.errorMessage ?? "", /could not resume.*Retry/);
		assert.equal(prompts(fixture).length, 1);
		assert.equal(commitLiveAcpSession(chatId, second.state.messages), undefined);
	} finally { await closeLiveAcpSession(chatId); }
});

test("abort during native prompt emits one aborted terminal, cancels and retires the process", { timeout: 5000 }, async () => {
	let pendingId: number | undefined;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") { pendingId = message.id; update(text("partial")); }
		if (message.method === "session/cancel") respond({ stopReason: "cancelled" }, pendingId);
	});
	const wrapped = agent({ runAcp: fixture.run });
	let seen!: () => void;
	const first = new Promise<void>(resolve => { seen = resolve; });
	let ended = 0;
	wrapped.subscribe(event => {
		if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") seen();
		if (event.type === "agent_end") ended++;
	});
	const run = wrapped.prompt("stop me");
	await first;
	wrapped.abort();
	await run;
	const assistant = wrapped.state.messages.at(-1);
	assert.ok(assistant?.role === "assistant");
	assert.equal(assistant.stopReason, "aborted");
	assert.deepEqual(assistant.content, [{ type: "text", text: "partial" }]);
	assert.equal(ended, 1);
	assert.equal(fixture.killed(), 1);
	assert.ok(fixture.observed.some(message => message.method === "session/cancel"));
});

test("abort while initializing releases the child without issuing session/new", { timeout: 5000 }, async () => {
	const fixture = fakeAgy(() => {}, "blocked", false);
	const wrapped = agent({ runAcp: fixture.run });
	const starting = once(fixture.events, "initialize");
	const run = wrapped.prompt("stop setup");
	await starting;
	wrapped.abort();
	await run;
	const assistant = wrapped.state.messages.at(-1);
	assert.ok(assistant?.role === "assistant");
	assert.equal(assistant.stopReason, "aborted");
	assert.deepEqual(fixture.observed.map(request => request.method), ["initialize"]);
	assert.equal(fixture.killed(), 1);
});

test("tool-free stream preserves native occupancy and actual usage; ignores unrelated session updates", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		update(text("ignore"), "other");
		update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thought" } });
		update(text("reply"));
		update({ sessionUpdate: "usage_update", size: 1000, used: 700 });
		update({ sessionUpdate: "usage_update", used: 0 });
		respond({ stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 3, thoughtTokens: 2 } });
	});
	const stream = createAntigravityStream(fixture.run)(model, normalizeContext({ messages: [user("question") as Extract<AgentMessage, { role: "user" }>] }));
	const result = await (await stream).result();
	assert.deepEqual(result.content, [{ type: "thinking", thinking: "thought" }, { type: "text", text: "reply" }]);
	assert.equal((result as { cliContextUsed?: number }).cliContextUsed, 700);
	assert.equal(result.usage.input, 10);
	assert.equal(result.usage.output, 5);
});
