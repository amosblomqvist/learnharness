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
import { ANTIGRAVITY_MAX_PROMPT_BYTES, antigravityPromptBytes } from "../src/agent/antigravity/prompt-budget.ts";
import { planAntigravityPromptTransfer } from "../src/agent/antigravity/prompt-transfer.ts";
import { toPiAntigravityModel } from "../src/agent/antigravity/provider.ts";
import { readAntigravityCheckpoint } from "../src/agent/antigravity/session-cache.ts";
import { createAntigravityStream, shutdownAntigravityProcesses } from "../src/agent/antigravity/stream.ts";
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
	method: "session/new" | "session/resume" | "session/load";
	sessionId: string;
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
		stream(envOverrides: Record<string, string> = {}, spawnProcess?: typeof spawn) {
			return createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => selectedRuntime,
				ensureProfile: () => profileDir,
				env: { ...env, ...envOverrides },
				spawnProcess,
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
	assert.equal(artifact.params._meta.antigravity.systemPrompt.append, systemPrompt);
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
	assert.equal(stream.promptBytes(model, followUp, conversationOptions), antigravityPromptBytes(delta));
	const replay = planAntigravityPromptTransfer(toAntigravityPromptBlocks(followUp.messages));
	assert.equal(
		stream.promptBytes(model, followUp),
		Math.max(...[...replay.preload, replay.prompt].map(antigravityPromptBytes)),
	);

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
	const stream = agy.stream({ FAKE_ACP_TEXT: "Visible final answer" });
	const events = await collect(stream(model, input, conversationOptions));
	const answer = stopped(events);

	assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new"]);
	const records = agy.prompts();
	assertTransferred(records, toAntigravityPromptBlocks(input.messages));
	assert.equal(
		stream.promptBytes(model, input),
		Math.max(...records.map(({ prompt }) => antigravityPromptBytes(prompt))),
	);
	assert.equal(events.filter((event) => event.type === "text_delta").map(({ delta }) => delta).join(""), "Visible final answer");
	assert.equal(events.filter((event) => event.type === "thinking_delta").map(({ delta }) => delta).join(""), "Thinking (high): analyzing.");
	assert.equal(answer.usage.input, 100);
	assert.equal(answer.usage.totalTokens, 140);
});

test("successive large user turns resume the same ACP session and transfer only the new delta", async (t) => {
	const agy = harness(t);
	const stream = agy.stream();
	const messages: Message[] = [initialUser];
	messages.push(stopped(await collect(stream(model, context(messages), conversationOptions))));
	for (const [timestamp, letter] of [[2, "ä"], [3, "終"]] as const) {
		const user = { ...nextUser, content: letter.repeat(ANTIGRAVITY_MAX_PROMPT_BYTES), timestamp };
		messages.push(user);
		const previousPromptCount = agy.prompts().length;
		const input = context(messages);
		const bytes = stream.promptBytes(model, input, conversationOptions);
		messages.push(stopped(await collect(stream(model, input, conversationOptions))));
		const records = agy.prompts().slice(previousPromptCount);
		assertTransferred(records, toAntigravityPromptBlocks([user]));
		assert.equal(bytes, Math.max(...records.map(({ prompt }) => antigravityPromptBytes(prompt))));
	}

	const finalUser = { ...nextUser, timestamp: 4 };
	stopped(await collect(stream(model, context([...messages, finalUser]), conversationOptions)));
	assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new", "session/resume", "session/resume", "session/resume"]);
	assert.equal(new Set(agy.prompts().map(({ sessionId }) => sessionId)).size, 1);
	assert.deepEqual(agy.prompts().at(-1)?.prompt, toAntigravityPromptBlocks([finalUser]));
});

test("an identical idle prefix costs no replay bytes but never dispatches an empty ACP prompt", async (t) => {
	const agy = harness(t);
	const stream = agy.stream();
	const first = stopped(await collect(stream(model, context([initialUser]), conversationOptions)));
	const current = context([initialUser, first]);
	assert.equal(stream.promptBytes(model, current, conversationOptions), 0);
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
			const first = stopped(await collect(agy.stream()(model, context([opening]), conversationOptions)));
			const followUp = context([opening, first, nextUser]);
			const events = await collect(agy.stream({ FAKE_ACP_RESUME: "reject" })(model, followUp, conversationOptions));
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
			const pending = collect(agy.stream({ FAKE_ACP_PRELOAD_MODE: mode })(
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
		{ mode: "prompt-error", type: "error", reason: "error" },
		{ mode: "hang-for-cancel", type: "error", reason: "aborted" },
		{ mode: "incomplete", type: "done", reason: "length" },
		{ mode: "thinking-only-then-text", type: "done", reason: "stop" },
	];
	for (const { mode, type, reason } of cases) {
		await t.test(mode, async (t) => {
			const agy = harness(t);
			const first = stopped(await collect(agy.stream()(model, context([initialUser]), conversationOptions)));
			const followUp = context([initialUser, first, nextUser]);
			const abort = new AbortController();
			const events = await collect(agy.stream({ FAKE_ACP_STREAM_MODE: mode })(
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
				assert.equal(agy.prompts().length, 3);
				assert.equal(agy.prompts()[2]?.sessionId, agy.prompts()[1]?.sessionId);
			}
			assert.equal(
				agy.stream().promptBytes(model, followUp, conversationOptions),
				antigravityPromptBytes(toAntigravityPromptBlocks(followUp.messages)),
			);

			const nextContext = last.type === "done"
				? context([initialUser, first, nextUser, last.message, { ...nextUser, content: "Try a follow-up" }])
				: followUp;
			stopped(await collect(agy.stream()(model, nextContext, conversationOptions)));
			assert.deepEqual(agy.sessions().map(({ method }) => method), ["session/new", "session/resume", "session/new"]);
			assert.deepEqual(agy.prompts().at(-1)?.prompt, toAntigravityPromptBlocks(nextContext.messages));
		});
	}
});
