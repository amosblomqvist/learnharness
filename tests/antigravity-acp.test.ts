import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import { acpUsage, buildAcpPromptBlocks, isLearnHarnessPermissionRequest } from "../src/agent/antigravity/acp-agent.ts";
import { AcpClient } from "../src/agent/antigravity/acp-client.ts";
import { resolveAntigravityBinary } from "../src/agent/antigravity/binary.ts";
import { inspectAntigravityInstallation } from "../src/agent/antigravity/installation.ts";
import { modelFromAntigravityOffer } from "../src/agent/antigravity/catalog.ts";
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

test("resolveAntigravityBinary checks .gemini/antigravity-cli/bin on Windows and POSIX", () => {
	const winTarget = "C:\\Users\\dev\\.gemini\\antigravity-cli\\bin\\agy.exe";
	assert.equal(resolveAntigravityBinary({
		env: { PATH: "" },
		platform: "win32",
		homeDir: "C:\\Users\\dev",
		isExecutable: (p) => p === winTarget,
	}), winTarget);

	const posixTarget = "/home/dev/.gemini/antigravity-cli/bin/agy";
	assert.equal(resolveAntigravityBinary({
		env: { PATH: "" },
		platform: "linux",
		homeDir: "/home/dev",
		isExecutable: (p) => p === posixTarget,
	}), posixTarget);
});

test("resolveAntigravityBinary falls back to Windows Path when PATH is unset", () => {
	const target = "C:\\Tools\\agy\\agy.exe";
	assert.equal(resolveAntigravityBinary({
		env: { Path: "C:\\Tools\\agy" },
		platform: "win32",
		homeDir: "C:\\Users\\dev",
		isExecutable: (p) => p === target,
	}), target);

	assert.equal(resolveAntigravityBinary({
		env: { Path: "/opt/custom/bin" },
		platform: "linux",
		homeDir: "/home/dev",
		isExecutable: (p) => p === "/opt/custom/bin/agy",
	}), null);
});

test("resolveAntigravityBinary honors guarded LH_AGY_BINARY override", () => {
	const fallback = "C:\\Tools\\agy\\agy.exe";
	const winOverride = "C:\\Custom\\agy.exe";
	assert.equal(resolveAntigravityBinary({
		env: { PATH: "C:\\Tools\\agy", LH_AGY_BINARY: ` ${winOverride} ` },
		platform: "win32",
		homeDir: "C:\\Users\\dev",
		isExecutable: (p) => p === winOverride || p === fallback,
	}), winOverride);

	assert.equal(resolveAntigravityBinary({
		env: { PATH: "C:\\Tools\\agy", LH_AGY_BINARY: "C:\\Custom\\agy.cmd" },
		platform: "win32",
		homeDir: "C:\\Users\\dev",
		isExecutable: () => true,
	}), null, "rejects non-.exe override on Windows without falling back");

	assert.equal(resolveAntigravityBinary({
		env: { PATH: "/usr/bin", LH_AGY_BINARY: "relative/agy" },
		platform: "linux",
		homeDir: "/home/dev",
		isExecutable: () => true,
	}), null, "rejects relative override without falling back");

	assert.equal(resolveAntigravityBinary({
		env: { PATH: "/usr/bin", LH_AGY_BINARY: "/opt/missing/agy" },
		platform: "linux",
		homeDir: "/home/dev",
		isExecutable: (p) => p === "/usr/bin/agy",
	}), null, "rejects non-executable override without falling back");

	assert.equal(resolveAntigravityBinary({
		env: { PATH: "/usr/bin", LH_AGY_BINARY: "/opt/custom/agy" },
		platform: "linux",
		homeDir: "/home/dev",
		isExecutable: (p) => p === "/opt/custom/agy",
	}), "/opt/custom/agy");
});

test("acpUsage preserves finite non-negative thoughtTokens as reasoning when present", () => {
	const withThought = acpUsage({ inputTokens: 10, outputTokens: 3, thoughtTokens: 2, totalTokens: 15 });
	assert.equal(withThought.input, 10);
	assert.equal(withThought.output, 5);
	assert.equal(withThought.reasoning, 2);
	assert.equal(withThought.totalTokens, 15);

	const zeroThought = acpUsage({ inputTokens: 10, outputTokens: 3, thoughtTokens: 0 });
	assert.equal(zeroThought.reasoning, 0);

	const withoutThought = acpUsage({ inputTokens: 10, outputTokens: 3 });
	assert.equal("reasoning" in withoutThought, false);
	assert.equal(withoutThought.output, 3);
	assert.equal(withoutThought.totalTokens, 13);

	for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
		assert.equal("reasoning" in acpUsage({ inputTokens: 10, outputTokens: 3, thoughtTokens: bad }), false);
	}
});

test("inspectAntigravityInstallation classifies version states", async () => {
	const missing = await inspectAntigravityInstallation(() => null);
	assert.equal(missing.state, "not-found");

	const ok = await inspectAntigravityInstallation(
		() => "/usr/local/bin/agy",
		async () => "1.5.28\n",
	);
	assert.equal(ok.state, "meets-minimum");
	assert.equal(ok.version, "1.5.28");
	assert.equal(ok.minimumVersion, ANTIGRAVITY_MINIMUM_VERSION);

	const old = await inspectAntigravityInstallation(
		() => "/usr/local/bin/agy",
		async () => "1.4.0\n",
	);
	assert.equal(old.state, "update-required");
	assert.equal(old.version, "1.4.0");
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

test("permission requires the exact registered MCP tool name, never the displayed title", () => {
	const tools = [{ name: "ask_user_question" }];
	assert.equal(isLearnHarnessPermissionRequest({ toolCall: { name: "mcp_learnharness_ask_user_question" } }, tools), true);
	assert.equal(isLearnHarnessPermissionRequest({ toolCall: { name: "mcp_learnharness_ask_user_question_extra" } }, tools), false);
	assert.equal(isLearnHarnessPermissionRequest({ toolCall: { name: "mcp_learnharness_probe" } }, tools), false);
	assert.equal(isLearnHarnessPermissionRequest({ toolCall: { title: "Run mcp_learnharness_ask_user_question" } }, tools), false);
	assert.equal(isLearnHarnessPermissionRequest({ toolCall: { name: "ls" } }, tools), false);
	assert.equal(isLearnHarnessPermissionRequest({ toolCall: { name: "run_command", title: "Run mcp_learnharness_ask_user_question" } }, tools), false);
	assert.equal(isLearnHarnessPermissionRequest({ toolCall: { name: "mcp_learnharness_ask_user_question", title: "Run mcp_learnharness_other" } }, [...tools, { name: "other" }]), false);
	assert.equal(isLearnHarnessPermissionRequest({ toolCall: { name: "mcp_learnharness_ask_user_question", title: "Run mcp_learnharness_ask_user_question" } }, tools), true);
});

test("AcpClient replies to session/request_permission for both string and numeric JSON-RPC ids", async t => {
	const previousEnv = process.env.LH_AGY_DIAGNOSTICS;
	process.env.LH_AGY_DIAGNOSTICS = "1";
	t.after(() => { if (previousEnv === undefined) delete process.env.LH_AGY_DIAGNOSTICS; else process.env.LH_AGY_DIAGNOSTICS = previousEnv; });
	const logs = t.mock.method(console, "error", () => {});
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

	const client = new AcpClient(child, params => isLearnHarnessPermissionRequest(params, [{ name: "ask_user_question" }]));

	stdout.write(`${JSON.stringify({
		jsonrpc: "2.0",
		id: "1",
		method: "session/request_permission",
		params: {
			toolCall: { name: "mcp_learnharness_ask_user_question" },
			options: [{ optionId: "always", kind: "allow_always" }, { optionId: "allow", kind: "allow_once" }],
		},
	})}\n`);

	stdout.write(`${JSON.stringify({
		jsonrpc: "2.0",
		id: 2,
		method: "session/request_permission",
		params: {
			toolCall: { name: "run_command" },
			options: [
				{ optionId: "allow", kind: "allow_once" },
				{ optionId: "deny", kind: "reject_once" },
			],
		},
	})}\n`);

	stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "session/request_permission", params: { toolCall: { name: "mcp_learnharness_ask_user_question" }, options: [{ optionId: "always", kind: "allow_always" }] } })}\n`);
	await new Promise((resolve) => setTimeout(resolve, 25));
	client.close();

	const replies = written.join("").trim().split("\n").map((line) => JSON.parse(line) as { id: string | number; result: { outcome: { outcome: string; optionId?: string } } });
	assert.equal(replies.length, 3);
	assert.strictEqual(replies[0]?.id, "1");
	assert.deepEqual(replies[0]?.result.outcome, { outcome: "selected", optionId: "allow" });
	assert.strictEqual(replies[1]?.id, 2);
	assert.deepEqual(replies[1]?.result.outcome, { outcome: "selected", optionId: "deny" });
	assert.deepEqual(replies[2]?.result.outcome, { outcome: "cancelled" });
	assert.deepEqual(logs.mock.calls.map(call => call.arguments), [[`[agy-diag] acp.permissions ${JSON.stringify({ callbacks: 3, allowed: 2, rejected: 1, selectedAllow: 1, selectedReject: 1, cancelled: 1 })}`]]);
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

test("runVisualMaker routes Antigravity provider through ACP MCP tools instead of pi-ai tool loop", { timeout: 10000 }, async () => {
	const { runVisualMaker } = await import("../src/agent/subagents/visual-maker.ts");
	const { rejectAntigravityStream } = await import("../src/agent/antigravity/provider.ts");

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
				send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.28" }, agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } } } });
			} else if (msg.method === "session/new" || msg.method === "session/resume") {
				const srv = msg.params.mcpServers[0];
				mcpUrl = srv.url;
				mcpAuth = srv.headers.find((h) => h.name === "Authorization").value;
				await callMcp("tools/list", {});
				send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess_vm", configOptions: [{ id: "model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini Neon" }] }] } });
			} else if (msg.method === "session/set_model" || msg.method === "session/close") {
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
				model: modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" }),
				streamFn: rejectAntigravityStream,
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
