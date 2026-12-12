import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type {
	AssistantMessage,
	AssistantMessageEvent,
	AssistantMessageEventStream,
	ImageContent,
	Message,
	SimpleStreamOptions,
	UserMessage,
} from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { Type } from "typebox";
import type { AcpPromptBlock } from "../src/agent/antigravity/acp-client.ts";
import { createAntigravityAuthManager } from "../src/agent/antigravity/auth.ts";
import type { ResolvedAntigravityRuntime } from "../src/agent/antigravity/installation.ts";
import { ensureAntigravityProfile } from "../src/agent/antigravity/profile.ts";
import { readAntigravityUsage } from "../src/agent/antigravity/account.ts";
import { ANTIGRAVITY_CONTEXT_READ_TOOL_NAME, ANTIGRAVITY_CONTEXT_SEARCH_TOOL_NAME } from "../src/agent/antigravity/context-overflow.ts";
import { ANTIGRAVITY_MAX_PROMPT_BYTES, antigravityPromptBytes } from "../src/agent/antigravity/prompt-budget.ts";
import { planAntigravityPromptTransfer } from "../src/agent/antigravity/prompt-transfer.ts";
import { antigravityParkedToolMaxWaitMs, markAntigravityToolBatchDurable } from "../src/agent/antigravity/live-processes.ts";
import { toPiAntigravityModel } from "../src/agent/antigravity/provider.ts";
import { configurationForReuse } from "../src/agent/antigravity/reuse-context.ts";
import { conversationForReuse } from "../src/agent/reuse-context.ts";
import {
	antigravitySideSessionId,
	antigravityStateHash,
	createAntigravitySessionRunDir,
	deleteAntigravityChatSession,
	pruneAntigravityCheckpoint,
	readAntigravityCheckpoint,
	readAntigravityCheckpoints,
	recordAntigravityCheckpoint,
	writeAntigravityCheckpoint,
} from "../src/agent/antigravity/session-cache.ts";
import { streamSideAnswer } from "../src/agent/side-chat.ts";
import { createAntigravityStream, formatAntigravitySystemPromptAppend, shutdownAntigravityProcesses } from "../src/agent/antigravity/stream.ts";
import { setAntigravityReplaySummarizer } from "../src/agent/antigravity/replay-summary.ts";
import { COMPACTED_HISTORY_HEADER } from "../src/core/contracts/chat.ts";
import { toAntigravityPromptBlocks } from "../src/agent/antigravity/transcript.ts";

const runtime: ResolvedAntigravityRuntime = {
	source: "managed",
	kind: "acp-server",
	executablePath: process.execPath,
	harnessPath: "/tmp/localharness_external",
	args: [path.resolve(import.meta.dirname, "fixtures", "antigravity", "fake-acp.mjs")],
	version: "1.5.2",
};

const model = toPiAntigravityModel({
	id: "gemini-3-flash",
	name: "Gemini 3 Flash",
	reasoning: true,
	supportedThinkingLevels: ["low", "medium", "high"],
	thinkingLevelMap: {
		off: "off", minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: null, max: null,
	},
	input: ["text", "image"],
	contextWindow: null,
	maxTokens: null,
});

const conversationOptions: SimpleStreamOptions = {
	sessionId: "chat-continuation",
	reasoning: "high",
	metadata: { lhConversation: true },
};

const initialUser: UserMessage = { role: "user", content: "Opening question", timestamp: 1 };
const nextUser: UserMessage = { role: "user", content: "Follow-up question", timestamp: 2 };
const checkAnswer = { name: "check_answer", description: "Check an answer.", parameters: Type.Object({ answer: Type.String() }) };
const tools = [checkAnswer];

function context(messages: Message[]) {
	return normalizeContext({ systemPrompt: "Teach with questions.", messages, tools });
}

interface PromptRecord {
	pid: number;
	sessionId: string;
	currentModel: string;
	currentThought: string;
	prompt: AcpPromptBlock[];
}

interface SessionRecord {
	method: "session/new" | "session/resume" | "session/load" | "session/fork";
	sessionId: string;
	sourceSessionId?: string;
	cwd: string;
}

function harness(t: TestContext, selectedRuntime = runtime) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-resume-"));
	const authFile = path.join(root, "auth.json");
	const env = { ...process.env, LH_AUTH_FILE: authFile, FAKE_ACP_RECORD_EVENTS: "1", FAKE_ACP_RESUME: "1" };
	const profileDir = ensureAntigravityProfile({ authFile, env });
	const artifactDir = path.join(profileDir, "antigravity-acp");

	t.after(async () => {
		await shutdownAntigravityProcesses();
		await fs.promises.rm(root, { force: true, recursive: true, maxRetries: 5, retryDelay: 40 });
	});

	function history<T>(filename: string): T[] {
		const file = path.join(artifactDir, filename);
		if (!fs.existsSync(file)) return [];
		return fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as T);
	}

	return {
		profileDir,
		stream(
			envOverrides: Record<string, string> = {},
			spawnProcess?: typeof spawn,
			depsOverrides: Partial<Parameters<typeof createAntigravityStream>[0]> = {},
		) {
			return createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => selectedRuntime,
				ensureProfile: () => profileDir,
				env: { ...env, ...envOverrides },
				spawnProcess,
				...depsOverrides,
			});
		},
		runInFreshHost(inputContext: ReturnType<typeof context>, text: string): AssistantMessageEvent[] {
			const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", `
				import { readFileSync } from "node:fs";
				const input = JSON.parse(readFileSync(0, "utf8"));
				const { createAntigravityStream, shutdownAntigravityProcesses } = await import(input.streamUrl);
				const stream = createAntigravityStream({
					isEnabled: () => true,
					isSignedIn: () => true,
					resolveRuntime: () => input.runtime,
					ensureProfile: () => input.profileDir,
				})(input.model, input.context, input.options);
				const events = [];
				for await (const event of stream) events.push(event);
				await shutdownAntigravityProcesses();
				process.stdout.write(JSON.stringify(events));
			`], {
				cwd: path.resolve(import.meta.dirname, ".."),
				env: { ...env, FAKE_ACP_TEXT: text },
				input: JSON.stringify({
					streamUrl: new URL("../src/agent/antigravity/stream.ts", import.meta.url).href,
					runtime: selectedRuntime, profileDir, model, context: inputContext, options: conversationOptions,
				}),
				encoding: "utf8",
				timeout: 15_000,
			});
			assert.equal(child.status, 0, child.error?.message ?? child.stderr);
			return JSON.parse(child.stdout) as AssistantMessageEvent[];
		},
		prompts: () => history<PromptRecord>("prompt-history.jsonl"),
		sessions: () => history<SessionRecord>("session-history.jsonl"),
		preloadStarted: () => fs.existsSync(path.join(artifactDir, "last-preload.json")),
	};
}

async function collect(
	stream: AssistantMessageEventStream,
	onEvent?: (event: AssistantMessageEvent) => void,
): Promise<AssistantMessageEvent[]> {
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) {
		events.push(event);
		onEvent?.(event);
	}
	return events;
}

function stopped(events: AssistantMessageEvent[]): AssistantMessage {
	const last = events.at(-1);
	assert.equal(last?.type, "done", JSON.stringify(last));
	assert.equal(last.reason, "stop");
	return last.message;
}

function assertTransferred(records: PromptRecord[], blocks: AcpPromptBlock[]): void {
	const { preload, prompt } = planAntigravityPromptTransfer(blocks);
	assert.ok(preload.length > 1);
	assert.equal(new Set(records.map(({ sessionId }) => sessionId)).size, 1);
	for (const { prompt } of records) {
		assert.ok(antigravityPromptBytes(prompt) <= ANTIGRAVITY_MAX_PROMPT_BYTES);
	}
	assert.deepEqual(records.map(({ prompt }) => prompt), [...preload, prompt]);
}

test("a fresh CLI worker resumes the ACP session through its private MCP profile with only the next user message and new image", (t) => {
	const agy = harness(t, { ...runtime, kind: "cli", args: [...runtime.args, "acp"] });
	const oldImage: ImageContent = { type: "image", data: "b2xk", mimeType: "image/png" };
	const newImage: ImageContent = { type: "image", data: "bmV3", mimeType: "image/jpeg" };
	const firstUser: UserMessage = {
		...initialUser,
		content: [{ type: "text", text: "Opening question with an image" }, oldImage],
	};
	const next: UserMessage = {
		...nextUser,
		content: [{ type: "text", text: "Follow-up with an image" }, newImage],
	};
	const first = stopped(agy.runInFreshHost(context([firstUser]), "Earlier assistant answer"));
	const events = agy.runInFreshHost(context([firstUser, first, next]), "New assistant answer");
	const second = stopped(events);

	assert.equal(agy.prompts().length, 2);
	const [firstPrompt, secondPrompt] = agy.prompts();
	assert.ok(firstPrompt && secondPrompt);
	assert.notEqual(secondPrompt.pid, firstPrompt.pid);
	assert.equal(secondPrompt.sessionId, firstPrompt.sessionId);
	const sessions = agy.sessions();
	assert.deepEqual(sessions.map(({ method }) => method), ["session/new", "session/resume"]);
	assert.equal(sessions[1]?.cwd, sessions[0]?.cwd);
	assert.deepEqual(firstPrompt.prompt, toAntigravityPromptBlocks([firstUser]));
	assert.deepEqual(secondPrompt.prompt, toAntigravityPromptBlocks([next]));
	assert.equal(secondPrompt.currentModel, model.id);
	assert.equal(secondPrompt.currentThought, "high");
	assert.deepEqual(second.content.filter(({ type }) => type === "text"), [{ type: "text", text: "New assistant answer" }]);
	assert.equal(events.filter((event) => event.type === "text_delta").map((event) => event.delta).join(""), "New assistant answer");
});

test("a completed CLI session resumes with current system instructions and the updated tool schema", async (t) => {
	const agy = harness(t, { ...runtime, kind: "cli", args: [...runtime.args, "acp"] });
	const first = stopped(await collect(agy.stream()(model, context([initialUser]), conversationOptions)));
	const systemPrompt = "Evaluate the score using the new rubric.";
	const input = normalizeContext({
		systemPrompt,
		messages: [initialUser, first, nextUser],
		tools: [{ ...checkAnswer, parameters: Type.Object({ score: Type.Number() }) }],
	});
	const stream = agy.stream({
		FAKE_ACP_STREAM_MODE: "mcp-tool",
		FAKE_ACP_TOOL_NAME: "check_answer",
		FAKE_ACP_TOOL_ARGS_JSON: '{"score":4}',
	});
	const events = await collect(stream(model, input, conversationOptions));
	const last = events.at(-1);
	assert.equal(last?.type, "done");
	assert.equal(last.reason, "toolUse");
	const call = last.message.content.find(({ type }) => type === "toolCall");
	assert.ok(call?.type === "toolCall");
	assert.equal(call.name, "check_answer");
	assert.deepEqual(call.arguments, { score: 4 });

	const [created, resumed] = agy.sessions();
	assert.equal(resumed?.method, "session/resume");
	assert.equal(resumed.sessionId, created?.sessionId);
	assert.deepEqual(agy.prompts().at(-1)?.prompt, toAntigravityPromptBlocks([nextUser]));
	const artifact = JSON.parse(fs.readFileSync(path.join(agy.profileDir, "antigravity-acp", "last-session-resume.json"), "utf8"));
	assert.equal(artifact.params._meta.antigravity.systemPrompt.append, formatAntigravitySystemPromptAppend(systemPrompt));
});

test("a CLI checkpoint with the original full configuration hash resumes and is updated", async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", args: [...runtime.args, "acp"] };
	const agy = harness(t, cliRuntime);
	const chatId = conversationOptions.sessionId!;
	const initial = context([initialUser]);
	const first = stopped(await collect(agy.stream()(model, initial, conversationOptions)));
	const checkpoint = readAntigravityCheckpoint(agy.profileDir, chatId);
	assert.ok(checkpoint);
	const legacyHash = antigravityStateHash(configurationForReuse(
		model, initial, conversationOptions.reasoning, cliRuntime, agy.profileDir,
	));
	assert.notEqual(legacyHash, checkpoint.configurationHash);
	writeAntigravityCheckpoint(agy.profileDir, chatId, { ...checkpoint, configurationHash: legacyHash });

	stopped(await collect(agy.stream()(model, context([initialUser, first, nextUser]), conversationOptions)));
	assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new", "session/resume"]);
	assert.deepEqual(agy.prompts().at(-1)?.prompt, toAntigravityPromptBlocks([nextUser]));
	assert.equal(readAntigravityCheckpoint(agy.profileDir, chatId)?.configurationHash, checkpoint.configurationHash);
});

test("a completed side exchange is sent as a labelled delta when resuming", async (t) => {
	const agy = harness(t);
	const stream = agy.stream();
	const first = stopped(await collect(stream(model, context([initialUser]), conversationOptions)));
	const sideExchange: Message[] = [
		{ ...nextUser, content: "Try a side problem" },
		fauxAssistantMessage([
			fauxToolCall("check_answer", { answer: "Side answer" }, { id: "side-check" }),
		], { stopReason: "toolUse" }),
		{
			role: "toolResult",
			toolCallId: "side-check",
			toolName: "check_answer",
			content: [{ type: "text", text: "Side result" }],
			isError: false,
			timestamp: 3,
		},
		{ ...nextUser, timestamp: 4 },
	];
	const input = context([initialUser, first, ...sideExchange]);

	stopped(await collect(stream(model, input, conversationOptions)));
	assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new", "session/resume"]);
	assert.deepEqual(agy.prompts().at(-1)?.prompt, toAntigravityPromptBlocks(sideExchange));
});

const mismatches: Array<{
	title: string;
	request: (previous: AssistantMessage) => {
		model?: typeof model;
		options?: SimpleStreamOptions;
		context: ReturnType<typeof context>;
	};
}> = [
	{
		title: "system instructions",
		request: (previous) => ({
			context: normalizeContext({ systemPrompt: "Teach with examples.", messages: [initialUser, previous, nextUser], tools }),
		}),
	},
	{
		title: "tool schema",
		request: (previous) => ({
			context: normalizeContext({
				systemPrompt: "Teach with questions.",
				messages: [initialUser, previous, nextUser],
				tools: [{ ...checkAnswer, parameters: Type.Object({ answer: Type.Number() }) }],
			}),
		}),
	},
	{
		title: "model",
		request: (previous) => ({
			model: { ...model, id: "gemini-3.1-pro" },
			context: context([initialUser, previous, nextUser]),
		}),
	},
	{
		title: "effective thinking level",
		request: (previous) => ({
			options: { ...conversationOptions, reasoning: "medium" },
			context: context([initialUser, previous, nextUser]),
		}),
	},
	{
		title: "edited history",
		request: (previous) => ({
			context: context([{ ...initialUser, content: "Edited question" }, previous, nextUser]),
		}),
	},
	{
		title: "compacted history",
		request: () => ({ context: context([{ ...initialUser, content: "Compacted summary" }, nextUser]) }),
	},
	{
		title: "LearnHarness conversation ID",
		request: (previous) => ({
			options: { ...conversationOptions, sessionId: "separate-chat" },
			context: context([initialUser, previous, nextUser]),
		}),
	},
];

test("a mismatch cold-starts with a full replay", async (t) => {
	for (const { title, request } of mismatches) {
		await t.test(title, async (t) => {
			const agy = harness(t);
			const first = stopped(await collect(agy.stream()(model, context([initialUser]), conversationOptions)));
			const followUp = request(first);
			stopped(await collect(agy.stream()(
				followUp.model ?? model,
				followUp.context,
				followUp.options ?? conversationOptions,
			)));

			assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new", "session/new"]);
			const [initial, replay] = agy.prompts();
			assert.ok(initial && replay);
			assert.notEqual(replay.sessionId, initial.sessionId);
			assert.deepEqual(replay.prompt, toAntigravityPromptBlocks(followUp.context.messages));
		});
	}
});

test("a fitting delta is sent when full replay exceeds the ACP prompt budget", async (t) => {
	const agy = harness(t);
	const opening = { ...initialUser, content: "A".repeat(ANTIGRAVITY_MAX_PROMPT_BYTES - 1) };
	const first = stopped(await collect(agy.stream()(model, context([opening]), conversationOptions)));
	const followUp = context([opening, first, nextUser]);
	const fullBytes = antigravityPromptBytes(toAntigravityPromptBlocks(followUp.messages));
	const delta = toAntigravityPromptBlocks([nextUser]);
	assert.ok(fullBytes > ANTIGRAVITY_MAX_PROMPT_BYTES);

	const stream = agy.stream();
	stopped(await collect(stream(model, followUp, conversationOptions)));
	assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new", "session/resume"]);
	assert.deepEqual(agy.prompts()[1]?.prompt, delta);
});

test("a cold start transfers a large transcript with tool results and images and emits only the final turn", async (t) => {
	const agy = harness(t);
	const userImage: ImageContent = { type: "image", data: "b2xk", mimeType: "image/png" };
	const resultImage: ImageContent = { type: "image", data: "cmVzdWx0", mimeType: "image/jpeg" };
	const input = context([
		{ ...initialUser, content: [{ type: "text", text: "Old question" }, userImage] },
		fauxAssistantMessage([
			fauxToolCall("check_answer", { answer: "Earlier answer" }, { id: "check-1" }),
		], { stopReason: "toolUse" }),
		{
			role: "toolResult",
			toolCallId: "check-1",
			toolName: "check_answer",
			content: [{ type: "text", text: "ä😀".repeat(75_000) }, resultImage, { type: "text", text: "Result tail" }],
			isError: false,
			timestamp: 2,
		},
		{ ...nextUser, timestamp: 3 },
	]);
	const stream = agy.stream({ FAKE_ACP_TEXT: "Visible final answer" }, undefined, { ackContextPreloading: () => true });
	const events = await collect(stream(model, input, conversationOptions));
	const answer = stopped(events);

	assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new"]);
	const records = agy.prompts();
	assertTransferred(records, toAntigravityPromptBlocks(input.messages));
	assert.equal(events.filter((event) => event.type === "text_delta").map(({ delta }) => delta).join(""), "Visible final answer");
	assert.equal(events.filter((event) => event.type === "thinking_delta").map(({ delta }) => delta).join(""), "Thinking (high): analyzing.");
	assert.equal(answer.usage.input, 100);
	assert.equal(answer.usage.totalTokens, 140);
});

test("successive large user turns resume the same ACP session and transfer only the new delta", async (t) => {
	const agy = harness(t);
	const stream = agy.stream({}, undefined, { ackContextPreloading: () => true });
	const messages: Message[] = [initialUser];
	messages.push(stopped(await collect(stream(model, context(messages), conversationOptions))));
	for (const [timestamp, letter] of [[2, "ä"], [3, "終"]] as const) {
		const user = { ...nextUser, content: letter.repeat(ANTIGRAVITY_MAX_PROMPT_BYTES), timestamp };
		messages.push(user);
		const previousPromptCount = agy.prompts().length;
		const input = context(messages);
		messages.push(stopped(await collect(stream(model, input, conversationOptions))));
		const records = agy.prompts().slice(previousPromptCount);
		assertTransferred(records, toAntigravityPromptBlocks([user]));
	}

	const finalUser = { ...nextUser, timestamp: 4 };
	stopped(await collect(stream(model, context([...messages, finalUser]), conversationOptions)));
	assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new", "session/resume", "session/resume", "session/resume"]);
	assert.equal(new Set(agy.prompts().map(({ sessionId }) => sessionId)).size, 1);
	assert.deepEqual(agy.prompts().at(-1)?.prompt, toAntigravityPromptBlocks([finalUser]));
});

test("an identical idle prefix never dispatches an empty ACP prompt", async (t) => {
	const agy = harness(t);
	const stream = agy.stream();
	const first = stopped(await collect(stream(model, context([initialUser]), conversationOptions)));
	const current = context([initialUser, first]);
	stopped(await collect(stream(model, current, conversationOptions)));
	assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new", "session/new"]);
	assert.deepEqual(agy.prompts()[1]?.prompt, toAntigravityPromptBlocks(current.messages));
});

test("logout during a completed prompt's cleanup leaves no old-account checkpoint", { timeout: 10_000 }, async (t) => {
	const agy = harness(t);
	const cleanupEntered = Promise.withResolvers<void>();
	const spawnProcess = ((command: string, args: readonly string[], options: Parameters<typeof spawn>[2]) => {
		const child = spawn(command, args, options);
		const stdin = child.stdin!;
		const end = stdin.end;
		t.mock.method(stdin, "end", (...args: unknown[]) => {
			cleanupEntered.resolve();
			return Reflect.apply(end, stdin, args);
		});
		return child;
	}) as typeof spawn;
	const manager = createAntigravityAuthManager({
		ensureProfile: () => agy.profileDir,
		isSignedIn: () => false,
		clearTokenFile: () => false,
		clearModelsCache: () => false,
	});
	const events = collect(agy.stream({}, spawnProcess)(model, context([initialUser]), conversationOptions));
	await cleanupEntered.promise;
	await manager.logout(null);
	stopped(await events);
	assert.equal(readAntigravityCheckpoint(agy.profileDir, conversationOptions.sessionId!), null);
});

test("logout immediately after the worker unregisters cannot race checkpoint publication", { timeout: 10_000 }, async (t) => {
	const agy = harness(t);
	const manager = createAntigravityAuthManager({
		ensureProfile: () => agy.profileDir,
		isSignedIn: () => false,
		clearTokenFile: () => false,
		clearModelsCache: () => false,
	});
	const unregistered = Promise.withResolvers<void>();
	const events = collect(agy.stream()(model, context([initialUser]), conversationOptions));
	const registry = (globalThis as Record<symbol, Set<unknown>>)[Symbol.for("lh.antigravityActiveProcesses")];
	assert.ok(registry);
	const remove = registry.delete;
	t.mock.method(registry, "delete", (worker: unknown) => {
		const removed = remove.call(registry, worker);
		if (removed) unregistered.resolve();
		return removed;
	});
	await unregistered.promise;
	await manager.logout(null);
	stopped(await events);
	assert.equal(readAntigravityCheckpoint(agy.profileDir, conversationOptions.sessionId!), null);
});

test("failed resume cold-starts with a complete replay", async (t) => {
	for (const oversized of [false, true]) {
		await t.test(oversized ? "oversized replay is sent in bounded parts" : "fitting replay is sent once", async (t) => {
			const agy = harness(t);
			const opening = oversized
				? { ...initialUser, content: "A".repeat(ANTIGRAVITY_MAX_PROMPT_BYTES - 1) }
				: initialUser;
			const first = stopped(await collect(agy.stream({}, undefined, { ackContextPreloading: () => true })(model, context([opening]), conversationOptions)));
			const followUp = context([opening, first, nextUser]);
			const events = await collect(agy.stream({ FAKE_ACP_RESUME: "reject" }, undefined, { ackContextPreloading: () => true })(model, followUp, conversationOptions));
			stopped(events);
			assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new", "session/resume", "session/new"]);
			const [initial, ...replay] = agy.prompts();
			assert.notEqual(replay[0]?.sessionId, initial?.sessionId);

			if (oversized) {
				assertTransferred(replay, toAntigravityPromptBlocks(followUp.messages));
			} else {
				assert.deepEqual(replay.map(({ prompt }) => prompt), [toAntigravityPromptBlocks(followUp.messages)]);
			}
		});
	}
});

test("an unsuccessful preload sends no continuation and invalidates the resumed checkpoint", async (t) => {
	for (const mode of ["reject", "incomplete", "wrong-text", "tool-update", "mcp-tool", "hang"]) {
		await t.test(mode, { timeout: 10_000 }, async (t) => {
			const agy = harness(t);
			const first = stopped(await collect(agy.stream()(model, context([initialUser]), conversationOptions)));
			const followUp = context([initialUser, first, { ...nextUser, content: "ä".repeat(ANTIGRAVITY_MAX_PROMPT_BYTES) }]);
			const abort = new AbortController();
			const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(6000)]);
			const pending = collect(agy.stream({ FAKE_ACP_PRELOAD_MODE: mode }, undefined, { ackContextPreloading: () => true })(
				model, followUp, { ...conversationOptions, signal },
			));
			if (mode === "hang") {
				while (!agy.preloadStarted() && !signal.aborted) await delay(10);
				assert.ok(agy.preloadStarted());
				abort.abort();
			}
			const events = await pending;
			const last = events.at(-1);
			assert.equal(last?.type, "error");
			assert.equal(last.reason, mode === "hang" ? "aborted" : "error");
			assert.deepEqual(last.error.content, []);
			assert.equal(events.some(({ type }) => type === "toolcall_start"), false);
			if (mode === "tool-update" || mode === "mcp-tool") {
				assert.match(last.error.errorMessage ?? "", /called a tool while restoring context/);
			}
			assert.equal(agy.prompts().length, 2);
			assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new", "session/resume"]);
			assert.equal(readAntigravityCheckpoint(agy.profileDir, conversationOptions.sessionId!), null);
		});
	}
});

test("ordinary calls sharing a conversation ID neither create nor consume a persistent ACP session", async (t) => {
	const agy = harness(t);
	const ordinary = { ...conversationOptions, metadata: { lhConversation: false } };
	const before = stopped(await collect(agy.stream()(model, context([initialUser]), ordinary)));
	const established = stopped(await collect(agy.stream()(model, context([initialUser, before, nextUser]), conversationOptions)));
	const followUp = context([initialUser, before, nextUser, established, { ...nextUser, content: "Another question" }]);

	stopped(await collect(agy.stream()(model, followUp, ordinary)));
	stopped(await collect(agy.stream()(model, followUp, conversationOptions)));

	assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new", "session/new", "session/new", "session/resume"]);
	assert.equal(agy.prompts()[3]?.sessionId, agy.prompts()[1]?.sessionId);
	assert.notEqual(agy.prompts()[2]?.sessionId, agy.prompts()[1]?.sessionId);
});

test("an ACP server without resume capability always starts a new session", async (t) => {
	const agy = harness(t);
	const stream = () => agy.stream({ FAKE_ACP_RESUME: "unsupported" });
	const first = stopped(await collect(stream()(model, context([initialUser]), conversationOptions)));
	const followUp = context([initialUser, first, nextUser]);
	stopped(await collect(stream()(model, followUp, conversationOptions)));
	assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new", "session/new"]);
	assert.deepEqual(agy.prompts()[1]?.prompt, toAntigravityPromptBlocks(followUp.messages));
});

test("error, abort, incomplete output and a hidden retry invalidate the resumed session", async (t) => {
	const cases = [
		{ name: "prompt-error", mode: "prompt-error", type: "error", reason: "error", autoRetry: false },
		{ name: "hang-for-cancel", mode: "hang-for-cancel", type: "error", reason: "aborted", autoRetry: false },
		{ name: "incomplete", mode: "incomplete", type: "done", reason: "length", autoRetry: false },
		{ name: "thinking-only-default", mode: "thinking-only-then-text", type: "error", reason: "error", autoRetry: false },
		{ name: "thinking-only-then-text", mode: "thinking-only-then-text", type: "done", reason: "stop", autoRetry: true },
	];
	for (const { name, mode, type, reason, autoRetry } of cases) {
		await t.test(name, async (t) => {
			const agy = harness(t);
			const first = stopped(await collect(agy.stream()(model, context([initialUser]), conversationOptions)));
			const followUp = context([initialUser, first, nextUser]);
			const abort = new AbortController();
			const events = await collect(agy.stream(
				{ FAKE_ACP_STREAM_MODE: mode },
				undefined,
				autoRetry ? { autoRetryEmptyResponses: () => true } : undefined,
			)(
				model, followUp, { ...conversationOptions, signal: abort.signal },
			), (event) => {
				if (mode === "hang-for-cancel" && event.type === "thinking_delta") abort.abort();
			});
			const last = events.at(-1);
			assert.equal(last?.type, type);
			assert.ok(last?.type === "done" || last?.type === "error");
			assert.equal(last.reason, reason);
			assert.equal(agy.sessions()[1]?.method, "session/resume");
			if (mode === "thinking-only-then-text") {
				assert.equal(agy.prompts().length, autoRetry ? 3 : 2);
				if (autoRetry) {
					assert.equal(agy.prompts()[2]?.sessionId, agy.prompts()[1]?.sessionId);
				}
			}
			const nextContext = last.type === "done"
				? context([initialUser, first, nextUser, last.message, { ...nextUser, content: "Try a follow-up" }])
				: followUp;
			stopped(await collect(agy.stream()(model, nextContext, conversationOptions)));
			assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new", "session/resume", "session/new"]);
			assert.deepEqual(agy.prompts().at(-1)?.prompt, toAntigravityPromptBlocks(nextContext.messages));
		});
	}
});

test("deleteAntigravityChatSession removes persisted checkpoint and run directory, and session/resume falls back to thought_level when configOptions are omitted", async (t) => {
	const agy = harness(t);
	const first = stopped(await collect(agy.stream()(model, context([initialUser]), conversationOptions)));
	assert.ok(readAntigravityCheckpoint(agy.profileDir, conversationOptions.sessionId!));
	deleteAntigravityChatSession(agy.profileDir, conversationOptions.sessionId!);
	assert.equal(readAntigravityCheckpoint(agy.profileDir, conversationOptions.sessionId!), null);

	// N1: Verify set_config_option fallback sets "thought_level" even if session/resume omits configOptions.
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-n1-"));
	t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
	const fakeScript = path.join(tempRoot, "resume-no-cfg.mjs");
	const cfgLog = path.join(tempRoot, "cfg.jsonl");
	const setConfigs: Array<{ configId: string; value: string }> = [];
	fs.writeFileSync(
		fakeScript,
		`import readline from "node:readline";
import fs from "node:fs";
const rl = readline.createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } } });
  if (msg.method === "session/new") return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s-no-cfg", configOptions: [] } });
  if (msg.method === "session/set_config_option") {
    fs.appendFileSync(${JSON.stringify(cfgLog)}, JSON.stringify(msg.params) + "\\n");
    return send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [] } });
  }
  if (msg.method === "session/prompt") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s-no-cfg", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } }) + "\\n");
    return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
	);
	const noCfgStream = createAntigravityStream({
		isEnabled: () => true,
		isSignedIn: () => true,
		ensureProfile: () => agy.profileDir,
		resolveRuntime: () => ({ source: "cli", kind: "cli", executablePath: process.execPath, args: [fakeScript], version: "1.5.26" }),
		spawnProcess: ((_cmd: string, _args: readonly string[], opts?: unknown) =>
			spawn(process.execPath, [fakeScript], (opts ?? {}) as Parameters<typeof spawn>[2])) as typeof spawn,
	});
	stopped(await collect(noCfgStream(model, context([initialUser]), { ...conversationOptions, reasoning: "high" })));
	for (const line of fs.readFileSync(cfgLog, "utf8").trim().split("\n")) {
		setConfigs.push(JSON.parse(line) as { configId: string; value: string });
	}
	assert.deepEqual(setConfigs.map((c) => [c.configId, c.value]), [["model", model.id], ["thought_level", "high"]]);
	void first;
});

test("session/fork preserves the prior checkpoint across errors, aborts, and expired parked tool waits", async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", args: [...runtime.args, "acp"] };
	const chatId = conversationOptions.sessionId!;

	for (const kind of ["prompt-error", "abort", "parked-timeout"] as const) {
		await t.test(kind, async (t) => {
			const agy = harness(t, cliRuntime);
			const forkEnv = { FAKE_ACP_FORK: "1" };
			const first = stopped(await collect(agy.stream(forkEnv)(model, context([initialUser]), conversationOptions)));
			const before = readAntigravityCheckpoint(agy.profileDir, chatId);
			assert.ok(before);
			const followUp = context([initialUser, first, nextUser]);

			if (kind === "prompt-error") {
				const events = await collect(agy.stream({ ...forkEnv, FAKE_ACP_STREAM_MODE: "prompt-error" })(model, followUp, conversationOptions));
				assert.equal(events.at(-1)?.type, "error");
			} else if (kind === "abort") {
				const abort = new AbortController();
				const events = await collect(
					agy.stream({ ...forkEnv, FAKE_ACP_STREAM_MODE: "hang-for-cancel" })(model, followUp, { ...conversationOptions, signal: abort.signal }),
					(event) => {
						if (event.type === "thinking_delta") abort.abort();
					},
				);
				assert.equal(events.at(-1)?.type, "error");
			} else {
				const origWait = antigravityParkedToolMaxWaitMs.current;
				antigravityParkedToolMaxWaitMs.current = 80;
				try {
					const events = await collect(agy.stream({
						...forkEnv,
						FAKE_ACP_STREAM_MODE: "mcp-tool",
						FAKE_ACP_TOOL_NAME: "check_answer",
						FAKE_ACP_TOOL_ARGS_JSON: '{"answer":"x"}',
					})(model, followUp, conversationOptions));
					const lastEvent = events.at(-1);
					assert.equal(lastEvent?.type, "done");
					assert.equal(lastEvent?.type === "done" ? lastEvent.reason : undefined, "toolUse");
					await delay(150);
				} finally {
					antigravityParkedToolMaxWaitMs.current = origWait;
				}
			}

			// Prior checkpoint and its runDir must remain intact after the failed/aborted/timed-out forked turn.
			assert.deepEqual(readAntigravityCheckpoint(agy.profileDir, chatId), before);
			assert.equal(fs.existsSync(before.runDir), true);

			// Next turn forks cleanly from Turn 1 and sends only the small delta.
			const retryNext = { ...nextUser, content: "Follow-up after interruption", timestamp: 99 };
			stopped(await collect(agy.stream(forkEnv)(model, context([initialUser, first, retryNext]), conversationOptions)));
			const sessionMethods = agy.sessions().map((s) => s.method);
			assert.deepEqual(sessionMethods, ["session/new", "session/fork", "session/fork"]);
			assert.equal(agy.sessions().at(-1)?.sourceSessionId, before.acpSessionId);
			assert.deepEqual(agy.prompts().at(-1)?.prompt, toAntigravityPromptBlocks([retryNext]));
		});
	}
});

test("checkpoint ring bounds to 4 entries, supports edit/retry forks, prunes stale entries, and reads schema: 1", async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", args: [...runtime.args, "acp"] };
	const agy = harness(t, cliRuntime);
	const chatId = conversationOptions.sessionId!;
	const forkEnv = { FAKE_ACP_FORK: "1" };

	const transcript: Message[] = [initialUser];
	const assistantTurns: AssistantMessage[] = [];
	for (let i = 0; i < 5; i++) {
		if (i > 0) {
			transcript.push({ ...nextUser, content: `Turn ${i + 1}`, timestamp: i + 10 });
		}
		const reply = stopped(await collect(agy.stream(forkEnv)(model, context(transcript), conversationOptions)));
		transcript.push(reply);
		assistantTurns.push(reply);
	}

	const ring = readAntigravityCheckpoints(agy.profileDir, chatId);
	assert.equal(ring.length, 4);
	// Oldest checkpoint (prefixLength=2) was evicted once 5 turns completed.
	assert.deepEqual(ring.map((cp) => cp.prefixLength), [4, 6, 8, 10]);

	// Edit/retry back at Turn 4 (prefixLength=6): forks directly from Turn 3's checkpoint in the ring
	// while keeping Turn 2 (prefixLength=4) and Turn 3 (prefixLength=6) available for fallback pruning.
	const editedTranscript = [...transcript.slice(0, 6), { ...nextUser, content: "Edited turn 4 retry", timestamp: 99 }];
	const retried = stopped(await collect(agy.stream(forkEnv)(model, context(editedTranscript), conversationOptions)));
	assert.equal(agy.sessions().at(-1)?.method, "session/fork");
	assert.equal(agy.sessions().at(-1)?.sourceSessionId, ring[1]!.acpSessionId);
	assert.deepEqual(agy.prompts().at(-1)?.prompt, toAntigravityPromptBlocks([editedTranscript.at(-1)!]));

	// If the newest checkpoint in the ring is rejected, prune only that entry and fork from the next older matching checkpoint.
	const afterRetryRing = readAntigravityCheckpoints(agy.profileDir, chatId);
	const newestCp = afterRetryRing.at(-1)!;
	const olderMatchingCp = afterRetryRing.find((cp) => cp.acpSessionId !== newestCp.acpSessionId && cp.prefixLength < newestCp.prefixLength)!;
	assert.ok(olderMatchingCp);
	const afterPruneTranscript = [...editedTranscript, retried, { ...nextUser, content: "Turn after stale fork", timestamp: 100 }];
	const afterPruneReply = stopped(await collect(agy.stream({ ...forkEnv, FAKE_ACP_FORK_MODE: `reject-id:${newestCp.acpSessionId}` })(
		model,
		context(afterPruneTranscript),
		conversationOptions,
	)));
	const recentForks = agy.sessions().slice(-2);
	assert.equal(recentForks[0]?.method, "session/fork");
	assert.equal(recentForks[1]?.method, "session/fork");
	assert.equal(recentForks[1]?.sourceSessionId, olderMatchingCp.acpSessionId);
	assert.equal(
		readAntigravityCheckpoints(agy.profileDir, chatId).some((cp) => cp.acpSessionId === newestCp.acpSessionId),
		false,
	);

	// Legacy schema: 1 checkpoint file on disk still loads and forks into schema: 2 cleanly.
	const latest = readAntigravityCheckpoint(agy.profileDir, chatId)!;
	writeAntigravityCheckpoint(agy.profileDir, chatId, { ...latest, schema: 1 });
	const legacyFollowUp = [...afterPruneTranscript, afterPruneReply, { ...nextUser, content: "After schema: 1 read", timestamp: 101 }];
	stopped(await collect(agy.stream(forkEnv)(model, context(legacyFollowUp), conversationOptions)));
	assert.equal(agy.sessions().at(-1)?.method, "session/fork");
	assert.equal(agy.sessions().at(-1)?.sourceSessionId, latest.acpSessionId);
	assert.ok(readAntigravityCheckpoints(agy.profileDir, chatId).length >= 1);
});

test("CLI thought_level changes keep the native session while model changes cold-start", async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", args: [...runtime.args, "acp"] };
	const agy = harness(t, cliRuntime);
	const forkEnv = { FAKE_ACP_FORK: "1" };

	const first = stopped(await collect(agy.stream(forkEnv)(model, context([initialUser]), { ...conversationOptions, reasoning: "high" })));
	const second = stopped(await collect(agy.stream(forkEnv)(
		model,
		context([initialUser, first, nextUser]),
		{ ...conversationOptions, reasoning: "medium" },
	)));

	assert.deepEqual(agy.sessions().map((s) => s.method), ["session/new", "session/fork"]);
	assert.equal(agy.prompts().at(-1)?.currentThought, "medium");
	assert.deepEqual(agy.prompts().at(-1)?.prompt, toAntigravityPromptBlocks([nextUser]));

	const thirdUser = { ...nextUser, content: "Switch to pro", timestamp: 10 };
	stopped(await collect(agy.stream(forkEnv)(
		{ ...model, id: "gemini-3.1-pro" },
		context([initialUser, first, nextUser, second, thirdUser]),
		{ ...conversationOptions, reasoning: "medium" },
	)));
	assert.deepEqual(agy.sessions().map((s) => s.method), ["session/new", "session/fork", "session/new"]);
	assert.equal(agy.prompts().at(-1)?.currentModel, "gemini-3.1-pro");
});

test("default overflow uses inline MCP context store without ACK turns (cold start, tool-less side-chat, fork continuity, and fallback)", async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", args: [...runtime.args, "acp"] };

	await t.test("cold start >190 KB, tool-less side-chat, and hasContextStore continuity across session/fork", async (t) => {
		const agy = harness(t, cliRuntime);
		const sentinel = "HEAD_SENTINEL_101";
		const hugeOpening: UserMessage = {
			role: "user",
			content: `${sentinel} ${"ä😀".repeat(65_000)}\nQuestion: What is the sentinel?`,
			timestamp: 1,
		};
		assert.ok(antigravityPromptBytes(toAntigravityPromptBlocks([hugeOpening])) > ANTIGRAVITY_MAX_PROMPT_BYTES);

		const events = await collect(agy.stream({
			FAKE_ACP_FORK: "1",
			FAKE_ACP_STREAM_MODE: "inline-context-mcp",
			FAKE_ACP_SEARCH_QUERY: sentinel,
		})(model, context([hugeOpening]), conversationOptions));

		const answer = stopped(events);
		assert.equal(events.some((e) => e.type === "toolcall_start"), false);
		assert.equal(agy.preloadStarted(), false);
		assert.equal(agy.prompts().length, 1);
		const replyText = answer.content.filter((b) => b.type === "text").map((b) => b.text).join("");
		assert.ok(replyText.includes(sentinel), `expected retrieved sentinel in reply: ${replyText}`);
		assert.equal(readAntigravityCheckpoint(agy.profileDir, conversationOptions.sessionId!)?.hasContextStore, true);

		// Follow-up forked turn with a tiny delta keeps the read-only context store mounted.
		const followUp = context([hugeOpening, answer, { ...nextUser, content: "Re-read sentinel", timestamp: 2 }]);
		const followEvents = await collect(agy.stream({
			FAKE_ACP_FORK: "1",
			FAKE_ACP_STREAM_MODE: "inline-context-mcp",
			FAKE_ACP_SEARCH_QUERY: sentinel,
		})(model, followUp, conversationOptions));
		const followAnswer = stopped(followEvents);
		assert.equal(followAnswer.content.filter((b) => b.type === "text").map((b) => b.text).join("").includes(sentinel), true);
		assert.equal(agy.sessions().at(-1)?.method, "session/fork");

		// Tool-less Side-Chat (tools = []) >190 KB also receives eager mcp_config.json and runs inline MCP tools cleanly.
		const sideLesson: UserMessage = {
			role: "user",
			content: `<lesson>\nSIDE_SENTINEL_777\n${"Lesson paragraph. ".repeat(14_000)}\n</lesson>\nSide question: Find SIDE_SENTINEL_777`,
			timestamp: 3,
		};
		const sideContext = normalizeContext({ systemPrompt: "Side teacher", messages: [sideLesson], tools: [] });
		const sideEvents = await collect(agy.stream({
			FAKE_ACP_FORK: "1",
			FAKE_ACP_STREAM_MODE: "inline-context-mcp",
			FAKE_ACP_SEARCH_QUERY: "SIDE_SENTINEL_777",
		})(model, sideContext, { reasoning: "high" }));
		const sideReply = stopped(sideEvents);
		assert.equal(sideEvents.some((e) => e.type === "toolcall_start"), false);
		assert.ok(sideReply.content.filter((b) => b.type === "text").map((b) => b.text).join("").includes("SIDE_SENTINEL_777"));
	});

	await t.test("failed session/fork falling back to >190 KB full replay mounts inline MCP tools cleanly", async (t) => {
		const agy = harness(t, cliRuntime);
		const sentinel = "FALLBACK_SENTINEL_555";
		// Turn 1 fits <=190 KB so no inline context store is initially mounted on Turn 2's optimistic fork attempt.
		const largeOpening: UserMessage = {
			role: "user",
			content: `${sentinel} ${"z".repeat(ANTIGRAVITY_MAX_PROMPT_BYTES - 1_500)}`,
			timestamp: 1,
		};
		const first = stopped(await collect(agy.stream({ FAKE_ACP_FORK: "1" })(model, context([largeOpening]), conversationOptions)));
		const largeFollowUpUser: UserMessage = { ...nextUser, content: "q".repeat(2_000), timestamp: 2 };
		const followUp = context([largeOpening, first, largeFollowUpUser]);
		assert.ok(antigravityPromptBytes(toAntigravityPromptBlocks(followUp.messages)) > ANTIGRAVITY_MAX_PROMPT_BYTES);

		const fallbackEvents = await collect(agy.stream({
			FAKE_ACP_FORK: "1",
			FAKE_ACP_FORK_MODE: "reject",
			FAKE_ACP_STREAM_MODE: "inline-context-mcp",
			FAKE_ACP_SEARCH_QUERY: sentinel,
		})(model, followUp, conversationOptions));
		const fallbackAnswer = stopped(fallbackEvents);
		assert.equal(agy.preloadStarted(), false);
		assert.equal(fallbackEvents.some((e) => e.type === "toolcall_start"), false);
		assert.ok(fallbackAnswer.content.filter((b) => b.type === "text").map((b) => b.text).join("").includes(sentinel));
		assert.deepEqual(agy.sessions().slice(-2).map((s) => s.method), ["session/fork", "session/new"]);
	});
});

test("pruneAntigravityCheckpoint preserves keepRunDir while removing the checkpoint entry", () => {
	const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-prune-"));
	try {
		const sessionId = "prune-keep-rundir";
		const runDir = createAntigravitySessionRunDir(profileDir, sessionId);
		const otherRunDir = createAntigravitySessionRunDir(profileDir, sessionId);
		const configHash = antigravityStateHash({ cfg: 1 });
		const cpActive = {
			schema: 1 as const,
			acpSessionId: "acp-active",
			configurationHash: configHash,
			prefixHash: antigravityStateHash(["a"]),
			prefixLength: 1,
			runDir,
		};
		const cpOther = {
			schema: 1 as const,
			acpSessionId: "acp-other",
			configurationHash: configHash,
			prefixHash: antigravityStateHash(["b"]),
			prefixLength: 2,
			runDir: otherRunDir,
		};
		recordAntigravityCheckpoint(profileDir, sessionId, cpActive);
		recordAntigravityCheckpoint(profileDir, sessionId, cpOther);

		pruneAntigravityCheckpoint(profileDir, sessionId, cpActive, { keepRunDir: runDir });
		assert.deepEqual(readAntigravityCheckpoints(profileDir, sessionId).map((entry) => entry.acpSessionId), ["acp-other"]);
		assert.equal(fs.existsSync(runDir), true);
		assert.equal(fs.existsSync(path.join(runDir, "cwd")), true);

		pruneAntigravityCheckpoint(profileDir, sessionId, cpOther);
		assert.deepEqual(readAntigravityCheckpoints(profileDir, sessionId), []);
		assert.equal(fs.existsSync(otherRunDir), false);
	} finally {
		fs.rmSync(profileDir, { recursive: true, force: true });
	}
});

test("CLI checkpoint survives model catalog metadata refreshes while model.id changes cold-start", async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", args: [...runtime.args, "acp"] };
	const agy = harness(t, cliRuntime);
	const forkEnv = { FAKE_ACP_FORK: "1" };

	const first = stopped(await collect(agy.stream(forkEnv)(model, context([initialUser]), conversationOptions)));
	const refreshedModel = {
		...model,
		name: "Gemini 3 Flash (Updated Display Name)",
		contextWindow: 1_048_576,
		thinkingLevelMap: { ...model.thinkingLevelMap, xhigh: "xhigh" },
	};
	const second = stopped(await collect(agy.stream(forkEnv)(
		refreshedModel,
		context([initialUser, first, nextUser]),
		conversationOptions,
	)));
	assert.deepEqual(agy.sessions().map((s) => s.method), ["session/new", "session/fork"]);
	assert.deepEqual(agy.prompts().at(-1)?.prompt, toAntigravityPromptBlocks([nextUser]));

	stopped(await collect(agy.stream(forkEnv)(
		{ ...refreshedModel, id: "gemini-3.1-pro" },
		context([initialUser, first, nextUser, second, { ...nextUser, content: "Different model id", timestamp: 9 }]),
		conversationOptions,
	)));
	assert.deepEqual(agy.sessions().map((s) => s.method), ["session/new", "session/fork", "session/new"]);
});

test("rejected hasContextStore fork falling back to small sessionNew unmounts inline context tools", async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", args: [...runtime.args, "acp"] };
	const agy = harness(t, cliRuntime);
	const chatId = conversationOptions.sessionId!;
	const runDir = createAntigravitySessionRunDir(agy.profileDir, chatId);
	const conv = [initialUser, stopped(await collect(agy.stream({ FAKE_ACP_FORK: "1" })(model, context([initialUser]), conversationOptions)))];
	const existingCp = readAntigravityCheckpoint(agy.profileDir, chatId)!;
	recordAntigravityCheckpoint(agy.profileDir, chatId, {
		...existingCp,
		acpSessionId: "stale-context-store-cp",
		runDir,
		hasContextStore: true,
		configurationHash: existingCp.configurationHash,
		prefixHash: antigravityStateHash(conversationForReuse(conv)),
		prefixLength: conv.length,
	});
	// Remove the non-store checkpoint so only the stale hasContextStore:true entry remains.
	pruneAntigravityCheckpoint(agy.profileDir, chatId, existingCp, { keepRunDir: runDir });

	let seenToolNames: string[] = [];
	const spawnProcess = ((cmd: string, args: readonly string[], opts: Parameters<typeof spawn>[2]) => {
		const child = spawn(cmd, args, opts);
		const geminiHome = (opts?.env as Record<string, string | undefined> | undefined)?.GEMINI_HOME;
		if (geminiHome) {
			const mcpCfg = path.join(geminiHome, "config", "mcp_config.json");
			if (fs.existsSync(mcpCfg)) {
				const parsed = JSON.parse(fs.readFileSync(mcpCfg, "utf8")) as {
					mcpServers?: Record<string, { tools?: Record<string, unknown> }>;
				};
				const srv = Object.values(parsed.mcpServers ?? {})[0];
				seenToolNames = Object.keys(srv?.tools ?? {});
			}
		}
		return child;
	}) as typeof spawn;

	const followUp = context([...conv, nextUser]);
	stopped(await collect(agy.stream({ FAKE_ACP_FORK: "1", FAKE_ACP_FORK_MODE: "reject" }, spawnProcess)(
		model,
		followUp,
		conversationOptions,
	)));

	assert.deepEqual(agy.sessions().slice(-2).map((s) => s.method), ["session/fork", "session/new"]);
	assert.equal(seenToolNames.includes(ANTIGRAVITY_CONTEXT_SEARCH_TOOL_NAME), false);
	assert.equal(seenToolNames.includes(ANTIGRAVITY_CONTEXT_READ_TOOL_NAME), false);
	assert.equal(readAntigravityCheckpoint(agy.profileDir, chatId)?.hasContextStore, undefined);
});

test("multi-checkpoint fork fallback uses the older candidate's own runDir cwd", async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", args: [...runtime.args, "acp"] };
	const agy = harness(t, cliRuntime);
	const chatId = conversationOptions.sessionId!;
	const olderRunDir = createAntigravitySessionRunDir(agy.profileDir, chatId);
	const newerRunDir = createAntigravitySessionRunDir(agy.profileDir, chatId);

	const turn2User = { ...nextUser, content: "Turn 2", timestamp: 2 };
	const turn2Reply = fauxAssistantMessage([{ type: "text", text: "Reply 2" }]);
	const turn3User = { ...nextUser, content: "Turn 3", timestamp: 3 };

	// Record Turn 1 via real stream, then seed two explicit checkpoints with distinct runDirs.
	const realTurn1 = stopped(await collect(agy.stream({ FAKE_ACP_FORK: "1" })(model, context([initialUser]), conversationOptions)));
	const realCp = readAntigravityCheckpoint(agy.profileDir, chatId)!;
	pruneAntigravityCheckpoint(agy.profileDir, chatId, realCp);

	recordAntigravityCheckpoint(agy.profileDir, chatId, {
		schema: 1,
		acpSessionId: "older-cp",
		runDir: olderRunDir,
		configurationHash: realCp.configurationHash,
		prefixHash: antigravityStateHash(conversationForReuse([initialUser, realTurn1])),
		prefixLength: 2,
	});
	recordAntigravityCheckpoint(agy.profileDir, chatId, {
		schema: 1,
		acpSessionId: "newer-cp",
		runDir: newerRunDir,
		configurationHash: realCp.configurationHash,
		prefixHash: antigravityStateHash(conversationForReuse([initialUser, realTurn1, turn2User, turn2Reply])),
		prefixLength: 4,
	});

	stopped(await collect(agy.stream({ FAKE_ACP_FORK: "1", FAKE_ACP_FORK_MODE: "reject-id:newer-cp" })(
		model,
		context([initialUser, realTurn1, turn2User, turn2Reply, turn3User]),
		conversationOptions,
	)));

	const forks = agy.sessions().filter((s) => s.method === "session/fork");
	assert.equal(forks.length, 2);
	assert.equal(forks[0]?.sourceSessionId, "newer-cp");
	assert.equal(forks[0]?.cwd, path.join(newerRunDir, "cwd"));
	assert.equal(forks[1]?.sourceSessionId, "older-cp");
	assert.equal(forks[1]?.cwd, path.join(olderRunDir, "cwd"));
});

test("cold-start replays up to the 190 KB request limit stay verbatim inline, single turns and multi-turn histories alike", async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", args: [...runtime.args, "acp"] };
	const agy = harness(t, cliRuntime);

	// 1. Single opening user turn of 80 KB (under 190 KB, over 64 KB) must pass verbatim inline without context tools.
	const singleLarge = { ...initialUser, content: `SINGLE_80K ${"x".repeat(80 * 1024)}` };
	const singleReply = stopped(await collect(agy.stream()(model, context([singleLarge]), { ...conversationOptions, metadata: { lhConversation: false } })));
	assert.equal(agy.prompts().length, 1);
	assert.equal(antigravityPromptBytes(agy.prompts()[0]!.prompt) > 64 * 1024, true);

	// 2. A cold start within 16 KiB of the hard cap is still sent verbatim even when a summarizer is installed.
	let summaryCalls = 0;
	setAntigravityReplaySummarizer(async () => { summaryCalls++; return "UNNEEDED_SUMMARY"; });
	t.after(() => setAntigravityReplaySummarizer(undefined));
	const sentinel = "OLD_SENTINEL_NEAR_CAP";
	const oldMsg: UserMessage = { role: "user", content: `${sentinel} ${"y".repeat(ANTIGRAVITY_MAX_PROMPT_BYTES - 1_500)}`, timestamp: 1 };
	const midReply = fauxAssistantMessage([{ type: "text", text: "Middle reply." }]);
	const smallLatest: UserMessage = { role: "user", content: `Find ${sentinel}`, timestamp: 3 };
	const multiContext = context([oldMsg, midReply, smallLatest]);
	const fullBytes = antigravityPromptBytes(toAntigravityPromptBlocks(multiContext.messages));
	assert.ok(fullBytes > ANTIGRAVITY_MAX_PROMPT_BYTES - 16 * 1024 && fullBytes < ANTIGRAVITY_MAX_PROMPT_BYTES);

	stopped(await collect(agy.stream({ FAKE_ACP_FORK: "1" })(model, multiContext, conversationOptions)));
	const replayText = agy.prompts().at(-1)!.prompt.map((block) => block.type === "text" ? block.text : "").join("");
	assert.ok(replayText.includes(oldMsg.content as string), "the oldest turn travels verbatim");
	assert.equal(summaryCalls, 0, "a fitting replay does not run the compaction model");
	assert.equal(replayText.includes("[LearnHarness session context store]"), false);
	assert.notEqual(readAntigravityCheckpoint(agy.profileDir, conversationOptions.sessionId!)?.hasContextStore, true);
	void singleReply;
});

test("side-chat threads continue via isolated session/fork deltas across thinking, whitespace, retries, and lesson changes", async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", args: [...runtime.args, "acp"] };
	const agy = harness(t, cliRuntime);
	const chatId = "chat-side-fork";
	const threadId = "thread-side-1";
	const sideSessionId = antigravitySideSessionId(chatId, threadId);
	const lessonV1 = "<lesson>\n### Teacher\n\nDerivatives measure instantaneous rate of change.\n</lesson>\n\nSide question: What does instantaneous mean?";
	const lessonV2 = "<lesson>\n### Teacher\n\nDerivatives measure instantaneous rate of change.\nIntegrals accumulate change.\n</lesson>\n\nSide question: What does instantaneous mean?";

	// Turn 1: thinking + trailing whitespace reply -> session/new, checkpoint stored only under sideSessionId
	const answer1 = await streamSideAnswer({
		engine: { model, level: "high", streamFn: agy.stream({ FAKE_ACP_FORK: "1", FAKE_ACP_THOUGHT: "1", FAKE_ACP_TEXT: "First clarification.  \n" }) },
		instructions: "Answer briefly.",
		turns: [{ role: "user", text: lessonV1 }],
		chatId,
		threadId,
	});
	assert.equal(answer1.outcome, "done");
	assert.equal(answer1.text, "First clarification.  \n");
	assert.equal(readAntigravityCheckpoint(agy.profileDir, chatId), null);
	const cp1 = readAntigravityCheckpoint(agy.profileDir, sideSessionId);
	assert.ok(cp1);
	assert.deepEqual(agy.sessions().map((s) => s.method), ["session/new"]);

	// Turn 2: follow-up in same thread with persisted trimmed text (no thinking) -> session/fork with Q2 delta only
	const q2Text = "Side question: Can you give an example?";
	const answer2 = await streamSideAnswer({
		engine: { model, level: "high", streamFn: agy.stream({ FAKE_ACP_FORK: "1", FAKE_ACP_THOUGHT: "1", FAKE_ACP_TEXT: "Second clarification." }) },
		instructions: "Answer briefly.",
		turns: [
			{ role: "user", text: lessonV1 },
			{ role: "assistant", text: answer1.text.trim() },
			{ role: "user", text: q2Text },
		],
		chatId,
		threadId,
	});
	assert.equal(answer2.outcome, "done");
	assert.equal(answer2.text, "Second clarification.");
	assert.deepEqual(agy.sessions().map((s) => s.method), ["session/new", "session/fork"]);
	assert.deepEqual(agy.prompts().at(-1)?.prompt, [{ type: "text", text: q2Text }]);
	const cp2 = readAntigravityCheckpoint(agy.profileDir, sideSessionId);
	assert.ok(cp2 && cp2.acpSessionId !== cp1.acpSessionId);

	// Turn 3 error + retry: failed turn preserves Turn 2's checkpoint so retry still forks with only Q3
	const q3Text = "Side question: Why does secant approach tangent?";
	const failed3 = await streamSideAnswer({
		engine: { model, level: "high", streamFn: agy.stream({ FAKE_ACP_FORK: "1", FAKE_ACP_STREAM_MODE: "prompt-error" }) },
		instructions: "Answer briefly.",
		turns: [
			{ role: "user", text: lessonV1 },
			{ role: "assistant", text: answer1.text.trim() },
			{ role: "user", text: q2Text },
			{ role: "assistant", text: answer2.text.trim() },
			{ role: "user", text: q3Text },
		],
		chatId,
		threadId,
	});
	assert.equal(failed3.outcome, "error");
	const retry3 = await streamSideAnswer({
		engine: { model, level: "high", streamFn: agy.stream({ FAKE_ACP_FORK: "1", FAKE_ACP_TEXT: "Third clarification." }) },
		instructions: "Answer briefly.",
		turns: [
			{ role: "user", text: lessonV1 },
			{ role: "assistant", text: answer1.text.trim() },
			{ role: "user", text: q2Text },
			{ role: "assistant", text: answer2.text.trim() },
			{ role: "user", text: q3Text },
		],
		chatId,
		threadId,
	});
	assert.equal(retry3.outcome, "done");
	assert.equal(retry3.text, "Third clarification.");
	assert.deepEqual(agy.sessions().slice(-2).map((s) => s.method), ["session/fork", "session/fork"]);
	assert.deepEqual(agy.prompts().at(-1)?.prompt, [{ type: "text", text: q3Text }]);

	// Turn 4: <lesson> snapshot updated -> prefix mismatches -> cold-starts session/new with updated <lesson>
	const q4Text = "Side question: How do integrals relate?";
	const answer4 = await streamSideAnswer({
		engine: { model, level: "high", streamFn: agy.stream({ FAKE_ACP_FORK: "1", FAKE_ACP_TEXT: "Updated lesson clarification." }) },
		instructions: "Answer briefly.",
		turns: [
			{ role: "user", text: lessonV2 },
			{ role: "assistant", text: answer1.text.trim() },
			{ role: "user", text: q2Text },
			{ role: "assistant", text: answer2.text.trim() },
			{ role: "user", text: q3Text },
			{ role: "assistant", text: retry3.text.trim() },
			{ role: "user", text: q4Text },
		],
		chatId,
		threadId,
	});
	assert.equal(answer4.outcome, "done");
	assert.equal(agy.sessions().at(-1)?.method, "session/new");
	const lastPromptText = agy.prompts().at(-1)?.prompt.map((b) => (b.type === "text" ? b.text : "")).join("\n") ?? "";
	assert.ok(lastPromptText.includes("Integrals accumulate change."));
	assert.ok(lastPromptText.includes(q4Text));
});


test("CLI turns sharing the native profile wait behind active generation, and a cancelled waiter never starts", { timeout: 10_000 }, async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", version: "1.5.26", args: [...runtime.args, "acp"] };
	const agy = harness(t, cliRuntime);
	const mainAbort = new AbortController();
	const waitingAbort = new AbortController();
	const mainStarted = Promise.withResolvers<void>();
	const first = collect(agy.stream({ FAKE_ACP_STREAM_MODE: "hang-for-cancel", FAKE_ACP_FORK: "1" })(model, context([initialUser]), {
		...conversationOptions, signal: mainAbort.signal,
	}), (event) => {
		if (event.type === "thinking_delta") mainStarted.resolve();
	});
	await mainStarted.promise;
	const mainPid = agy.prompts()[0]!.pid;
	const sideContext = normalizeContext({ messages: [nextUser], tools: [] });
	const sideOptions = { ...conversationOptions, sessionId: "side-concurrent", metadata: { lhConversation: true, lhSideChat: true } };
	const abortedWaiter = collect(agy.stream()(model, sideContext, { ...sideOptions, signal: waitingAbort.signal }));
	await delay(100);
	assert.equal(agy.prompts().length, 1, "side did not start while the main worker was active");
	await assert.rejects(() => readAntigravityUsage(cliRuntime, { profileDir: agy.profileDir }), /another Antigravity operation/i);
	waitingAbort.abort();
	const aborted = (await abortedWaiter).at(-1);
	assert.ok(aborted?.type === "error" && aborted.reason === "aborted");
	assert.equal(agy.prompts().length, 1, "the cancelled side turn never dispatches");

	const next = collect(agy.stream()(model, sideContext, sideOptions));
	await delay(100);
	assert.equal(agy.prompts().length, 1, "the active main turn is not evicted");
	mainAbort.abort();
	await first;
	stopped(await next);
	assert.equal(agy.prompts().length, 2);
	assert.notEqual(agy.prompts()[1]?.pid, mainPid);
	assert.throws(() => process.kill(mainPid, 0), { code: "ESRCH" }, "the first child exited before the second used its native store");
});

test("only a durable parked CLI tool batch can give way; its submitted result replays", { timeout: 10_000 }, async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", version: "1.5.26", args: [...runtime.args, "acp"] };
	const agy = harness(t, cliRuntime);
	const main = agy.stream({ FAKE_ACP_STREAM_MODE: "mcp-tool", FAKE_ACP_TOOL_NAME: "check_answer", FAKE_ACP_TOOL_ARGS_JSON: '{"answer":"x"}' });
	const first = (await collect(main(model, context([initialUser]), conversationOptions))).at(-1);
	assert.ok(first?.type === "done" && first.reason === "toolUse");
	const call = first.message.content.find((block) => block.type === "toolCall");
	assert.ok(call);
	const parkedPid = agy.prompts()[0]!.pid;

	const sideContext = normalizeContext({ messages: [nextUser], tools: [] });
	const sideOptions = { ...conversationOptions, sessionId: "side-while-parked", metadata: { lhConversation: true, lhSideChat: true } };
	const denied = (await collect(agy.stream()(model, sideContext, sideOptions))).at(-1);
	assert.ok(denied?.type === "error");
	assert.match(denied.error.errorMessage ?? "", /another Antigravity operation/i);
	assert.doesNotThrow(() => process.kill(parkedPid, 0), "an uncommitted batch cannot be evicted");

	markAntigravityToolBatchDurable(conversationOptions.sessionId!, [call.id]);
	await assert.rejects(() => readAntigravityUsage(cliRuntime, { profileDir: agy.profileDir }), /another Antigravity operation/i);
	const background = (await collect(agy.stream()(model, sideContext, {
		...sideOptions, metadata: { ...sideOptions.metadata, lhBackground: true },
	}))).at(-1);
	assert.ok(background?.type === "error");
	assert.doesNotThrow(() => process.kill(parkedPid, 0), "probes and automatic work cannot evict a parked learner turn");

	stopped(await collect(agy.stream()(model, sideContext, sideOptions)));
	assert.throws(() => process.kill(parkedPid, 0), { code: "ESRCH" });
	const result: Message = {
		role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: "Learner submitted 42" }],
		isError: false, timestamp: 3,
	};
	stopped(await collect(agy.stream()(model, context([initialUser, first.message, result]), conversationOptions)));
	const replay = agy.prompts().at(-1)?.prompt.map((block) => block.type === "text" ? block.text : "").join("");
	assert.match(replay ?? "", /Learner submitted 42/);
	assert.notEqual(agy.prompts().at(-1)?.pid, parkedPid);
});

test("a stale checkpoint closes its worker before an over-budget replay uses a same-profile summarizer", { timeout: 10_000 }, async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", version: "1.5.26", args: [...runtime.args, "acp"] };
	const agy = harness(t, cliRuntime);
	const initial = { ...initialUser, content: "OLD " + "x".repeat(ANTIGRAVITY_MAX_PROMPT_BYTES - 1_000) };
	const first = stopped(await collect(agy.stream({ FAKE_ACP_FORK: "1" })(model, context([initial]), conversationOptions)));
	setAntigravityReplaySummarizer(async () => {
		const fakeSummary = stopped(await collect(agy.stream({ FAKE_ACP_TEXT: "SAME_PROFILE_SUMMARY" })(
			model, normalizeContext({ messages: [nextUser], tools: [] }),
		)));
		return fakeSummary.content.filter((block) => block.type === "text").map((block) => block.text).join("");
	});
	t.after(() => setAntigravityReplaySummarizer(undefined));
	const longer = { ...nextUser, content: "newer " + "y".repeat(2_000) };
	stopped(await collect(agy.stream({ FAKE_ACP_FORK: "1", FAKE_ACP_FORK_MODE: "reject" })(
		model, context([initial, first, longer]), conversationOptions,
	)));
	assert.deepEqual(agy.sessions().map((entry) => entry.method), ["session/new", "session/fork", "session/new", "session/new"]);
	assert.match(agy.prompts().at(-1)!.prompt.map((block) => block.type === "text" ? block.text : "").join(""), /SAME_PROFILE_SUMMARY/);
});

test("a main-chat cold replay over the request limit carries one cached summary of the offloaded turns", async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", args: [...runtime.args, "acp"] };
	const calls: { chatId: string; messages: number }[] = [];
	setAntigravityReplaySummarizer(async (chatId, messages) => {
		calls.push({ chatId, messages: messages.length });
		return "REPLAY_SUMMARY_SENTINEL: the learner asked about the old sentinel.";
	});
	t.after(() => setAntigravityReplaySummarizer(undefined));

	const oldMsg: UserMessage = { role: "user", content: `OLD ${"y".repeat(200 * 1024)}`, timestamp: 1 };
	const midReply = fauxAssistantMessage([{ type: "text", text: "Middle reply." }]);
	const latest: UserMessage = { role: "user", content: "What did I ask first?", timestamp: 3 };
	const replay = context([oldMsg, midReply, latest]);

	const agy = harness(t, cliRuntime);
	stopped(await collect(agy.stream({ FAKE_ACP_FORK: "1" })(model, replay, conversationOptions)));
	const prompt = agy.prompts().at(-1)!.prompt;
	const text = prompt.map((block) => block.type === "text" ? block.text : "").join("\n");
	assert.match(text, /Summary of the earlier conversation offloaded to the context store/);
	assert.match(text, /REPLAY_SUMMARY_SENTINEL/);
	assert.ok(text.includes("What did I ask first?"), "the newest turn stays verbatim");
	assert.ok(antigravityPromptBytes(prompt) <= ANTIGRAVITY_MAX_PROMPT_BYTES);
	assert.ok(text.includes("Middle reply."), "the second pass keeps the newest turns beside the summary");
	assert.deepEqual(calls, [{ chatId: conversationOptions.sessionId!, messages: 1 }], "only the offloaded opening turn is summarized");

	// A second cold start of the same history (fresh profile, no checkpoint) reuses the summary.
	const again = harness(t, cliRuntime);
	stopped(await collect(again.stream({ FAKE_ACP_FORK: "1" })(model, replay, conversationOptions)));
	assert.match(again.prompts().at(-1)!.prompt.map((block) => block.type === "text" ? block.text : "").join("\n"), /REPLAY_SUMMARY_SENTINEL/);
	assert.equal(calls.length, 1, "cached per history state");

	// Side chats and non-conversation calls never summarize.
	const plain = harness(t, cliRuntime);
	stopped(await collect(plain.stream({ FAKE_ACP_FORK: "1" })(model, replay, { ...conversationOptions, metadata: { lhConversation: false } })));
	assert.doesNotMatch(plain.prompts().at(-1)!.prompt.map((block) => block.type === "text" ? block.text : "").join("\n"), /REPLAY_SUMMARY_SENTINEL/);
	assert.equal(calls.length, 1);
});

test("a cold replay of a compacted chat keeps the compaction summary inline and summarizes only the span after it", async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", args: [...runtime.args, "acp"] };
	const summarized: string[][] = [];
	setAntigravityReplaySummarizer(async (_chatId, messages) => {
		summarized.push(messages.map((message) => JSON.stringify(message.content).slice(0, 40)));
		return "BRIDGE_SENTINEL";
	});
	t.after(() => setAntigravityReplaySummarizer(undefined));

	const head: UserMessage = { role: "user", content: `${COMPACTED_HISTORY_HEADER}\n\n${"s".repeat(2_000)} COMPACTION_SUMMARY_SENTINEL`, timestamp: 0 };
	const oldMsg: UserMessage = { role: "user", content: `OLD ${"y".repeat(200 * 1024)}`, timestamp: 1 };
	const midReply = fauxAssistantMessage([{ type: "text", text: "Middle reply." }]);
	const latest: UserMessage = { role: "user", content: "What did we cover?", timestamp: 3 };

	const agy = harness(t, cliRuntime);
	stopped(await collect(agy.stream({ FAKE_ACP_FORK: "1" })(model, context([head, oldMsg, midReply, latest]), conversationOptions)));
	const text = agy.prompts().at(-1)!.prompt.map((block) => block.type === "text" ? block.text : "").join("");
	assert.ok(text.includes("COMPACTION_SUMMARY_SENTINEL"), "the compaction summary stays inline");
	assert.ok(text.indexOf("COMPACTION_SUMMARY_SENTINEL") < text.indexOf("BRIDGE_SENTINEL"));
	assert.ok(text.indexOf("BRIDGE_SENTINEL") < text.indexOf("What did we cover?"));
	assert.equal(summarized.length, 1);
	assert.equal(summarized[0]!.length, 1, "only the offloaded turn after the compaction summary is summarized");
	assert.ok(summarized[0]![0]!.includes("OLD"));
});

test("a quota prompt failure appends a confirmed quota hint without hiding the original error", async (t) => {
	const cliRuntime: ResolvedAntigravityRuntime = { ...runtime, kind: "cli", args: [...runtime.args, "acp"] };
	const agy = harness(t, cliRuntime);
	const reads: string[] = [];
	const usage = (fraction: number) => async () => {
		const failedPid = agy.prompts().at(-1)?.pid;
		assert.ok(failedPid);
		assert.throws(() => process.kill(failedPid, 0), { code: "ESRCH" }, "usage probe starts only after the failed worker exits");
		reads.push("usage");
		return [{ name: "Gemini Models", models: ["Gemini 3 Flash"], buckets: [{ id: "g-5h", name: "5h Limit", window: "5h", remainingFraction: fraction, resetAt: "2026-12-14T14:41:26Z" }] }];
	};
	const failedWith = async (fraction: number, mode = "prompt-error") => {
		const events = await collect(agy.stream({ FAKE_ACP_STREAM_MODE: mode }, undefined, { readUsage: usage(fraction) })(model, context([initialUser]), conversationOptions));
		const last = events.at(-1);
		assert.equal(last?.type, "error");
		return last.type === "error" ? last.error.errorMessage ?? "" : "";
	};
	assert.match(await failedWith(0), /^Upstream model quota exhausted\n\nYour Antigravity quota for Gemini Models is used up and resets .+\. Choose another model to continue\.$/);
	assert.equal(await failedWith(0.4), "Upstream model quota exhausted", "a quota with room keeps the original error");
	assert.match(await failedWith(0, "rpc-quota-error"), /^Request failed upstream\n\nYour Antigravity quota for Gemini Models is used up/);
	assert.equal(reads.length, 3, "one usage read for each quota-classified prompt failure");
	assert.match(await failedWith(0, "ipv6-error"), /enable kernel IPv6/i);
	assert.match(await failedWith(0, "refusal"), /refused to complete/);
	assert.equal(reads.length, 3, "IPv6 failure and provider refusal launch no quota probe");

	reads.length = 0;
	const aborted = new AbortController();
	const events = collect(agy.stream({ FAKE_ACP_STREAM_MODE: "partial-then-hang" }, undefined, { readUsage: usage(0) })(model, context([initialUser]), { ...conversationOptions, signal: aborted.signal }));
	await delay(300);
	aborted.abort();
	assert.equal((await events).at(-1)?.type, "error");
	assert.equal(reads.length, 0, "an abort reads no usage");
});
