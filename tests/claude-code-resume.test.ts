/** Saved Claude Code sessions through the real chat handler and chat store. */
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test, { after, type TestContext } from "node:test";

import type { RunClaude } from "../src/agent/claude-code/stream.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const testData = mkdtempSync(join(tmpdir(), "lh-cli-resume-data-"));
process.env.LH_DATA_DIR = testData;
after(() => rmSync(testData, { recursive: true, force: true }));
const { PATHS } = await import("../config.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { LIVE_PROCESS_IDLE_TIMEOUT_MS, liveProcessIdleTimeoutMs } = await import("../src/agent/claude-code/live-processes.ts");
const { CLAUDE_CODE_MODELS } = await import("../src/agent/claude-code/provider.ts");
const { createClaudeCodeStreamFunction } = await import("../src/agent/claude-code/stream.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { chatStore } = await import("../src/store/chats.ts");

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/claude-code/fake-claude.mjs", import.meta.url));
const ASK_ID = "toolu_resume_ask";
const QUESTION = "What do you know about sockets?";
const ANSWER = "They carry bytes";
const streamEvent = (event: object) => JSON.stringify({ type: "stream_event", event });
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function replyScenario(text = "hello there"): string[] {
	return [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({ type: "content_block_start", index: 0, content_block: { type: "text", text } }),
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: {} }),
		streamEvent({ type: "message_stop" }),
	];
}

function askScenario(): string[] {
	return [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({ type: "content_block_start", index: 0, content_block: { type: "text", text: "Before we start." } }),
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: ASK_ID, name: "mcp__learnharness__ask_user_question", input: {} } }),
		streamEvent({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify({ question: QUESTION }) } }),
		streamEvent({ type: "content_block_stop", index: 1 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
		streamEvent({ type: "message_stop" }),
		JSON.stringify({ fake: "call", id: ASK_ID, name: "ask_user_question", arguments: { question: QUESTION } }),
		JSON.stringify({ fake: "reply" }),
	];
}

const MISSING_SESSION = [
	JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true }),
	JSON.stringify({ fake: "exit", code: 1, stderr: "No conversation found with session ID: x" }),
];

function lesson(t: TestContext, scenarios: string[][]) {
	writeSettings({ version: 1, claudeCode: { enabled: true } });
	const dir = mkdtempSync(join(tmpdir(), "claude-code-resume-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	// Only satisfies the installation check. Every launch goes through the fake CLI.
	writeFileSync(join(dir, process.platform === "win32" ? "claude.exe" : "claude"), "", { mode: 0o755 });
	const savedPath = process.env.PATH;
	process.env.PATH = `${dir}${delimiter}${savedPath ?? ""}`;
	t.after(() => { process.env.PATH = savedPath; });

	const chatId = chatStore.createChat("Claude Code resume").id;
	chatStore.saveSettings(chatId, { model: { provider: "claude-code", id: "sonnet" } });
	const launches: { args: string[]; stdin: string; savedReference: unknown }[] = [];
	const children: ChildProcessWithoutNullStreams[] = [];
	const runClaude: RunClaude = (args, options) => {
		const index = launches.length;
		const scenario = scenarios[index];
		assert.ok(scenario, `unexpected launch #${index + 1}`);
		const scenarioFile = join(dir, `scenario-${index}.jsonl`);
		const stdin = join(dir, `stdin-${index}.jsonl`);
		writeFileSync(scenarioFile, `${scenario.join("\n")}\n`);
		launches.push({ args, stdin, savedReference: chatStore.getChat(chatId)?.claudeResume });
		const child = spawn(process.execPath, [FAKE_CLAUDE, ...args], {
			cwd: options.cwd, env: { ...options.env, FAKE_CLAUDE_SCENARIO: scenarioFile, FAKE_CLAUDE_STDIN: stdin }, stdio: ["pipe", "pipe", "pipe", "ipc"],
		}) as ChildProcessWithoutNullStreams;
		t.after(() => child.kill("SIGKILL"));
		children.push(child);
		return child;
	};
	let stream = createClaudeCodeStreamFunction(runClaude);
	const flag = (index: number, name: string) => {
		const args = launches[index]!.args;
		return args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
	};
	return {
		chatId, launches, children,
		started: (index: number) => flag(index, "--session-id"),
		resumed: (index: number) => flag(index, "--resume"),
		sent: (index: number): { type: string; text?: string }[] => {
			const lines = readFileSync(launches[index]!.stdin, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { type: string; message: { content: { type: string; text?: string }[] } });
			return lines.find((line) => line.type === "user")!.message.content;
		},
		/** A restart loses every in-memory link to a CLI process. */
		restart: () => { stream = createClaudeCodeStreamFunction(runClaude); },
		record: () => chatStore.getChat(chatId)!,
		async turn(input: object, options: { model?: string; onStarted?: () => void } = {}) {
			const model = CLAUDE_CODE_MODELS.find((candidate) => candidate.id === (options.model ?? "sonnet"))!;
			const engine = { model, streamFn: stream };
			const response = await handleChatRequest(new Request("http://test/api/chat", {
				method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId, input }),
			}), (build) => createTeacherAgent(undefined, { engine, chatId: build.chatId, messages: build.messages, claudeResume: build.claudeResume }));
			assert.equal(response.status, 200, await response.clone().text());
			options.onStarted?.();
			const deadline = Date.now() + 8000;
			while (isTurnRunning(chatId)) {
				assert.ok(Date.now() < deadline, "turn did not settle");
				await sleep(10);
			}
		},
		async exited(index: number) {
			const deadline = Date.now() + 8000;
			while (children[index]!.exitCode === null && children[index]!.signalCode === null) {
				assert.ok(Date.now() < deadline, "process did not exit");
				await sleep(10);
			}
		},
	};
}

const text = (value: string) => ({ type: "text", text: value });
const answer = (images?: object) => ({ type: "answer", toolCallId: ASK_ID,
	answer: { kind: "ask", questionText: QUESTION, dontKnow: false, answers: [], text: ANSWER, answeredAt: new Date().toISOString(), ...(images ? { images } : {}) } });
function shortHold(t: TestContext): void {
	liveProcessIdleTimeoutMs.current = 100;
	t.after(() => { liveProcessIdleTimeoutMs.current = LIVE_PROCESS_IDLE_TIMEOUT_MS; });
}

test("the next message resumes the saved session with only that message, and the reference stays private", async (t) => {
	const l = lesson(t, [replyScenario(), replyScenario(), replyScenario()]);
	await l.turn({ type: "text", text: "teach me sockets" });
	const saved = l.record().claudeResume;
	assert.equal(saved?.sessionId, l.started(0));
	assert.deepEqual(JSON.parse(readFileSync(join(PATHS.chats, `${l.chatId}.json`), "utf8")).claudeResume, saved);
	assert.equal(JSON.stringify(chatStore.listChats()).includes(saved!.sessionId), false);

	await l.turn({ type: "text", text: "and TLS?" });
	assert.equal(l.resumed(1), saved!.sessionId);
	assert.equal(l.launches[1]!.savedReference, undefined, "cleared before Claude runs");
	assert.deepEqual(l.sent(1), [text("and TLS?")]);
	l.restart();
	await l.turn({ type: "text", text: "and UDP?" });
	assert.equal(l.resumed(2), saved!.sessionId);
	assert.deepEqual(l.sent(2), [text("and UDP?")]);
});

test("a late answer resumes with the card, because the CLI drops unanswered calls", async (t) => {
	shortHold(t);
	const l = lesson(t, [askScenario(), replyScenario()]);
	await l.turn({ type: "text", text: "teach me sockets" });
	await l.exited(0);
	const card = l.record().messages.findLast((message) => message.role === "assistant")!;
	await l.turn({ ...answer({ answer: [{ type: "image", mimeType: "image/png", data: PNG }] }),
		occurrence: { messageId: card.id, contentIndex: 1, toolCallId: ASK_ID, toolName: "ask_user_question" } });
	assert.equal(l.resumed(1), l.started(0));
	const sent = l.sent(1);
	assert.ok(sent[0]!.text!.startsWith(`[tool call mcp__learnharness__ask_user_question] {"question":"${QUESTION}"}\n\n[tool result mcp__learnharness__ask_user_question]\n`), sent[0]!.text);
	assert.ok(sent[0]!.text!.includes(ANSWER));
	assert.equal(sent[1]?.type, "image");
	assert.equal(JSON.stringify(sent).includes("teach me sockets"), false);
	assert.equal(JSON.stringify(sent).includes("Before we start."), false, "the CLI keeps the text beside the call");
});

test("a side question asked during a held card stops that process first, then resumes with the card and the side question", async (t) => {
	const l = lesson(t, [askScenario(), replyScenario()]);
	await l.turn({ type: "text", text: "teach me sockets" });
	const { createdAt, messages } = l.record();
	const card = messages.findLast((message) => message.role === "assistant")!;
	chatStore.updateSideChats(l.chatId, () => [{ id: "side1", open: true, createdAt,
		anchor: { messageId: card.id, partId: `${card.id}-t0`, blockIndex: 0, blockText: "Before we start." },
		messages: [{ id: "q1", role: "user", text: "What is a byte?", at: createdAt }, { id: "a1", role: "assistant", text: "Eight bits.", at: createdAt }] }]);
	assert.equal(l.children[0]!.exitCode ?? l.children[0]!.signalCode, null, "still held");
	await l.turn(answer());
	assert.equal(l.resumed(1), l.started(0));
	assert.notEqual(l.children[0]!.exitCode ?? l.children[0]!.signalCode, null);
	const sent = JSON.stringify(l.sent(1));
	for (const part of [QUESTION, ANSWER, "What is a byte?", "Eight bits."]) assert.ok(sent.includes(part), sent);
	assert.equal(sent.includes("teach me sockets"), false, sent);
});

test("an answer within the hold continues the live process, and the session stays resumable", async (t) => {
	const l = lesson(t, [askScenario(), replyScenario()]);
	await l.turn({ type: "text", text: "teach me sockets" });
	await l.turn(answer());
	assert.equal(l.launches.length, 1);
	await l.turn({ type: "text", text: "next" });
	assert.equal(l.resumed(1), l.started(0));
	assert.deepEqual(l.sent(1), [text("next")]);
});

test("a resumed process that dies after a card is answered fails the turn instead of replaying an outdated lesson", async (t) => {
	const dies = [...askScenario().slice(0, -1), JSON.stringify({ fake: "exit", code: 1 })];
	const l = lesson(t, [replyScenario(), dies]);
	await l.turn({ type: "text", text: "teach me sockets" });
	await l.turn({ type: "text", text: "quiz me" });
	assert.ok(l.resumed(1));
	await l.turn(answer());
	assert.equal(l.launches.length, 2);
	const last = l.record().messages.at(-1)!;
	assert.equal(last.role === "assistant" && last.stopReason, "error");
	assert.equal(l.record().claudeResume, undefined);
});

test("switching back sends only the messages another model handled", async (t) => {
	const l = lesson(t, [replyScenario(), replyScenario()]);
	await l.turn({ type: "text", text: "teach me sockets" });
	const reply = l.record().messages.at(-1)!;
	chatStore.saveMessages(l.chatId, [...l.record().messages,
		{ id: "other-q", role: "user", content: "what is DNS?", timestamp: 1 },
		{ ...reply, id: "other-a", provider: "other", model: "other", content: [{ type: "text", text: "It maps names." }] } as LhMessage]);
	await l.turn({ type: "text", text: "thanks" });
	assert.equal(l.resumed(1), l.started(0));
	assert.deepEqual(l.sent(1), [text("what is DNS?"), text("[assistant]\nIt maps names.\n\n[user]\nthanks")]);
});

test("a changed model or edited history starts a new session with the full lesson", async (t) => {
	const l = lesson(t, [replyScenario(), replyScenario(), replyScenario()]);
	await l.turn({ type: "text", text: "teach me sockets" });
	await l.turn({ type: "text", text: "and TLS?" }, { model: "opus" });
	assert.ok(l.started(1));
	assert.notEqual(l.started(1), l.started(0));
	assert.ok(JSON.stringify(l.sent(1)).includes("teach me sockets"));
	const [first, ...rest] = l.record().messages;
	chatStore.saveMessages(l.chatId, [{ ...first, content: "teach me pipes" } as LhMessage, ...rest]);
	await l.turn({ type: "text", text: "and UDP?" }, { model: "opus" });
	assert.ok(l.started(2));
	assert.ok(JSON.stringify(l.sent(2)).includes("teach me pipes"));
});

test("a failed or stopped turn leaves nothing to resume", async (t) => {
	const hold = [...replyScenario().slice(0, 2), JSON.stringify({ fake: "hold" })];
	const l = lesson(t, [replyScenario(), [JSON.stringify({ fake: "exit", code: 1 })], [JSON.stringify({ fake: "exit", code: 1 })], hold, replyScenario()]);
	await l.turn({ type: "text", text: "one" });
	await l.turn({ type: "text", text: "two" });
	assert.ok(l.resumed(1));
	assert.ok(l.started(2), "a resume that dies silently retries once with the full lesson");
	assert.equal(l.record().claudeResume, undefined);
	await l.turn({ type: "text", text: "three" }, { onStarted: () => setTimeout(() => runningTurn(l.chatId)?.abort(), 400) });
	assert.equal(l.record().claudeResume, undefined);
	await l.turn({ type: "text", text: "four" });
	assert.ok(l.started(4));
	assert.ok(JSON.stringify(l.sent(4)).includes("one"));
});

test("a missing session falls back to the full lesson in the same turn, and becomes resumable", async (t) => {
	const l = lesson(t, [replyScenario(), MISSING_SESSION, replyScenario("recovered"), replyScenario()]);
	await l.turn({ type: "text", text: "teach me sockets" });
	await l.turn({ type: "text", text: "and TLS?" });
	assert.equal(l.launches.length, 3);
	assert.ok(l.started(2));
	assert.notEqual(l.started(2), l.started(0));
	assert.ok(JSON.stringify(l.sent(2)).includes("teach me sockets"));
	const assistants = l.record().messages.filter((message) => message.role === "assistant");
	assert.deepEqual(assistants.map((message) => message.stopReason), ["stop", "stop"]);
	await l.turn({ type: "text", text: "next" });
	assert.equal(l.resumed(3), l.started(2));
});

test("a sign-in or usage limit error on resume is shown, not retried with the full lesson", async (t) => {
	const limit = JSON.stringify({ type: "assistant", error: "rate_limit", message: { content: [text("Usage limit reached")] } });
	const l = lesson(t, [replyScenario(), [limit, JSON.stringify({ fake: "hold" })]]);
	await l.turn({ type: "text", text: "teach me sockets" });
	await l.turn({ type: "text", text: "and TLS?" });
	assert.equal(l.launches.length, 2);
	const last = l.record().messages.at(-1)!;
	assert.equal(last.role === "assistant" && last.errorMessage, "Usage limit reached");
});
