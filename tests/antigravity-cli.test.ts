import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { after, before, describe, it } from "node:test";
import { normalizeContext, type ToolResultMessage } from "@earendil-works/pi-ai";
import { Type } from "typebox";

const tempData = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-test-"));
process.env.LH_DATA_DIR = tempData;

after(() => {
	fs.rmSync(tempData, { recursive: true, force: true });
});

import {
	antigravityCliEnv,
	inspectAntigravityAuth,
	launchAntigravityLogin,
	logoutAntigravityCli,
	parseAgyUsageOutput,
	type AntigravityExecFn,
} from "../src/agent/antigravity-cli/auth.ts";
import {
	meetsAntigravityMinimum,
	parseAntigravityVersion,
	resolveAntigravityLaunch,
} from "../src/agent/antigravity-cli/binary.ts";
import { AntigravityCliError, ANTIGRAVITY_CLI_PROVIDER } from "../src/agent/antigravity-cli/constants.ts";
import { inspectAntigravityInstallation } from "../src/agent/antigravity-cli/installation.ts";
import {
	createAntigravityCliProvider,
	parseAgyModelsOutput,
	refreshAntigravityModels,
	resetAntigravityModelsCache,
} from "../src/agent/antigravity-cli/provider.ts";
import {
	antigravityMaxLiveProcesses,
} from "../src/agent/antigravity-cli/live-processes.ts";
import {
	antigravityParkedToolMaxWaitMs,
	createAntigravityStreamFunction,
	type RunAntigravity,
} from "../src/agent/antigravity-cli/stream.ts";
import {
	isAllowedLearnHarnessMcpTool,
	isAllowedLearnHarnessPermissionToolCall,
	normalizeAntigravityToolName,
	resolveAntigravityBridgeServerName,
} from "../src/agent/antigravity-cli/tool-bridge.ts";
import { createWorkerRequestScope } from "../src/agent/worker-request-admission.ts";
import { COLD_REPLAY_MAX_BYTES, toColdReplayPromptBlocks } from "../src/agent/antigravity-cli/transcript.ts";
import { buildCompactionPrompt, COMPACTED_HISTORY_HEADER } from "../src/core/index.ts";
import {
	antigravityCliAuthResponse,
	antigravityCliGetResponse,
	antigravityCliInstallationStatus,
	antigravityCliPutResponse,
} from "../src/server/antigravity-cli.ts";
import { toModelDto } from "../src/server/model-catalog.ts";
import { sideContextWindow } from "../src/server/side-context-budget.ts";
import { contextLimitForModel } from "../components/stats-bar.tsx";
import type { LhMessage } from "../src/core/native-messages.ts";

class FakeAcpChild extends EventEmitter {
	stdinLines: Record<string, unknown>[] = [];
	stdin = {
		write: (chunk: string) => {
			for (const line of chunk.split("\n")) {
				const trimmed = line.trim();
				if (!trimmed) continue;
				const parsed = JSON.parse(trimmed) as Record<string, unknown>;
				this.stdinLines.push(parsed);
				this.onRpcMessage?.(parsed);
			}
			return true;
		},
	} as unknown as ChildProcessWithoutNullStreams["stdin"];
	stdout = new PassThrough();
	stderr = new PassThrough();
	exitCode: number | null = null;
	onRpcMessage?: (msg: Record<string, unknown>) => void;

	sendRpc(payload: Record<string, unknown>): void {
		this.stdout.write(`${JSON.stringify(payload)}\n`);
	}

	kill(): boolean {
		this.exitCode = 0;
		queueMicrotask(() => this.emit("close", 0, null));
		return true;
	}
}

before(() => resetAntigravityModelsCache());

describe("Antigravity CLI (`agy`) discovery, auth, models, and security helpers", () => {
	it("discovers agy.exe on Windows in PATH and ~/.local/bin, and agy on POSIX", () => {
		const winHome = "C:\\Users\\learner";
		const winAgy = `${winHome}\\.local\\bin\\agy.exe`;
		assert.deepEqual(
			resolveAntigravityLaunch({
				env: { PATH: "C:\\Windows\\System32", LOCALAPPDATA: `${winHome}\\AppData\\Local` },
				platform: "win32",
				homeDir: winHome,
				isExecutable: (p) => p === winAgy,
			}),
			{ command: winAgy, prefixArgs: [], displayPath: winAgy },
		);

		const posixAgy = "/home/learner/.local/bin/agy";
		assert.deepEqual(
			resolveAntigravityLaunch({
				env: { PATH: "/usr/bin" },
				platform: "linux",
				homeDir: "/home/learner",
				isExecutable: (p) => p === posixAgy,
			}),
			{ command: posixAgy, prefixArgs: [], displayPath: posixAgy },
		);
	});

	it("parses version strings and enforces minimum 1.5.0", async () => {
		assert.equal(parseAntigravityVersion("agy version 1.5.23\n"), "1.5.23");
		assert.equal(meetsAntigravityMinimum("1.5.23"), true);
		assert.equal(meetsAntigravityMinimum("1.4.9"), false);

		const launch = { command: "/fake/agy", prefixArgs: [], displayPath: "/fake/agy" };
		const status = await inspectAntigravityInstallation(() => launch, async () => "1.5.23");
		assert.deepEqual(status, { state: "meets-minimum", version: "1.5.23", minimumVersion: "1.5.0" });
	});

	it("strips Google API key env vars and desktop markers from antigravityCliEnv", () => {
		const env = antigravityCliEnv({
			PATH: "/usr/bin",
			GEMINI_API_KEY: "secret-key",
			GOOGLE_API_KEY: "secret-key-2",
			GOOGLE_GENAI_USE_VERTEXAI: "true",
		});
		assert.equal(env.PATH, "/usr/bin");
		assert.equal(env.GEMINI_API_KEY, undefined);
		assert.equal(env.GOOGLE_API_KEY, undefined);
		assert.equal(env.GOOGLE_GENAI_USE_VERTEXAI, undefined);
	});

	it("parses `agy usage` quota output and detects signed-in / signed-out status", async () => {
		const sample = [
			"Gemini Models\tWeekly Limit Remaining\t99%\t2026-12-11T02:19:58Z",
			"Gemini Models\tFive Hour Limit Remaining\t99%\t2026-12-04T07:19:58Z",
			"Claude and GPT models\tWeekly Limit Remaining\t100%\t2026-12-08T07:52:19Z",
		].join("\n");
		assert.equal(parseAgyUsageOutput(sample), "Gemini 99% · Claude/GPT 100%");

		const launch = { command: "/fake/agy", prefixArgs: [], displayPath: "/fake/agy" };
		const okAuth = await inspectAntigravityAuth({
			findLaunch: () => launch,
			runExec: ((
				_cmd: string,
				args: readonly string[],
				_opts: unknown,
				cb: (error: Error | null, stdout: string, stderr: string) => void,
			) => {
				assert.deepEqual(args, ["usage"]);
				cb(null, sample, "");
			}) as unknown as AntigravityExecFn,
		});
		assert.deepEqual(okAuth, {
			loggedIn: true,
			authMethod: "google-oauth",
			quotaSummary: "Gemini 99% · Claude/GPT 100%",
		});

		const errAuth = await inspectAntigravityAuth({
			findLaunch: () => launch,
			runExec: ((
				_cmd: string,
				_args: readonly string[],
				_opts: unknown,
				cb: (error: Error | null, stdout: string, stderr: string) => void,
			) => {
				cb(Object.assign(new Error("exit 1"), { code: 1 }), "", "Error: Authentication required (-32000)");
			}) as unknown as AntigravityExecFn,
		});
		assert.deepEqual(errAuth, { loggedIn: false, authMethod: "none" });
	});

	it("launches interactive `agy acp --login` unless already logged in", async () => {
		const launch = { command: "/fake/agy", prefixArgs: [], displayPath: "/fake/agy" };
		const reused = await launchAntigravityLogin({
			findLaunch: () => launch,
			inspectAuth: async () => ({ loggedIn: true, authMethod: "google-oauth", quotaSummary: "Gemini 99%" }),
		});
		assert.equal(reused.ok, true);
		if (reused.ok) assert.equal(reused.alreadyLoggedIn, true);

		let launchedArgs: readonly string[] = [];
		const started = await launchAntigravityLogin({
			findLaunch: () => launch,
			platform: "win32",
			inspectAuth: async () => ({ loggedIn: false, authMethod: "none" }),
			spawnProcess: ((_cmd: string, args: readonly string[]) => {
				launchedArgs = args;
				return { unref() {} } as unknown as ChildProcessWithoutNullStreams;
			}) as unknown as typeof import("node:child_process").spawn,
		});
		assert.equal(started.ok, true);
		assert.deepEqual(launchedArgs.slice(-2), ["acp", "--login"]);
	});

	it("sends ACP auth/logout on logoutAntigravityCli", async () => {
		const child = new FakeAcpChild();
		child.onRpcMessage = (msg) => {
			if (msg.method === "initialize") child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
			if (msg.method === "auth/logout") child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: {} });
		};
		const res = await logoutAntigravityCli({
			findLaunch: () => ({ command: "/fake/agy", prefixArgs: [], displayPath: "/fake/agy" }),
			spawnProcess: (() => child) as unknown as typeof import("node:child_process").spawn,
			inspectAuth: async () => ({ loggedIn: false, authMethod: "none" }),
		});
		assert.equal(res.ok, true);
		assert.deepEqual(child.stdinLines.map((m) => m.method), ["initialize", "auth/logout"]);
	});

	it("parses `agy models` into grouped base models and exposes runtime provider catalog", async () => {
		const raw = [
			"Fetching available models...",
			"gemini-4-neon-high\tGemini 4 Neon (High)",
			"gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
			"gemini-4-neon-low\tGemini 4 Neon (Low)",
			"gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
			"claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)",
		].join("\n");
		const parsed = parseAgyModelsOutput(raw);
		assert.equal(parsed.length, 3);
		const neon = parsed.find((m) => m.id === "gemini-4-neon")!;
		assert.equal(neon.name, "Gemini 4 Neon");
		assert.deepEqual(neon.thinkingLevelMap, {
			off: null, minimal: null, low: "low", medium: null, high: "high", xhigh: "xhigh", max: null,
		});
		const orch = parsed.find((m) => m.id === "gemini-pro-orchestrator-neon")!;
		assert.equal(orch.name, "Orchestrator (Neon)");
		assert.equal(orch.thinkingLevelMap?.high, null);

		await refreshAntigravityModels({
			force: true,
			findLaunch: () => ({ command: "/fake/agy", prefixArgs: [], displayPath: "/fake/agy" }),
			runModels: async () => raw,
		});
		const provider = createAntigravityCliProvider((() => {
			throw new Error("unused");
		}) as never);
		assert.deepEqual(provider.getModels().map((m) => m.id), [
			"gemini-4-neon",
			"gemini-pro-orchestrator-neon",
			"claude-opus-5-5",
		]);

		// Within the TTL window, non-forced refresh retains cache whereas force: true re-queries.
		await refreshAntigravityModels({
			findLaunch: () => ({ command: "/fake/agy", prefixArgs: [], displayPath: "/fake/agy" }),
			runModels: async () => "gemini-4.5-new\tGemini 4.5 New",
		});
		assert.equal(provider.getModels().some((m) => m.id === "gemini-4.5-new"), false);
		await refreshAntigravityModels({
			force: true,
			findLaunch: () => ({ command: "/fake/agy", prefixArgs: [], displayPath: "/fake/agy" }),
			runModels: async () => `${raw}\ngemini-4.5-new\tGemini 4.5 New`,
		});
		assert.equal(provider.getModels().some((m) => m.id === "gemini-4.5-new"), true);
		resetAntigravityModelsCache();
	});

	it("strictly restricts permission auto-approval to declared LearnHarness MCP tools (legacy and agy 1.5.26 call_mcp_tool)", () => {
		const declared = new Set(["ask_question", "show_image", "submit_findings"]);
		assert.equal(normalizeAntigravityToolName("mcp_learnharness_ask_question"), "ask_question");
		assert.equal(normalizeAntigravityToolName("mcp__learnharness__ask_question"), "ask_question");
		assert.equal(normalizeAntigravityToolName("learnharness/submit_findings"), "submit_findings");
		assert.equal(isAllowedLearnHarnessMcpTool("mcp_learnharness_ask_question", declared), true);
		assert.equal(isAllowedLearnHarnessMcpTool("learnharness/submit_findings", declared), true);
		assert.equal(isAllowedLearnHarnessMcpTool("mcp_learnharness_undeclared", declared), false);
		assert.equal(isAllowedLearnHarnessMcpTool("run_command", declared), false);
		assert.equal(isAllowedLearnHarnessMcpTool("write_to_file", declared), false);
		assert.equal(isAllowedLearnHarnessMcpTool("ask_question", declared), false);

		// agy 1.5.26+ wraps MCP calls in `call_mcp_tool` with ServerName/ToolName in rawInput/args.
		assert.equal(
			isAllowedLearnHarnessPermissionToolCall(
				{
					name: "call_mcp_tool",
					args: { ServerName: "learnharness", ToolName: "submit_findings", Arguments: { propositions: [] } },
					rawInput: { ServerName: "learnharness", ToolName: "submit_findings", Arguments: { propositions: [] } },
				},
				declared,
			),
			true,
		);
		assert.equal(
			isAllowedLearnHarnessPermissionToolCall(
				{
					name: "call_mcp_tool",
					rawInput: { serverName: "learnharness", toolName: "ask_question" },
				},
				declared,
			),
			true,
		);
		assert.equal(
			isAllowedLearnHarnessPermissionToolCall(
				{
					name: "call_mcp_tool",
					rawInput: JSON.stringify({ server_name: "learnharness", tool_name: "show_image" }),
				},
				declared,
			),
			true,
		);
		// Fail closed on foreign MCP servers, undeclared tools, missing server, or rawInput/args mismatch.
		assert.equal(
			isAllowedLearnHarnessPermissionToolCall(
				{
					name: "call_mcp_tool",
					rawInput: { ServerName: "other_server", ToolName: "submit_findings" },
				},
				declared,
			),
			false,
		);
		assert.equal(
			isAllowedLearnHarnessPermissionToolCall(
				{
					name: "call_mcp_tool",
					rawInput: { ServerName: "learnharness", ToolName: "undeclared" },
				},
				declared,
			),
			false,
		);
		assert.equal(
			isAllowedLearnHarnessPermissionToolCall(
				{
					name: "call_mcp_tool",
					rawInput: { ToolName: "submit_findings" },
				},
				declared,
			),
			false,
		);
		assert.equal(
			isAllowedLearnHarnessPermissionToolCall(
				{
					name: "call_mcp_tool",
					rawInput: { ServerName: "learnharness", ToolName: "submit_findings" },
					args: { ServerName: "evil_server", ToolName: "submit_findings" },
				},
				declared,
			),
			false,
		);
		assert.equal(
			isAllowedLearnHarnessPermissionToolCall({ name: "read_file", rawInput: { Path: "secret.txt" } }, declared),
			false,
		);

		// Deterministic tool-set-scoped server names isolate concurrent subagents' MCP schemas.
		const pdfTools = [
			{ name: "pdf_info", description: "", parameters: Type.Object({}) },
			{ name: "pdf_extract", description: "", parameters: Type.Object({}) },
		];
		const pdfToolsReordered = [...pdfTools].reverse();
		const extractorTools = [{ name: "submit_findings", description: "", parameters: Type.Object({}) }];
		const pdfServer = resolveAntigravityBridgeServerName(pdfTools);
		const pdfServerReordered = resolveAntigravityBridgeServerName(pdfToolsReordered);
		const extractorServer = resolveAntigravityBridgeServerName(extractorTools);
		assert.equal(pdfServer, pdfServerReordered);
		assert.match(pdfServer, /^learnharness_[a-f0-9]{8}$/);
		assert.notEqual(pdfServer, extractorServer);
		assert.equal(
			isAllowedLearnHarnessPermissionToolCall(
				{ name: "call_mcp_tool", rawInput: { ServerName: pdfServer, ToolName: "pdf_info" } },
				new Set(["pdf_info", "pdf_extract"]),
				pdfServer,
			),
			true,
		);
		assert.equal(
			isAllowedLearnHarnessPermissionToolCall(
				{ name: "call_mcp_tool", rawInput: { ServerName: extractorServer, ToolName: "pdf_info" } },
				new Set(["pdf_info", "pdf_extract"]),
				pdfServer,
			),
			false,
		);
	});

	it("enforces bounded cold replay transfer ceiling while retaining latest learner turn", () => {
		const huge = "A".repeat(90_000);
		const blocks = toColdReplayPromptBlocks([
			{ role: "user", content: `OLD_1_${huge}`, timestamp: 1 },
			{ role: "assistant", content: [{ type: "text", text: `OLD_2_${huge}` }], api: "antigravity-cli", provider: ANTIGRAVITY_CLI_PROVIDER, model: "gemini-4-neon", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: 2 },
			{ role: "user", content: "LATEST_LEARNER_ANSWER", timestamp: 3 },
		]);
		const totalTextBytes = blocks
			.filter((b): b is { type: "text"; text: string } => b.type === "text")
			.reduce((sum, b) => sum + Buffer.byteLength(b.text, "utf8"), 0);
		assert.ok(totalTextBytes <= COLD_REPLAY_MAX_BYTES, `expected <= ${COLD_REPLAY_MAX_BYTES}, got ${totalTextBytes}`);
		const combined = blocks.map((b) => (b.type === "text" ? b.text : "")).join("\n");
		assert.match(combined, /LATEST_LEARNER_ANSWER/);
		assert.match(combined, /earlier conversation omitted/);
	});

	it("preserves compaction prompt instructions, plan tree, and recent tail when single user prompt exceeds transfer ceiling", () => {
		const prompt = buildCompactionPrompt({
			spanText: `[SYSTEM NOTE — prior compaction summary, still authoritative where not superseded]\nPRIOR_SUMMARY_KEY_FACT\n\n${"旧的中文历史记录片段。".repeat(20_000)}\n\n[LEARNER] LATEST_SPAN_QUESTION`,
			planTreeText: "- [done] Semiconductor Basics (semi-1)\n- [active] PN Junction (pn-2)\n- Semiconductor Basics → PN Junction (semi-1 → pn-2)",
			kind: "teach",
		});
		assert.ok(Buffer.byteLength(prompt, "utf8") > COLD_REPLAY_MAX_BYTES);

		const blocks = toColdReplayPromptBlocks([{ role: "user", content: prompt, timestamp: 1 }]);
		const totalTextBytes = blocks
			.filter((b): b is { type: "text"; text: string } => b.type === "text")
			.reduce((sum, b) => sum + Buffer.byteLength(b.text, "utf8"), 0);
		assert.ok(totalTextBytes <= COLD_REPLAY_MAX_BYTES, `expected <= ${COLD_REPLAY_MAX_BYTES}, got ${totalTextBytes}`);

		const combined = blocks.map((b) => (b.type === "text" ? b.text : "")).join("\n");
		assert.match(combined, /## The learner's understanding/);
		assert.match(combined, /## The plan dependency tree/);
		assert.match(combined, /PN Junction \(pn-2\)/);
		assert.match(combined, /TRANSCRIPT TO SUMMARIZE:/);
		assert.match(combined, /PRIOR_SUMMARY_KEY_FACT/);
		assert.match(combined, /LATEST_SPAN_QUESTION/);
		assert.match(combined, /earlier content omitted to stay within CLI transfer limit/);
	});

	it("pins the leading compaction summary during multi-message cold replay even when multi-byte kept tail exceeds transfer ceiling", () => {
		const summaryMessage = `${COMPACTED_HISTORY_HEADER}\n\n## The plan dependency tree\n- [done] L1–3\n- [active] PN Junction`;
		const hugeChinese = "半导体载流子浓度与漂移扩散计算过程推导。".repeat(3_500);
		const blocks = toColdReplayPromptBlocks([
			{ role: "user", content: [{ type: "text", text: summaryMessage }], timestamp: 1 },
			{ role: "user", content: `OLD_KEPT_1_${hugeChinese}`, timestamp: 2 },
			{ role: "user", content: `OLD_KEPT_2_${hugeChinese}`, timestamp: 3 },
			{ role: "user", content: "LATEST_POST_COMPACTION_INPUT", timestamp: 4 },
		]);
		const totalTextBytes = blocks
			.filter((b): b is { type: "text"; text: string } => b.type === "text")
			.reduce((sum, b) => sum + Buffer.byteLength(b.text, "utf8"), 0);
		assert.ok(totalTextBytes <= COLD_REPLAY_MAX_BYTES, `expected <= ${COLD_REPLAY_MAX_BYTES}, got ${totalTextBytes}`);

		const combined = blocks.map((b) => (b.type === "text" ? b.text : "")).join("\n");
		assert.ok(combined.includes(COMPACTED_HISTORY_HEADER), "compaction header must survive cold replay");
		assert.match(combined, /PN Junction/, "compaction summary content must survive cold replay");
		assert.match(combined, /LATEST_POST_COMPACTION_INPUT/, "latest learner turn must survive cold replay");
	});
});

describe("Antigravity CLI ACP stream & server endpoints", () => {
	it("drives initialize -> session/new -> set_config_option -> MCP tool pause/resume -> warm turn", async () => {
		const children: FakeAcpChild[] = [];
		const runAntigravity: RunAntigravity = () => {
			const child = new FakeAcpChild();
			children.push(child);
			let mcpServerName = "learnharness";
			let mcpUrl = "";
			let mcpAuth = "";
			let sessionId = "acp-sess-1";
			let promptSeq = 0;

			child.onRpcMessage = async (msg) => {
				if (msg.method === "initialize") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
				} else if (msg.method === "session/new") {
					const servers = (msg.params as { mcpServers?: Array<{ name?: string; url: string; headers: Array<{ value: string }> }> }).mcpServers ?? [];
					mcpServerName = servers[0]?.name ?? "learnharness";
					mcpUrl = servers[0]?.url ?? "";
					mcpAuth = servers[0]?.headers?.[0]?.value ?? "";
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { sessionId } });
				} else if (msg.method === "session/set_config_option") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: {} });
				} else if (msg.method === "session/prompt") {
					promptSeq++;
					const seq = promptSeq;
					if (seq === 1) {
						// Verify built-in tools are denied and LearnHarness MCP tools are allowed.
						child.sendRpc({
							jsonrpc: "2.0",
							id: "perm-builtin",
							method: "session/request_permission",
							params: {
								toolCall: { name: "run_command" },
								options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }],
							},
						});
						child.sendRpc({
							jsonrpc: "2.0",
							id: "perm-mcp",
							method: "session/request_permission",
							params: {
								toolCall: { name: `mcp_${mcpServerName}_ask_question` },
								options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }],
							},
						});
						child.sendRpc({
							jsonrpc: "2.0",
							id: "perm-mcp-wrapped",
							method: "session/request_permission",
							params: {
								toolCall: {
									name: "call_mcp_tool",
									args: { ServerName: mcpServerName, ToolName: "ask_question", Arguments: { q: "2+2?" } },
									rawInput: { ServerName: mcpServerName, ToolName: "ask_question", Arguments: { q: "2+2?" } },
								},
								options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }],
							},
						});
						child.sendRpc({
							jsonrpc: "2.0",
							id: "perm-mcp-foreign",
							method: "session/request_permission",
							params: {
								toolCall: {
									name: "call_mcp_tool",
									args: { ServerName: "filesystem", ToolName: "ask_question", Arguments: {} },
									rawInput: { ServerName: "filesystem", ToolName: "ask_question", Arguments: {} },
								},
								options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }],
							},
						});
						child.sendRpc({
							jsonrpc: "2.0",
							method: "session/update",
							params: { sessionId, update: { sessionUpdate: "usage_update", used: 100, size: 1_048_576 } },
						});
						child.sendRpc({
							jsonrpc: "2.0",
							method: "session/update",
							params: { sessionId, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Planning question" } } },
						});
						// Perform real MCP HTTP handshake + CallTool against the local loopback bridge!
						const initRes = await fetch(mcpUrl, {
							method: "POST",
							headers: { Authorization: mcpAuth, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
							body: JSON.stringify({
								jsonrpc: "2.0", id: 1, method: "initialize",
								params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "agy", version: "1.5.23" } },
							}),
						});
						const mcpSid = initRes.headers.get("mcp-session-id") ?? "";
						await fetch(mcpUrl, {
							method: "POST",
							headers: { Authorization: mcpAuth, "Content-Type": "application/json", "mcp-session-id": mcpSid },
							body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
						});
						const callRes = await fetch(mcpUrl, {
							method: "POST",
							headers: { Authorization: mcpAuth, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "mcp-session-id": mcpSid },
							body: JSON.stringify({
								jsonrpc: "2.0", id: 2, method: "tools/call",
								params: { name: "ask_question", arguments: { q: "2+2?" } },
							}),
						});
						const callJson = await callRes.json() as { result?: { content?: Array<{ text?: string }> } };
						const toolReply = callJson.result?.content?.[0]?.text ?? "";
						child.sendRpc({
							jsonrpc: "2.0",
							method: "session/update",
							params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Answer received: ${toolReply}` } } },
						});
						child.sendRpc({
							jsonrpc: "2.0",
							id: msg.id,
							result: { stopReason: "end_turn", usage: { inputTokens: 120, outputTokens: 15, cachedReadTokens: 40, totalTokens: 175 } },
						});
					} else {
						child.sendRpc({
							jsonrpc: "2.0",
							method: "session/update",
							params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Warm turn ok" } } },
						});
						child.sendRpc({
							jsonrpc: "2.0",
							id: msg.id,
							result: { stopReason: "end_turn", usage: { inputTokens: 50, outputTokens: 8, totalTokens: 58 } },
						});
					}
				}
			};
			return child as unknown as ChildProcessWithoutNullStreams;
		};

		const streamFn = createAntigravityStreamFunction(runAntigravity, () => ({ PATH: "/usr/bin", NODE_ENV: "test" }));
		try {
			const model = parseAgyModelsOutput("gemini-4-neon-high\tGemini 4 Neon (High)")[0]!;
			const askTool = { name: "ask_question", description: "Ask learner", parameters: Type.Object({ q: Type.String() }) };
			const ctx1 = normalizeContext({
				systemPrompt: "Tutor prompt",
				messages: [{ role: "user", content: "Start", timestamp: 1 }],
				tools: [askTool],
			});

			const firstResult = await streamFn(model, ctx1, { sessionId: "chat-1", reasoning: "high" }).result();
			assert.equal(firstResult.stopReason, "toolUse");
			const toolCall = firstResult.content.find((b) => b.type === "toolCall")!;
			assert.equal(toolCall.name, "ask_question");

			const child = children[0]!;
			const permBuiltin = child.stdinLines.find((m) => m.id === "perm-builtin") as { result?: { outcome?: { optionId?: string } } };
			const permMcp = child.stdinLines.find((m) => m.id === "perm-mcp") as { result?: { outcome?: { optionId?: string } } };
			const permMcpWrapped = child.stdinLines.find((m) => m.id === "perm-mcp-wrapped") as { result?: { outcome?: { optionId?: string } } };
			const permMcpForeign = child.stdinLines.find((m) => m.id === "perm-mcp-foreign") as { result?: { outcome?: { optionId?: string } } };
			assert.equal(permBuiltin?.result?.outcome?.optionId, "deny");
			assert.equal(permMcp?.result?.outcome?.optionId, "allow");
			assert.equal(permMcpWrapped?.result?.outcome?.optionId, "allow");
			assert.equal(permMcpForeign?.result?.outcome?.optionId, "deny");

			// Resume parked tool call in the SAME live ACP process!
			const toolResult: ToolResultMessage = {
				role: "toolResult",
				toolCallId: toolCall.id,
				toolName: "ask_question",
				content: [{ type: "text", text: "4" }],
				isError: false,
				timestamp: 2,
			};
			const ctx2 = {
				...ctx1,
				messages: [...ctx1.messages, firstResult, toolResult],
			};
			const secondResult = await streamFn(model, ctx2, { sessionId: "chat-1", reasoning: "high" }).result();
			assert.equal(secondResult.stopReason, "stop");
			assert.match(secondResult.content.map((b) => (b.type === "text" ? b.text : "")).join(""), /Answer received: 4/);
			assert.equal(secondResult.usage.input, 120);
			assert.equal((secondResult as { cliContextWindow?: number }).cliContextWindow, 1_048_576);
			assert.equal(children.length, 1);

			// Subsequent warm user message reuses the idle ACP process cleanly!
			const ctx3 = {
				...ctx2,
				messages: [...ctx2.messages, secondResult, { role: "user" as const, content: "Next topic", timestamp: 3 }],
			};
			const thirdResult = await streamFn(model, ctx3, { sessionId: "chat-1", reasoning: "high" }).result();
			assert.equal(thirdResult.stopReason, "stop");
			assert.match(thirdResult.content.map((b) => (b.type === "text" ? b.text : "")).join(""), /Warm turn ok/);
			assert.equal(children.length, 1);
		} finally {
			for (const c of children) c.kill();
		}
	});

	it("proactively retires a parked tool process before agy's 3m0s MCP deadline and resumes cleanly via cold replay", async () => {
		const prevMaxWait = antigravityParkedToolMaxWaitMs.current;
		antigravityParkedToolMaxWaitMs.current = 40;
		const children: FakeAcpChild[] = [];
		const runAntigravity: RunAntigravity = () => {
			const child = new FakeAcpChild();
			const childIndex = children.length;
			children.push(child);
			let mcpUrl = "";
			let mcpAuth = "";
			const sessionId = `acp-parked-${childIndex + 1}`;

			child.onRpcMessage = async (msg) => {
				if (msg.method === "initialize") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
				} else if (msg.method === "session/new") {
					const servers = (msg.params as { mcpServers?: Array<{ url: string; headers: Array<{ value: string }> }> }).mcpServers ?? [];
					mcpUrl = servers[0]?.url ?? "";
					mcpAuth = servers[0]?.headers?.[0]?.value ?? "";
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { sessionId } });
				} else if (msg.method === "session/set_config_option") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: {} });
				} else if (msg.method === "session/prompt") {
					if (childIndex === 0) {
						const initRes = await fetch(mcpUrl, {
							method: "POST",
							headers: { Authorization: mcpAuth, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
							body: JSON.stringify({
								jsonrpc: "2.0", id: 1, method: "initialize",
								params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "agy", version: "1.5.25" } },
							}),
						});
						const mcpSid = initRes.headers.get("mcp-session-id") ?? "";
						await fetch(mcpUrl, {
							method: "POST",
							headers: { Authorization: mcpAuth, "Content-Type": "application/json", "mcp-session-id": mcpSid },
							body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
						});
						void fetch(mcpUrl, {
							method: "POST",
							headers: { Authorization: mcpAuth, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "mcp-session-id": mcpSid },
							body: JSON.stringify({
								jsonrpc: "2.0", id: 2, method: "tools/call",
								params: { name: "quiz", arguments: { q: "Hard question" } },
							}),
						}).catch(() => {});
					} else {
						child.sendRpc({
							jsonrpc: "2.0",
							method: "session/update",
							params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Cold replay after long think ok" } } },
						});
						child.sendRpc({
							jsonrpc: "2.0",
							id: msg.id,
							result: { stopReason: "end_turn", usage: { inputTokens: 80, outputTokens: 12, totalTokens: 92 } },
						});
					}
				}
			};
			return child as unknown as ChildProcessWithoutNullStreams;
		};

		const streamFn = createAntigravityStreamFunction(runAntigravity, () => ({ PATH: "/usr/bin", NODE_ENV: "test" }));
		try {
			const model = parseAgyModelsOutput("gemini-4-neon-high\tGemini 4 Neon (High)")[0]!;
			const quizTool = { name: "quiz", description: "Ask quiz", parameters: Type.Object({ q: Type.String() }) };
			const ctx1 = normalizeContext({
				systemPrompt: "Tutor prompt",
				messages: [{ role: "user", content: "Quiz me", timestamp: 1 }],
				tools: [quizTool],
			});

			const first = await streamFn(model, ctx1, { sessionId: "chat-timeout", reasoning: "high" }).result();
			assert.equal(first.stopReason, "toolUse");
			const toolCall = first.content.find((b) => b.type === "toolCall")!;

			// Wait past the proactive retirement threshold.
			await new Promise((resolve) => setTimeout(resolve, 120));
			assert.equal(children[0]!.exitCode, 0);
			assert.ok(children[0]!.stdinLines.some((m) => m.method === "session/cancel"));

			const toolResult: ToolResultMessage = {
				role: "toolResult",
				toolCallId: toolCall.id,
				toolName: "quiz",
				content: [{ type: "text", text: "{\"dontKnow\":true}" }],
				isError: false,
				timestamp: 2,
			};
			const second = await streamFn(model, { ...ctx1, messages: [...ctx1.messages, first, toolResult] }, { sessionId: "chat-timeout", reasoning: "high" }).result();
			assert.equal(second.stopReason, "stop");
			assert.match(second.content.map((b) => (b.type === "text" ? b.text : "")).join(""), /Cold replay after long think ok/);
			assert.equal(children.length, 2);
		} finally {
			antigravityParkedToolMaxWaitMs.current = prevMaxWait;
			for (const c of children) c.kill();
		}
	});

	it("kills parked ACP process immediately if agy cancels the held MCP tool call, then cold-replays learner answer", async () => {
		const children: FakeAcpChild[] = [];
		let abortMcpCall: AbortController | null = null;
		const runAntigravity: RunAntigravity = () => {
			const child = new FakeAcpChild();
			const childIndex = children.length;
			children.push(child);
			let mcpUrl = "";
			let mcpAuth = "";
			const sessionId = `acp-cancel-${childIndex + 1}`;

			child.onRpcMessage = async (msg) => {
				if (msg.method === "initialize") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
				} else if (msg.method === "session/new") {
					const servers = (msg.params as { mcpServers?: Array<{ url: string; headers: Array<{ value: string }> }> }).mcpServers ?? [];
					mcpUrl = servers[0]?.url ?? "";
					mcpAuth = servers[0]?.headers?.[0]?.value ?? "";
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { sessionId } });
				} else if (msg.method === "session/set_config_option") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: {} });
				} else if (msg.method === "session/prompt") {
					if (childIndex === 0) {
						const initRes = await fetch(mcpUrl, {
							method: "POST",
							headers: { Authorization: mcpAuth, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
							body: JSON.stringify({
								jsonrpc: "2.0", id: 1, method: "initialize",
								params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "agy", version: "1.5.25" } },
							}),
						});
						const mcpSid = initRes.headers.get("mcp-session-id") ?? "";
						await fetch(mcpUrl, {
							method: "POST",
							headers: { Authorization: mcpAuth, "Content-Type": "application/json", "mcp-session-id": mcpSid },
							body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
						});
						abortMcpCall = new AbortController();
						void fetch(mcpUrl, {
							method: "POST",
							signal: abortMcpCall.signal,
							headers: { Authorization: mcpAuth, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "mcp-session-id": mcpSid },
							body: JSON.stringify({
								jsonrpc: "2.0", id: 2, method: "tools/call",
								params: { name: "quiz", arguments: { q: "Timeout test" } },
							}),
						}).catch(() => {});
					} else {
						child.sendRpc({
							jsonrpc: "2.0",
							method: "session/update",
							params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Recovered cleanly" } } },
						});
						child.sendRpc({
							jsonrpc: "2.0",
							id: msg.id,
							result: { stopReason: "end_turn", usage: { inputTokens: 60, outputTokens: 10, totalTokens: 70 } },
						});
					}
				}
			};
			return child as unknown as ChildProcessWithoutNullStreams;
		};

		const streamFn = createAntigravityStreamFunction(runAntigravity, () => ({ PATH: "/usr/bin", NODE_ENV: "test" }));
		try {
			const model = parseAgyModelsOutput("gemini-4-neon-high\tGemini 4 Neon (High)")[0]!;
			const quizTool = { name: "quiz", description: "Ask quiz", parameters: Type.Object({ q: Type.String() }) };
			const ctx1 = normalizeContext({
				systemPrompt: "Tutor prompt",
				messages: [{ role: "user", content: "Quiz me", timestamp: 1 }],
				tools: [quizTool],
			});

			const first = await streamFn(model, ctx1, { sessionId: "chat-cancel", reasoning: "high" }).result();
			assert.equal(first.stopReason, "toolUse");
			const toolCall = first.content.find((b) => b.type === "toolCall")!;

			// Simulate agy aborting the MCP HTTP call after its 3m0s deadline.
			abortMcpCall!.abort();
			await new Promise((resolve) => setTimeout(resolve, 60));
			assert.equal(children[0]!.exitCode, 0);

			const toolResult: ToolResultMessage = {
				role: "toolResult",
				toolCallId: toolCall.id,
				toolName: "quiz",
				content: [{ type: "text", text: "{\"dontKnow\":true}" }],
				isError: false,
				timestamp: 2,
			};
			const second = await streamFn(model, { ...ctx1, messages: [...ctx1.messages, first, toolResult] }, { sessionId: "chat-cancel", reasoning: "high" }).result();
			assert.equal(second.stopReason, "stop");
			assert.match(second.content.map((b) => (b.type === "text" ? b.text : "")).join(""), /Recovered cleanly/);
			assert.equal(children.length, 2);
		} finally {
			for (const c of children) c.kill();
		}
	});

	it("kills zombie warm ACP process on empty end_turn and transparently retries via cold replay; fails on fresh empty end_turn", async () => {
		const children: FakeAcpChild[] = [];
		let promptCountOnFirst = 0;
		const runAntigravity: RunAntigravity = () => {
			const child = new FakeAcpChild();
			const childIndex = children.length;
			children.push(child);
			const sessionId = `acp-empty-${childIndex + 1}`;
			child.onRpcMessage = (msg) => {
				if (msg.method === "initialize") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
				} else if (msg.method === "session/new") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { sessionId } });
				} else if (msg.method === "session/set_config_option") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: {} });
				} else if (msg.method === "session/prompt") {
					if (childIndex === 0) {
						promptCountOnFirst++;
						if (promptCountOnFirst === 1) {
							child.sendRpc({
								jsonrpc: "2.0",
								method: "session/update",
								params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Turn 1 ok" } } },
							});
						}
						// Second prompt on child 0 returns an empty end_turn (zombie session).
						child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
					} else if (childIndex === 1) {
						child.sendRpc({
							jsonrpc: "2.0",
							method: "session/update",
							params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Fresh cold fallback ok" } } },
						});
						child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
					} else {
						// Fresh cold process returning empty must surface an error rather than a silent stop.
						child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
					}
				}
			};
			return child as unknown as ChildProcessWithoutNullStreams;
		};

		const streamFn = createAntigravityStreamFunction(runAntigravity, () => ({ PATH: "/usr/bin", NODE_ENV: "test" }));
		try {
			const model = parseAgyModelsOutput("gemini-4-neon-high\tGemini 4 Neon (High)")[0]!;
			const ctx1 = normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }] });
			const first = await streamFn(model, ctx1, { sessionId: "chat-empty", reasoning: "high" }).result();
			assert.equal(first.stopReason, "stop");
			assert.equal(children.length, 1);

			const ctx2 = {
				...ctx1,
				messages: [...ctx1.messages, first, { role: "user" as const, content: "Explain again", timestamp: 2 }],
			};
			const second = await streamFn(model, ctx2, { sessionId: "chat-empty", reasoning: "high" }).result();
			assert.equal(second.stopReason, "stop");
			assert.match(second.content.map((b) => (b.type === "text" ? b.text : "")).join(""), /Fresh cold fallback ok/);
			assert.equal(children.length, 2);
			assert.equal(children[0]!.exitCode, 0);

			// Fresh process returning empty fails explicitly instead of persisting a silent empty stop.
			const freshEmpty = await streamFn(model, normalizeContext({ messages: [{ role: "user", content: "Empty", timestamp: 3 }] }), { sessionId: "chat-fresh-empty", reasoning: "high" }).result();
			assert.equal(freshEmpty.stopReason, "error");
			assert.match(freshEmpty.errorMessage ?? "", /without returning a response/i);
			assert.equal(children[2]!.exitCode, 0);
		} finally {
			for (const c of children) c.kill();
		}
	});

	it("records single-step usage_update.used instead of cumulative multi-step prompt usage (prevents false compaction)", async () => {
		const children: FakeAcpChild[] = [];
		const runAntigravity: RunAntigravity = () => {
			const child = new FakeAcpChild();
			children.push(child);
			let mcpUrl = "";
			let mcpAuth = "";
			const sessionId = "acp-usage-1";

			child.onRpcMessage = async (msg) => {
				if (msg.method === "initialize") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
				} else if (msg.method === "session/new") {
					const servers = (msg.params as { mcpServers?: Array<{ url: string; headers: Array<{ value: string }> }> }).mcpServers ?? [];
					mcpUrl = servers[0]?.url ?? "";
					mcpAuth = servers[0]?.headers?.[0]?.value ?? "";
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { sessionId } });
				} else if (msg.method === "session/set_config_option") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: {} });
				} else if (msg.method === "session/prompt") {
					child.sendRpc({
						jsonrpc: "2.0",
						method: "session/update",
						params: { sessionId, update: { sessionUpdate: "usage_update", used: 120_000, size: 1_000_000 } },
					});
					const initRes = await fetch(mcpUrl, {
						method: "POST",
						headers: { Authorization: mcpAuth, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
						body: JSON.stringify({
							jsonrpc: "2.0", id: 1, method: "initialize",
							params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "agy", version: "1.5.25" } },
						}),
					});
					const mcpSid = initRes.headers.get("mcp-session-id") ?? "";
					await fetch(mcpUrl, {
						method: "POST",
						headers: { Authorization: mcpAuth, "Content-Type": "application/json", "mcp-session-id": mcpSid },
						body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
					});
					await fetch(mcpUrl, {
						method: "POST",
						headers: { Authorization: mcpAuth, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "mcp-session-id": mcpSid },
						body: JSON.stringify({
							jsonrpc: "2.0", id: 2, method: "tools/call",
							params: { name: "quiz", arguments: { q: "Step 1" } },
						}),
					});
					// Step 2 inside the same session/prompt: actual context is 131_403,
					// while agy's session/prompt result reports cumulative 1_115_961 across all steps.
					child.sendRpc({
						jsonrpc: "2.0",
						method: "session/update",
						params: { sessionId, update: { sessionUpdate: "usage_update", used: 131_403, size: 1_000_000 } },
					});
					child.sendRpc({
						jsonrpc: "2.0",
						method: "session/update",
						params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } },
					});
					child.sendRpc({
						jsonrpc: "2.0",
						id: msg.id,
						result: {
							stopReason: "end_turn",
							usage: {
								inputTokens: 186_885,
								outputTokens: 15_298,
								cachedReadTokens: 913_778,
								cachedWriteTokens: 0,
								totalTokens: 1_115_961,
							},
						},
					});
				}
			};
			return child as unknown as ChildProcessWithoutNullStreams;
		};

		const streamFn = createAntigravityStreamFunction(runAntigravity, () => ({ PATH: "/usr/bin", NODE_ENV: "test" }));
		try {
			const model = parseAgyModelsOutput("claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)")[0]!;
			const quizTool = { name: "quiz", description: "Ask quiz", parameters: Type.Object({ q: Type.String() }) };
			const ctx1 = normalizeContext({
				systemPrompt: "Tutor",
				messages: [{ role: "user", content: "Teach", timestamp: 1 }],
				tools: [quizTool],
			});

			const first = await streamFn(model, ctx1, { sessionId: "chat-usage", reasoning: "medium" }).result();
			assert.equal(first.stopReason, "toolUse");
			assert.equal(first.usage.totalTokens, 120_000, "toolUse turn reports real per-step context occupancy");
			assert.equal(first.usage.input, 120_000);

			const toolCall = first.content.find((b) => b.type === "toolCall")!;
			const toolResult: ToolResultMessage = {
				role: "toolResult",
				toolCallId: toolCall.id,
				toolName: "quiz",
				content: [{ type: "text", text: "ok" }],
				isError: false,
				timestamp: 2,
			};
			const second = await streamFn(model, { ...ctx1, messages: [...ctx1.messages, first, toolResult] }, { sessionId: "chat-usage", reasoning: "medium" }).result();
			assert.equal(second.stopReason, "stop");
			assert.equal(second.usage.totalTokens, 131_403, "multi-step completion must not report cumulative 1.1M sum");
			assert.equal(second.usage.input + second.usage.output + second.usage.cacheRead + second.usage.cacheWrite, 131_403);
		} finally {
			for (const c of children) c.kill();
		}
	});

	it("evicts oldest idle ACP processes when live-process cap is exceeded", async () => {
		const prevMax = antigravityMaxLiveProcesses.current;
		antigravityMaxLiveProcesses.current = 2;
		const children: FakeAcpChild[] = [];
		const runAntigravity: RunAntigravity = () => {
			const child = new FakeAcpChild();
			const idx = children.length;
			children.push(child);
			const sessionId = `acp-lru-${idx + 1}`;
			child.onRpcMessage = (msg) => {
				if (msg.method === "initialize") child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
				if (msg.method === "session/new") child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { sessionId } });
				if (msg.method === "session/set_config_option") child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: {} });
				if (msg.method === "session/prompt") {
					child.sendRpc({
						jsonrpc: "2.0",
						method: "session/update",
						params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `ok-${idx}` } } },
					});
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
				}
			};
			return child as unknown as ChildProcessWithoutNullStreams;
		};

		const streamFn = createAntigravityStreamFunction(runAntigravity, () => ({ PATH: "/usr/bin", NODE_ENV: "test" }));
		try {
			const model = parseAgyModelsOutput("gemini-4-neon-high\tGemini 4 Neon (High)")[0]!;
			for (let i = 0; i < 3; i++) {
				const res = await streamFn(model, normalizeContext({ messages: [{ role: "user", content: `msg-${i}`, timestamp: i + 1 }] }), { sessionId: `lru-sess-${i}`, reasoning: "high" }).result();
				assert.equal(res.stopReason, "stop");
			}
			assert.equal(children.length, 3);
			assert.equal(children[0]!.exitCode, 0, "oldest idle process evicted and killed");
			assert.equal(children[1]!.exitCode, null);
			assert.equal(children[2]!.exitCode, null);
		} finally {
			antigravityMaxLiveProcesses.current = prevMax;
			for (const c of children) c.kill();
		}
	});

	it("maps ACP -32000 authentication error to AntigravityCliError.NotSignedIn", async () => {
		const streamFn = createAntigravityStreamFunction(() => {
			const child = new FakeAcpChild();
			child.onRpcMessage = (msg) => {
				if (msg.method === "initialize") child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
				if (msg.method === "session/new") child.sendRpc({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Authentication required" } });
			};
			return child as unknown as ChildProcessWithoutNullStreams;
		}, () => ({ NODE_ENV: "test" }));

		const model = parseAgyModelsOutput("gemini-4-neon-high\tGemini 4 Neon (High)")[0]!;
		const res = await streamFn(model, normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] })).result();
		assert.equal(res.stopReason, "error");
		assert.equal(res.errorMessage, AntigravityCliError.NotSignedIn);
	});

	it("preserves parked ACP session across createWorkerRequestScope slice abort for multi-step workers (pdf-reader, auditor)", async () => {
		const children: FakeAcpChild[] = [];
		const runAntigravity: RunAntigravity = () => {
			const child = new FakeAcpChild();
			children.push(child);
			let mcpUrl = "";
			let mcpAuth = "";
			const sessionId = "acp-worker-multi";

			child.onRpcMessage = async (msg) => {
				if (msg.method === "initialize") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
				} else if (msg.method === "session/new") {
					const servers = (msg.params as { mcpServers?: Array<{ url: string; headers: Array<{ value: string }> }> }).mcpServers ?? [];
					mcpUrl = servers[0]?.url ?? "";
					mcpAuth = servers[0]?.headers?.[0]?.value ?? "";
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { sessionId } });
				} else if (msg.method === "session/set_config_option") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: {} });
				} else if (msg.method === "session/prompt") {
					const initRes = await fetch(mcpUrl, {
						method: "POST",
						headers: { Authorization: mcpAuth, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
						body: JSON.stringify({
							jsonrpc: "2.0", id: 1, method: "initialize",
							params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "agy", version: "1.5.26" } },
						}),
					});
					const mcpSid = initRes.headers.get("mcp-session-id") ?? "";
					await fetch(mcpUrl, {
						method: "POST",
						headers: { Authorization: mcpAuth, "Content-Type": "application/json", "mcp-session-id": mcpSid },
						body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
					});
					const call1Res = await fetch(mcpUrl, {
						method: "POST",
						headers: { Authorization: mcpAuth, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "mcp-session-id": mcpSid },
						body: JSON.stringify({
							jsonrpc: "2.0", id: 2, method: "tools/call",
							params: { name: "pdf_info", arguments: {} },
						}),
					});
					const call1Json = await call1Res.json() as { result?: { content?: Array<{ text?: string }> } };
					const infoText = call1Json.result?.content?.[0]?.text ?? "";

					const call2Res = await fetch(mcpUrl, {
						method: "POST",
						headers: { Authorization: mcpAuth, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "mcp-session-id": mcpSid },
						body: JSON.stringify({
							jsonrpc: "2.0", id: 3, method: "tools/call",
							params: { name: "pdf_extract", arguments: { pages: "1-2" } },
						}),
					});
					const call2Json = await call2Res.json() as { result?: { content?: Array<{ text?: string }> } };
					const extractText = call2Json.result?.content?.[0]?.text ?? "";

					child.sendRpc({
						jsonrpc: "2.0",
						method: "session/update",
						params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Brief: ${infoText} | ${extractText}` } } },
					});
					child.sendRpc({
						jsonrpc: "2.0",
						id: msg.id,
						result: { stopReason: "end_turn", usage: { inputTokens: 150, outputTokens: 25, totalTokens: 175 } },
					});
				}
			};
			return child as unknown as ChildProcessWithoutNullStreams;
		};

		const baseStreamFn = createAntigravityStreamFunction(runAntigravity, () => ({ PATH: "/usr/bin", NODE_ENV: "test" }));
		const scope = createWorkerRequestScope(baseStreamFn);
		const model = parseAgyModelsOutput("claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)")[0]!;
		const tools = [
			{ name: "pdf_info", description: "Inspect PDF", parameters: Type.Object({}) },
			{ name: "pdf_extract", description: "Extract text", parameters: Type.Object({ pages: Type.String() }) },
		];
		const runSlice = async (messages: Parameters<typeof normalizeContext>[0]["messages"]) => {
			const stream = scope.streamFn(model, normalizeContext({ systemPrompt: "PDF reader", messages, tools }), {
				sessionId: "worker-pdf-1",
			});
			for await (const event of stream) {
				if (event.type === "done") return event.message;
				if (event.type === "error") throw new Error(event.error.errorMessage ?? event.reason);
			}
			throw new Error("stream ended without terminal event");
		};
		try {
			const msg0 = { role: "user" as const, content: "Read exam PDF", timestamp: 1 };
			const step1 = await runSlice([msg0]);
			assert.equal(step1.stopReason, "toolUse");
			const tc1 = step1.content.find((b) => b.type === "toolCall")!;
			assert.equal(tc1.name, "pdf_info");

			// Yield a tick so WorkerRequestStream's slice cleanup (controller.abort) has already fired.
			await new Promise((resolve) => setTimeout(resolve, 30));
			assert.equal(children.length, 1);
			assert.equal(children[0]!.exitCode, null, "parked ACP child must survive finished worker slice abort");

			const tr1: ToolResultMessage = {
				role: "toolResult",
				toolCallId: tc1.id,
				toolName: "pdf_info",
				content: [{ type: "text", text: "Pages: 4" }],
				isError: false,
				timestamp: 2,
			};
			const step2 = await runSlice([msg0, step1, tr1]);
			assert.equal(step2.stopReason, "toolUse");
			const tc2 = step2.content.find((b) => b.type === "toolCall")!;
			assert.equal(tc2.name, "pdf_extract");
			assert.equal(children.length, 1);

			await new Promise((resolve) => setTimeout(resolve, 30));
			assert.equal(children[0]!.exitCode, null, "parked ACP child must survive second slice abort");

			const tr2: ToolResultMessage = {
				role: "toolResult",
				toolCallId: tc2.id,
				toolName: "pdf_extract",
				content: [{ type: "text", text: "Q1: Inverting amp" }],
				isError: false,
				timestamp: 3,
			};
			const step3 = await runSlice([msg0, step1, tr1, step2, tr2]);
			assert.equal(step3.stopReason, "stop");
			assert.match(step3.content.map((b) => (b.type === "text" ? b.text : "")).join(""), /Brief: Pages: 4 \| Q1: Inverting amp/);
			assert.equal(children.length, 1, "entire 3-step PDF job reused one ACP process cleanly");
		} finally {
			scope.close();
			for (const c of children) c.kill();
		}
	});

	it("cold-replays on the newly selected model/effort when switched during a parked tool wait, and ignores post-turn signal aborts", async () => {
		const children: FakeAcpChild[] = [];
		const configuredModels: Array<{ childIdx: number; model: string; effort?: string }> = [];

		const runAntigravity: RunAntigravity = () => {
			const childIdx = children.length;
			const child = new FakeAcpChild();
			children.push(child);
			let mcpUrl = "";
			let mcpAuth = "";
			let mcpServerName = "learnharness";
			let currentModel = "";
			let currentEffort = "";

			child.onRpcMessage = (msg) => {
				if (msg.method === "initialize") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
					return;
				}
				if (msg.method === "session/new") {
					const params = msg.params as { mcpServers?: Array<{ name?: string; url: string; headers: Array<{ name: string; value: string }> }> };
					mcpServerName = params.mcpServers?.[0]?.name ?? "learnharness";
					mcpUrl = params.mcpServers?.[0]?.url ?? "";
					mcpAuth = params.mcpServers?.[0]?.headers?.[0]?.value ?? "";
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { sessionId: `sess-sw-${childIdx}` } });
					return;
				}
				if (msg.method === "session/set_config_option") {
					const params = msg.params as { configId?: string; value?: string };
					if (params.configId === "model") currentModel = params.value ?? "";
					if (params.configId === "thought_level") currentEffort = params.value ?? "";
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
					return;
				}
				if (msg.method === "session/prompt") {
					configuredModels.push({ childIdx, model: currentModel, effort: currentEffort });
					if (childIdx === 0) {
						void (async () => {
							const initRes = await fetch(mcpUrl, {
								method: "POST",
								headers: {
									"content-type": "application/json",
									accept: "application/json, text/event-stream",
									authorization: mcpAuth,
								},
								body: JSON.stringify({
									jsonrpc: "2.0",
									id: 1,
									method: "initialize",
									params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "fake", version: "1.0.0" } },
								}),
							});
							const mcpSid = initRes.headers.get("mcp-session-id") ?? "";
							await fetch(mcpUrl, {
								method: "POST",
								headers: {
									"content-type": "application/json",
									authorization: mcpAuth,
									"mcp-session-id": mcpSid,
								},
								body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
							});
							await fetch(mcpUrl, {
								method: "POST",
								headers: {
									"content-type": "application/json",
									accept: "application/json, text/event-stream",
									authorization: mcpAuth,
									"mcp-session-id": mcpSid,
								},
								body: JSON.stringify({
									jsonrpc: "2.0",
									id: 2,
									method: "tools/call",
									params: { name: `mcp_${mcpServerName}_quiz`, arguments: { q: "1+1?" } },
								}),
							}).catch(() => {});
						})();
						return;
					}
					child.sendRpc({
						jsonrpc: "2.0",
						method: "session/update",
						params: {
							sessionId: `sess-sw-${childIdx}`,
							update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Answered by ${currentModel}:${currentEffort}` } },
						},
					});
					child.sendRpc({
						jsonrpc: "2.0",
						id: msg.id,
						result: { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } },
					});
				}
			};
			return child as unknown as ChildProcessWithoutNullStreams;
		};

		const streamFn = createAntigravityStreamFunction(runAntigravity, () => ({ PATH: "/usr/bin", NODE_ENV: "test" }));
		const models = parseAgyModelsOutput(
			"gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)",
		);
		const gemini = models.find((m) => m.id === "gemini-4-hydrogen")!;
		const claude = models.find((m) => m.id === "claude-opus-5-5")!;
		const tools = [{ name: "quiz", description: "Ask quiz", parameters: Type.Object({ q: Type.String() }) }];

		try {
			const msg0 = { role: "user" as const, content: "Quiz me", timestamp: 1 };
			const s1 = streamFn(gemini, normalizeContext({ systemPrompt: "Teach", messages: [msg0], tools }), {
				sessionId: "switch-sess",
				reasoning: "low",
			});
			const m1 = await s1.result();
			assert.equal(m1.stopReason, "toolUse");
			const tc = m1.content.find((b) => b.type === "toolCall")!;

			// Switch model to claude-opus-5-5 (high) while quiz is parked: must NOT reuse child 0.
			const tr1: ToolResultMessage = {
				role: "toolResult",
				toolCallId: tc.id,
				toolName: "quiz",
				content: [{ type: "text", text: "2" }],
				isError: false,
				timestamp: 2,
			};
			const turn2Abort = new AbortController();
			const s2 = streamFn(claude, normalizeContext({ systemPrompt: "Teach", messages: [msg0, m1, tr1], tools }), {
				sessionId: "switch-sess",
				reasoning: "high",
				signal: turn2Abort.signal,
			});
			const m2 = await s2.result();
			assert.equal(m2.stopReason, "stop");
			assert.equal(children.length, 2, "switching model during parked tool call must spawn fresh ACP process");
			assert.notEqual(children[0]!.exitCode, null);
			assert.match(m2.content.map((b) => (b.type === "text" ? b.text : "")).join(""), /Answered by claude-opus-5-5:high/);

			// Aborting turn 2's completed signal must NOT kill the now-idle warm ACP child 1.
			turn2Abort.abort();
			assert.equal(children[1]!.exitCode, null, "post-turn abort of finished signal must not kill idle warm child");

			const msg3 = { role: "user" as const, content: "Follow up", timestamp: 3 };
			const s3 = streamFn(claude, normalizeContext({ systemPrompt: "Teach", messages: [msg0, m1, tr1, m2, msg3], tools }), {
				sessionId: "switch-sess",
				reasoning: "high",
			});
			const m3 = await s3.result();
			assert.equal(m3.stopReason, "stop");
			assert.equal(children.length, 2, "warm follow-up must reuse child 1 after prior turn signal aborted");
			assert.deepEqual(configuredModels.map((e) => `${e.childIdx}:${e.model}:${e.effort}`), [
				"0:gemini-4-hydrogen:low",
				"1:claude-opus-5-5:high",
				"1:claude-opus-5-5:high",
			]);
		} finally {
			for (const c of children) c.kill();
		}
	});

	it("folds trailing rendered-page user images into warm MCP pdf_render tool result without cold replay", async () => {
		const children: FakeAcpChild[] = [];
		const mcpToolResults: Array<{ name: string; content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }> = [];
		const runAntigravity: RunAntigravity = () => {
			const child = new FakeAcpChild();
			children.push(child);
			let mcpUrl = "";
			let mcpAuth = "";
			const sessionId = `acp-img-${children.length}`;

			child.onRpcMessage = async (msg) => {
				if (msg.method === "initialize") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
				} else if (msg.method === "session/new") {
					const servers = (msg.params as { mcpServers?: Array<{ url: string; headers: Array<{ value: string }> }> }).mcpServers ?? [];
					mcpUrl = servers[0]?.url ?? "";
					mcpAuth = servers[0]?.headers?.[0]?.value ?? "";
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: { sessionId } });
				} else if (msg.method === "session/set_config_option") {
					child.sendRpc({ jsonrpc: "2.0", id: msg.id, result: {} });
				} else if (msg.method === "session/prompt") {
					const initRes = await fetch(mcpUrl, {
						method: "POST",
						headers: { Authorization: mcpAuth, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
						body: JSON.stringify({
							jsonrpc: "2.0", id: 1, method: "initialize",
							params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "agy", version: "1.5.26" } },
						}),
					});
					const mcpSid = initRes.headers.get("mcp-session-id") ?? "";
					await fetch(mcpUrl, {
						method: "POST",
						headers: { Authorization: mcpAuth, "Content-Type": "application/json", "mcp-session-id": mcpSid },
						body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
					});
					const callRes = await fetch(mcpUrl, {
						method: "POST",
						headers: { Authorization: mcpAuth, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "mcp-session-id": mcpSid },
						body: JSON.stringify({
							jsonrpc: "2.0", id: 2, method: "tools/call",
							params: { name: "pdf_render", arguments: { pages: [1] } },
						}),
					});
					const rawText = await callRes.text();
					const dataLine = rawText.split(/\r?\n/).find((l) => l.startsWith("data: "));
					const payload = JSON.parse(dataLine ? dataLine.slice(6) : rawText) as {
						result?: { content?: Array<{ type: string; text?: string; data?: string; mimeType?: string }> };
					};
					mcpToolResults.push({ name: "pdf_render", content: payload.result?.content ?? [] });

					const sawImage = (payload.result?.content ?? []).some((b) => b.type === "image" && b.data === "iVBORw0KGgo=");
					child.sendRpc({
						jsonrpc: "2.0",
						method: "session/update",
						params: {
							sessionId,
							update: {
								sessionUpdate: "agent_message_chunk",
								content: { type: "text", text: sawImage ? "Warm MCP image received!" : "Missing image!" },
							},
						},
					});
					child.sendRpc({
						jsonrpc: "2.0",
						id: msg.id,
						result: { stopReason: "end_turn", usage: { inputTokens: 120, outputTokens: 20, totalTokens: 140 } },
					});
				}
			};
			return child as unknown as ChildProcessWithoutNullStreams;
		};

		const streamFn = createAntigravityStreamFunction(runAntigravity, () => ({ PATH: "/usr/bin", NODE_ENV: "test" }));
		try {
			const model = parseAgyModelsOutput("gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)")[0]!;
			const pdfRenderTool = {
				name: "pdf_render",
				description: "Render PDF pages",
				parameters: Type.Object({ pages: Type.Array(Type.Number()) }),
			};
			const msg0 = { role: "user" as const, content: "Inspect page 1 figure", timestamp: 1 };
			const ctx1 = normalizeContext({ systemPrompt: "PDF reader", messages: [msg0], tools: [pdfRenderTool] });
			const m1 = await streamFn(model, ctx1, { sessionId: "pdf-warm-img", reasoning: "low" }).result();
			assert.equal(m1.stopReason, "toolUse");
			const tc = m1.content.find((b) => b.type === "toolCall")!;

			const tr1: ToolResultMessage = {
				role: "toolResult",
				toolCallId: tc.id,
				toolName: "pdf_render",
				content: [{ type: "text", text: "{\"rendered\":[1]}" }],
				isError: false,
				timestamp: 2,
			};
			const imgUser = {
				role: "user" as const,
				content: [
					{ type: "text" as const, text: "Rendered pages attached: 1. Inspect them now." },
					{ type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" },
				],
				timestamp: 3,
			};

			const ctx2 = normalizeContext({ systemPrompt: "PDF reader", messages: [msg0, m1, tr1, imgUser], tools: [pdfRenderTool] });
			const m2 = await streamFn(model, ctx2, { sessionId: "pdf-warm-img", reasoning: "low" }).result();
			assert.equal(m2.stopReason, "stop");
			assert.equal(children.length, 1, "pdf_render + trailing image user message must keep ONE warm ACP process");
			assert.match(m2.content.map((b) => (b.type === "text" ? b.text : "")).join(""), /Warm MCP image received!/);
			assert.equal(mcpToolResults.length, 1);
			assert.equal(mcpToolResults[0]!.content.some((b) => b.type === "image" && b.data === "iVBORw0KGgo="), true);
		} finally {
			for (const c of children) c.kill();
		}
	});

	it("omits placeholder contextWindow for antigravity-cli and bounds cold-replay base64 images", () => {
		const claude = parseAgyModelsOutput("claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)")[0]!;
		const dto = toModelDto(claude);
		assert.equal(dto.contextWindow, null);
		assert.equal(dto.maxTokens, null);
		assert.equal(dto.cost, null);

		const fakeCatalogLimits = new Map<string, number>([[`${ANTIGRAVITY_CLI_PROVIDER}:${claude.id}`, 1_048_576]]);
		assert.equal(contextLimitForModel(`${ANTIGRAVITY_CLI_PROVIDER}:${claude.id}`, fakeCatalogLimits, null), null);
		assert.equal(
			contextLimitForModel(
				`${ANTIGRAVITY_CLI_PROVIDER}:${claude.id}`,
				fakeCatalogLimits,
				{ model: `${ANTIGRAVITY_CLI_PROVIDER}:${claude.id}`, tokens: 200_000 },
			),
			200_000,
		);

		const history: LhMessage[] = [
			{
				id: "a1",
				role: "assistant",
				api: claude.api,
				provider: claude.provider,
				model: claude.id,
				content: [{ type: "text", text: "ok" }],
				usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 1100, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "stop",
				timestamp: 1,
				cliContextWindow: 200_000,
			},
		];
		assert.equal(sideContextWindow(history, { provider: claude.provider, id: claude.id }, 1_048_576, false), 200_000);
		assert.equal(sideContextWindow([], { provider: claude.provider, id: claude.id }, 1_048_576, false), undefined);

		// Cold replay must bound total base64 image bytes while preserving the newest image.
		const blocks = toColdReplayPromptBlocks(
			[
				{ role: "user", content: [{ type: "text", text: "page 1" }, { type: "image", data: "A".repeat(400), mimeType: "image/png" }], timestamp: 1 },
				{ role: "assistant", content: [{ type: "text", text: "saw 1" }], api: claude.api, provider: claude.provider, model: claude.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: 2 },
				{ role: "user", content: [{ type: "text", text: "page 2" }, { type: "image", data: "B".repeat(400), mimeType: "image/png" }], timestamp: 3 },
			],
			150_000,
			500,
		);
		const images = blocks.filter((b) => b.type === "image");
		assert.equal(images.length, 1);
		assert.equal(images[0]!.type === "image" ? images[0]!.data : "", "B".repeat(400));
	});

	it("validates server GET / PUT / auth POST endpoints cleanly", async () => {
		const headers = { origin: "http://127.0.0.1:3000", host: "127.0.0.1:3000", "x-learnharness-antigravity-cli": "1" };
		const putRes = await antigravityCliPutResponse(
			new Request("http://127.0.0.1:3000/api/antigravity-cli", {
				method: "PUT",
				headers: { ...headers, "content-type": "application/json" },
				body: JSON.stringify({ enabled: true }),
			}),
			{ trustedMutation: () => true },
		);
		assert.equal(putRes.status, 200);
		assert.equal(((await putRes.json()) as { settings: { antigravityCli?: { enabled?: boolean } } }).settings.antigravityCli?.enabled, true);

		const getRes = await antigravityCliGetResponse(
			new Request("http://127.0.0.1:3000/api/antigravity-cli", { headers }),
			async () => antigravityCliInstallationStatus({
				inspect: async () => ({ state: "meets-minimum", version: "1.5.23", minimumVersion: "1.5.0" }),
				inspectAuth: async () => ({ loggedIn: true, authMethod: "google-oauth", quotaSummary: "Gemini 99%" }),
				refreshModels: async () => [1, 2, 3],
			}),
			() => true,
		);
		assert.equal(getRes.status, 200);
		const getBody = await getRes.json() as { modelCount?: number; auth?: { quotaSummary?: string } };
		assert.equal(getBody.modelCount, 3);
		assert.equal(getBody.auth?.quotaSummary, "Gemini 99%");

		const authRes = await antigravityCliAuthResponse(
			new Request("http://127.0.0.1:3000/api/antigravity-cli/auth", {
				method: "POST",
				headers: { ...headers, "content-type": "application/json" },
				body: JSON.stringify({ action: "login" }),
			}),
			{
				enabled: () => true,
				trustedMutation: () => true,
				inspect: async () => ({ state: "meets-minimum", version: "1.5.23", minimumVersion: "1.5.0" }),
				launchLogin: async () => ({ ok: true, launched: true, auth: { loggedIn: false, authMethod: "none" } }),
			},
		);
		assert.equal(authRes.status, 200);
	});
});
