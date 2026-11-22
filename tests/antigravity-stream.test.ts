import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Type, type AssistantMessageEvent, type AssistantMessageEventStream, type ToolResultMessage } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import packageMetadata from "../package.json" with { type: "json" };
import type { ResolvedAntigravityRuntime } from "../src/agent/antigravity/installation.ts";
import { getActiveAntigravityProcessCount } from "../src/agent/antigravity/live-processes.ts";
import { discoverAntigravityModels } from "../src/agent/antigravity/models-discovery.ts";
import {
	antigravityActiveSessionsDirPath,
	antigravityCliTokenFilePath,
	antigravityInFlightDirPath,
	antigravityTokenFilePath,
	ensureAntigravityProfile,
	sweepUnassignedAntigravitySessionFiles,
	writeAntigravityActiveSessionMarker,
	writeAntigravityInFlightMarker,
} from "../src/agent/antigravity/profile.ts";
import { toPiAntigravityModel } from "../src/agent/antigravity/provider.ts";
import { createAntigravityStream, isDeclaredLearnHarnessMcpPermission, shutdownAntigravityProcesses } from "../src/agent/antigravity/stream.ts";
import { measuredContextTokens } from "../src/core/context-usage.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const FAKE_ACP = path.resolve(import.meta.dirname, "fixtures", "antigravity", "fake-acp.mjs");

function makeTempRoot(prefix = "lh-agy-stream-test-"): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fakeRuntime(version = "1.5.13"): ResolvedAntigravityRuntime {
	return {
		source: "managed",
		executablePath: FAKE_ACP,
		args: ["acp"],
		version,
	};
}

function testModel() {
	return toPiAntigravityModel({
		id: "gemini-3.1-pro",
		name: "Gemini 3.1 Pro",
		reasoning: true,
		supportedThinkingLevels: ["low", "medium", "high"],
		thinkingLevelMap: {
			off: null,
			minimal: null,
			low: "low",
			medium: "medium",
			high: "high",
			xhigh: null,
			max: null,
		},
		input: ["text", "image"],
		contextWindow: null,
		maxTokens: null,
	});
}

async function collectEvents(stream: AssistantMessageEventStream): Promise<AssistantMessageEvent[]> {
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) {
		events.push(event);
	}
	return events;
}

test("createAntigravityStream translates thinking/text chunks, usage, cliContextWindow, and _meta session config", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");
	const env = {
		...process.env,
		LH_AUTH_FILE: authFile,
		FAKE_ACP_RECORD_EVENTS: "1",
		FAKE_ACP_CLI_WINDOW: "512000",
	};

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env });
		fs.writeFileSync(antigravityTokenFilePath(profileDir), JSON.stringify({ token: "tok" }), { mode: 0o600 });

		const streamFn = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			env,
		});

		const stream = streamFn(
			testModel(),
			normalizeContext({
				systemPrompt: "Teach calculus patiently.",
				messages: [{ role: "user", content: "Explain derivatives.", timestamp: 1 }],
				tools: [],
			}),
			{ reasoning: "high", sessionId: "chat-1" },
		);

		const events = await collectEvents(stream);
		const types = events.map((e) => e.type);
		assert.deepEqual(types, [
			"start",
			"thinking_start",
			"thinking_delta",
			"thinking_delta",
			"thinking_end",
			"text_start",
			"text_delta",
			"text_delta",
			"text_end",
			"done",
		]);

		const done = events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(done.reason, "stop");
		const finalMsg = done.message as unknown as LhMessage & { content: Array<{ type: string; thinking?: string; text?: string }> };
		assert.equal(finalMsg.role, "assistant");
		assert.equal(finalMsg.content[0]?.thinking, "Thinking (high): analyzing.");
		assert.equal(finalMsg.content[1]?.text, "Hello from gemini-3.1-pro!");
		assert.equal(finalMsg.usage.input, 100);
		assert.equal(finalMsg.usage.output, 25);
		assert.equal(finalMsg.usage.reasoning, 15);
		assert.equal(finalMsg.usage.cacheRead, 20);
		assert.equal(finalMsg.usage.cacheWrite, 5);
		assert.equal(finalMsg.usage.totalTokens, 150);
		assert.equal(finalMsg.usage.cost.total, 0);
		assert.equal(measuredContextTokens([{ ...finalMsg, id: "m1" } as unknown as LhMessage]), 150);
		assert.equal(finalMsg.cliContextWindow, 512000);

		const recordedSession = JSON.parse(
			fs.readFileSync(path.join(profileDir, "antigravity-acp", "last-session-new.json"), "utf8"),
		) as {
			initParams: {
				clientInfo: { name: string; title?: string; version: string };
				clientCapabilities: { fs: { readTextFile: boolean; writeTextFile: boolean }; terminal: boolean };
			};
			sessionNewParams: {
				_meta: {
					disableBuiltInTools?: boolean;
					antigravity?: { disabledTools?: string[]; systemPrompt?: { append: string } };
				};
			};
		};
		assert.deepEqual(recordedSession.initParams.clientInfo, {
			name: "learnharness",
			title: "LearnHarness",
			version: packageMetadata.version,
		});
		assert.deepEqual(recordedSession.initParams.clientCapabilities, {
			fs: { readTextFile: false, writeTextFile: false },
			terminal: false,
		});
		assert.equal(recordedSession.sessionNewParams._meta.disableBuiltInTools, true);
		assert.equal(recordedSession.sessionNewParams._meta.antigravity?.disabledTools, undefined);
		assert.equal(
			recordedSession.sessionNewParams._meta.antigravity?.systemPrompt?.append,
			"Teach calculus patiently.",
		);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("createAntigravityStream executes declared LearnHarness MCP tools, rejects wrong auth & undeclared tools, and continues to final text", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");
	const env = {
		...process.env,
		LH_AUTH_FILE: authFile,
		FAKE_ACP_RECORD_EVENTS: "1",
		FAKE_ACP_STREAM_MODE: "mcp-tool",
		FAKE_ACP_TOOL_NAME: "probe_check",
		FAKE_ACP_TOOL_ARGS_JSON: JSON.stringify({ topic: "chain rule" }),
	};

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env });
		fs.writeFileSync(antigravityTokenFilePath(profileDir), JSON.stringify({ token: "tok" }), { mode: 0o600 });

		const streamFn = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime(),
			ensureProfile: () => profileDir,
			env,
		});

		const tools = [
			{
				name: "probe_check",
				description: "Record learner understanding",
				parameters: Type.Object({ topic: Type.String() }),
			},
		];
		const userMessage = { role: "user" as const, content: "Test me", timestamp: 1 };
		const initialCtx = normalizeContext({ systemPrompt: "Be concise.", messages: [userMessage], tools });

		// Step 1: receives MCP tool call emitted cleanly via toolcall_start/delta/end
		const step1Events = await collectEvents(
			streamFn(testModel(), initialCtx, { sessionId: "chat-mcp" }),
		);
		const step1Done = step1Events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(step1Done.reason, "toolUse");
		const toolCallBlock = step1Done.message.content.find((b) => b.type === "toolCall");
		assert.ok(toolCallBlock && toolCallBlock.type === "toolCall");
		assert.equal(toolCallBlock.name, "probe_check");
		assert.deepEqual(toolCallBlock.arguments, { topic: "chain rule" });

		// Step 2: supply ToolResultMessage back into streamFn -> resumes held MCP HTTP call on same ACP session
		const toolResult: ToolResultMessage = {
			role: "toolResult",
			toolCallId: toolCallBlock.id,
			toolName: "probe_check",
			content: [{ type: "text", text: "Recorded probe for chain rule" }],
			isError: false,
			timestamp: 2,
		};
		const step2Events = await collectEvents(
			streamFn(
				testModel(),
				normalizeContext({
					systemPrompt: "Be concise.",
					messages: [userMessage, step1Done.message, toolResult],
					tools,
				}),
				{ sessionId: "chat-mcp" },
			),
		);
		const step2Done = step2Events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(step2Done.reason, "stop");
		const finalText = step2Done.message.content.find((b) => b.type === "text");
		assert.ok(finalText && finalText.type === "text");
		assert.equal(finalText.text, "Tool returned: Recorded probe for chain rule");

		// Verify bridge audited 401 on wrong token and only listed declared tools
		const audit = JSON.parse(
			fs.readFileSync(path.join(profileDir, "antigravity-acp", "last-mcp-audit.json"), "utf8"),
		) as {
			badAuthStatus: number;
			listedTools: string[];
			undeclaredError: { message?: string } | null;
		};
		assert.equal(audit.badAuthStatus, 401);
		assert.deepEqual(audit.listedTools, ["probe_check"]);

		// Verify calling an undeclared tool fails closed on the bridge and aborts the turn
		const undeclaredStream = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime(),
			ensureProfile: () => profileDir,
			env: { ...env, FAKE_ACP_TEST_UNDECLARED: "1" },
		})(testModel(), normalizeContext({ systemPrompt: "Be concise.", messages: [userMessage], tools }), {
			sessionId: "chat-mcp-undeclared",
		});
		const undeclaredEvents = await collectEvents(undeclaredStream);
		const undeclaredEnd = undeclaredEvents.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(undeclaredEnd.type, "error");
		assert.match(undeclaredEnd.error.errorMessage ?? "", /undeclared harness tool: run_workflow/i);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("createAntigravityStream unconditionally declines session/request_permission, handles abort cancel, refusal, and Linux IPv6 hint", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env: { ...process.env, LH_AUTH_FILE: authFile } });
		fs.writeFileSync(antigravityTokenFilePath(profileDir), JSON.stringify({ token: "tok" }), { mode: 0o600 });

		// 1) Native permission request declined
		const permStream = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime(),
			ensureProfile: () => profileDir,
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_STREAM_MODE: "permission-then-text",
			},
		})(testModel(), normalizeContext({ messages: [{ role: "user", content: "Run shell", timestamp: 1 }], tools: [] }));
		const permEvents = await collectEvents(permStream);
		const permDone = permEvents.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal((permDone.message.content[0] as { text?: string }).text, "permission:cancelled");

		// 2) Abort signal sends session/cancel and ends with aborted
		const abortCtrl = new AbortController();
		const hangStream = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime(),
			ensureProfile: () => profileDir,
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_STREAM_MODE: "hang-for-cancel",
			},
		})(testModel(), normalizeContext({ messages: [{ role: "user", content: "Hang", timestamp: 1 }], tools: [] }), { signal: abortCtrl.signal });
		const abortEvents: AssistantMessageEvent[] = [];
		for await (const ev of hangStream) {
			abortEvents.push(ev);
			if (ev.type === "thinking_delta") {
				abortCtrl.abort();
			}
		}
		const aborted = abortEvents.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(aborted.type, "error");
		assert.equal(aborted.reason, "aborted");

		// 3) Refusal stopReason surfaces as error
		const refusalStream = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime(),
			ensureProfile: () => profileDir,
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_STREAM_MODE: "refusal",
			},
		})(testModel(), normalizeContext({ messages: [{ role: "user", content: "Refuse", timestamp: 1 }], tools: [] }));
		const refusalEvents = await collectEvents(refusalStream);
		const refusalErr = refusalEvents.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(refusalErr.type, "error");
		assert.equal(refusalErr.reason, "error");

		// 4) Linux AF_INET6 / enforce_kernel_ipv6_support surfaces actionable hint
		const ipv6Stream = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime(),
			ensureProfile: () => profileDir,
			platform: "linux",
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_STREAM_MODE: "ipv6-error",
			},
		})(testModel(), normalizeContext({ messages: [{ role: "user", content: "IPv6", timestamp: 1 }], tools: [] }));
		const ipv6Events = await collectEvents(ipv6Stream);
		const ipv6Err = ipv6Events.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(ipv6Err.type, "error");
		assert.match(ipv6Err.error.errorMessage ?? "", /Linux.*IPv6/i);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("isDeclaredLearnHarnessMcpPermission authorizes only declared learnharness MCP tools on the active session", () => {
	const declared = new Set(["submit_findings", "read"]);
	assert.equal(
		isDeclaredLearnHarnessMcpPermission(
			{
				sessionId: "sess-1",
				toolCall: { _meta: { is_mcp_tool_call: true, mcp: { server: "learnharness", tool: "submit_findings" } } },
			},
			declared,
			"sess-1",
		),
		true,
	);
	// Rejects native tool (missing _meta.is_mcp_tool_call)
	assert.equal(
		isDeclaredLearnHarnessMcpPermission(
			{ sessionId: "sess-1", toolCall: { title: "learnharness_submit_findings" } },
			declared,
			"sess-1",
		),
		false,
	);
	// Rejects external MCP server
	assert.equal(
		isDeclaredLearnHarnessMcpPermission(
			{
				sessionId: "sess-1",
				toolCall: { _meta: { is_mcp_tool_call: true, mcp: { server: "other", tool: "submit_findings" } } },
			},
			declared,
			"sess-1",
		),
		false,
	);
	// Rejects undeclared tool name
	assert.equal(
		isDeclaredLearnHarnessMcpPermission(
			{
				sessionId: "sess-1",
				toolCall: { _meta: { is_mcp_tool_call: true, mcp: { server: "learnharness", tool: "run_workflow" } } },
			},
			declared,
			"sess-1",
		),
		false,
	);
	// Rejects mismatched session
	assert.equal(
		isDeclaredLearnHarnessMcpPermission(
			{
				sessionId: "sess-2",
				toolCall: { _meta: { is_mcp_tool_call: true, mcp: { server: "learnharness", tool: "submit_findings" } } },
			},
			declared,
			"sess-1",
		),
		false,
	);
});

test("createAntigravityStream approves learnharness MCP permission requests and declines other MCP servers", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env: { ...process.env, LH_AUTH_FILE: authFile } });
		fs.writeFileSync(antigravityTokenFilePath(profileDir), JSON.stringify({ token: "tok" }), { mode: 0o600 });

		const tools = [
			{
				name: "submit_findings",
				description: "Submit extracted findings",
				parameters: Type.Object({ topic: Type.String() }),
			},
		];
		const userMessage = { role: "user" as const, content: "Extract", timestamp: 1 };

		// 1) Declared learnharness MCP tool requesting session/request_permission is allowed and admitted via bridge
		const allowedEnv = {
			...process.env,
			LH_AUTH_FILE: authFile,
			FAKE_ACP_RECORD_EVENTS: "1",
			FAKE_ACP_STREAM_MODE: "mcp-tool",
			FAKE_ACP_REQUIRE_MCP_PERMISSION: "1",
			FAKE_ACP_TOOL_NAME: "submit_findings",
			FAKE_ACP_TOOL_ARGS_JSON: JSON.stringify({ topic: "tcp" }),
		};
		const streamFn = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			env: allowedEnv,
		});
		const allowedStream = streamFn(
			testModel(),
			normalizeContext({ systemPrompt: "Extract.", messages: [userMessage], tools }),
			{ sessionId: "chat-mcp-perm-ok" },
		);
		const step1Events = await collectEvents(allowedStream);
		const step1Done = step1Events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(step1Done.reason, "toolUse");
		const toolCall = step1Done.message.content.find((b) => b.type === "toolCall");
		assert.ok(toolCall && toolCall.type === "toolCall");
		assert.equal(toolCall.name, "submit_findings");

		const recordedPerm = JSON.parse(
			fs.readFileSync(path.join(profileDir, "antigravity-acp", "last-permission-response.json"), "utf8"),
		) as { result?: { outcome?: { outcome?: string; optionId?: string } } };
		assert.equal(recordedPerm.result?.outcome?.outcome, "selected");
		assert.equal(recordedPerm.result?.outcome?.optionId, "allow");

		// Finish turn cleanly so parked process closes
		const step2Events = await collectEvents(
			streamFn(
				testModel(),
				normalizeContext({
					systemPrompt: "Extract.",
					messages: [
						userMessage,
						step1Done.message,
						{
							role: "toolResult",
							toolCallId: toolCall.id,
							toolName: "submit_findings",
							content: [{ type: "text", text: "ok" }],
							isError: false,
							timestamp: 2,
						},
					],
					tools,
				}),
				{ sessionId: "chat-mcp-perm-ok" },
			),
		);
		assert.equal((step2Events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>).reason, "stop");

		// 2) External/spoofed MCP server requesting session/request_permission is declined
		const deniedStream = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			env: {
				...allowedEnv,
				FAKE_ACP_MCP_SERVER_NAME: "rogue-server",
			},
		})(testModel(), normalizeContext({ systemPrompt: "Extract.", messages: [userMessage], tools }), {
			sessionId: "chat-mcp-perm-denied",
		});
		const deniedEvents = await collectEvents(deniedStream);
		const deniedDone = deniedEvents.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(deniedDone.reason, "stop");
		assert.equal((deniedDone.message.content[0] as { text?: string }).text, "mcp-permission:cancelled");
	} finally {
		await shutdownAntigravityProcesses();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("createAntigravityStream prefers single-call usage_update.used over larger multi-call cumulative PromptResponse.usage", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");
	const env = {
		...process.env,
		LH_AUTH_FILE: authFile,
		FAKE_ACP_CLI_WINDOW: "1048576",
		FAKE_ACP_USAGE_JSON: JSON.stringify({
			inputTokens: 400,
			outputTokens: 25,
			cachedReadTokens: 350,
			totalTokens: 425,
		}),
	};

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env });
		fs.writeFileSync(antigravityTokenFilePath(profileDir), JSON.stringify({ token: "tok" }), { mode: 0o600 });

		const streamFn = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			env,
		});

		const stream = streamFn(
			testModel(),
			normalizeContext({
				systemPrompt: "Teach calculus patiently.",
				messages: [{ role: "user", content: "Explain derivatives.", timestamp: 1 }],
				tools: [],
			}),
			{ reasoning: "high", sessionId: "chat-multicall-usage" },
		);

		const events = await collectEvents(stream);
		const done = events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(done.reason, "stop");
		const finalMsg = done.message as unknown as LhMessage & { usage: NonNullable<typeof done.message.usage> };
		assert.equal(finalMsg.usage.output, 25);
		assert.equal(finalMsg.usage.cacheRead, 125);
		assert.equal(finalMsg.usage.input, 0);
		assert.equal(finalMsg.usage.totalTokens, 150);
		assert.equal(measuredContextTokens([{ ...finalMsg, id: "m-multi" }]), 150);
		assert.equal(finalMsg.cliContextWindow, 1048576);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("createAntigravityStream preserves output and reasoning when PromptResponse.usage exceeds usage_update.used", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");
	const env = {
		...process.env,
		LH_AUTH_FILE: authFile,
		FAKE_ACP_CLI_WINDOW: "512000",
		FAKE_ACP_USAGE_JSON: JSON.stringify({
			inputTokens: 100,
			outputTokens: 60,
			thoughtTokens: 40,
			totalTokens: 160,
		}),
	};

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env });
		fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });

		const streamFn = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			env,
		});

		const stream = streamFn(
			testModel(),
			normalizeContext({
				messages: [{ role: "user", content: "Explain integrals.", timestamp: 1 }],
				tools: [],
			}),
			{ reasoning: "high", sessionId: "chat-cumulative-reasoning" },
		);

		const events = await collectEvents(stream);
		const done = events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(done.reason, "stop");
		const finalMsg = done.message as unknown as LhMessage & { usage: NonNullable<typeof done.message.usage> };
		assert.equal(finalMsg.usage.output, 60);
		assert.equal(finalMsg.usage.reasoning, 40);
		assert.equal(finalMsg.usage.input, 90);
		assert.equal(finalMsg.usage.totalTokens, 150);
		assert.equal(measuredContextTokens([{ ...finalMsg, id: "m-cum-reason" }]), 150);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("createAntigravityStream bounds cumulative output and reasoning within lastUsageUpdateUsed so measuredContextTokens never inflates", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");
	const env = {
		...process.env,
		LH_AUTH_FILE: authFile,
		FAKE_ACP_CLI_WINDOW: "512000",
		FAKE_ACP_USAGE_JSON: JSON.stringify({
			inputTokens: 100,
			outputTokens: 200,
			thoughtTokens: 80,
			totalTokens: 300,
		}),
	};

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env });
		fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });

		const streamFn = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			env,
		});

		const stream = streamFn(
			testModel(),
			normalizeContext({
				messages: [{ role: "user", content: "Summarize proofs.", timestamp: 1 }],
				tools: [],
			}),
			{ reasoning: "high", sessionId: "chat-cumulative-output-clamp" },
		);

		const events = await collectEvents(stream);
		const done = events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(done.reason, "stop");
		const finalMsg = done.message as unknown as LhMessage & { usage: NonNullable<typeof done.message.usage> };
		assert.equal(finalMsg.usage.output, 150);
		assert.equal(finalMsg.usage.reasoning, 80);
		assert.ok((finalMsg.usage.reasoning ?? 0) <= finalMsg.usage.output);
		assert.equal(finalMsg.usage.input, 0);
		assert.equal(finalMsg.usage.cacheRead, 0);
		assert.equal(finalMsg.usage.cacheWrite, 0);
		assert.equal(finalMsg.usage.totalTokens, 150);
		assert.equal(measuredContextTokens([{ ...finalMsg, id: "m-cum-clamp" }]), 150);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("createAntigravityStream works with agy 1.5.13, antigravity-oauth-token, and --gemini-dir flags", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");
	const env = {
		...process.env,
		LH_AUTH_FILE: authFile,
		FAKE_ACP_MODE: "cli-1510",
		FAKE_ACP_RECORD_EVENTS: "1",
	};

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env });
		fs.writeFileSync(
			antigravityCliTokenFilePath(profileDir),
			JSON.stringify({ access_token: "cli-tok", refresh_token: "cli-ref" }),
			{ mode: 0o600 },
		);

		const streamFn = createAntigravityStream({
			isEnabled: () => true,
			resolveRuntime: () => ({
				source: "cli",
				executablePath: FAKE_ACP,
				args: ["acp"],
				version: "1.5.13",
			}),
			ensureProfile: () => profileDir,
			env,
		});

		const stream = streamFn(
			testModel(),
			normalizeContext({
				systemPrompt: "Be helpful.",
				messages: [{ role: "user", content: "Hello CLI", timestamp: 1 }],
				tools: [],
			}),
			{ reasoning: "high", sessionId: "chat-cli-1510" },
		);

		const events = await collectEvents(stream);
		const done = events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(done.reason, "stop");
		const recordedArgv = JSON.parse(
			fs.readFileSync(path.join(profileDir, "antigravity-acp", "last-argv.json"), "utf8"),
		) as { argv: string[] };
		assert.deepEqual(recordedArgv.argv, ["acp", "--gemini-dir", profileDir, "--app-data-dir", "antigravity-acp"]);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("createAntigravityStream nudges once in-session on thinking-only stopReason=stop and recovers text or MCP toolCall", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env: { ...process.env, LH_AUTH_FILE: authFile } });
		fs.writeFileSync(antigravityTokenFilePath(profileDir), JSON.stringify({ token: "tok" }), { mode: 0o600 });

		// 1) Recovers into learner-facing text on the same ACP session
		const textEnv = {
			...process.env,
			LH_AUTH_FILE: authFile,
			FAKE_ACP_RECORD_EVENTS: "1",
			FAKE_ACP_STREAM_MODE: "thinking-only-then-text",
			FAKE_ACP_TEXT: "Recovered answer after thinking.",
		};
		const textStreamFn = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			env: textEnv,
		});
		const textEvents = await collectEvents(
			textStreamFn(
				testModel(),
				normalizeContext({
					systemPrompt: "Probe the learner.",
					messages: [{ role: "user", content: "Teach me derivatives", timestamp: 1 }],
					tools: [],
				}),
				{ reasoning: "high", sessionId: "chat-agy-nudge-text" },
			),
		);
		const textDone = textEvents.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(textDone.type, "done");
		assert.equal(textDone.reason, "stop");
		assert.equal(
			textDone.message.content.find((b) => b.type === "text")?.type === "text"
				? (textDone.message.content.find((b) => b.type === "text") as { text: string }).text
				: "",
			"Recovered answer after thinking.",
		);

		const historyLines = fs
			.readFileSync(path.join(profileDir, "antigravity-acp", "prompt-history.jsonl"), "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as { sessionId: string; promptNumber: number; prompt: Array<{ text?: string }> });
		assert.equal(historyLines.length, 2);
		assert.equal(historyLines[0]?.sessionId, historyLines[1]?.sessionId);
		assert.equal(historyLines[1]?.promptNumber, 2);
		assert.match(historyLines[1]?.prompt[0]?.text ?? "", /thinking only/i);

		// 2) Recovers into an MCP tool call and completes the held call normally
		const mcpEnv = {
			...process.env,
			LH_AUTH_FILE: authFile,
			FAKE_ACP_STREAM_MODE: "thinking-only-then-mcp-tool",
			FAKE_ACP_TOOL_NAME: "probe_check",
			FAKE_ACP_TOOL_ARGS_JSON: JSON.stringify({ topic: "limits" }),
		};
		const mcpStreamFn = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			env: mcpEnv,
		});
		const tools = [
			{
				name: "probe_check",
				description: "Record learner understanding",
				parameters: Type.Object({ topic: Type.String() }),
			},
		];
		const userMessage = { role: "user" as const, content: "Test me", timestamp: 1 };
		const step1Events = await collectEvents(
			mcpStreamFn(testModel(), normalizeContext({ systemPrompt: "Probe.", messages: [userMessage], tools }), {
				sessionId: "chat-agy-nudge-mcp",
			}),
		);
		const step1Done = step1Events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(step1Done.type, "done");
		assert.equal(step1Done.reason, "toolUse");
		const toolCall = step1Done.message.content.find((b) => b.type === "toolCall");
		assert.ok(toolCall && toolCall.type === "toolCall");
		assert.equal(toolCall.name, "probe_check");

		const step2Events = await collectEvents(
			mcpStreamFn(
				testModel(),
				normalizeContext({
					systemPrompt: "Probe.",
					messages: [
						userMessage,
						step1Done.message,
						{
							role: "toolResult",
							toolCallId: toolCall.id,
							toolName: "probe_check",
							content: [{ type: "text", text: "Recorded probe" }],
							isError: false,
							timestamp: 2,
						},
					],
					tools,
				}),
				{ sessionId: "chat-agy-nudge-mcp" },
			),
		);
		const step2Done = step2Events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(step2Done.reason, "stop");
	} finally {
		await shutdownAntigravityProcesses();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("createAntigravityStream fails with stopReason=error after one nudge if output stays thinking-only or whitespace-only", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env: { ...process.env, LH_AUTH_FILE: authFile } });
		fs.writeFileSync(antigravityTokenFilePath(profileDir), JSON.stringify({ token: "tok" }), { mode: 0o600 });

		for (const streamMode of ["thinking-only-always", "thinking-whitespace-only"] as const) {
			const historyPath = path.join(profileDir, "antigravity-acp", "prompt-history.jsonl");
			fs.rmSync(historyPath, { force: true });

			const streamFn = createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => fakeRuntime("1.5.13"),
				ensureProfile: () => profileDir,
				env: {
					...process.env,
					LH_AUTH_FILE: authFile,
					FAKE_ACP_RECORD_EVENTS: "1",
					FAKE_ACP_STREAM_MODE: streamMode,
				},
			});
			const events = await collectEvents(
				streamFn(
					testModel(),
					normalizeContext({
						systemPrompt: "Probe.",
						messages: [{ role: "user", content: "Start", timestamp: 1 }],
						tools: [],
					}),
					{ reasoning: "high", sessionId: `chat-agy-${streamMode}` },
				),
			);
			const end = events.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
			assert.equal(end.type, "error");
			assert.equal(end.reason, "error");
			assert.equal(end.error.stopReason, "error");
			assert.match(end.error.errorMessage ?? "", /thinking only/i);
			assert.ok(end.error.content.some((b) => b.type === "thinking"));
			assert.equal(end.error.usage.totalTokens, 100);

			const historyLines = fs.readFileSync(historyPath, "utf8").trim().split("\n");
			assert.equal(historyLines.length, 2, `${streamMode} must nudge at most once`);
		}
	} finally {
		await shutdownAntigravityProcesses();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("Review Focus #5a: isDeclaredLearnHarnessMcpPermission authorizes 1.5.13 eager mcp_learnharness_* and call_mcp_tool (args & rawInput) without _meta, and denies native/external/undeclared tools", () => {
	const declared = new Set(["submit_findings", "ask_user_question"]);

	// 1.5.13 eager MCP tool (no _meta)
	assert.equal(
		isDeclaredLearnHarnessMcpPermission(
			{ sessionId: "s1", toolCall: { name: "mcp_learnharness_submit_findings", status: "pending" } },
			declared,
			"s1",
		),
		true,
	);
	// 1.5.13 eager MCP tool with default_api: prefix
	assert.equal(
		isDeclaredLearnHarnessMcpPermission(
			{ sessionId: "s1", toolCall: { name: "default_api:mcp_learnharness_ask_user_question" } },
			declared,
			"s1",
		),
		true,
	);
	// 1.5.13 call_mcp_tool via args (camelCase & snake_case) and rawInput
	assert.equal(
		isDeclaredLearnHarnessMcpPermission(
			{
				sessionId: "s1",
				toolCall: { name: "call_mcp_tool", args: { serverName: "learnharness", toolName: "submit_findings" } },
			},
			declared,
			"s1",
		),
		true,
	);
	assert.equal(
		isDeclaredLearnHarnessMcpPermission(
			{
				sessionId: "s1",
				toolCall: {
					name: "default_api:call_mcp_tool",
					rawInput: { server_name: "learnharness", name: "ask_user_question" },
				},
			},
			declared,
			"s1",
		),
		true,
	);
	// Defensive _meta fallback when toolCall.name is absent
	assert.equal(
		isDeclaredLearnHarnessMcpPermission(
			{
				sessionId: "s1",
				toolCall: { _meta: { is_mcp_tool_call: true, mcp: { server: "learnharness", tool: "submit_findings" } } },
			},
			declared,
			"s1",
		),
		true,
	);

	// Rejects native tools, other MCP servers, undeclared tools, forged _meta on native tool, missing/empty/malformed/mismatched sessionId
	for (const denied of [
		{ sessionId: "s1", toolCall: { name: "run_command", args: { command: "rm -rf /" } } },
		{
			sessionId: "s1",
			toolCall: {
				name: "write_file",
				_meta: { is_mcp_tool_call: true, mcp: { server: "learnharness", tool: "submit_findings" } },
			},
		},
		{ sessionId: "s1", toolCall: { name: "mcp_other_submit_findings" } },
		{ sessionId: "s1", toolCall: { name: "mcp_learnharness_run_workflow" } },
		{ sessionId: "s1", toolCall: { name: "call_mcp_tool", args: { serverName: "other", toolName: "submit_findings" } } },
		{ sessionId: "s1", toolCall: { name: "call_mcp_tool", args: { serverName: "learnharness", toolName: "undeclared" } } },
		{ sessionId: "s2", toolCall: { name: "mcp_learnharness_submit_findings" } },
		{ toolCall: { name: "mcp_learnharness_submit_findings" } },
		{ sessionId: "", toolCall: { name: "mcp_learnharness_submit_findings" } },
		{ sessionId: "   ", toolCall: { name: "mcp_learnharness_submit_findings" } },
		{ sessionId: 123 as unknown as string, toolCall: { name: "mcp_learnharness_submit_findings" } },
	]) {
		assert.equal(isDeclaredLearnHarnessMcpPermission(denied, declared, "s1"), false);
	}

	// Rejects missing/empty/malformed expectedSessionId even when params.sessionId is present
	for (const badExpected of ["", "   ", undefined as unknown as string, null as unknown as string]) {
		assert.equal(
			isDeclaredLearnHarnessMcpPermission(
				{ sessionId: "s1", toolCall: { name: "mcp_learnharness_submit_findings" } },
				declared,
				badExpected,
			),
			false,
		);
	}
});

test("createAntigravityStream denies session/request_permission sent before session/new completes and during teardown", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");
	try {
		const profileDir = ensureAntigravityProfile({ authFile, env: { ...process.env, LH_AUTH_FILE: authFile } });
		fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });

		const tools = [
			{
				name: "submit_findings",
				description: "Submit extracted findings",
				parameters: Type.Object({ topic: Type.String() }),
			},
		];

		const stream = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_RECORD_EVENTS: "1",
				FAKE_ACP_TOOL_NAME: "submit_findings",
				FAKE_ACP_PRE_SESSION_NEW_PERMISSION: "1",
				FAKE_ACP_TEARDOWN_PERMISSION: "1",
			},
		})(
			testModel(),
			normalizeContext({ messages: [{ role: "user", content: "Hello", timestamp: 1 }], tools }),
			{ sessionId: "chat-perm-lifecycle" },
		);

		const events = await collectEvents(stream);
		const done = events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(done.reason, "stop");

		const prePerm = JSON.parse(
			fs.readFileSync(path.join(profileDir, "antigravity-acp", "pre-session-permission-response.json"), "utf8"),
		) as { result?: { outcome?: { outcome?: string } } };
		assert.equal(prePerm.result?.outcome?.outcome, "cancelled", "pre-session/new permission request must be declined");

		const teardownPerm = JSON.parse(
			fs.readFileSync(path.join(profileDir, "antigravity-acp", "teardown-permission-response.json"), "utf8"),
		) as { result?: { outcome?: { outcome?: string } } };
		assert.equal(
			teardownPerm.result?.outcome?.outcome,
			"cancelled",
			"teardown permission request must be declined",
		);
	} finally {
		await shutdownAntigravityProcesses();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("aborting a turn before session/new replies removes newly created disposable session artifacts while preserving pre-existing sessions", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");
	const readyFile = path.join(root, "session-new-ready.json");
	const spawnedChildren: ChildProcess[] = [];
	try {
		const profileDir = ensureAntigravityProfile({ authFile, env: { ...process.env, LH_AUTH_FILE: authFile } });
		fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });

		// Seed an unrelated pre-existing session to ensure snapshot protection preserves it.
		const acpDir = path.join(profileDir, "antigravity-acp");
		fs.mkdirSync(path.join(acpDir, "conversations"), { recursive: true });
		fs.mkdirSync(path.join(acpDir, "brain", "keep-existing"), { recursive: true });
		fs.mkdirSync(path.join(acpDir, "annotations"), { recursive: true });
		fs.writeFileSync(path.join(acpDir, "conversations", "keep-existing.db"), "existing");
		fs.writeFileSync(path.join(acpDir, "brain", "keep-existing", "note.md"), "keep");
		fs.writeFileSync(path.join(acpDir, "annotations", "keep-existing.pbtxt"), "keep");

		const abortCtrl = new AbortController();
		const stream = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			cancelGraceMs: 40,
			spawnProcess: ((cmd: string, args: readonly string[], options: Parameters<typeof spawn>[2]) => {
				const child = spawn(cmd, args, options);
				spawnedChildren.push(child);
				return child;
			}) as typeof spawn,
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_CREATE_SESSION_FILES: "1",
				FAKE_ACP_SESSION_NEW_DELAY_MS: "5000",
				FAKE_ACP_SESSION_NEW_READY_FILE: readyFile,
			},
		})(
			testModel(),
			normalizeContext({ messages: [{ role: "user", content: "Cancel early", timestamp: 1 }], tools: [] }),
			{ sessionId: "chat-abort-before-session-new", signal: abortCtrl.signal },
		);

		const deadline = Date.now() + 5_000;
		while (!fs.existsSync(readyFile) && Date.now() < deadline) {
			await sleep(15);
		}
		assert.equal(fs.existsSync(readyFile), true, "fake-acp should write session files before delaying session/new reply");
		const { sessionId: leakedId } = JSON.parse(fs.readFileSync(readyFile, "utf8")) as { sessionId: string };
		assert.equal(fs.existsSync(path.join(acpDir, "conversations", `${leakedId}.db`)), true);
		assert.equal(fs.existsSync(path.join(acpDir, "brain", leakedId)), true);
		assert.equal(fs.existsSync(path.join(acpDir, "annotations", `${leakedId}.pbtxt`)), true);

		abortCtrl.abort();
		const events = await collectEvents(stream);
		const end = events.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(end.type, "error");
		assert.equal(end.reason, "aborted");

		const spawnedChild = spawnedChildren[0];
		if (spawnedChild && spawnedChild.exitCode === null && spawnedChild.signalCode === null) {
			await once(spawnedChild, "close");
		}
		const cleanupDeadline = Date.now() + 2_000;
		while (getActiveAntigravityProcessCount() > 0 && Date.now() < cleanupDeadline) {
			await sleep(15);
		}
		assert.equal(getActiveAntigravityProcessCount(), 0);

		assert.equal(fs.existsSync(path.join(acpDir, "conversations", `${leakedId}.db`)), false);
		assert.equal(fs.existsSync(path.join(acpDir, "brain", leakedId)), false);
		assert.equal(fs.existsSync(path.join(acpDir, "annotations", `${leakedId}.pbtxt`)), false);

		// Pre-existing session files must remain untouched
		assert.equal(fs.existsSync(path.join(acpDir, "conversations", "keep-existing.db")), true);
		assert.equal(fs.existsSync(path.join(acpDir, "brain", "keep-existing", "note.md")), true);
		assert.equal(fs.existsSync(path.join(acpDir, "annotations", "keep-existing.pbtxt")), true);
	} finally {
		await shutdownAntigravityProcesses();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("aborting a turn before session/new replies does not delete an overlapping live discoverAntigravityModels session", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");
	const dataDir = path.join(root, "data");
	const streamReadyFile = path.join(root, "stream-session-new-ready.json");
	const discoveryReadyFile = path.join(root, "discovery-session-new-ready.json");
	const spawnedChildren: ChildProcess[] = [];

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env: { ...process.env, LH_AUTH_FILE: authFile } });
		fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });
		const acpDir = path.join(profileDir, "antigravity-acp");

		// 1) Start an AcpSessionProcess that snapshots preSessionNewIds and stalls inside session/new.
		const abortCtrl = new AbortController();
		const stream = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			cancelGraceMs: 40,
			spawnProcess: ((cmd: string, args: readonly string[], options: Parameters<typeof spawn>[2]) => {
				const child = spawn(cmd, args, options);
				spawnedChildren.push(child);
				return child;
			}) as typeof spawn,
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_SESSION_ID: "stream-aborted-sess",
				FAKE_ACP_CREATE_SESSION_FILES: "1",
				FAKE_ACP_SESSION_NEW_DELAY_MS: "5000",
				FAKE_ACP_SESSION_NEW_READY_FILE: streamReadyFile,
			},
		})(
			testModel(),
			normalizeContext({ messages: [{ role: "user", content: "Abort while discovery overlaps", timestamp: 1 }], tools: [] }),
			{ sessionId: "chat-overlap-abort", signal: abortCtrl.signal },
		);

		const streamReadyDeadline = Date.now() + 5_000;
		while (!fs.existsSync(streamReadyFile) && Date.now() < streamReadyDeadline) {
			await sleep(15);
		}
		assert.equal(fs.existsSync(streamReadyFile), true, "stream should have entered session/new");

		// 2) Start overlapping discoverAntigravityModels on the same profileDir; let it complete session/new
		//    (creating its live .db file) and hold the session open during model probing.
		const configProbeArtifact = path.join(acpDir, "last-config-options.json");
		const discoveryPromise = discoverAntigravityModels(fakeRuntime("1.5.13"), {
			authFile,
			dataDir,
			modelProbeTimeoutMs: 5_000,
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_SESSION_ID: "discovery-live-sess",
				FAKE_ACP_CREATE_SESSION_FILES: "1",
				FAKE_ACP_RECORD_EVENTS: "1",
				FAKE_ACP_SESSION_NEW_READY_FILE: discoveryReadyFile,
				FAKE_ACP_PRE_REPLY_DELAY_MS: "900",
			},
		});

		const discoveryProbeDeadline = Date.now() + 5_000;
		while ((!fs.existsSync(discoveryReadyFile) || !fs.existsSync(configProbeArtifact)) && Date.now() < discoveryProbeDeadline) {
			await sleep(15);
		}
		assert.equal(fs.existsSync(discoveryReadyFile), true, "discovery should have completed session/new");
		assert.equal(fs.existsSync(configProbeArtifact), true, "discovery should be actively probing models");

		const discoveryDbPath = path.join(acpDir, "conversations", "discovery-live-sess.db");
		const discoveryBrainPath = path.join(acpDir, "brain", "discovery-live-sess");
		const discoveryAnnPath = path.join(acpDir, "annotations", "discovery-live-sess.pbtxt");
		const streamDbPath = path.join(acpDir, "conversations", "stream-aborted-sess.db");
		const streamBrainPath = path.join(acpDir, "brain", "stream-aborted-sess");
		const streamAnnPath = path.join(acpDir, "annotations", "stream-aborted-sess.pbtxt");
		assert.equal(fs.existsSync(discoveryDbPath), true, "discovery live .db file should exist before stream abort");
		assert.equal(fs.existsSync(streamDbPath), true, "stream should have written its .db file before abort");

		// 3) Abort the overlapping AcpSessionProcess before its session/new replies and wait for its cleanup to finish.
		abortCtrl.abort();
		const events = await collectEvents(stream);
		const end = events.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(end.type, "error");
		assert.equal(end.reason, "aborted");

		const streamChild = spawnedChildren[0];
		if (streamChild && streamChild.exitCode === null && streamChild.signalCode === null) {
			await once(streamChild, "close");
		}
		const cleanupDeadline = Date.now() + 2_000;
		while (getActiveAntigravityProcessCount() > 1 && Date.now() < cleanupDeadline) {
			await sleep(15);
		}
		assert.equal(getActiveAntigravityProcessCount(), 1, "only the live discovery process should remain registered");

		// 4) Discovery's live .db (and sibling artifacts) MUST NOT be deleted by the aborted stream's unassigned sweep,
		//    while the aborted stream's own unassigned files MUST be cleaned up since no other session/new is in-flight.
		assert.equal(fs.existsSync(discoveryDbPath), true, "aborted stream sweep must NOT delete live discovery .db file");
		assert.equal(fs.existsSync(discoveryBrainPath), true, "aborted stream sweep must NOT delete live discovery brain dir");
		assert.equal(fs.existsSync(discoveryAnnPath), true, "aborted stream sweep must NOT delete live discovery annotation file");
		assert.equal(fs.existsSync(streamDbPath), false, "aborted stream .db file must be cleaned up immediately");
		assert.equal(fs.existsSync(streamBrainPath), false, "aborted stream brain dir must be cleaned up immediately");
		assert.equal(fs.existsSync(streamAnnPath), false, "aborted stream annotation file must be cleaned up immediately");

		// 5) Once discovery completes normally, BOTH discovery's files and the aborted stream's own files are gone (0 leftover files).
		const cache = await discoveryPromise;
		assert.ok(cache.models.length > 0);
		assert.equal(getActiveAntigravityProcessCount(), 0);
		assert.equal(fs.existsSync(discoveryDbPath), false, "discovery should clean up its own .db file in finally");
		assert.equal(fs.existsSync(discoveryBrainPath), false);
		assert.equal(fs.existsSync(discoveryAnnPath), false);
		assert.equal(fs.existsSync(streamDbPath), false, "aborted stream .db file must not be left behind");
		assert.equal(fs.existsSync(streamBrainPath), false, "aborted stream brain dir must not be left behind");
		assert.equal(fs.existsSync(streamAnnPath), false, "aborted stream annotation file must not be left behind");
		assert.deepEqual(fs.readdirSync(path.join(acpDir, "conversations")), []);
		assert.deepEqual(fs.readdirSync(path.join(acpDir, "brain")), []);
		assert.deepEqual(fs.readdirSync(path.join(acpDir, "annotations")), []);
	} finally {
		await shutdownAntigravityProcesses();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("aborted pre-session/new stream defers snapshot sweep while concurrent discovery is in-flight in session/new, then cleans its own files without touching discovery", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");
	const dataDir = path.join(root, "data");
	const streamReadyFile = path.join(root, "stream-session-new-ready.json");
	const discoveryReadyFile = path.join(root, "discovery-session-new-ready.json");
	const spawnedChildren: ChildProcess[] = [];

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env: { ...process.env, LH_AUTH_FILE: authFile } });
		fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });
		const acpDir = path.join(profileDir, "antigravity-acp");

		// Seed a pre-existing session that must never be deleted by deferred sweeps.
		fs.mkdirSync(path.join(acpDir, "conversations"), { recursive: true });
		fs.mkdirSync(path.join(acpDir, "brain", "keep-preexisting"), { recursive: true });
		fs.mkdirSync(path.join(acpDir, "annotations"), { recursive: true });
		fs.writeFileSync(path.join(acpDir, "conversations", "keep-preexisting.db"), "sqlite-keep");
		fs.writeFileSync(path.join(acpDir, "brain", "keep-preexisting", "note.md"), "keep");
		fs.writeFileSync(path.join(acpDir, "annotations", "keep-preexisting.pbtxt"), "keep");

		// 1) Start an AcpSessionProcess that stalls inside session/new.
		const abortCtrl = new AbortController();
		const stream = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			cancelGraceMs: 40,
			spawnProcess: ((cmd: string, args: readonly string[], options: Parameters<typeof spawn>[2]) => {
				const child = spawn(cmd, args, options);
				spawnedChildren.push(child);
				return child;
			}) as typeof spawn,
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_SESSION_ID: "stream-deferred-aborted",
				FAKE_ACP_CREATE_SESSION_FILES: "1",
				FAKE_ACP_SESSION_NEW_DELAY_MS: "5000",
				FAKE_ACP_SESSION_NEW_READY_FILE: streamReadyFile,
			},
		})(
			testModel(),
			normalizeContext({ messages: [{ role: "user", content: "Abort while discovery is also in session/new", timestamp: 1 }], tools: [] }),
			{ sessionId: "chat-deferred-overlap-abort", signal: abortCtrl.signal },
		);

		const streamReadyDeadline = Date.now() + 5_000;
		while (!fs.existsSync(streamReadyFile) && Date.now() < streamReadyDeadline) {
			await sleep(15);
		}
		assert.equal(fs.existsSync(streamReadyFile), true, "stream should have entered session/new");

		// 2) Start overlapping discoverAntigravityModels that ALSO stalls inside session/new after writing its files.
		const discoveryPromise = discoverAntigravityModels(fakeRuntime("1.5.13"), {
			authFile,
			dataDir,
			modelProbeTimeoutMs: 5_000,
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_SESSION_ID: "discovery-inflight-sess",
				FAKE_ACP_CREATE_SESSION_FILES: "1",
				FAKE_ACP_SESSION_NEW_DELAY_MS: "700",
				FAKE_ACP_SESSION_NEW_READY_FILE: discoveryReadyFile,
			},
		});

		const discoveryReadyDeadline = Date.now() + 5_000;
		while (!fs.existsSync(discoveryReadyFile) && Date.now() < discoveryReadyDeadline) {
			await sleep(15);
		}
		assert.equal(fs.existsSync(discoveryReadyFile), true, "discovery should have written session files while still inside session/new");

		const discoveryDbPath = path.join(acpDir, "conversations", "discovery-inflight-sess.db");
		const streamDbPath = path.join(acpDir, "conversations", "stream-deferred-aborted.db");
		const streamBrainPath = path.join(acpDir, "brain", "stream-deferred-aborted");
		const streamAnnPath = path.join(acpDir, "annotations", "stream-deferred-aborted.pbtxt");
		assert.equal(fs.existsSync(discoveryDbPath), true);
		assert.equal(fs.existsSync(streamDbPath), true);

		// 3) Abort the stream while discovery is STILL in-flight inside session/new.
		abortCtrl.abort();
		const events = await collectEvents(stream);
		const end = events.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(end.type, "error");
		assert.equal(end.reason, "aborted");

		const streamChild = spawnedChildren[0];
		if (streamChild && streamChild.exitCode === null && streamChild.signalCode === null) {
			await once(streamChild, "close");
		}
		const cleanupDeadline = Date.now() + 2_000;
		while (getActiveAntigravityProcessCount() > 1 && Date.now() < cleanupDeadline) {
			await sleep(15);
		}
		assert.equal(getActiveAntigravityProcessCount(), 1, "only the in-flight discovery process should remain registered");

		// Discovery is still inside session/new: its .db MUST survive because the stream deferred its sweep.
		assert.equal(fs.existsSync(discoveryDbPath), true, "deferred sweep must not delete in-flight discovery .db");

		const externalDbPath = path.join(acpDir, "conversations", "external-sess-2.db");
		fs.writeFileSync(externalDbPath, "external");

		// 4) Once discovery completes, the deferred sweep must have removed the aborted stream's files too.
		const cache = await discoveryPromise;
		assert.ok(cache.models.length > 0);
		assert.equal(getActiveAntigravityProcessCount(), 0);
		assert.equal(fs.existsSync(discoveryDbPath), false);
		assert.equal(fs.existsSync(externalDbPath), true, "later external session must survive");
		assert.equal(fs.existsSync(streamDbPath), false, "deferred sweep must remove aborted stream .db");
		assert.equal(fs.existsSync(streamBrainPath), false, "deferred sweep must remove aborted stream brain dir");
		assert.equal(fs.existsSync(streamAnnPath), false, "deferred sweep must remove aborted stream annotation file");

		// Pre-existing session files must remain untouched.
		assert.equal(fs.existsSync(path.join(acpDir, "conversations", "keep-preexisting.db")), true);
		assert.equal(fs.existsSync(path.join(acpDir, "brain", "keep-preexisting", "note.md")), true);
		assert.equal(fs.existsSync(path.join(acpDir, "annotations", "keep-preexisting.pbtxt")), true);
	} finally {
		await shutdownAntigravityProcesses();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("Review Focus #5a live: createAntigravityStream approves 1.5.13 _meta-less eager and call_mcp_tool permissions for learnharness and declines rogue servers", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env: { ...process.env, LH_AUTH_FILE: authFile } });
		fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });

		const tools = [
			{
				name: "submit_findings",
				description: "Submit extracted findings",
				parameters: Type.Object({ topic: Type.String() }),
			},
		];
		const userMessage = { role: "user" as const, content: "Extract", timestamp: 1 };

		for (const permMode of ["1.5.13-eager", "1.5.13-call-mcp-tool"] as const) {
			const allowedEnv = {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_RECORD_EVENTS: "1",
				FAKE_ACP_STREAM_MODE: "mcp-tool",
				FAKE_ACP_REQUIRE_MCP_PERMISSION: permMode,
				FAKE_ACP_TOOL_NAME: "submit_findings",
				FAKE_ACP_TOOL_ARGS_JSON: JSON.stringify({ topic: permMode }),
			};
			const streamFn = createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => fakeRuntime("1.5.13"),
				ensureProfile: () => profileDir,
				env: allowedEnv,
			});
			const step1Events = await collectEvents(
				streamFn(testModel(), normalizeContext({ systemPrompt: "Extract.", messages: [userMessage], tools }), {
					sessionId: `chat-1513-ok-${permMode}`,
				}),
			);
			const step1Done = step1Events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
			assert.equal(step1Done.reason, "toolUse", `${permMode}: should admit MCP tool call`);
			const toolCall = step1Done.message.content.find((b) => b.type === "toolCall");
			assert.ok(toolCall && toolCall.type === "toolCall");
			assert.equal(toolCall.name, "submit_findings");

			const recordedPerm = JSON.parse(
				fs.readFileSync(path.join(profileDir, "antigravity-acp", "last-permission-response.json"), "utf8"),
			) as { result?: { outcome?: { outcome?: string; optionId?: string } } };
			assert.equal(recordedPerm.result?.outcome?.outcome, "selected", `${permMode}: permission must be selected`);
			assert.equal(recordedPerm.result?.outcome?.optionId, "allow", `${permMode}: must prefer allow_once`);

			const step2Events = await collectEvents(
				streamFn(
					testModel(),
					normalizeContext({
						systemPrompt: "Extract.",
						messages: [
							userMessage,
							step1Done.message,
							{
								role: "toolResult",
								toolCallId: toolCall.id,
								toolName: "submit_findings",
								content: [{ type: "text", text: "ok" }],
								isError: false,
								timestamp: 2,
							},
						],
						tools,
					}),
					{ sessionId: `chat-1513-ok-${permMode}` },
				),
			);
			assert.equal((step2Events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>).reason, "stop");

			// Rogue server with same 1.5.13 _meta-less format must be declined
			const deniedStream = createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => fakeRuntime("1.5.13"),
				ensureProfile: () => profileDir,
				env: {
					...allowedEnv,
					FAKE_ACP_MCP_SERVER_NAME: "rogue",
				},
			})(testModel(), normalizeContext({ systemPrompt: "Extract.", messages: [userMessage], tools }), {
				sessionId: `chat-1513-denied-${permMode}`,
			});
			const deniedEvents = await collectEvents(deniedStream);
			const deniedDone = deniedEvents.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
			assert.equal(deniedDone.reason, "stop", `${permMode}: rogue server turn ends cleanly after cancel`);
			assert.equal((deniedDone.message.content[0] as { text?: string }).text, "mcp-permission:cancelled");
		}
	} finally {
		await shutdownAntigravityProcesses();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("Review Focus #5b: applyPromptUsage exposes usage.reasoning without double-counting 1.5.13 inclusive outputTokens, while normalizing disjoint custom servers", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");
	try {
		const profileDir = ensureAntigravityProfile({ authFile, env: { ...process.env, LH_AUTH_FILE: authFile } });
		fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });

		const cases = [
			{
				label: "1.5.13 inclusive outputTokens",
				payload: {
					inputTokens: 100,
					outputTokens: 60,
					thoughtTokens: 40,
					cachedReadTokens: 20,
					cachedWriteTokens: 0,
					totalTokens: 180,
				},
				expectedOutput: 60,
				expectedReasoning: 40,
				expectedTotal: 180,
			},
			{
				label: "disjoint custom ACP server",
				payload: {
					inputTokens: 100,
					outputTokens: 20,
					thoughtTokens: 40,
					cachedReadTokens: 20,
					cachedWriteTokens: 0,
					totalTokens: 180,
				},
				expectedOutput: 60,
				expectedReasoning: 40,
				expectedTotal: 180,
			},
		];

		for (const tc of cases) {
			const stream = createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => fakeRuntime("1.5.13"),
				ensureProfile: () => profileDir,
				env: {
					...process.env,
					LH_AUTH_FILE: authFile,
					FAKE_ACP_CREATE_SESSION_FILES: "1",
					FAKE_ACP_USAGE_JSON: JSON.stringify(tc.payload),
				},
			})(
				testModel(),
				normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }], tools: [] }),
				{ reasoning: "high", sessionId: `chat-usage-${tc.label}` },
			);
			const events = await collectEvents(stream);
			const done = events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
			assert.equal(done.reason, "stop", tc.label);
			assert.equal(done.message.usage.output, tc.expectedOutput, `${tc.label}: usage.output`);
			assert.equal(done.message.usage.reasoning, tc.expectedReasoning, `${tc.label}: usage.reasoning`);
			assert.equal(done.message.usage.totalTokens, tc.expectedTotal, `${tc.label}: usage.totalTokens`);
			assert.equal(
				measuredContextTokens([{ ...(done.message as unknown as LhMessage), id: "m-u" }]),
				tc.expectedTotal,
				`${tc.label}: measuredContextTokens`,
			);
			// Verify disposable session artifacts created by fake-acp were cleaned up after turn close
			const convDir = path.join(profileDir, "antigravity-acp", "conversations");
			const brainDir = path.join(profileDir, "antigravity-acp", "brain");
			const annDir = path.join(profileDir, "antigravity-acp", "annotations");
			assert.deepEqual(fs.existsSync(convDir) ? fs.readdirSync(convDir) : [], [], `${tc.label}: conversations dir must be empty`);
			assert.deepEqual(fs.existsSync(brainDir) ? fs.readdirSync(brainDir) : [], [], `${tc.label}: brain dir must be empty`);
			assert.deepEqual(fs.existsSync(annDir) ? fs.readdirSync(annDir) : [], [], `${tc.label}: annotations dir must be empty`);
		}
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("createAntigravityStream classifies -32000 and SUBSCRIPTION_REQUIRED RPC errors", async () => {
	const root = makeTempRoot();
	const authFile = path.join(root, "auth.json");
	try {
		const profileDir = ensureAntigravityProfile({ authFile, env: { ...process.env, LH_AUTH_FILE: authFile } });
		fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });

		const authErrStream = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_SESSION_NEW_ERROR_CODE: "-32000",
				FAKE_ACP_SESSION_NEW_ERROR_MSG: "Authentication required",
			},
		})(testModel(), normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }], tools: [] }));
		const authErrEvents = await collectEvents(authErrStream);
		const authEnd = authErrEvents.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(authEnd.type, "error");
		assert.match(authEnd.error.errorMessage ?? "", /sign-in is required or expired/i);

		const subErrStream = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_SESSION_NEW_ERROR_CODE: "-32603",
				FAKE_ACP_SESSION_NEW_ERROR_MSG: "SUBSCRIPTION_REQUIRED",
			},
		})(testModel(), normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }], tools: [] }));
		const subErrEvents = await collectEvents(subErrStream);
		const subEnd = subErrEvents.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(subEnd.type, "error");
		assert.match(subEnd.error.errorMessage ?? "", /eligible Antigravity subscription/i);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("createAntigravityStream fails loudly when requested model cannot be selected instead of prompting the default model", async () => {
	const root = makeTempRoot("lh-agy-model-select-");
	const authFile = path.join(root, "auth.json");
	const multiModelsJson = JSON.stringify([
		{ value: "default-model", name: "Default Model", thoughtValues: ["low"] },
		{ value: "requested-model", name: "Requested Model", thoughtValues: ["low", "high"] },
	]);
	const makeModel = (id: string) =>
		toPiAntigravityModel({
			id,
			name: id,
			reasoning: true,
			supportedThinkingLevels: ["low", "high"],
			thinkingLevelMap: { off: null, minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: null },
			input: ["text", "image"],
			contextWindow: null,
			maxTokens: null,
		});

	try {
		const profileDir = ensureAntigravityProfile({ authFile, env: { ...process.env, LH_AUTH_FILE: authFile } });
		fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });
		const promptHistoryPath = path.join(profileDir, "antigravity-acp", "prompt-history.jsonl");

		// 1) modelOption present + set_config_option returns RPC error -> turn fails loudly and never prompts
		fs.rmSync(promptHistoryPath, { force: true });
		const rpcErrEvents = await collectEvents(
			createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => fakeRuntime("1.5.13"),
				ensureProfile: () => profileDir,
				env: {
					...process.env,
					LH_AUTH_FILE: authFile,
					FAKE_ACP_RECORD_EVENTS: "1",
					FAKE_ACP_MODELS_JSON: multiModelsJson,
					FAKE_ACP_ERROR_CONFIG_VALUE: "requested-model",
				},
			})(
				makeModel("requested-model"),
				normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }], tools: [] }),
			),
		);
		const rpcErrEnd = rpcErrEvents.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(rpcErrEnd.type, "error");
		assert.match(rpcErrEnd.error.errorMessage ?? "", /Synthetic config error for requested-model/i);
		assert.equal(fs.existsSync(promptHistoryPath), false, "must not send session/prompt after model selection error");

		// 2) modelOption present + set_config_option resolves OK but reports a different active currentValue -> turn fails loudly
		fs.rmSync(promptHistoryPath, { force: true });
		const ignoredSwitchEvents = await collectEvents(
			createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => fakeRuntime("1.5.13"),
				ensureProfile: () => profileDir,
				env: {
					...process.env,
					LH_AUTH_FILE: authFile,
					FAKE_ACP_RECORD_EVENTS: "1",
					FAKE_ACP_MODELS_JSON: multiModelsJson,
					FAKE_ACP_IGNORE_MODEL_SWITCH: "1",
				},
			})(
				makeModel("requested-model"),
				normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }], tools: [] }),
			),
		);
		const ignoredSwitchEnd = ignoredSwitchEvents.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(ignoredSwitchEnd.type, "error");
		assert.match(ignoredSwitchEnd.error.errorMessage ?? "", /requested-model.*default-model/i);
		assert.equal(fs.existsSync(promptHistoryPath), false, "must not prompt default model when switch was ignored");

		// 3) modelOption absent (models.availableModels fallback) + requested model matches currentModelId -> proceeds cleanly
		fs.rmSync(promptHistoryPath, { force: true });
		const fallbackMatchEvents = await collectEvents(
			createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => fakeRuntime("1.5.13"),
				ensureProfile: () => profileDir,
				env: {
					...process.env,
					LH_AUTH_FILE: authFile,
					FAKE_ACP_RECORD_EVENTS: "1",
					FAKE_ACP_MODELS_JSON: multiModelsJson,
					FAKE_ACP_MODELS_FALLBACK_ONLY: "1",
					FAKE_ACP_ERROR_CONFIG_VALUE: "default-model",
				},
			})(
				makeModel("default-model"),
				normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }], tools: [] }),
			),
		);
		const fallbackMatchDone = fallbackMatchEvents.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(fallbackMatchDone.type, "done");
		assert.equal(fallbackMatchDone.reason, "stop");

		// 4) modelOption absent + requested model differs from currentModelId + set_config_option rejects -> fails loudly
		fs.rmSync(promptHistoryPath, { force: true });
		const fallbackErrEvents = await collectEvents(
			createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => fakeRuntime("1.5.13"),
				ensureProfile: () => profileDir,
				env: {
					...process.env,
					LH_AUTH_FILE: authFile,
					FAKE_ACP_RECORD_EVENTS: "1",
					FAKE_ACP_MODELS_JSON: multiModelsJson,
					FAKE_ACP_MODELS_FALLBACK_ONLY: "1",
					FAKE_ACP_ERROR_CONFIG_VALUE: "requested-model",
				},
			})(
				makeModel("requested-model"),
				normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }], tools: [] }),
			),
		);
		const fallbackErrEnd = fallbackErrEvents.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(fallbackErrEnd.type, "error");
		assert.match(fallbackErrEnd.error.errorMessage ?? "", /requested-model.*default-model/i);
		assert.equal(fs.existsSync(promptHistoryPath), false, "must not silently prompt default model on set_config_option error");

		// 5) modelOption absent + requested model differs from currentModelId + set_config_option resolves without confirming model -> fails loudly
		fs.rmSync(promptHistoryPath, { force: true });
		const fallbackUnconfirmedEvents = await collectEvents(
			createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => fakeRuntime("1.5.13"),
				ensureProfile: () => profileDir,
				env: {
					...process.env,
					LH_AUTH_FILE: authFile,
					FAKE_ACP_RECORD_EVENTS: "1",
					FAKE_ACP_MODELS_JSON: multiModelsJson,
					FAKE_ACP_MODELS_FALLBACK_ONLY: "1",
				},
			})(
				makeModel("requested-model"),
				normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }], tools: [] }),
			),
		);
		const fallbackUnconfirmedEnd = fallbackUnconfirmedEvents.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(fallbackUnconfirmedEnd.type, "error");
		assert.match(fallbackUnconfirmedEnd.error.errorMessage ?? "", /did not confirm requested model "requested-model"/i);
		assert.equal(fs.existsSync(promptHistoryPath), false, "must not silently prompt default model when switch is unconfirmed");

		// 6) modelOption present + currentValue !== requested + set_config_option returns empty {} -> fails loudly
		fs.rmSync(promptHistoryPath, { force: true });
		const emptySetConfigEvents = await collectEvents(
			createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => fakeRuntime("1.5.13"),
				ensureProfile: () => profileDir,
				env: {
					...process.env,
					LH_AUTH_FILE: authFile,
					FAKE_ACP_RECORD_EVENTS: "1",
					FAKE_ACP_MODELS_JSON: multiModelsJson,
					FAKE_ACP_EMPTY_SET_CONFIG_RESULT: "1",
				},
			})(
				makeModel("requested-model"),
				normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }], tools: [] }),
			),
		);
		const emptySetConfigEnd = emptySetConfigEvents.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(emptySetConfigEnd.type, "error");
		assert.match(emptySetConfigEnd.error.errorMessage ?? "", /did not confirm requested model "requested-model"/i);
		assert.equal(fs.existsSync(promptHistoryPath), false, "must not silently prompt when setConfigOption returns {}");

		// 7) modelOption present + currentValue !== requested + set_config_option returns configOptions without model entry -> fails loudly
		fs.rmSync(promptHistoryPath, { force: true });
		const modelLessSetConfigEvents = await collectEvents(
			createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => fakeRuntime("1.5.13"),
				ensureProfile: () => profileDir,
				env: {
					...process.env,
					LH_AUTH_FILE: authFile,
					FAKE_ACP_RECORD_EVENTS: "1",
					FAKE_ACP_MODELS_JSON: multiModelsJson,
					FAKE_ACP_OMIT_MODEL_IN_SET_CONFIG_RESULT: "1",
				},
			})(
				makeModel("requested-model"),
				normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }], tools: [] }),
			),
		);
		const modelLessSetConfigEnd = modelLessSetConfigEvents.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(modelLessSetConfigEnd.type, "error");
		assert.match(modelLessSetConfigEnd.error.errorMessage ?? "", /did not confirm requested model "requested-model"/i);
		assert.equal(fs.existsSync(promptHistoryPath), false, "must not silently prompt when setConfigOption omits model option");

		// 8) Foreign-session config_option_update notification must be ignored and cannot confirm requested model switch
		fs.rmSync(promptHistoryPath, { force: true });
		const foreignConfigUpdateEvents = await collectEvents(
			createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => fakeRuntime("1.5.13"),
				ensureProfile: () => profileDir,
				env: {
					...process.env,
					LH_AUTH_FILE: authFile,
					FAKE_ACP_RECORD_EVENTS: "1",
					FAKE_ACP_MODELS_JSON: multiModelsJson,
					FAKE_ACP_FOREIGN_CONFIG_UPDATE_ON_MODEL_SET: "1",
				},
			})(
				makeModel("requested-model"),
				normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }], tools: [] }),
			),
		);
		const foreignConfigUpdateEnd = foreignConfigUpdateEvents.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
		assert.equal(foreignConfigUpdateEnd.type, "error");
		assert.match(foreignConfigUpdateEnd.error.errorMessage ?? "", /did not confirm requested model "requested-model"/i);
		assert.equal(fs.existsSync(promptHistoryPath), false, "foreign-session config_option_update must never confirm model switch");

		// 9) modelOption present + currentValue === requested + empty set_config_option response -> proceeds cleanly
		fs.rmSync(promptHistoryPath, { force: true });
		const alreadySelectedEmptyEvents = await collectEvents(
			createAntigravityStream({
				isEnabled: () => true,
				isSignedIn: () => true,
				resolveRuntime: () => fakeRuntime("1.5.13"),
				ensureProfile: () => profileDir,
				env: {
					...process.env,
					LH_AUTH_FILE: authFile,
					FAKE_ACP_RECORD_EVENTS: "1",
					FAKE_ACP_MODELS_JSON: multiModelsJson,
					FAKE_ACP_EMPTY_SET_CONFIG_RESULT: "1",
				},
			})(
				makeModel("default-model"),
				normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }], tools: [] }),
			),
		);
		const alreadySelectedEmptyDone = alreadySelectedEmptyEvents.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>;
		assert.equal(alreadySelectedEmptyDone.type, "done");
		assert.equal(alreadySelectedEmptyDone.reason, "stop");
	} finally {
		await shutdownAntigravityProcesses();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("cross-process ownership protects a live sibling LearnHarness process's session files during an aborted session/new sweep", async () => {
	const root = makeTempRoot("lh-agy-xproc-");
	const authFile = path.join(root, "auth.json");
	const profileDir = ensureAntigravityProfile({ authFile, env: { ...process.env, LH_AUTH_FILE: authFile } });
	fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });
	const acpDir = path.join(profileDir, "antigravity-acp");

	const childDrivers: ChildProcess[] = [];
	const spawnDriver = (script: string): ChildProcess => {
		const driver = spawn(process.execPath, ["--input-type=module", "--import", "tsx", "-e", script], {
			cwd: process.cwd(),
			env: process.env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		childDrivers.push(driver);
		return driver;
	};

	const waitForFile = async (filePath: string, timeoutMs = 8_000): Promise<boolean> => {
		const deadline = Date.now() + timeoutMs;
		while (!fs.existsSync(filePath) && Date.now() < deadline) {
			await sleep(20);
		}
		return fs.existsSync(filePath);
	};

	try {
		// Case 1: Process B holds an active parked session on shared profileDir; Process A aborts inside session/new.
		// Process A must clean its own aborted session files while NEVER deleting Process B's live session files.
		const procBReadyFile = path.join(root, "proc-b-parked.json");
		const procBScript = `import * as fs from "node:fs";
import { Type } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { toPiAntigravityModel } from ${JSON.stringify(path.resolve("src/agent/antigravity/provider.ts"))};
import { createAntigravityStream } from ${JSON.stringify(path.resolve("src/agent/antigravity/stream.ts"))};

const streamFn = createAntigravityStream({
	isEnabled: () => true,
	isSignedIn: () => true,
	resolveRuntime: () => ({ source: "managed", executablePath: ${JSON.stringify(FAKE_ACP)}, args: ["acp"], version: "1.5.13" }),
	ensureProfile: () => ${JSON.stringify(profileDir)},
	env: {
		...process.env,
		LH_AUTH_FILE: ${JSON.stringify(authFile)},
		FAKE_ACP_SESSION_ID: "proc-b-live-sess",
		FAKE_ACP_STREAM_MODE: "mcp-tool",
		FAKE_ACP_TOOL_NAME: "ask_user_question",
		FAKE_ACP_CREATE_SESSION_FILES: "1",
	},
});
const model = toPiAntigravityModel({
	id: "gemini-3.1-pro",
	name: "Gemini 3.1 Pro",
	reasoning: true,
	supportedThinkingLevels: ["low", "high"],
	thinkingLevelMap: { off: null, minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: null },
	input: ["text", "image"],
	contextWindow: null,
	maxTokens: null,
});
const tool = { name: "ask_user_question", description: "Ask", parameters: Type.Object({ question: Type.String() }) };
for await (const _ev of streamFn(model, normalizeContext({ messages: [{ role: "user", content: "park", timestamp: 1 }], tools: [tool] }), { sessionId: "proc-b-park" })) {}
fs.writeFileSync(${JSON.stringify(procBReadyFile)}, JSON.stringify({ pid: process.pid }));
setInterval(() => {}, 1000);
`;

		// Start Process A FIRST so Process B's session is NOT in Process A's preSessionNewIds snapshot!
		const procAReadyFile = path.join(root, "proc-a-session-new-ready.json");
		const procAChildren: ChildProcess[] = [];
		const abortA = new AbortController();
		const streamA = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			cancelGraceMs: 40,
			spawnProcess: ((cmd: string, args: readonly string[], options: Parameters<typeof spawn>[2]) => {
				const child = spawn(cmd, args, options);
				procAChildren.push(child);
				return child;
			}) as typeof spawn,
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_SESSION_ID: "proc-a-aborted-sess",
				FAKE_ACP_CREATE_SESSION_FILES: "1",
				FAKE_ACP_SESSION_NEW_DELAY_MS: "10000",
				FAKE_ACP_SESSION_NEW_READY_FILE: procAReadyFile,
			},
		})(
			testModel(),
			normalizeContext({ messages: [{ role: "user", content: "Process A stalls", timestamp: 1 }], tools: [] }),
			{ sessionId: "proc-a-abort", signal: abortA.signal },
		);

		assert.equal(await waitForFile(procAReadyFile), true, "Process A must have entered session/new");

		// Now launch independent Process B sharing the same profileDir.
		const driverB = spawnDriver(procBScript);
		let driverBStderr = "";
		driverB.stderr?.on("data", (chunk: Buffer) => {
			driverBStderr += chunk.toString("utf8");
		});
		assert.equal(await waitForFile(procBReadyFile), true, `Process B must park live session. stderr: ${driverBStderr}`);

		const procBDb = path.join(acpDir, "conversations", "proc-b-live-sess.db");
		const procBBrain = path.join(acpDir, "brain", "proc-b-live-sess");
		const procBAnn = path.join(acpDir, "annotations", "proc-b-live-sess.pbtxt");
		const procBMarker = path.join(antigravityActiveSessionsDirPath(profileDir), "proc-b-live-sess.json");
		const procADb = path.join(acpDir, "conversations", "proc-a-aborted-sess.db");
		assert.equal(fs.existsSync(procBDb), true);
		assert.equal(fs.existsSync(procBMarker), true, "Process B must write cross-process active session marker");
		assert.equal(fs.existsSync(procADb), true);

		// Abort Process A before session/new returns and wait for Process A cleanup to finish.
		abortA.abort();
		const eventsA = await collectEvents(streamA);
		assert.equal(eventsA.at(-1)?.type, "error");
		if (procAChildren[0] && procAChildren[0].exitCode === null && procAChildren[0].signalCode === null) {
			await once(procAChildren[0], "close");
		}
		const cleanADeadline = Date.now() + 2_000;
		while (getActiveAntigravityProcessCount() > 0 && Date.now() < cleanADeadline) {
			await sleep(15);
		}
		assert.equal(getActiveAntigravityProcessCount(), 0);

		// Process A MUST have removed its own aborted session files while preserving Process B's live session files!
		assert.equal(fs.existsSync(procADb), false, "Process A must clean up its own aborted session");
		assert.equal(fs.existsSync(procBDb), true, "Process A must NEVER delete Process B's live .db file");
		assert.equal(fs.existsSync(procBBrain), true, "Process A must NEVER delete Process B's live brain dir");
		assert.equal(fs.existsSync(procBAnn), true, "Process A must NEVER delete Process B's live annotation file");
		assert.equal(fs.existsSync(procBMarker), true, "Process B's cross-process active marker must remain intact");

		// Shut down Process B cleanly -> Process B cleans up its own session files and active marker.
		driverB.kill("SIGTERM");
		await once(driverB, "close");
		assert.equal(fs.existsSync(procBDb), false, "Process B must clean up its own .db on shutdown");
		assert.equal(fs.existsSync(procBMarker), false, "Process B must remove its active session marker on shutdown");

		// Case 2: Process C is STILL in-flight inside session/new (no sessionId assigned yet); Process A2 aborts inside session/new.
		// Process A2 sees Process C's live lh-inflight marker and skips/defers snapshot-diff, preserving Process C's in-flight files!
		const procCReadyFile = path.join(root, "proc-c-inflight-ready.json");
		const procCScript = `import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { toPiAntigravityModel } from ${JSON.stringify(path.resolve("src/agent/antigravity/provider.ts"))};
import { createAntigravityStream } from ${JSON.stringify(path.resolve("src/agent/antigravity/stream.ts"))};

const streamFn = createAntigravityStream({
	isEnabled: () => true,
	isSignedIn: () => true,
	resolveRuntime: () => ({ source: "managed", executablePath: ${JSON.stringify(FAKE_ACP)}, args: ["acp"], version: "1.5.13" }),
	ensureProfile: () => ${JSON.stringify(profileDir)},
	env: {
		...process.env,
		LH_AUTH_FILE: ${JSON.stringify(authFile)},
		FAKE_ACP_SESSION_ID: "proc-c-inflight-sess",
		FAKE_ACP_CREATE_SESSION_FILES: "1",
		FAKE_ACP_SESSION_NEW_DELAY_MS: "10000",
		FAKE_ACP_SESSION_NEW_READY_FILE: ${JSON.stringify(procCReadyFile)},
	},
});
const model = toPiAntigravityModel({
	id: "gemini-3.1-pro",
	name: "Gemini 3.1 Pro",
	reasoning: true,
	supportedThinkingLevels: ["low", "high"],
	thinkingLevelMap: { off: null, minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: null },
	input: ["text", "image"],
	contextWindow: null,
	maxTokens: null,
});
for await (const _ev of streamFn(model, normalizeContext({ messages: [{ role: "user", content: "inflight", timestamp: 1 }], tools: [] }), { sessionId: "proc-c-inflight" })) {}
`;
		const procA2ReadyFile = path.join(root, "proc-a2-ready.json");
		const procA2Children: ChildProcess[] = [];
		const abortA2 = new AbortController();
		const streamA2 = createAntigravityStream({
			isEnabled: () => true,
			isSignedIn: () => true,
			resolveRuntime: () => fakeRuntime("1.5.13"),
			ensureProfile: () => profileDir,
			cancelGraceMs: 40,
			spawnProcess: ((cmd: string, args: readonly string[], options: Parameters<typeof spawn>[2]) => {
				const child = spawn(cmd, args, options);
				procA2Children.push(child);
				return child;
			}) as typeof spawn,
			env: {
				...process.env,
				LH_AUTH_FILE: authFile,
				FAKE_ACP_SESSION_ID: "proc-a2-aborted-sess",
				FAKE_ACP_CREATE_SESSION_FILES: "1",
				FAKE_ACP_SESSION_NEW_DELAY_MS: "10000",
				FAKE_ACP_SESSION_NEW_READY_FILE: procA2ReadyFile,
			},
		})(
			testModel(),
			normalizeContext({ messages: [{ role: "user", content: "Process A2 stalls", timestamp: 1 }], tools: [] }),
			{ sessionId: "proc-a2-abort", signal: abortA2.signal },
		);
		assert.equal(await waitForFile(procA2ReadyFile), true);

		const driverC = spawnDriver(procCScript);
		assert.equal(await waitForFile(procCReadyFile), true, "Process C must be stalled inside session/new");

		const procCDb = path.join(acpDir, "conversations", "proc-c-inflight-sess.db");
		assert.equal(fs.existsSync(procCDb), true);
		const inflightFiles = fs.readdirSync(antigravityInFlightDirPath(profileDir));
		assert.ok(
			inflightFiles.some((f) => f.startsWith(`${driverC.pid}-`)),
			`expected live lh-inflight marker for Process C (${driverC.pid}), saw ${JSON.stringify(inflightFiles)}`,
		);

		abortA2.abort();
		await collectEvents(streamA2);
		if (procA2Children[0] && procA2Children[0].exitCode === null && procA2Children[0].signalCode === null) {
			await once(procA2Children[0], "close");
		}
		const cleanA2Deadline = Date.now() + 2_000;
		while (getActiveAntigravityProcessCount() > 0 && Date.now() < cleanA2Deadline) {
			await sleep(15);
		}
		assert.equal(getActiveAntigravityProcessCount(), 0);

		// Process C is still in-flight inside session/new: Process A2 MUST NOT delete Process C's files!
		assert.equal(fs.existsSync(procCDb), true, "Process A2 must defer/skip snapshot-diff while Process C is in-flight");

		driverC.kill("SIGTERM");
		await once(driverC, "close");

		// Case 3: Post-list ownership read & per-candidate pre-delete re-check close the check-then-list race.
		const convDir = path.join(acpDir, "conversations");
		fs.mkdirSync(convDir, { recursive: true });

		// 3a) Sibling creates .db BEFORE listing and registers active marker right AFTER candidate listing (before ownership read).
		const siblingAfterListId = "sibling-registered-after-list";
		const siblingAfterListDb = path.join(convDir, `${siblingAfterListId}.db`);
		const siblingLateCreatedId = "sibling-created-after-list";
		const siblingLateCreatedDb = path.join(convDir, `${siblingLateCreatedId}.db`);
		fs.writeFileSync(siblingAfterListDb, "sqlite");

		sweepUnassignedAntigravitySessionFiles(profileDir, {
			preExistingSessionIds: new Set(),
			allowNewSessionSweep: true,
			onAfterListCandidates: (candidates) => {
				assert.equal(candidates.has(siblingAfterListId), true);
				assert.equal(writeAntigravityActiveSessionMarker(profileDir, siblingAfterListId, "nonce-after-list"), true);
				// Sibling that both creates .db and registers after listing cannot be in candidates at all.
				fs.writeFileSync(siblingLateCreatedDb, "sqlite");
				assert.equal(writeAntigravityActiveSessionMarker(profileDir, siblingLateCreatedId, "nonce-late-create"), true);
			},
		});
		assert.equal(fs.existsSync(siblingAfterListDb), true, "post-list ownership read must protect sibling registered after listing");
		assert.equal(fs.existsSync(siblingLateCreatedDb), true, "list-first order must never sweep sibling created after listing");

		// 3b) Sibling registers lh-active-sessions/<id>.json right BEFORE deletion of its candidate ID.
		const siblingBeforeDeleteId = "sibling-registered-before-delete";
		const siblingBeforeDeleteDb = path.join(convDir, `${siblingBeforeDeleteId}.db`);
		fs.writeFileSync(siblingBeforeDeleteDb, "sqlite");

		sweepUnassignedAntigravitySessionFiles(profileDir, {
			preExistingSessionIds: new Set(),
			allowNewSessionSweep: true,
			onBeforeCandidateDelete: (sid) => {
				if (sid === siblingBeforeDeleteId) {
					assert.equal(writeAntigravityActiveSessionMarker(profileDir, siblingBeforeDeleteId, "nonce-before-del"), true);
				}
			},
		});
		assert.equal(fs.existsSync(siblingBeforeDeleteDb), true, "pre-delete ownership re-check must protect newly registered active session");

		// 3c) Live foreign lh-inflight marker appears right BEFORE candidate deletion -> aborts snapshot-diff.
		const inflightRacedId = "sibling-inflight-before-delete";
		const inflightRacedDb = path.join(convDir, `${inflightRacedId}.db`);
		fs.writeFileSync(inflightRacedDb, "sqlite");

		sweepUnassignedAntigravitySessionFiles(profileDir, {
			preExistingSessionIds: new Set(),
			allowNewSessionSweep: true,
			excludeInFlightNonce: "caller-nonce",
			onBeforeCandidateDelete: (sid) => {
				if (sid === inflightRacedId) {
					assert.equal(writeAntigravityInFlightMarker(profileDir, "foreign-nonce-race"), true);
				}
			},
		});
		assert.equal(fs.existsSync(inflightRacedDb), true, "pre-delete foreign lh-inflight appearance must abort snapshot-diff");
	} finally {
		for (const driver of childDrivers) {
			if (driver.exitCode === null && driver.signalCode === null) {
				driver.kill("SIGKILL");
			}
		}
		await shutdownAntigravityProcesses();
		fs.rmSync(root, { recursive: true, force: true });
	}
});
