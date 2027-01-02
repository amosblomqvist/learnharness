/**
 * Claude Code provider driven through the real chat handler: a learner-facing
 * question ends the turn while the CLI process waits on the held MCP call, and
 * the learner's answer arrives later as that call's tool result.
 *
 * The runClaude seam spawns tests/fixtures/claude-code/fake-claude.mjs, one
 * scenario per spawn, so the spawn count shows whether the answer continued
 * the waiting process or started a fresh one with a replay.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test, { after, type TestContext } from "node:test";

import type { RunClaude } from "../src/agent/claude-code/stream.ts";
import type { PiEngine } from "../src/agent/models.ts";

// Opt-in writes must not race another test process's settings record.
const testData = mkdtempSync(join(tmpdir(), "lh-cli-harness-data-"));
process.env.LH_DATA_DIR = testData;
after(() => rmSync(testData, { recursive: true, force: true }));
const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { LIVE_PROCESS_IDLE_TIMEOUT_MS, liveProcessIdleTimeoutMs } = await import("../src/agent/claude-code/live-processes.ts");
const { CLAUDE_CODE_MODELS } = await import("../src/agent/claude-code/provider.ts");
const { createClaudeCodeStreamFunction } = await import("../src/agent/claude-code/stream.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { cliContextWindowOf, danglingQuestionOf } = await import("../src/core/native-messages.ts");
const { buildAnswer, normalizeOptions, resolveCorrect } = await import("../src/core/question-core.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { graphCoverage } = await import("../src/store/coverage.ts");
const { createPluginLearningData } = await import("../src/server/plugin-learning.ts");
const { copyPluginSubmissionHistory } = await import("../src/core/plugin-submissions.ts");
const { projectView } = await import("../src/core/view.ts");

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/claude-code/fake-claude.mjs", import.meta.url));
const TEXT_FIXTURE = fileURLToPath(new URL("./fixtures/claude-code/text.jsonl", import.meta.url));
const TURN_TIMEOUT_MS = 8000;

const ASK_ID = "toolu_harness_ask";
const ASK_INPUT = { question: "What do you already know about sockets?" };
const ANSWER_TEXT = "Only that they carry bytes between programs";

type FakeRun = { runClaude: RunClaude; children: ChildProcessWithoutNullStreams[]; stdinFiles: string[] };

function streamEvent(event: object): string {
	return JSON.stringify({ type: "stream_event", event });
}

function toAskScenario(): string[] {
	return [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({
			type: "content_block_start",
			index: 0,
			content_block: { type: "tool_use", id: ASK_ID, name: "mcp__learnharness__ask_user_question", input: {} },
		}),
		streamEvent({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(ASK_INPUT) } }),
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
		streamEvent({ type: "message_stop" }),
		JSON.stringify({ fake: "call", id: ASK_ID, name: "ask_user_question", arguments: ASK_INPUT }),
		JSON.stringify({ fake: "reply" }),
	];
}

function createFakeRun(t: TestContext, scenarios: string[][]): FakeRun {
	const settings = readSettings();
	writeSettings({ ...(settings ?? { version: 1 }), claudeCode: { enabled: true } });
	t.after(() => { if (settings) writeSettings(settings); else rmSync(SETTINGS_FILE, { force: true }); });
	const dir = mkdtempSync(join(tmpdir(), "claude-code-harness-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	// Satisfy the real presence gate; this marker is NEVER executed. All work
	// below goes through the injected Node fake-CLI seam, not an installed CLI.
	writeFileSync(join(dir, process.platform === "win32" ? "claude.exe" : "claude"), "", { mode: 0o755 });
	const savedPath = process.env.PATH;
	process.env.PATH = `${dir}${delimiter}${savedPath ?? ""}`;
	t.after(() => { if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath; });

	const children: ChildProcessWithoutNullStreams[] = [];
	const stdinFiles: string[] = [];

	const runClaude: RunClaude = (args, options) => {
		const scenario = scenarios[children.length];
		assert.ok(scenario, `unexpected spawn #${children.length + 1}`);

		const scenarioFile = join(dir, `scenario-${children.length}.jsonl`);
		const stdinFile = join(dir, `stdin-${children.length}.jsonl`);
		writeFileSync(scenarioFile, `${scenario.join("\n")}\n`);

		const child = spawn(process.execPath, [FAKE_CLAUDE, ...args], {
			cwd: options.cwd,
			env: { ...options.env, FAKE_CLAUDE_SCENARIO: scenarioFile, FAKE_CLAUDE_STDIN: stdinFile },
			stdio: ["pipe", "pipe", "pipe", "ipc"],
		}) as ChildProcessWithoutNullStreams;
		t.after(() => child.kill("SIGKILL"));

		children.push(child);
		stdinFiles.push(stdinFile);
		return child;
	};

	return { runClaude, children, stdinFiles };
}

function createClaudeCodeChat(t: TestContext): string {
	const chat = chatStore.createChat("Claude Code: question answered later");
	chatStore.saveSettings(chat.id, { model: { provider: "claude-code", id: "sonnet" } });
	t.after(() => unlinkSync(join(PATHS.chats, `${chat.id}.json`)));

	return chat.id;
}

function createAgentFactory(fakeRun: FakeRun, modelInputs?: string[]): Parameters<typeof handleChatRequest>[1] {
	const model = CLAUDE_CODE_MODELS.find((candidate) => candidate.id === "sonnet");
	assert.ok(model);

	const stream = createClaudeCodeStreamFunction(fakeRun.runClaude);
	const engine: PiEngine = { model, streamFn: (model, context, options) => {
		modelInputs?.push(JSON.stringify(context.messages));
		return stream(model, context, options);
	} };

	return (options) => createTeacherAgent(undefined, { engine, chatId: options.chatId, messages: options.messages });
}

async function runChatTurn(chatId: string, input: object, agentFactory: Parameters<typeof handleChatRequest>[1]): Promise<string> {
	const request = new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input }),
	});

	const ack = await handleChatRequest(request, agentFactory);
	assert.equal(ack.status, 200, await ack.clone().text());

	const handle = runningTurn(chatId);
	const wire = handle ? await new Response(handle.subscribe()).text() : "";

	const deadline = Date.now() + TURN_TIMEOUT_MS;
	while (isTurnRunning(chatId)) {
		assert.ok(Date.now() < deadline, "turn did not settle");
		await sleep(10);
	}
	return wire;
}

function toAnswerInput(): object {
	return {
		type: "answer",
		toolCallId: ASK_ID,
		answer: { kind: "ask", questionText: ASK_INPUT.question, dontKnow: false, answers: [], text: ANSWER_TEXT, answeredAt: new Date().toISOString() },
	};
}

function getLastAssistantText(chatId: string): string {
	const messages = chatStore.getChat(chatId)?.messages ?? [];
	const assistant = messages.findLast((message) => message.role === "assistant");
	assert.ok(assistant?.role === "assistant");

	return assistant.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
}

async function waitForExit(child: ChildProcessWithoutNullStreams): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return;

	await once(child, "exit", { signal: AbortSignal.timeout(TURN_TIMEOUT_MS) });
}

test("disabled opt-in refuses a saved CLI chat before write-ahead, liveness, or agent creation", async (t) => {
	const fakeRun = createFakeRun(t, [toAskScenario()]);
	const chatId = createClaudeCodeChat(t);
	writeSettings({ ...(readSettings() ?? { version: 1 }), claudeCode: { enabled: false } });
	const before = chatStore.getChat(chatId)!.messages;
	const response = await handleChatRequest(new Request("http://test/api/chat", { method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input: { type: "text", text: "must not start" } }) }), () => assert.fail("disabled work must not build an agent"));
	assert.equal(response.status, 503);
	assert.match((await response.json()).error, /Enable and set it up in Settings/);
	assert.equal(isTurnRunning(chatId), false); assert.equal(fakeRun.children.length, 0);
	assert.deepEqual(chatStore.getChat(chatId)!.messages, before);
	assert.deepEqual(chatStore.getChat(chatId)!.settings?.model, { provider: "claude-code", id: "sonnet" });
});

test("switching off blocks future requests but does not interrupt an already admitted CLI turn", async (t) => {
	const scenario = [JSON.stringify({ fake: "checkpoint" }), JSON.stringify({ fake: "wait-for-message" }), ...readFileSync(TEXT_FIXTURE, "utf8").trim().split("\n")];
	const fakeRun = createFakeRun(t, [scenario]);
	const run = fakeRun.runClaude;
	let ready!: (child: ChildProcessWithoutNullStreams) => void;
	let failed!: (error: unknown) => void;
	const checkpoint = new Promise<ChildProcessWithoutNullStreams>((resolve, reject) => { ready = resolve; failed = reject; });
	fakeRun.runClaude = async (args, options) => {
		const child = await run(args, options); assert(child);
		void once(child, "message", { signal: AbortSignal.timeout(TURN_TIMEOUT_MS) }).then(() => ready(child), failed);
		return child;
	};
	const chatId = createClaudeCodeChat(t);
	const response = await handleChatRequest(new Request("http://test/api/chat", { method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input: { type: "text", text: "complete this admitted fixture" } }) }), createAgentFactory(fakeRun));
	assert.equal(response.status, 200);
	const child = await checkpoint;
	const handle = runningTurn(chatId); assert(handle);
	const finished = new Response(handle.subscribe()).text();
	writeSettings({ ...(readSettings() ?? { version: 1 }), claudeCode: { enabled: false } });
	assert.equal(child.signalCode, null, "opt-out must not kill an already running process");
	child.send("continue"); await finished;
	assert(getLastAssistantText(chatId).length > 0, "the admitted turn completes normally");
	assert.equal(readSettings()?.claudeCode?.enabled, false);
	await waitForExit(child);
});

test("fresh learner turns send the previous replay blocks unchanged to the CLI", async (t) => {
	const scenario = readFileSync(TEXT_FIXTURE, "utf8").trim().split("\n");
	const fakeRun = createFakeRun(t, [scenario, scenario, scenario]);
	const agentFactory = createAgentFactory(fakeRun);
	const chatId = createClaudeCodeChat(t);
	for (const text of ["Teach me sockets.", "What is TCP?", "What is UDP?"]) {
		await runChatTurn(chatId, { type: "text", text }, agentFactory);
		assert.equal(getLastAssistantText(chatId), "hello there");
	}
	assert.equal(fakeRun.children.length, 3);
	const content = fakeRun.stdinFiles.map((path) => {
		const lines = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
		const prompts = lines.filter((line) => line.type === "user");
		assert.equal(prompts.length, 1);
		return prompts[0].message.content;
	});
	const first = { type: "text", text: "Teach me sockets." };
	const second = { type: "text", text: "[assistant]\nhello there\n\n[user]\nWhat is TCP?" };
	const third = { type: "text", text: "[assistant]\nhello there\n\n[user]\nWhat is UDP?" };
	assert.deepEqual(content, [[first], [first, second], [first, second, third]]);
});

test("a question answered before the idle timeout continues the waiting CLI process with the answer", async (t) => {
	const fakeRun = createFakeRun(t, [toAskScenario()]);
	const run = fakeRun.runClaude;
	fakeRun.runClaude = (args, options) => run(args, { ...options, env: { ...options.env, FAKE_CLAUDE_WINDOW: "200000" } });
	const agentFactory = createAgentFactory(fakeRun);
	const chatId = createClaudeCodeChat(t);

	await runChatTurn(chatId, { type: "text", text: "teach me sockets" }, agentFactory);

	assert.equal(danglingQuestionOf(chatStore.getChat(chatId)?.messages ?? [])?.toolCallId, ASK_ID);
	const [waiting] = fakeRun.children;
	assert.ok(waiting);
	assert.equal(waiting.exitCode, null, "the CLI process should wait on the held question call");

	await runChatTurn(chatId, toAnswerInput(), agentFactory);

	assert.equal(fakeRun.children.length, 1);
	assert.deepEqual(cliContextWindowOf(chatStore.getChat(chatId)!.messages), { model: "claude-code:sonnet", tokens: 200000 });
	assert.deepEqual(cliContextWindowOf(JSON.parse(readFileSync(join(PATHS.chats, `${chatId}.json`), "utf8")).messages), { model: "claude-code:sonnet", tokens: 200000 });
	assert.ok(getLastAssistantText(chatId).includes(ANSWER_TEXT), getLastAssistantText(chatId));
	await waitForExit(waiting);
});

test("a question pauses later calls from the same CLI response until the learner answers", async (t) => {
	const secondId = "toolu_second_question";
	const secondQuestion = "What do you want to learn next?";
	const scenario = toAskScenario();
	scenario.splice(4, 0,
		streamEvent({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: secondId, name: "mcp__learnharness__ask_user_question", input: {} } }),
		streamEvent({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify({ question: secondQuestion }) } }),
		streamEvent({ type: "content_block_stop", index: 1 }),
	);
	scenario.splice(scenario.length - 1, 0, JSON.stringify({ fake: "call", id: secondId, name: "ask_user_question", arguments: { question: secondQuestion } }));
	const fakeRun = createFakeRun(t, [scenario]);
	const factory = createAgentFactory(fakeRun);
	const chatId = createClaudeCodeChat(t);
	await runChatTurn(chatId, { type: "text", text: "teach me sockets" }, factory);
	assert.equal(danglingQuestionOf(chatStore.getChat(chatId)?.messages ?? [])?.toolCallId, ASK_ID);
	assert.equal(JSON.stringify(chatStore.getChat(chatId)?.messages).includes(secondId), false, "unadmitted second question must not be posed or persisted");
	await runChatTurn(chatId, toAnswerInput(), factory);
	assert.equal(danglingQuestionOf(chatStore.getChat(chatId)?.messages ?? [])?.toolCallId, secondId);
	await runChatTurn(chatId, {
		type: "answer", toolCallId: secondId,
		answer: { kind: "ask", questionText: secondQuestion, dontKnow: false, answers: [], text: "HTTP next", answeredAt: new Date().toISOString() },
	}, factory);
	assert.equal(fakeRun.children.length, 1);
	assert.ok(getLastAssistantText(chatId).includes(ANSWER_TEXT));
	assert.ok(getLastAssistantText(chatId).includes("HTTP next"));
	await waitForExit(fakeRun.children[0]!);
});

test("an individually cancelled MCP question queued behind a learner wait never executes", async (t) => {
	const cancelledId = "toolu_cancelled_question";
	const question = "This cancelled question must never be posed";
	const scenario = toAskScenario();
	scenario.splice(4, 0,
		streamEvent({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: cancelledId, name: "mcp__learnharness__ask_user_question", input: {} } }),
		streamEvent({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify({ question }) } }),
		streamEvent({ type: "content_block_stop", index: 1 }),
	);
	scenario.splice(scenario.length - 2, 2,
		JSON.stringify({ fake: "start-call", id: ASK_ID, name: "ask_user_question", arguments: ASK_INPUT }),
		JSON.stringify({ fake: "wait-for-message" }),
		JSON.stringify({ fake: "start-call", id: cancelledId, name: "ask_user_question", arguments: { question } }),
		JSON.stringify({ fake: "cancel-call", id: cancelledId }),
		JSON.stringify({ fake: "checkpoint" }),
		JSON.stringify({ fake: "reply" }),
	);
	const fakeRun = createFakeRun(t, [scenario]);
	const factory = createAgentFactory(fakeRun);
	const chatId = createClaudeCodeChat(t);
	await runChatTurn(chatId, { type: "text", text: "teach me sockets" }, factory);
	assert.equal(danglingQuestionOf(chatStore.getChat(chatId)?.messages ?? [])?.toolCallId, ASK_ID);
	const child = fakeRun.children[0]!;
	const cancelledOnServer = once(child, "message", { signal: AbortSignal.timeout(TURN_TIMEOUT_MS) });
	child.send("queue and cancel B");
	assert.deepEqual((await cancelledOnServer)[0], { fake: "checkpoint" });
	await runChatTurn(chatId, toAnswerInput(), factory);
	assert.equal(fakeRun.children.length, 1);
	assert.equal(danglingQuestionOf(chatStore.getChat(chatId)?.messages ?? []), null);
	assert.equal(JSON.stringify(chatStore.getChat(chatId)?.messages).includes(cancelledId), false, "cancelled B must never reach native tool execution or persistence");
	assert.ok(getLastAssistantText(chatId).includes(ANSWER_TEXT));
	await waitForExit(child);
});

test("a question answered after the idle timeout starts a fresh CLI process that replays the question and answer", async (t) => {
	liveProcessIdleTimeoutMs.current = 300;
	t.after(() => (liveProcessIdleTimeoutMs.current = LIVE_PROCESS_IDLE_TIMEOUT_MS));

	const fakeRun = createFakeRun(t, [toAskScenario(), readFileSync(TEXT_FIXTURE, "utf8").split("\n").filter(Boolean)]);
	const agentFactory = createAgentFactory(fakeRun);
	const chatId = createClaudeCodeChat(t);

	await runChatTurn(chatId, { type: "text", text: "teach me sockets" }, agentFactory);

	const [waiting] = fakeRun.children;
	assert.ok(waiting);
	assert.equal(waiting.exitCode, null, "the CLI process should wait on the held question call");
	await waitForExit(waiting);

	await runChatTurn(chatId, toAnswerInput(), agentFactory);

	assert.equal(fakeRun.children.length, 2);
	assert.equal(getLastAssistantText(chatId), "hello there");

	const replay = readFileSync(fakeRun.stdinFiles[1] ?? "", "utf8");
	assert.ok(replay.includes("[tool call mcp__learnharness__ask_user_question]"), replay);
	assert.ok(replay.includes(ASK_INPUT.question), replay);
	assert.ok(replay.includes("[tool result mcp__learnharness__ask_user_question]"), replay);
	assert.ok(replay.includes(ANSWER_TEXT), replay);
});

function toolUseLines(index: number, id: string, name: string, input: object | string): string[] {
	return [
		streamEvent({ type: "content_block_start", index, content_block: { type: "tool_use", id, name, input: {} } }),
		streamEvent({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: typeof input === "string" ? input : JSON.stringify(input) } }),
		streamEvent({ type: "content_block_stop", index }),
	];
}

function toolBatch(...blocks: string[][]): string[] {
	return [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		...blocks.flat(),
		streamEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
		streamEvent({ type: "message_stop" }),
	];
}

test("switching to Free recall replays the old quiz and admits only the CLI's corrected question (#1681)", async (t) => {
	const nodeId = "tcp-syn";
	const quizId = "toolu_old_quiz";
	const staleId = "toolu_stale_quiz";
	const explainId = "toolu_retried_explain";
	const quiz = {
		type: "check", nodeId, question: "What does a SYN carry?",
		options: [{ label: "An initial sequence number" }, { label: "A checksum only" }],
		explanation: "The SYN announces where numbering starts.", correctAnswer: "An initial sequence number",
	};
	const explain = {
		type: "check", nodeId, question: "Why does a SYN announce a sequence number?",
		correctAnswer: "It tells the other endpoint where this sender's numbering starts.",
	};
	const fakeRun = createFakeRun(t, [
		[
			...toolBatch(toolUseLines(0, quizId, "mcp__learnharness__quiz", quiz)),
			JSON.stringify({ fake: "call", id: quizId, name: "quiz", arguments: quiz }),
			JSON.stringify({ fake: "reply" }),
		],
		[
			...toolBatch(toolUseLines(0, staleId, "mcp__learnharness__quiz", quiz)),
			JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: staleId, is_error: true,
				content: "<tool_use_error>Error: No such tool available: mcp__learnharness__quiz</tool_use_error>" }] } }),
			...toolBatch(toolUseLines(0, explainId, "mcp__learnharness__explain", explain)),
			JSON.stringify({ fake: "call", id: explainId, name: "explain", arguments: explain }),
		],
	]);
	const allowedTools: string[][] = [];
	const streamFn = createClaudeCodeStreamFunction((args, options) => {
		allowedTools.push((args[args.indexOf("--allowedTools") + 1] ?? "").split(","));
		return fakeRun.runClaude(args, options);
	});
	const model = CLAUDE_CODE_MODELS.find((candidate) => candidate.id === "sonnet");
	assert.ok(model);
	const chatId = createClaudeCodeChat(t);
	// Inject a teacher for this fixture, but use the handler's current settings
	// and the real teacher registry, turn execution, and transcript saving.
	const factory: Parameters<typeof handleChatRequest>[1] = (opts) => {
		assert.equal(opts.chatId, chatId);
		return createTeacherAgent({ chatId, chatStore, jobStore, spawn: () => assert.fail("unexpected job") },
			{ ...opts, engine: { model, streamFn } });
	};
	chatStore.saveTree(chatId, { version: 1, nodes: [{ id: nodeId, title: "TCP SYN" }], edges: [] });
	const settings = readSettings()!;
	const selectFormat = (free: boolean) => writeSettings({ ...settings,
		agent: { ...settings.agent, tools: { ...settings.agent?.tools, explain: free } },
	});
	selectFormat(false);
	await runChatTurn(chatId, { type: "text", text: "Teach me what a SYN carries" }, factory);
	assert.equal(danglingQuestionOf(chatStore.getChat(chatId)!.messages)?.toolCallId, quizId);
	const [waiting] = fakeRun.children;
	assert.ok(waiting && waiting.exitCode === null && waiting.signalCode === null, "old process is still waiting for the answer");

	selectFormat(true);
	const options = normalizeOptions(quiz.options);
	const answer = buildAnswer({
		id: quizId, kind: "quiz", question: quiz.question, mode: "single-select", options,
		correctIndices: resolveCorrect(quiz.correctAnswer, options).indices,
		explanation: quiz.explanation, createdAt: new Date().toISOString(),
	}, { values: [quiz.correctAnswer] });
	const wire = await runChatTurn(chatId, { type: "answer", toolCallId: quizId, answer }, factory);
	await waitForExit(waiting);
	assert.equal(fakeRun.children.length, 2, "the changed tools require a fresh process");
	assert.ok(allowedTools[0]?.includes("mcp__learnharness__quiz") && !allowedTools[0].includes("mcp__learnharness__explain"));
	assert.ok(allowedTools[1]?.includes("mcp__learnharness__explain") && !allowedTools[1].includes("mcp__learnharness__quiz"));
	const replay = readFileSync(fakeRun.stdinFiles[1]!, "utf8");
	assert.match(replay, /\[tool call quiz\]/);
	assert.match(replay, /\[tool result quiz\]/);
	const saved = chatStore.getChat(chatId)!.messages;
	assert.equal(danglingQuestionOf(saved)?.toolCallId, explainId);
	assert.ok(wire.includes(explainId) && !wire.includes(staleId), "only the retry is visible to the learner");
	assert.deepEqual(saved.flatMap(message => message.role === "assistant"
		? message.content.flatMap(block => block.type === "toolCall" ? [[block.name, block.id]] : []) : []),
	[["quiz", quizId], ["explain", explainId]]);
	assert.ok(!JSON.stringify(saved).includes(staleId), "the skipped call has no saved result either");
});

for (const rejection of ["bare-name", "invalid-json"] as const) test(`a send_to_user with ${rejection} rejection holds the question until the message is resent through MCP (#791)`, async (t) => {
	const explanation = "A SYN carries the client's initial sequence number.";
	const quiz = {
		type: "check", nodeId: "tcp-syn", question: "What does a SYN carry?",
		options: [{ label: "The client's initial sequence number" }, { label: "A port number" }],
		correctAnswer: "The client's initial sequence number", explanation: "The SYN announces where the client's numbering starts.",
	};
	const rejectedId = "toolu_rejected_send";
	const firstQuizId = "toolu_quiz_before_resend";
	const resendId = "toolu_send_resent";
	const quizId = "toolu_quiz_after_resend";
	const bare = rejection === "bare-name";
	const reasonText = bare ? "bare tool name" : "invalid JSON input";
	const rejectedOutput = bare
		? toolUseLines(0, rejectedId, "send_to_user", { message: explanation })
		: toolUseLines(0, rejectedId, "mcp__learnharness__send_to_user", JSON.stringify({ message: explanation }).slice(0, -1));
	const cliError = bare ? "Error: No such tool available: send_to_user"
		: "InputValidationError: mcp__learnharness__send_to_user was called with input that could not be parsed as JSON.";
	const scenario = [
		// The CLI rejects the first message call itself; the valid question reaches MCP.
		...toolBatch(rejectedOutput, toolUseLines(1, firstQuizId, "mcp__learnharness__quiz", quiz)),
		JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: rejectedId, is_error: true, content: `<tool_use_error>${cliError}</tool_use_error>` }] } }),
		JSON.stringify({ fake: "call", id: firstQuizId, name: "quiz", arguments: quiz }),
		// Its correction once both errors are back: the message through MCP, then the question.
		...toolBatch(toolUseLines(0, resendId, "mcp__learnharness__send_to_user", { message: explanation }), toolUseLines(1, quizId, "mcp__learnharness__quiz", quiz)),
		JSON.stringify({ fake: "call", id: resendId, name: "send_to_user", arguments: { message: explanation } }),
		JSON.stringify({ fake: "start-call", id: quizId, name: "quiz", arguments: quiz }),
		JSON.stringify({ fake: "hold" }),
	];
	const fakeRun = createFakeRun(t, [scenario]);
	const chatId = createClaudeCodeChat(t);

	const modelInputs: string[] = [];
	const wire = await runChatTurn(chatId, { type: "text", text: "teach me the TCP handshake" }, createAgentFactory(fakeRun, modelInputs));

	const messages = chatStore.getChat(chatId)?.messages ?? [];
	assert.equal(danglingQuestionOf(messages)?.toolCallId, quizId, "the question waits only after the resent message");
	const firstQuizResult = messages.find((message) => message.role === "toolResult" && message.toolCallId === firstQuizId);
	assert.ok(firstQuizResult?.role === "toolResult" && firstQuizResult.isError, "the first question is rejected");
	assert.ok(JSON.stringify(firstQuizResult.content).includes(reasonText));
	const firstResponse = messages.find((message) => message.role === "assistant" && message.content.some((block) => block.type === "toolCall" && block.id === firstQuizId));
	assert.ok(firstResponse?.role === "assistant");
	assert.deepEqual(firstResponse.content.filter((block) => block.type === "toolCall").map((call) => call.id), [firstQuizId]);

	// Inspect the actual outward carriers, not an isolated metadata stripper.
	// The rejection result is ordinary model-facing feedback; the signal and
	// skipped tool intent themselves never enter any message shape.
	const disk = readFileSync(join(PATHS.chats, `${chatId}.json`), "utf8");
	assert.ok(disk.includes(firstQuizId));
	assert.ok(wire.includes(firstQuizId) && wire.includes(quizId), "subscribed to both responses");
	assert.ok(modelInputs.some(input => input.includes(firstQuizId) && input.includes(reasonText)), "retry sees the rejected quiz result");
	const learning = createPluginLearningData({ directory: PATHS.data, chatStore, graphStore, coverage: graphCoverage,
		isBusy: isTurnRunning, isCompacting: () => false, readMetadata: () => null });
	const pluginRecord = learning.getSession(chatId);
	assert.deepEqual(pluginRecord?.messages, messages);
	const pluginHistory = copyPluginSubmissionHistory(messages);
	assert.equal(pluginHistory.length, messages.length);
	for (const carrier of [disk, wire, ...modelInputs, JSON.stringify(pluginRecord), JSON.stringify(pluginHistory)]) {
		assert.ok(!carrier.includes("cliRejectedBareCalls"), "private rejection metadata must not cross a message boundary");
		assert.ok(!carrier.includes(rejectedId), "skipped call must not enter any outward carrier");
	}

	const parts = projectView(messages).flatMap((message) => message.parts);
	const prose = parts.flatMap((part, index) => (part.type === "text" && part.text === explanation ? [index] : []));
	const question = parts.findIndex((part) => part.type === "tool-quiz" && "toolCallId" in part && part.toolCallId === quizId);
	assert.equal(prose.length, 1, "the learner sees the message once");
	assert.ok(question > prose[0]!, "the message comes before the question");
	assert.equal(fakeRun.children.length, 1);
});
