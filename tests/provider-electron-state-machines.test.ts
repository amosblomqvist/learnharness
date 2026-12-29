/**
 * Dedicated state-machine & concurrency regression tests for External Provider
 * bridges (Antigravity ACP, Claude Code CLI) and Electron shell / OAuth FSMs:
 * PROV-1, PROV-2, PROV-3, PROV-5, PROV-6, PROV-7, PROV-8, PROV-9, PROV-10.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import * as http from "node:http";
import { createRequire } from "node:module";
import * as net from "node:net";
import { tmpdir } from "node:os";
import path, { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import test, { after, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { createModels, type Message, type OAuthCredential, type Tool, type ToolResultMessage } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { xaiProvider } from "@earendil-works/pi-ai/providers/xai";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { Type } from "typebox";

import {
	AcpLearnerWriteError,
	closeLiveAcpSession,
	commitLiveAcpSession,
	createAcpFrontendAgent,
	type RunAcpBinary,
} from "../src/agent/antigravity/acp-agent.ts";
import { AcpClient } from "../src/agent/antigravity/acp-client.ts";
import { modelFromAntigravityOffer } from "../src/agent/antigravity/catalog.ts";
import { rejectAntigravityStream } from "../src/agent/antigravity/provider.ts";
import { CLAUDE_CODE_MODELS } from "../src/agent/claude-code/provider.ts";
import { createClaudeCodeStreamFunction, type RunClaude } from "../src/agent/claude-code/stream.ts";

const require = createRequire(import.meta.url);
const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);
const { createChatGPT, SCOPES } = require("../electron/chatgpt.cjs");
const { createSubscriptions } = require("../electron/subscriptions.cjs");

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/claude-code/fake-claude.mjs", import.meta.url));
const FIXTURES = fileURLToPath(new URL("./fixtures/claude-code/", import.meta.url));

function loadWaitUntilUp(): (url: string, tries?: number) => Promise<boolean> {
	const app = Object.assign(new EventEmitter(), {
		setName() {},
		getPath: () => "/fixture/LearnHarness",
		setPath() {},
		requestSingleInstanceLock: () => false,
		quit() {},
	});
	const context = {
		require: (id: string) => (id === "electron" ? { app } : mainRequire(id)),
		process: Object.assign(new EventEmitter(), { platform: "linux", argv: [], env: {} }),
		__dirname: dirname(mainFile),
		AbortController,
		URL,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		console: { log() {} },
	};
	runInNewContext(mainSource, context, { filename: mainFile });
	return runInNewContext("waitUntilUp", context) as (url: string, tries?: number) => Promise<boolean>;
}

describe("PROV-9: electron/main.cjs waitUntilUp overall deadline and cleanup", () => {
	const waitUntilUp = loadWaitUntilUp();

	it("bounds an accepted-but-stalled TCP socket by the overall deadline and closes the socket", async () => {
		const sockets = new Set<net.Socket>();
		let connections = 0;
		const server = net.createServer((socket) => {
			connections++;
			sockets.add(socket);
			socket.once("close", () => sockets.delete(socket));
			// Drain incoming bytes so EOF from activeRequest.destroy() closes the
			// server socket, while deliberately never writing HTTP response headers.
			socket.resume();
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const port = (server.address() as net.AddressInfo).port;
		const url = `http://127.0.0.1:${port}/`;
		try {
			const start = Date.now();
			await assert.rejects(waitUntilUp(url, 2), new RegExp(`server never answered on ${url}`));
			const elapsed = Date.now() - start;
			assert.ok(elapsed < 2000, `waitUntilUp hung instead of bounding stalled socket (${elapsed}ms)`);
			const deadline = Date.now() + 1000;
			while (sockets.size > 0 && Date.now() < deadline) await delay(10);
			assert.equal(sockets.size, 0, "stalled client socket must be destroyed on timeout");
			await delay(50);
			assert.equal(connections, 1, "timed-out waitUntilUp must not schedule further retries");
		} finally {
			for (const socket of sockets) socket.destroy();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it("resolves true on a healthy server and leaves no leaked sockets", async () => {
		const sockets = new Set<net.Socket>();
		let requests = 0;
		const server = http.createServer((_req, res) => {
			requests++;
			res.writeHead(200);
			res.end("ok");
		});
		server.on("connection", (socket) => {
			sockets.add(socket);
			socket.once("close", () => sockets.delete(socket));
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const port = (server.address() as net.AddressInfo).port;
		try {
			assert.equal(await waitUntilUp(`http://127.0.0.1:${port}/`, 5), true);
			const deadline = Date.now() + 1000;
			while (sockets.size > 0 && Date.now() < deadline) await delay(10);
			assert.equal(sockets.size, 0, "successful readiness check must close its HTTP socket");
			await delay(50);
			assert.equal(requests, 1);
		} finally {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it("rejects refused connections within the overall deadline without hanging", async () => {
		const reserve = net.createServer();
		await new Promise<void>((resolve) => reserve.listen(0, "127.0.0.1", resolve));
		const port = (reserve.address() as net.AddressInfo).port;
		await new Promise<void>((resolve) => reserve.close(() => resolve()));
		const url = `http://127.0.0.1:${port}/`;
		const start = Date.now();
		await assert.rejects(waitUntilUp(url, 1), new RegExp(`server never answered on ${url}`));
		assert.ok(Date.now() - start < 2000);
	});
});

describe("PROV-1 & PROV-2: Antigravity ACP turn-phase state machine edge cases", () => {
	const tmpEnv = process.platform === "win32" ? "TEMP" : "TMPDIR";
	const previousTmp = process.env[tmpEnv];
	const workdirRoot = mkdtempSync(join(tmpdir(), "lh-agy-fsm-"));
	process.env[tmpEnv] = workdirRoot;
	after(async () => {
		if (previousTmp === undefined) delete process.env[tmpEnv];
		else process.env[tmpEnv] = previousTmp;
		await fs.rm(workdirRoot, { recursive: true, force: true });
	});

	const model = modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" });
	const offer = { configOptions: [{ id: "model", type: "select", currentValue: model.id, options: [{ value: model.id, name: model.name }] }] };
	type Request = { id?: number; method: string; params?: Record<string, unknown> };

	function makeFakeAgy(handle: (message: Request, respond: (result: unknown, id?: number) => void, update: (update: unknown) => void) => void | Promise<void>) {
		const observed: Request[] = [];
		const run: RunAcpBinary = () => {
			const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
			const rl = createInterface({ input: stdin, crlfDelay: Infinity });
			const child = Object.assign(new EventEmitter(), {
				stdin, stdout, stderr, exitCode: null, signalCode: null,
				kill: () => { child.exitCode = 0 as never; rl.close(); stdout.end(); stderr.end(); child.emit("close", 0, null); return true; },
			});
			const send = (message: unknown) => { if (!stdout.destroyed && !stdout.writableEnded) stdout.write(`${JSON.stringify(message)}\n`); };
			rl.on("line", (line) => {
				const message = JSON.parse(line) as Request;
				if (!message.method) return;
				observed.push(message);
				const respond = (result: unknown, id = message.id) => send({ jsonrpc: "2.0", id, result });
				const update = (u: unknown) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fsm-session", update: u } });
				void (async () => {
					if (message.method === "initialize") {
						respond({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.28" }, agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } } });
						return;
					}
					if (message.method === "session/new") {
						for (const server of message.params?.mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>) {
							const headers = { "Content-Type": "application/json", ...Object.fromEntries(server.headers.map((h) => [h.name, h.value])) };
							await fetch(server.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: "list", method: "tools/list" }) });
						}
						respond({ sessionId: "fsm-session", configOptions: offer.configOptions });
						return;
					}
					if (message.method === "session/close") { respond({}); return; }
					await handle(message, respond, update);
				})().catch((err) => send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: String(err) } }));
			});
			return child as unknown as ChildProcessWithoutNullStreams;
		};
		return { run, observed };
	}

	it("PROV-1: onToolStart arriving during steer preparation rolls back steer without emitting duplicate wire events", { timeout: 5000 }, async () => {
		const firstStarted = Promise.withResolvers<void>();
		const prepEntered = Promise.withResolvers<void>();
		const prepRelease = Promise.withResolvers<void>();
		const triggerTool = Promise.withResolvers<void>();
		const toolStartObserved = Promise.withResolvers<void>();
		const secondPromptSeen = Promise.withResolvers<void>();
		let heldPermits = 0;
		let prepareCalls = 0;
		let permitHeldDuringTool: boolean | undefined;
		let originalId: number | undefined;
		let steerPrepPaused = false;
		const wireStarts: string[] = [];
		const wireEnds: string[] = [];

		const fake = makeFakeAgy(async (message, respond, update) => {
			if (message.method !== "session/prompt") return;
			if (originalId === undefined) {
				originalId = message.id;
				firstStarted.resolve();
				await triggerTool.promise;
				const servers = fake.observed.find((r) => r.method === "session/new")!.params!.mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>;
				const server = servers[0]!;
				await fetch(server.url, {
					method: "POST",
					headers: { "Content-Type": "application/json", ...Object.fromEntries(server.headers.map((h) => [h.name, h.value])) },
					body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fixture", arguments: {} } }),
				});
				await secondPromptSeen.promise;
				return;
			}
			secondPromptSeen.resolve();
			respond({ stopReason: "cancelled" }, originalId);
			update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "steer reply" } });
			respond({ stopReason: "end_turn" });
		});

		const tool = {
			name: "fixture", label: "Fixture", description: "Fixture", parameters: Type.Object({}),
			execute: async () => {
				permitHeldDuringTool = heldPermits > 0;
				return { content: [{ type: "text" as const, text: "mcp done" }], details: {} };
			},
		};
		const chatId = "fsm-prov1-prepare-rollback";
		const wrapped = createAcpFrontendAgent(new Agent({
			initialState: { model, systemPrompt: "Tutor", tools: [tool], thinkingLevel: "off" },
			streamFn: rejectAntigravityStream,
			prepareRequest: async () => {
				if (++prepareCalls === 2) {
					steerPrepPaused = true;
					prepEntered.resolve();
					await prepRelease.promise;
				}
			},
		}), {
			chatId,
			runAcp: fake.run,
			acquireRequest: async () => {
				heldPermits++;
				let released = false;
				return () => {
					if (released) return;
					released = true;
					heldPermits--;
					if (steerPrepPaused) toolStartObserved.resolve();
				};
			},
		});
		wrapped.subscribe((event) => {
			if (event.type === "message_start" && event.message.role === "user" && typeof event.message.content === "string") {
				wireStarts.push(event.message.content);
			}
			if (event.type === "message_end" && event.message.role === "user" && typeof event.message.content === "string") {
				wireEnds.push(event.message.content);
			}
		});
		try {
			const run = wrapped.prompt("initial");
			await firstStarted.promise;
			wrapped.steer({ role: "user", content: "mid-prepare steer", timestamp: Date.now() });
			await prepEntered.promise;
			triggerTool.resolve();
			await toolStartObserved.promise;
			prepRelease.resolve();
			await run;

			assert.equal(permitHeldDuringTool, false);
			assert.equal(heldPermits, 0);
			assert.deepEqual(wireStarts.filter((c) => c === "mid-prepare steer"), ["mid-prepare steer"]);
			assert.deepEqual(wireEnds.filter((c) => c === "mid-prepare steer"), ["mid-prepare steer"]);
			const messages = wrapped.state.messages.filter((m) => m.role !== "system");
			const toolIdx = messages.findIndex((m) => m.role === "toolResult");
			const steerIdx = messages.findIndex((m) => m.role === "user" && m.content === "mid-prepare steer");
			assert.ok(toolIdx >= 0 && steerIdx > toolIdx, "Prompt 1 toolResult must precede rolled-back steer in transcript");
			assert.ok(commitLiveAcpSession(chatId, messages));
		} finally {
			prepRelease.resolve();
			triggerTool.resolve();
			await closeLiveAcpSession(chatId);
		}
	});

	it("R2: onToolStart arriving mid-batch during steer emission never duplicates message_start/message_end and keeps state.messages 1-to-1 with wire events", { timeout: 5000 }, async () => {
		const firstStarted = Promise.withResolvers<void>();
		const emitEntered = Promise.withResolvers<void>();
		const emitRelease = Promise.withResolvers<void>();
		const triggerTool = Promise.withResolvers<void>();
		const toolStartObserved = Promise.withResolvers<void>();
		const toolFinished = Promise.withResolvers<void>();
		let heldPermits = 0;
		let permitHeldDuringTool: boolean | undefined;
		let originalId: number | undefined;
		let pausedOnFirstSteer = false;
		const wireStartEvents: AgentMessage[] = [];
		const wireEndEvents: AgentMessage[] = [];

		const fake = makeFakeAgy(async (message, respond, update) => {
			if (message.method !== "session/prompt") return;
			if (originalId === undefined) {
				originalId = message.id;
				firstStarted.resolve();
				await triggerTool.promise;
				const servers = fake.observed.find((r) => r.method === "session/new")!.params!.mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>;
				const server = servers[0]!;
				await fetch(server.url, {
					method: "POST",
					headers: { "Content-Type": "application/json", ...Object.fromEntries(server.headers.map((h) => [h.name, h.value])) },
					body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fixture", arguments: {} } }),
				});
				toolFinished.resolve();
				return;
			}
			await toolFinished.promise;
			respond({ stopReason: "cancelled" }, originalId);
			update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "steer batch reply" } });
			respond({ stopReason: "end_turn" });
		});

		const tool = {
			name: "fixture", label: "Fixture", description: "Fixture", parameters: Type.Object({}),
			execute: async () => {
				permitHeldDuringTool = heldPermits > 0;
				return { content: [{ type: "text" as const, text: "mcp done" }], details: {} };
			},
		};
		const chatId = "fsm-r2-no-duplicate-steer-events";
		const wrapped = createAcpFrontendAgent(new Agent({
			initialState: { model, systemPrompt: "Tutor", tools: [tool], thinkingLevel: "off" },
			streamFn: rejectAntigravityStream,
			steeringMode: "all",
		}), {
			chatId,
			runAcp: fake.run,
			acquireRequest: async () => {
				heldPermits++;
				let released = false;
				return () => {
					if (released) return;
					released = true;
					heldPermits--;
					if (pausedOnFirstSteer) toolStartObserved.resolve();
				};
			},
		});
		wrapped.subscribe(async (event) => {
			if (event.type === "message_start") {
				wireStartEvents.push(event.message);
				if (!pausedOnFirstSteer && event.message.role === "user" && event.message.content === "batch steer 1") {
					pausedOnFirstSteer = true;
					emitEntered.resolve();
					await emitRelease.promise;
				}
			} else if (event.type === "message_end") {
				wireEndEvents.push(event.message);
			}
		});
		try {
			const run = wrapped.prompt("initial");
			await firstStarted.promise;
			// Queue a 2-message steer batch so steeringMode:"all" drains both together.
			wrapped.steer({ role: "user", content: "batch steer 1", timestamp: Date.now() });
			// Second message joins the same drain when queued before serialize runs.
			wrapped.steer({ role: "user", content: "batch steer 2", timestamp: Date.now() });
			await emitEntered.promise;
			triggerTool.resolve();
			await toolStartObserved.promise;
			emitRelease.resolve();
			await run;

			assert.equal(permitHeldDuringTool, false, "MCP tool must run without holding request permit");
			assert.equal(heldPermits, 0, "all request permits must be released");
			assert.equal(wireStartEvents.filter((m) => m.role === "user" && m.content === "batch steer 1").length, 1, "batch steer 1 message_start must fire exactly once");
			assert.equal(wireEndEvents.filter((m) => m.role === "user" && m.content === "batch steer 1").length, 1, "batch steer 1 message_end must fire exactly once");
			assert.equal(wireStartEvents.filter((m) => m.role === "user" && m.content === "batch steer 2").length, 1, "batch steer 2 message_start must fire exactly once");
			assert.equal(wireEndEvents.filter((m) => m.role === "user" && m.content === "batch steer 2").length, 1, "batch steer 2 message_end must fire exactly once");
			const messages = wrapped.state.messages.filter((m) => m.role !== "system");
			assert.equal(wireEndEvents.length, messages.length, "wire message_end count must match non-system state.messages 1-to-1");
			assert.deepEqual(
				wireEndEvents.map((m) => (m.role === "user" ? `user:${String(m.content)}` : m.role)),
				messages.map((m) => (m.role === "user" ? `user:${String(m.content)}` : m.role)),
				"wire message_end order must match state.messages strictly 1-to-1",
			);
			assert.ok(commitLiveAcpSession(chatId, messages));
		} finally {
			emitRelease.resolve();
			triggerTool.resolve();
			toolFinished.resolve();
			await closeLiveAcpSession(chatId);
		}
	});

	it("Q285/R2: steer emits before sendPrompt arms pendingJoin so revocation during held stdin write does not prematurely close ACP", { timeout: 5000 }, async (t) => {
		const firstStarted = Promise.withResolvers<void>();
		const releaseFirst = Promise.withResolvers<void>();
		const stdinHeld = Promise.withResolvers<(error?: Error | null) => void>();
		const owner = new AbortController();
		const observedUsage: number[] = [];
		const eventsBeforeStdin: string[] = [];
		let stdinCaptured = false;
		let automaticResponse: Promise<unknown> | undefined;
		let failWrite: ((error?: Error | null) => void) | undefined;

		const originalRequest = AcpClient.prototype.request;
		t.mock.method(AcpClient.prototype, "request", function (this: InstanceType<typeof AcpClient>, ...args: Parameters<typeof originalRequest>) {
			if (args[0] !== "session/prompt") return originalRequest.apply(this, args);
			if (!automaticResponse) return automaticResponse = originalRequest.apply(this, args);
			const stdin = (this as unknown as { child: { stdin: { write(line: string, callback: (error?: Error | null) => void): boolean } } }).child.stdin;
			const originalWrite = stdin.write.bind(stdin);
			stdin.write = (line, callback) => {
				stdin.write = originalWrite;
				if (!line.includes("held learner join")) return originalWrite(line, callback);
				stdinCaptured = true;
				stdinHeld.resolve(callback);
				return false;
			};
			return originalRequest.apply(this, args);
		});

		const fake = makeFakeAgy(async (message, respond, update) => {
			if (message.method !== "session/prompt") return;
			firstStarted.resolve();
			await releaseFirst.promise;
			update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "automatic reply" } });
			respond({ stopReason: "end_turn", usage: { inputTokens: 4, outputTokens: 2 } });
		});

		const chatId = "fsm-q285-pending-join-revoke";
		const authority = {
			signal: owner.signal,
			assertCurrent: () => owner.signal.throwIfAborted(),
		};
		const wrapped = createAcpFrontendAgent(new Agent({
			initialState: { model, systemPrompt: "Tutor", tools: [], thinkingLevel: "off" },
			streamFn: rejectAntigravityStream,
		}), {
			chatId,
			runAcp: fake.run,
			authority,
			steerAuthority: { ...authority, isAutomatic: (message) => message.role !== "user" },
			onUsage: (usage) => { observedUsage.push(usage.totalTokens); },
		});
		wrapped.subscribe((event) => {
			if (!stdinCaptured && (event.type === "message_start" || event.type === "message_end") && event.message.role === "user" && event.message.content === "held learner join") {
				eventsBeforeStdin.push(event.type);
			}
		});
		try {
			const run = wrapped.prompt([{ role: "custom", customType: "subagent-steer", content: "automatic cargo", display: false, timestamp: Date.now() } as AgentMessage]);
			await firstStarted.promise;
			wrapped.steer({ role: "user", content: "held learner join", timestamp: Date.now() });
			failWrite = await stdinHeld.promise;
			assert.deepEqual(eventsBeforeStdin, ["message_start", "message_end"], "steer wire events must finish before sendPrompt arms pendingJoin");

			// Revoke while pendingJoin is unsettled: ACP client must stay open until stdin receipt resolves.
			owner.abort();
			releaseFirst.resolve();
			assert.ok(automaticResponse);
			const result = await automaticResponse as { usage?: { outputTokens?: number } };
			assert.equal(result?.usage?.outputTokens, 2, "automatic response must arrive before failed learner join closes the revoked client");

			failWrite(Object.assign(new Error("broken pipe"), { code: "EPIPE" }));
			failWrite = undefined;
			await assert.rejects(run, AcpLearnerWriteError);
			assert.deepEqual(observedUsage, [6], "admitted automatic response usage must still be accounted");
		} finally {
			releaseFirst.resolve();
			failWrite?.(new Error("fixture cleanup"));
			await closeLiveAcpSession(chatId);
		}
	});
});

describe("PROV-3: Claude Code CLI single-call admitted MCP cancellation forces clean replay", () => {
	it("retires single-tool parked process on cancel-call so continuation replays instead of hanging", async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "claude-prov3-single-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const stdinFile = join(dir, "stdin.jsonl");
		const callA = { id: "toolu_single_admitted_cancel", name: "read", arguments: { path: "only.md" } };
		const streamEvent = (event: object) => JSON.stringify({ type: "stream_event", event });
		const scenario1 = join(dir, "s1.jsonl");
		writeFileSync(scenario1, [
			streamEvent({ type: "message_start", message: { usage: {} } }),
			streamEvent({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: callA.id, name: `mcp__learnharness__${callA.name}`, input: {} } }),
			streamEvent({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(callA.arguments) } }),
			streamEvent({ type: "content_block_stop", index: 0 }),
			streamEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
			streamEvent({ type: "message_stop" }),
			JSON.stringify({ fake: "start-call", ...callA }),
			JSON.stringify({ fake: "wait-for-message" }),
			JSON.stringify({ fake: "cancel-call", id: callA.id }),
			JSON.stringify({ fake: "hold" }),
		].join("\n") + "\n");
		const scenario2 = join(dir, "s2.jsonl");
		writeFileSync(scenario2, readFileSync(join(FIXTURES, "text.jsonl"), "utf8"));

		const children: ChildProcessWithoutNullStreams[] = [];
		const runClaude: RunClaude = (args, options) => {
			const first = children.length === 0;
			const child = spawn(process.execPath, [FAKE_CLAUDE, ...args], {
				cwd: options.cwd,
				env: { ...options.env, FAKE_CLAUDE_SCENARIO: first ? scenario1 : scenario2, ...(first ? {} : { FAKE_CLAUDE_STDIN: stdinFile }) },
				stdio: ["pipe", "pipe", "pipe", "ipc"],
			}) as ChildProcessWithoutNullStreams;
			t.after(() => child.kill("SIGKILL"));
			children.push(child);
			return child;
		};

		const readTool: Tool = { name: "read", description: "Read", parameters: { type: "object", properties: {} } };
		const hi: Message = { role: "user", content: "hi", timestamp: 0 };
		const model = CLAUDE_CODE_MODELS[0]!;
		const streamFn = createClaudeCodeStreamFunction(runClaude);
		const firstEvents = [];
		for await (const e of streamFn(model, normalizeContext({ systemPrompt: "Tutor", messages: [hi], tools: [readTool] }), { sessionId: "prov3-single" })) firstEvents.push(e);
		const firstDone = firstEvents.at(-1);
		assert.ok(firstDone?.type === "done");

		const parked = children[0]!;
		parked.send("cancel single admitted call");
		if (parked.exitCode === null && parked.signalCode === null) {
			await once(parked, "exit", { signal: AbortSignal.timeout(2000) });
		}

		const resultMsg: ToolResultMessage = { role: "toolResult", toolCallId: callA.id, toolName: callA.name, content: [{ type: "text", text: "real single result" }], isError: false, timestamp: 0 };
		const secondEvents = [];
		for await (const e of streamFn(model, normalizeContext({ systemPrompt: "Tutor", messages: [hi, firstDone.message, resultMsg], tools: [readTool] }), { sessionId: "prov3-single" })) secondEvents.push(e);
		const secondDone = secondEvents.at(-1);
		assert.ok(secondDone?.type === "done");
		assert.equal(children.length, 2);
		assert.match(readFileSync(stdinFile, "utf8"), /real single result/);
	});
});

describe("PROV-5, PROV-8, PROV-10: Electron ChatGPT OAuth FSM recovery & suspension invariants", () => {
	test("startup read failure with saved credentials keeps storageDenied fail-closed until login() succeeds", async () => {
		const { privateKey, publicKey } = await generateKeyPair("RS256");
		const jwk = { ...await exportJWK(publicKey), kid: "fsm-key", alg: "RS256", use: "sig" };
		const signed = (client: string, nonce: string) =>
			new SignJWT({ nonce, email: "fsm@example.invalid" })
				.setProtectedHeader({ alg: "RS256", kid: "fsm-key" })
				.setIssuer("https://auth.openai.com")
				.setSubject("fsm-user")
				.setAudience(client)
				.setIssuedAt()
				.setExpirationTime("1h")
				.sign(privateKey);

		let saved: any = {
			version: 1,
			hostId: "urn:uuid:00000000-0000-4000-8000-000000000099",
			activeId: "saved-acct",
			registrations: [{
				id: "saved-acct",
				clientId: "oaiapp_saved",
				issuer: "https://auth.openai.com",
				subject: "fsm-user",
				tokens: { idToken: "old-id", accessToken: "old-access", refreshToken: "old-refresh", scopes: SCOPES, expiresAt: Date.now() + 3600_000 },
			}],
		};
		let failRead = true;
		let authUrl!: URL;
		const completed = Promise.withResolvers<void>();
		let armed = false;
		const service = createChatGPT({
			store: {
				async read() {
					if (failRead) throw Object.assign(new Error("EACCES"), { code: "storage" });
					return structuredClone(saved);
				},
				async write(next: any) { saved = structuredClone(next); },
			},
			openExternal: async (url: string) => { authUrl = new URL(url); },
			onChange: (push: any) => { if (armed && !push.status.pending) completed.resolve(); },
			fetch: async (target: string, init: RequestInit = {}) => {
				if (target.endsWith("jwks.json")) return Response.json({ keys: [jwk] });
				if (target.endsWith("/oauth/token")) {
					const form = init.body as URLSearchParams;
					return Response.json({
						access_token: "fresh-access", refresh_token: "fresh-refresh",
						id_token: await signed(form.get("client_id")!, authUrl.searchParams.get("nonce")!),
						token_type: "Bearer", expires_in: 3600, scope: SCOPES.join(" "),
					});
				}
				if (target.endsWith("/models")) return Response.json({ models: [{ slug: "gpt-5", display_name: "GPT-5", visibility: "list" }] });
				throw new Error(`unexpected fetch: ${target}`);
			},
		});
		try {
			// Initial read fails -> storageDenied = true, init cleared.
			const bad = await service.status();
			assert.equal(bad.available, false);
			// File becomes readable -> status loads state, but storageDenied remains true (no silent lease!).
			failRead = false;
			const afterFix = await service.status();
			assert.equal(afterFix.available, true);
			assert.equal(afterFix.accounts[0].connected, false);
			await assert.rejects(service.lease(false, { expectedAccountId: "saved-acct", expectedAuthorityRevision: service.stamp().authorityRevision, selectedModelId: "gpt-5" }), /disconnected/);
			// Explicit login() now succeeds and restores connectivity without restarting.
			armed = true;
			await service.login("saved-acct");
			const cb = new URL(authUrl.searchParams.get("redirect_uri")!);
			cb.search = new URLSearchParams({ state: authUrl.searchParams.get("state")!, code: "code-1", client_id: "oaiapp_saved" }).toString();
			assert.equal((await fetch(cb)).status, 200);
			await completed.promise;
			const recovered = await service.status();
			assert.equal(recovered.accounts[0].connected, true);
			assert.equal(recovered.error, null);
		} finally {
			service.close();
		}
	});
});

describe("PROV-6: Electron native subscription disconnect/login serialization invariant", () => {
	test("disconnect() during login() commit serializes delete after save without deadlocking store.delete", async () => {
		const directory = await fs.mkdtemp(path.join(tmpdir(), "lh-sub-fsm-"));
		const cred: OAuthCredential = { type: "oauth", access: "fixture-xai-access", refresh: "fixture-refresh", expires: Date.now() + 3600_000 };
		let state: any = { version: 1, allowBackgroundUse: true };
		const writeOrder: string[] = [];
		const hold = Promise.withResolvers<void>();
		const entered = Promise.withResolvers<void>();
		const stores = {
			xai: {
				read: async () => structuredClone(state),
				write: async (next: any) => {
					const label = next.credential ? "save-cred" : "delete-cred";
					writeOrder.push(label);
					if (label === "save-cred" && writeOrder.length === 1) {
						entered.resolve();
						await hold.promise;
					}
					state = structuredClone(next);
				},
			},
		};
		const factory = (id: string) => {
			const native = id === "xai" ? xaiProvider() : githubCopilotProvider();
			return { ...native, auth: { ...native.auth, oauth: { ...native.auth.oauth!, login: async () => cred, refresh: async () => cred } } };
		};
		const controller = createSubscriptions({
			directory,
			stores,
			sdk: { createModels, githubCopilotProvider: () => factory("github-copilot"), xaiProvider: () => factory("xai") },
			openExternal: async () => {},
		});
		try {
			await controller.ready;
			const loginPromise = controller.login("xai", true);
			await entered.promise;
			const disconnectPromise = controller.disconnect("xai");
			hold.resolve();
			await Promise.all([loginPromise, disconnectPromise]);
			assert.deepEqual(writeOrder, ["save-cred", "delete-cred"]);
			assert.equal((await controller.status()).find((s: any) => s.providerId === "xai").connected, false);
		} finally {
			hold.resolve();
			controller.close();
			await fs.rm(directory, { recursive: true, force: true });
		}
	});
});
