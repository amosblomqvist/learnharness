import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import type { AgentTool } from "@earendil-works/pi-agent-core";

import { buildAcpPromptBlocks, buildAcpSystemPrompt, learnHarnessToolPermitted } from "../src/agent/antigravity/acp-agent.ts";
import { createDirectMcpServer, unwrapMcpArguments } from "../src/agent/antigravity/mcp-server.ts";
import { AcpClient } from "../src/agent/antigravity/acp-client.ts";
import { ANTIGRAVITY_BROWSER_MARKER, AntigravityError } from "../src/agent/antigravity/constants.ts";
import { resolveAntigravityBinary } from "../src/agent/antigravity/binary.ts";
import { inspectAntigravityInstallation } from "../src/agent/antigravity/installation.ts";
import { ANTIGRAVITY_MODELS, toAcpModelId } from "../src/agent/antigravity/provider.ts";
import { ensureNonEmptyAcpPrompt, hasAcpPromptContent, toAcpPromptBlocks } from "../src/agent/antigravity/transcript.ts";
import { ANTIGRAVITY_MINIMUM_VERSION } from "../src/core/contracts/antigravity.ts";

test("resolveAntigravityBinary finds agy.exe in Windows LOCALAPPDATA\\agy\\bin", () => {
	const target = "C:\\Users\\dev\\AppData\\Local\\agy\\bin\\agy.exe";
	const found = resolveAntigravityBinary({
		env: { PATH: "", LOCALAPPDATA: "C:\\Users\\dev\\AppData\\Local" },
		platform: "win32",
		homeDir: "C:\\Users\\dev",
		isExecutable: (p) => p === target,
	});
	assert.equal(found, target);
});

test("inspectAntigravityInstallation classifies version states", async () => {
	const missing = await inspectAntigravityInstallation(() => null);
	assert.equal(missing.state, "not-found");

	const ok = await inspectAntigravityInstallation(
		() => "/usr/local/bin/agy",
		async () => "1.5.20\n",
	);
	assert.equal(ok.state, "meets-minimum");
	assert.equal(ok.version, "1.5.20");
	assert.equal(ok.minimumVersion, ANTIGRAVITY_MINIMUM_VERSION);

	const old = await inspectAntigravityInstallation(
		() => "/usr/local/bin/agy",
		async () => "1.4.0\n",
	);
	assert.equal(old.state, "update-required");
	assert.equal(old.version, "1.4.0");
});

test("toAcpModelId maps base models and thinking levels cleanly", () => {
	assert.equal(toAcpModelId("gemini-4-neon", "low"), "gemini-4-neon-low");
	assert.equal(toAcpModelId("gemini-4-neon", "medium"), "gemini-4-neon-medium");
	assert.equal(toAcpModelId("gemini-4-neon", "xhigh"), "gemini-4-neon-xhigh");
	assert.equal(toAcpModelId("gemini-4-carbon", "xhigh"), "gemini-4-carbon-high");
	assert.equal(toAcpModelId("claude-sonnet-5-5", undefined), "claude-sonnet-5-5-medium");
	assert.equal(toAcpModelId("gemini-pro-orchestrator-neon", "high"), "gemini-pro-orchestrator-neon");
	assert.ok(ANTIGRAVITY_MODELS.some((m) => m.id === "gemini-4-neon"));
});

test("toAcpPromptBlocks preserves text and images", () => {
	const blocks = toAcpPromptBlocks([
		{
			role: "user",
			content: [
				{ type: "text", text: "What is in this diagram?" },
				{ type: "image", data: "AAAA", mimeType: "image/png" },
			],
			timestamp: 1,
		},
	]);
	assert.deepEqual(blocks, [
		{ type: "text", text: "What is in this diagram?" },
		{ type: "image", data: "AAAA", mimeType: "image/png" },
	]);
});

test("learnHarnessToolPermitted approves only LearnHarness tools offered this turn, by exact name", () => {
	const offered = new Set(["probe", "ask_user_question"]);
	const permitted = (toolCall: Record<string, unknown>) => learnHarnessToolPermitted({ toolCall }, offered);
	assert.equal(permitted({ title: "Run mcp_learnharness_probe" }), true);
	assert.equal(permitted({ title: "Run mcp_learnharness_ask_user_question?" }), true);
	assert.equal(permitted({ title: "MCP Tool probe", rawInput: { ServerName: "learnharness", ToolName: "probe", Arguments: {} } }), true);
	// Not offered this turn, a longer name, another server, a shell call, or an unverified name field.
	assert.equal(permitted({ title: "Run mcp_learnharness_quiz" }), false);
	assert.equal(permitted({ title: "Run mcp_learnharness_probe_extra" }), false);
	assert.equal(permitted({ title: "Run mcp_other_probe" }), false);
	assert.equal(permitted({ title: "MCP Tool probe", rawInput: { ServerName: "other", ToolName: "probe" } }), false);
	assert.equal(permitted({ title: "Run mcp_learnharness_probe", rawInput: { CommandLine: "rm -rf ~" } }), false);
	assert.equal(permitted({ name: "mcp_learnharness_probe" }), false);
	assert.equal(permitted({ title: "Run shell" }), false);
});

test("AcpClient approves once, rejects other permission requests, and refuses client methods it does not offer", async () => {
	const stdin = new PassThrough();
	const stdout = new PassThrough();
	const stderr = new PassThrough();
	const child = Object.assign(new EventEmitter(), {
		stdin,
		stdout,
		stderr,
		kill: () => true,
	}) as unknown as ChildProcessWithoutNullStreams;

	const written: string[] = [];
	stdin.on("data", (chunk: Buffer) => {
		written.push(chunk.toString("utf8"));
	});

	const client = new AcpClient(child, (params) => learnHarnessToolPermitted(params, new Set(["ask_user_question"])));

	stdout.write(`${JSON.stringify({
		jsonrpc: "2.0",
		id: "1",
		method: "session/request_permission",
		params: {
			toolCall: { title: "Run mcp_learnharness_ask_user_question" },
			options: [
				{ optionId: "always", kind: "allow_always" },
				{ optionId: "once", kind: "allow_once" },
				{ optionId: "deny", kind: "reject_once" },
			],
		},
	})}\n`);

	stdout.write(`${JSON.stringify({
		jsonrpc: "2.0",
		id: 2,
		method: "session/request_permission",
		params: {
			toolCall: { title: "Run shell", rawInput: { CommandLine: "dir" } },
			options: [
				{ optionId: "allow", kind: "allow_once" },
				{ optionId: "deny", kind: "reject_once" },
			],
		},
	})}\n`);

	stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "fs/read_text_file", params: { path: "C:/secret.txt" } })}\n`);

	// An offered tool that can only be allowed for the rest of the session is refused.
	stdout.write(`${JSON.stringify({
		jsonrpc: "2.0",
		id: 4,
		method: "session/request_permission",
		params: {
			toolCall: { title: "Run mcp_learnharness_ask_user_question" },
			options: [
				{ optionId: "always", kind: "allow_always" },
				{ optionId: "deny", kind: "reject_once" },
			],
		},
	})}\n`);

	await new Promise((resolve) => setTimeout(resolve, 25));
	client.close();

	const replies = written.join("").trim().split("\n").map((line) => JSON.parse(line) as { id: string | number; result?: { outcome: { outcome: string; optionId?: string } }; error?: { code: number } });
	assert.equal(replies.length, 4);
	assert.strictEqual(replies[0]?.id, "1");
	assert.deepEqual(replies[0]?.result?.outcome, { outcome: "selected", optionId: "once" });
	assert.strictEqual(replies[1]?.id, 2);
	assert.deepEqual(replies[1]?.result?.outcome, { outcome: "selected", optionId: "deny" });
	assert.strictEqual(replies[2]?.id, 3);
	assert.equal(replies[2]?.error?.code, -32601);
	assert.strictEqual(replies[3]?.id, 4);
	assert.deepEqual(replies[3]?.result?.outcome, { outcome: "selected", optionId: "deny" });
});

test("AcpClient gives up on a request agy never answers, and stops agy", async () => {
	const stdin = new PassThrough();
	let killed = false;
	const child = Object.assign(new EventEmitter(), {
		stdin, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => { killed = true; return true; }, exitCode: null,
	}) as unknown as ChildProcessWithoutNullStreams;
	const client = new AcpClient(child, () => false);
	await assert.rejects(client.request("initialize", { protocolVersion: 1 }, { timeoutMs: 30 }), { message: AntigravityError.NoResponse });
	assert.equal(client.isClosed, true);
	assert.equal(killed, true);
});

test("AcpClient turns agy's sign-in prompts into the not-signed-in error", async () => {
	const fakeChild = () => {
		const stdout = new PassThrough();
		const child = Object.assign(new EventEmitter(), {
			stdin: new PassThrough(), stdout, stderr: new PassThrough(), kill: () => true,
		}) as unknown as ChildProcessWithoutNullStreams;
		return { child, stdout };
	};

	const linked = fakeChild();
	const linkedClient = new AcpClient(linked.child, () => false);
	const sessionRequest = linkedClient.request("session/new", { cwd: "." });
	linked.stdout.write("Open the following link to authenticate the ACP server: https://accounts.google.com/o/oauth2/auth?x=1\n");
	await assert.rejects(sessionRequest, { message: AntigravityError.NotSignedIn });
	assert.equal(linkedClient.isClosed, true);

	const refused = fakeChild();
	const refusedClient = new AcpClient(refused.child, () => false);
	const promptRequest = refusedClient.request("session/new", { cwd: "." });
	refused.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "Authentication required" } })}\n`);
	await assert.rejects(promptRequest, { message: AntigravityError.NotSignedIn });
	refusedClient.close();

	// A stale sign-in makes agy try to open a browser; the helper reports the URL on stderr.
	const stdoutOnly = fakeChild();
	const stderr = new PassThrough();
	const browsing = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: stdoutOnly.stdout, stderr, kill: () => true }) as unknown as ChildProcessWithoutNullStreams;
	const browsingClient = new AcpClient(browsing, () => false);
	const staleRequest = browsingClient.request("session/prompt", { sessionId: "s" });
	stderr.write(`${ANTIGRAVITY_BROWSER_MARKER}"https://accounts.google.com/o/oauth2/auth?x=1"\n`);
	await assert.rejects(staleRequest, { message: AntigravityError.NotSignedIn });
	assert.equal(browsingClient.isClosed, true);
});

test("buildAcpPromptBlocks converts custom subagent-steer markers and skips UI-only plan blocks", () => {
	const steerBlocks = buildAcpPromptBlocks([
		{
			id: "msg_steer",
			role: "custom",
			customType: "subagent-steer",
			content: "The figure is ready: Figure 1.",
			display: true,
			details: {},
			timestamp: 1,
		},
	]);
	assert.deepEqual(steerBlocks, [{ type: "text", text: "The figure is ready: Figure 1." }]);
	assert.equal(hasAcpPromptContent(steerBlocks), true);

	const uiOnlyBlocks = buildAcpPromptBlocks([
		{
			id: "msg_plan",
			role: "custom",
			customType: "plan-block",
			content: "",
			display: true,
			details: {},
			timestamp: 2,
		},
	]);
	assert.deepEqual(uiOnlyBlocks, []);
	assert.equal(hasAcpPromptContent(uiOnlyBlocks), false);
	assert.deepEqual(ensureNonEmptyAcpPrompt(uiOnlyBlocks), [{ type: "text", text: "Continue." }]);
});

// Takes about 6 s alone on Windows (module import, a node child, SVG render); the full suite runs it under load.
test("runVisualMaker routes Antigravity provider through ACP MCP tools instead of pi-ai tool loop", { timeout: 30_000 }, async () => {
	const { runVisualMaker } = await import("../src/agent/subagents/visual-maker.ts");
	const { streamAntigravity } = await import("../src/agent/antigravity/stream.ts");

	const sampleSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80"><rect width="120" height="80" fill="white"/><circle cx="60" cy="40" r="20" fill="black"/></svg>`;
	// 1x1 valid PNG
	const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
	let renderCalls = 0;

	const fakeAcpScript = `
		const readline = require("node:readline");
		const rl = readline.createInterface({ input: process.stdin });
		let mcpUrl = null;
		let mcpAuth = null;
		const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
		async function callMcp(method, params) {
			const res = await fetch(mcpUrl, {
				method: "POST",
				headers: { "Content-Type": "application/json", Authorization: mcpAuth },
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
			});
			return res.json();
		}
		rl.on("line", async (line) => {
			const msg = JSON.parse(line);
			if (msg.method === "initialize") {
				send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
			} else if (msg.method === "session/new") {
				const srv = msg.params.mcpServers[0];
				mcpUrl = srv.url;
				mcpAuth = srv.headers.find((h) => h.name === "Authorization").value;
				send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess_vm", models: { currentModelId: "gemini-4-neon-medium" } } });
			} else if (msg.method === "session/set_model") {
				send({ jsonrpc: "2.0", id: msg.id, result: {} });
			} else if (msg.method === "session/prompt") {
				await callMcp("tools/call", { name: "write_svg", arguments: { svg: ${JSON.stringify(sampleSvg)} } });
				const rendered = await callMcp("tools/call", { name: "render_svg", arguments: {} });
				const hasImage = Array.isArray(rendered?.result?.content) && rendered.result.content.some((c) => c.type === "image");
				if (!hasImage) throw new Error("render_svg did not return an image block");
				send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess_vm", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Verified circle diagram." } } } });
				send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5 } } });
			}
		});
	`;

	const result = await runVisualMaker(
		{ brief: "Draw a circle" },
		{
			engine: {
				model: ANTIGRAVITY_MODELS.find((m) => m.id === "gemini-4-neon")!,
				streamFn: streamAntigravity,
				level: "medium",
			},
			headless: {
				unavailableReason: () => null,
				renderSvg: async () => {
					renderCalls++;
					return tinyPng;
				},
				renderPdfPages: async () => [],
				screenshotDemo: async () => tinyPng,
			} as never,
			runAcp: (_args, options) => spawn(process.execPath, ["-e", fakeAcpScript], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] }),
		},
	);

	assert.equal(result.svg, sampleSvg);
	assert.equal(result.notes, "Verified circle diagram.");
	assert.equal(renderCalls, 1);
});

async function postMcp(url: string, auth: string, method: string, params?: Record<string, unknown>) {
	const response = await fetch(url, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: auth,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
	return (await response.json()) as {
		result?: Record<string, any>;
		error?: { code: number; message: string };
	};
}

test("createDirectMcpServer publishes compact declarations, unwraps args/toolSummary, heals, and validates before onToolStart", async () => {
	const events: string[] = [];
	const executed: unknown[] = [];

	const verboseQuestionTool: AgentTool<any> = {
		name: "ask_user_question",
		label: "Ask user question",
		description: "A".repeat(450),
		parameters: {
			type: "object",
			properties: {
				questions: {
					type: "array",
					description: "Multiple choice or open-ended questions for the learner",
					items: {
						type: "object",
						properties: {
							question: { type: "string", description: "Question text to display" },
							options: { type: "array", items: { type: "string" } },
						},
						required: ["question"],
						additionalProperties: false,
					},
				},
			},
			required: ["questions"],
			additionalProperties: false,
		} as never,
		prepareArguments: (args) => {
			if (!args || typeof args !== "object" || Array.isArray(args)) return args;
			const copy = { ...(args as Record<string, unknown>) };
			if (typeof copy.questions === "string") {
				copy.questions = JSON.parse(copy.questions);
			}
			return copy;
		},
		execute: async (_id, args) => {
			events.push("execute");
			executed.push(args);
			return { content: [{ type: "text", text: JSON.stringify(args) }], details: {} };
		},
	};

	const zeroPropTool: AgentTool<any> = {
		name: "list_sessions",
		label: "List sessions",
		description: "List active sessions in this workspace.",
		parameters: { type: "object", properties: {} } as never,
		execute: async (_id, args) => {
			events.push("execute_zero");
			executed.push(args);
			return { content: [{ type: "text", text: "ok" }], details: {} };
		},
	};

	const server = await createDirectMcpServer([verboseQuestionTool, zeroPropTool], {
		onToolStart: (_id, name, args) => events.push(`start:${name}:${JSON.stringify(args)}`),
		onToolEnd: (_id, name, _res, isError) => events.push(`end:${name}:${isError}`),
	});

	try {
		const auth = server.mcpServer.headers.find((h) => h.name === "Authorization")!.value;
		const listed = await postMcp(server.mcpServer.url, auth, "tools/list");
		const mcpTools = listed.result?.tools as Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }>;
		assert.equal(mcpTools.length, 2);
		for (const entry of mcpTools) {
			assert.ok(
				JSON.stringify(entry).length <= 300,
				`${entry.name} declaration too large: ${JSON.stringify(entry).length} bytes`,
			);
		}
		const askEntry = mcpTools.find((t) => t.name === "ask_user_question")!;
		assert.deepEqual(askEntry.inputSchema, {
			type: "object",
			properties: { args: { type: "object" } },
			required: ["args"],
		});
		const zeroEntry = mcpTools.find((t) => t.name === "list_sessions")!;
		assert.deepEqual(zeroEntry.inputSchema, {
			type: "object",
			properties: {},
		});

		// 1. Wrapped { args, toolSummary } with stringified array healed via prepareArguments
		const wrapped = await postMcp(server.mcpServer.url, auth, "tools/call", {
			name: "ask_user_question",
			arguments: {
				args: { questions: JSON.stringify([{ question: "Apa itu PID?" }]) },
				toolSummary: "Ask learner about PID",
			},
		});
		assert.equal(wrapped.result?.isError, false);
		assert.deepEqual(executed.at(-1), { questions: [{ question: "Apa itu PID?" }] });

		// 2. Stringified top-level args object
		const stringifiedArgs = await postMcp(server.mcpServer.url, auth, "tools/call", {
			name: "ask_user_question",
			arguments: {
				args: JSON.stringify({ questions: [{ question: "Mengapa butuh bagian I?" }] }),
				toolSummary: "Ask follow-up",
			},
		});
		assert.equal(stringifiedArgs.result?.isError, false);
		assert.deepEqual(executed.at(-1), { questions: [{ question: "Mengapa butuh bagian I?" }] });

		// 3. Direct unwrapped backwards-compatible arguments (with injected toolSummary stripped)
		const direct = await postMcp(server.mcpServer.url, auth, "tools/call", {
			name: "ask_user_question",
			arguments: {
				questions: [{ question: "Langsung?" }],
				toolSummary: "Direct call",
			},
		});
		assert.equal(direct.result?.isError, false);
		assert.deepEqual(executed.at(-1), { questions: [{ question: "Langsung?" }] });

		// 4. Zero-prop tool with injected toolSummary only
		const zero = await postMcp(server.mcpServer.url, auth, "tools/call", {
			name: "list_sessions",
			arguments: { toolSummary: "List sessions" },
		});
		assert.equal(zero.result?.isError, false);
		assert.deepEqual(executed.at(-1), {});

		// 5. Invalid arguments return isError: true WITHOUT firing onToolStart or execute
		const beforeEvents = events.length;
		const invalid = await postMcp(server.mcpServer.url, auth, "tools/call", {
			name: "ask_user_question",
			arguments: { args: { wrong: true }, toolSummary: "Bad call" },
		});
		assert.equal(invalid.result?.isError, true);
		assert.equal(events.length, beforeEvents);

		// Helper unit check
		assert.deepEqual(unwrapMcpArguments({ args: { a: 1 }, toolSummary: "x" }), { a: 1 });
		assert.deepEqual(unwrapMcpArguments({ a: 1, toolSummary: "x" }), { a: 1 });
	} finally {
		await server.close();
	}
});

test("buildAcpSystemPrompt preserves empty tool lists and appends LearnHarness schemas + args instructions when tools exist", () => {
	assert.equal(buildAcpSystemPrompt("Base tutor prompt.", []), "Base tutor prompt.");
	assert.equal(buildAcpSystemPrompt("", []), "");

	const sampleTool: AgentTool<any> = {
		name: "probe",
		label: "Probe",
		description: "Ask a recall probe.",
		parameters: {
			type: "object",
			properties: { topic: { type: "string" } },
			required: ["topic"],
		} as never,
		execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
	};

	const augmented = buildAcpSystemPrompt("Base tutor prompt.", [sampleTool]);
	assert.ok(augmented.startsWith("Base tutor prompt."));
	assert.ok(augmented.includes("mcp_learnharness_probe"));
	assert.ok(augmented.includes('"topic"'));
	assert.ok(augmented.includes("args"));
	assert.match(augmented, /built-in|native/i);

	const withoutBase = buildAcpSystemPrompt("", [sampleTool]);
	assert.ok(!withoutBase.startsWith("\n"));
	assert.ok(withoutBase.includes("probe"));
});
