import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import test from "node:test";
import type { AgentToolCallOutcome, AgentToolUpdateCallback } from "@earendil-works/pi-agent-core";
import type { AnyAgentTool } from "../src/agent/tool-execute.ts";
import type { AssistantMessage, JsonObject } from "@earendil-works/pi-ai";
import { Type } from "typebox";

import { createDirectMcpServer, type DirectMcpCallbacks, type DirectMcpServer } from "../src/agent/antigravity/mcp-server.ts";

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => { resolve = done; });
	return { promise, resolve };
}

function callbacks(overrides: Partial<DirectMcpCallbacks> = {}): DirectMcpCallbacks {
	return {
		onToolStart: (toolCall) => {
			const assistantMessage: AssistantMessage = {
				role: "assistant", api: "antigravity-acp", provider: "antigravity", model: "fixture",
				content: [toolCall], stopReason: "toolUse", timestamp: 1,
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			};
			return { assistantMessage, context: { messages: [assistantMessage] } };
		},
		onToolEnd: () => undefined,
		...overrides,
	};
}

function rpc(server: DirectMcpServer) {
	let id = 0;
	const headers = Object.fromEntries(server.mcpServer.headers.map(({ name, value }) => [name, value]));
	return {
		call: async (name: string, args: JsonObject = {}, requestId = ++id) => {
			const response = await fetch(server.mcpServer.url, {
				method: "POST", headers,
				body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method: "tools/call", params: { name, arguments: args } }),
			});
			assert.equal(response.status, 200);
			return (await response.json()).result;
		},
		cancel: async (requestId: number) => {
			const response = await fetch(server.mcpServer.url, {
				method: "POST", headers,
				body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId } }),
			});
			assert.equal(response.status, 202);
		},
	};
}

async function listTools(server: DirectMcpServer): Promise<Response> {
	return fetch(server.mcpServer.url, {
		method: "POST", headers: Object.fromEntries(server.mcpServer.headers.map(({ name, value }) => [name, value])),
		body: JSON.stringify({ jsonrpc: "2.0", id: "list", method: "tools/list" }),
	});
}

async function activate(server: DirectMcpServer, tools: AnyAgentTool[], handlers: DirectMcpCallbacks): Promise<void> {
	const response = await listTools(server);
	assert.equal(response.status, 200);
	const listed = (await response.json()).result.tools;
	assert.deepEqual(listed.map((entry: { name: string }) => entry.name), tools.map(tool => tool.name));
	await server.waitForToolList(new AbortController().signal);
	server.beginTurn(tools, handlers);
}

function tool(name: string, execute: AnyAgentTool["execute"]): AnyAgentTool {
	return { name, label: name, description: name, parameters: Type.Object({}), execute };
}

const ok = { content: [{ type: "text" as const, text: "done" }], details: { saved: true } };

test("opt-in MCP diagnostics aggregate admission and call outcomes without raw protocol data", async t => {
	const previous = process.env.LH_AGY_DIAGNOSTICS;
	const logs: string[] = [];
	t.mock.method(console, "error", (line: string) => { logs.push(line); });
	process.env.LH_AGY_DIAGNOSTICS = "1";
	let server: DirectMcpServer | undefined;
	try {
		const fixture: AnyAgentTool = { ...tool("DO_NOT_LOG_REGISTERED_NAME", async () => ok), parameters: Type.Object({ count: Type.Number({ description: "DO_NOT_LOG_SCHEMA_DESCRIPTION" }) }) };
		server = await createDirectMcpServer([fixture]);
		await activate(server, [fixture], callbacks());
		assert.equal((await rpc(server).call(fixture.name, { count: 1 })).isError, false);
		assert.equal((await rpc(server).call(fixture.name, { count: "DO_NOT_LOG_ARGUMENT" })).isError, true);
		const headers = Object.fromEntries(server.mcpServer.headers.map(({ name, value }) => [name, value]));
		const unknown = await fetch(server.mcpServer.url, {
			method: "POST", headers,
			body: JSON.stringify({ jsonrpc: "2.0", id: "DO_NOT_LOG_REQUEST_ID", method: "tools/call", params: { name: "DO_NOT_LOG_UNREGISTERED_NAME" } }),
		});
		assert.equal((await unknown.json()).error.code, -32602);
		await server.close();
		const output = logs.join("\n");
		assert.equal(logs.length, 3);
		assert.match(logs[0]!, /mcp\.setup.*"result":"ready".*"registryTools":1.*"listResponses":1/);
		assert.match(logs[1]!, /mcp\.admission.*"registryTools":1.*"listResponses":1/);
		const summary = JSON.parse(logs[2]!.slice(logs[2]!.indexOf("{")));
		assert.deepEqual(summary, {
			registryTools: 1, admitted: true, setupFailed: false, listRequests: 1, listResponses: 1,
			callRequests: 3, callStarts: 2, callOutcomes: 2, callOk: 1, callErrors: 1, callPreExecutionErrors: 1,
			callAborted: 0, callRejected: 1, callResponses: 2, unknownTool: 1,
		});
		assert.ok(!output.includes("DO_NOT_LOG_"));
		assert.ok(!output.includes(server.mcpServer.url));
		assert.ok(!output.includes(server.mcpServer.headers[0]!.value));
		delete process.env.LH_AGY_DIAGNOSTICS;
		const quiet = await createDirectMcpServer([fixture]);
		try {
			await activate(quiet, [fixture], callbacks());
			assert.equal((await rpc(quiet).call(fixture.name, { count: 1 })).isError, false);
		} finally {
			await quiet.close();
		}
		assert.equal(logs.length, 3, "diagnostics remain opt-in");
	} finally {
		await server?.close();
		if (previous === undefined) delete process.env.LH_AGY_DIAGNOSTICS;
		else process.env.LH_AGY_DIAGNOSTICS = previous;
	}
});

test("only a completed valid tool-list response on the current server admits the exact advertised registry", async () => {
	const fixture = tool("fixture", async () => ok);
	const server = await createDirectMcpServer([fixture]);
	try {
		const signal = new AbortController().signal;
		assert.throws(() => server.beginTurn([fixture], callbacks()), /tool list was not fetched/);
		const body = JSON.stringify({ jsonrpc: "2.0", id: "list", method: "tools/list" });
		assert.equal((await fetch(server.mcpServer.url, { method: "POST", body })).status, 401);
		const headers = Object.fromEntries(server.mcpServer.headers.map(({ name, value }) => [name, value]));
		assert.equal((await fetch(new URL("/.well-known/fixture", server.mcpServer.url))).status, 404);
		assert.equal((await fetch(server.mcpServer.url, { headers })).status, 405);
		const unknown = await fetch(server.mcpServer.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: "other", method: "resources/list" }) });
		assert.equal((await unknown.json()).error.code, -32601);
		const invalidList = await fetch(server.mcpServer.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: "invalid", method: "tools/list", params: { cursor: "not-paginated" } }) });
		assert.equal((await invalidList.json()).error.code, -32602);
		await assert.rejects(server.waitForToolList(signal, 20), /did not fetch/);
		const abort = new AbortController();
		const abortedWait = server.waitForToolList(abort.signal);
		abort.abort();
		await assert.rejects(abortedWait, /Operation aborted/);
		const wait = server.waitForToolList(signal);
		const listed = await listTools(server);
		assert.deepEqual((await listed.json()).result.tools, [{ name: fixture.name, description: fixture.description, inputSchema: JSON.parse(JSON.stringify(fixture.parameters)) }]);
		await wait;
		assert.throws(() => server.beginTurn([{ ...fixture, description: "different" }], callbacks()), /registry changed/);
		server.beginTurn([fixture], callbacks());
		assert.equal((await rpc(server).call(fixture.name)).isError, false);
	} finally {
		await server.close();
	}
});

for (const [label, earlyCall] of [
	["valid", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fixture", arguments: {} } }],
	["malformed id", { jsonrpc: "2.0", id: {}, method: "tools/call", params: { name: "fixture" } }],
	["missing id", { jsonrpc: "2.0", method: "tools/call", params: { name: "fixture" } }],
	["malformed arguments", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fixture", arguments: [] } }],
] as const) {
	test(`an authenticated ${label} tool call before admission permanently fails setup`, async () => {
		let executions = 0;
		const fixture = tool("fixture", async () => { executions++; return ok; });
		const server = await createDirectMcpServer([fixture]);
		try {
			const headers = Object.fromEntries(server.mcpServer.headers.map(({ name, value }) => [name, value]));
			const early = await fetch(server.mcpServer.url, { method: "POST", headers, body: JSON.stringify(earlyCall) });
			await early.text();
			// Discovering a correct registry later cannot clear the failure or
			// authorize a prompt against this native process.
			const list = await listTools(server);
			assert.equal((await list.json()).result.tools[0].name, fixture.name);
			await assert.rejects(server.waitForToolList(new AbortController().signal), /MCP setup failed/);
			assert.throws(() => server.beginTurn([fixture], callbacks()), /MCP setup failed/);
			assert.equal(executions, 0);
		} finally {
			await server.close();
		}
	});
}

test("an early tool call after list readiness but before beginTurn still prevents admission", async () => {
	const fixture = tool("fixture", async () => ok);
	const server = await createDirectMcpServer([fixture]);
	try {
		await (await listTools(server)).text();
		await server.waitForToolList(new AbortController().signal);
		assert.equal((await rpc(server).call(fixture.name)).isError, true);
		assert.throws(() => server.beginTurn([fixture], callbacks()), /MCP setup failed/);
	} finally {
		await server.close();
	}
});

test("a setup POST with an incomplete body cannot race the tool list admission", { timeout: 3_000 }, async () => {
	let executions = 0;
	const fixture = tool("fixture", async () => { executions++; return ok; });
	const server = await createDirectMcpServer([fixture]);
	try {
		const headers = Object.fromEntries(server.mcpServer.headers.map(({ name, value }) => [name, value]));
		const req = request(server.mcpServer.url, { method: "POST", headers: { ...headers, Expect: "100-continue" } });
		const continued = once(req, "continue");
		const response = once(req, "response");
		req.flushHeaders();
		await continued;
		const wait = server.waitForToolList(new AbortController().signal);
		const rejected = assert.rejects(wait, /MCP setup failed/);
		const list = await listTools(server);
		await list.text();
		assert.throws(() => server.beginTurn([fixture], callbacks()), /setup requests still pending/);
		req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: fixture.name } }));
		const [res] = await response;
		res.resume();
		await rejected;
		assert.throws(() => server.beginTurn([fixture], callbacks()), /MCP setup failed/);
		assert.equal(executions, 0);
	} finally {
		await server.close();
	}
});

test("closing an unlisted MCP server interrupts setup readiness", async () => {
	const server = await createDirectMcpServer([]);
	const wait = server.waitForToolList(new AbortController().signal);
	const rejected = assert.rejects(wait, /closed during setup/);
	await server.close();
	await rejected;
});

test("direct MCP requires its private bearer token and refuses foreign origins", async () => {
	let executions = 0;
	const fixture = tool("fixture", async () => { executions++; return ok; });
	const server = await createDirectMcpServer([fixture]);
	try {
		assert.equal(new URL(server.mcpServer.url).hostname, "127.0.0.1");
		await activate(server, [fixture], callbacks());
		const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: fixture.name } });
		const noToken = await fetch(server.mcpServer.url, { method: "POST", body });
		assert.equal(noToken.status, 401);
		const foreignOrigin = await fetch(server.mcpServer.url, {
			method: "POST", body,
			headers: { ...Object.fromEntries(server.mcpServer.headers.map(({ name, value }) => [name, value])), Origin: "https://example.invalid" },
		});
		assert.equal(foreignOrigin.status, 403);
		assert.equal(executions, 0);
		assert.equal((await rpc(server).call(fixture.name)).isError, false);
		assert.equal(executions, 1);
	} finally {
		await server.close();
	}
});

test("harmless discovery is inert, but an invalid tool transport call revokes native admission", async () => {
	let executions = 0;
	const errors: Error[] = [];
	const fixture = tool("fixture", async () => { executions++; return ok; });
	const server = await createDirectMcpServer([fixture]);
	try {
		await activate(server, [fixture], callbacks({ onTransportFailure: error => { errors.push(error); } }));
		const headers = Object.fromEntries(server.mcpServer.headers.map(({ name, value }) => [name, value]));
		assert.equal((await fetch(new URL("/.well-known/fixture", server.mcpServer.url))).status, 404);
		assert.equal((await fetch(server.mcpServer.url, { headers })).status, 405);
		const unknown = await fetch(server.mcpServer.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/list" }) });
		assert.equal((await unknown.json()).error.code, -32601);
		assert.equal(errors.length, 0);
		assert.equal((await rpc(server).call(fixture.name)).isError, false);
		const badCall = await fetch(server.mcpServer.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "unknown" } }) });
		assert.equal((await badCall.json()).error.code, -32602);
		assert.equal(errors.length, 1);
		assert.match(errors[0]!.message, /Unknown LearnHarness tool/);
		assert.equal((await rpc(server).call(fixture.name)).isError, true);
		assert.equal(executions, 1);
	} finally {
		await server.close();
	}
});

test("authenticated oversized MCP bodies are rejected before tool execution", { timeout: 5_000 }, async () => {
	let executions = 0;
	const fixture = tool("fixture", async () => { executions++; return ok; });
	const server = await createDirectMcpServer([fixture]);
	try {
		const headers = Object.fromEntries(server.mcpServer.headers.map(({ name, value }) => [name, value]));
		const oversized = 17 * 1024 * 1024;
		// Declared oversize can be rejected without ever buffering its body.
		const declared = request(server.mcpServer.url, { method: "POST", headers: { ...headers, "Content-Length": oversized } });
		const declaredResponse = once(declared, "response");
		declared.flushHeaders();
		const [first] = await declaredResponse;
		assert.equal(first.statusCode, 413);
		first.resume();
		declared.destroy();
		await assert.rejects(server.waitForToolList(new AbortController().signal), /MCP setup failed.*request body too large/);
		// The same limit applies to actual bytes, not only Content-Length.
		// Use a fresh server so the declared-length failure cannot satisfy
		// the chunked-upload assertion. The server may close its socket while
		// the client is still writing; either a 413 or expected write reset
		// is acceptable only with the specific body-limit failure latched.
		const chunkedServer = await createDirectMcpServer([fixture]);
		try {
			const chunkedHeaders = Object.fromEntries(chunkedServer.mcpServer.headers.map(({ name, value }) => [name, value]));
			const chunked = request(chunkedServer.mcpServer.url, { method: "POST", headers: { ...chunkedHeaders, "Transfer-Encoding": "chunked" } });
			let status: number | undefined;
			let writeError: NodeJS.ErrnoException | undefined;
			chunked.on("response", response => { status = response.statusCode; response.resume(); });
			chunked.on("error", error => { writeError = error; });
			// Unlike events.once(), this does not reject on the expected socket
			// write error; inspect both events after the request has closed.
			const closed = new Promise<void>(resolve => chunked.once("close", resolve));
			chunked.end(Buffer.alloc(oversized, 0x20));
			await closed;
			if (writeError) assert.ok(writeError.code === "EPIPE" || writeError.code === "ECONNRESET", String(writeError));
			if (status !== undefined) assert.equal(status, 413);
			else assert.ok(writeError, "Expected either HTTP 413 or an over-limit socket teardown");
			await assert.rejects(chunkedServer.waitForToolList(new AbortController().signal), /MCP setup failed.*request body too large/);
			assert.equal(executions, 0);
		} finally {
			await chunkedServer.close();
		}
		const activeServer = await createDirectMcpServer([fixture]);
		try {
			const errors: Error[] = [];
			await activate(activeServer, [fixture], callbacks({ onTransportFailure: error => { errors.push(error); } }));
			const activeHeaders = Object.fromEntries(activeServer.mcpServer.headers.map(({ name, value }) => [name, value]));
			const activeOversize = request(activeServer.mcpServer.url, { method: "POST", headers: { ...activeHeaders, "Content-Length": oversized } });
			const activeResponse = once(activeOversize, "response");
			activeOversize.flushHeaders();
			const [third] = await activeResponse;
			assert.equal(third.statusCode, 413);
			third.resume();
			activeOversize.destroy();
			assert.equal(errors.length, 1);
			assert.equal((await rpc(activeServer).call(fixture.name)).isError, true);
			assert.equal(executions, 0);
		} finally {
			await activeServer.close();
		}
	} finally {
		await server.close();
	}
});

test("direct MCP uses native argument preparation, validation, hooks and result semantics", async () => {
	const calls: string[] = [];
	const outcomes: AgentToolCallOutcome[] = [];
	const fixture: AnyAgentTool = {
		name: "fixture", label: "fixture", description: "fixture",
		parameters: Type.Object({ count: Type.Number() }),
		prepareArguments: (args: unknown) => {
			const count = (args as { count?: unknown }).count;
			return { count: count === "healed" ? 5 : count };
		},
		execute: async (_id, args, _signal, update) => {
			calls.push(`execute:${args.count}`);
			update?.(ok);
			return { ...ok, structuredContent: { count: args.count }, isError: true };
		},
	};
	const server = await createDirectMcpServer([fixture]);
	try {
		const client = rpc(server);
		const base = callbacks();
		await activate(server, [fixture], callbacks({
			onToolStart: (call) => { calls.push(`start:${call.arguments.count}`); return base.onToolStart(call); },
			beforeToolCall: async ({ args, toolCall, assistantMessage }) => {
				assert.equal(assistantMessage.content[0], toolCall);
				const count = (args as { count: number }).count;
				calls.push(`before:${count}`);
				return count === 7 ? { block: true, reason: "Blocked by fixture" } : undefined;
			},
			onToolUpdate: () => { calls.push("update"); },
			afterToolCall: async ({ result, isError }) => {
				assert.equal(isError, true);
				assert.deepEqual(result.details, { saved: true });
				calls.push("after");
				return { details: { overridden: true } };
			},
			onToolEnd: (outcome) => { calls.push("end"); outcomes.push(outcome); },
		}));
		assert.equal((await client.call("fixture", { count: "invalid" })).isError, true);
		assert.deepEqual(calls, ["start:invalid", "end"]);
		calls.length = 0;
		const result = await client.call("fixture", { count: "healed" });
		assert.deepEqual(calls, ["start:healed", "before:5", "execute:5", "update", "after", "end"]);
		assert.equal(result.isError, true);
		assert.deepEqual(result.structuredContent, { count: 5 });
		assert.deepEqual(outcomes[1]?.result.details, { overridden: true });
		assert.deepEqual(outcomes[1]?.toolCall.arguments, { count: "healed" });
		assert.equal(typeof outcomes[1]?.durationMs, "number");
		calls.length = 0;
		const blocked = await client.call("fixture", { count: 7 });
		assert.equal(blocked.isError, true);
		assert.deepEqual(blocked.content, [{ type: "text", text: "Blocked by fixture" }]);
		assert.deepEqual(calls, ["start:7", "before:7", "end"]);
	} finally {
		await server.close();
	}
});

test("a rejected pose can retry but a clean stop revokes queued and idle MCP calls", async () => {
	const entered = deferred();
	const release = deferred();
	let sideEffects = 0;
	let stops = 0;
	let responses = 0;
	let attempts = 0;
	const question = tool("pose", async () => {
		attempts++;
		if (attempts === 1) return { ...ok, isError: true };
		entered.resolve();
		await release.promise;
		return { ...ok, terminate: true };
	});
	const effect = tool("effect", async () => { sideEffects++; return ok; });
	const tools = [question, effect];
	const server = await createDirectMcpServer(tools);
	try {
		const client = rpc(server);
		await activate(server, tools, callbacks({
			onToolEnd: ({ isError, result }) => !isError && result.terminate === true,
			onToolResponse: () => { responses++; },
			onStop: () => { stops++; },
		}));
		assert.equal((await client.call("pose")).isError, true);
		assert.equal(stops, 0);
		assert.equal(responses, 1);
		const successful = client.call("pose");
		await entered.promise;
		const queued = client.call("effect");
		release.resolve();
		assert.equal((await successful).isError, false);
		assert.equal((await queued).isError, true);
		assert.equal(stops, 1);
		assert.equal(responses, 1); // neither the clean stop nor the rejected queued call opens the next steering boundary
		assert.equal(sideEffects, 0);
		assert.equal((await client.call("effect")).isError, true);
		await server.endTurn();
		assert.throws(() => server.beginTurn(tools, callbacks()), /single-turn/);
		assert.equal((await client.call("effect")).isError, true);
		assert.equal(sideEffects, 0);
	} finally {
		release.resolve();
		await server.close();
	}
});

test("endTurn aborts and drains even a noncooperative tool without late callbacks in a later turn", { timeout: 3_000 }, async () => {
	const entered = deferred();
	const release = deferred();
	let lateUpdate: AgentToolUpdateCallback | undefined;
	let runningSignal: AbortSignal | undefined;
	let updates = 0;
	let afterHooks = 0;
	const outcomes: AgentToolCallOutcome[] = [];
	const slow = tool("slow", async (_id, _args, signal, update) => {
		runningSignal = signal;
		lateUpdate = update;
		entered.resolve();
		await release.promise;
		return ok;
	});
	const server = await createDirectMcpServer([slow]);
	try {
		const client = rpc(server);
		await activate(server, [slow], callbacks({
			onToolUpdate: () => { updates++; },
			afterToolCall: async () => { afterHooks++; return undefined; },
			onToolEnd: (outcome) => { outcomes.push(outcome); },
		}));
		const running = client.call("slow");
		await entered.promise;
		await server.endTurn();
		assert.equal(runningSignal?.aborted, true);
		assert.equal((await running).isError, true);
		assert.equal(outcomes.length, 1);
		assert.equal(outcomes[0]?.isError, true);
		const next = tool("next", async () => ok);
		let nextEnds = 0;
		const nextServer = await createDirectMcpServer([next]);
		try {
			await activate(nextServer, [next], callbacks({ onToolEnd: () => { nextEnds++; } }));
			lateUpdate?.(ok);
			release.resolve();
			assert.equal((await rpc(nextServer).call("next")).isError, false);
			assert.equal(nextEnds, 1);
		} finally {
			await nextServer.close();
		}
		assert.equal(outcomes.length, 1);
		assert.equal(updates, 0);
		assert.equal(afterHooks, 0);
	} finally {
		release.resolve();
		await server.close();
	}
});

test("a request whose body crosses a turn boundary never executes against new handlers", { timeout: 3_000 }, async () => {
	let executions = 0;
	const fixture = tool("fixture", async () => { executions++; return ok; });
	const server = await createDirectMcpServer([fixture]);
	try {
		const headers = Object.fromEntries(server.mcpServer.headers.map(({ name, value }) => [name, value]));
		await activate(server, [fixture], callbacks());
		const req = request(server.mcpServer.url, { method: "POST", headers: { ...headers, Expect: "100-continue" } });
		const continued = once(req, "continue");
		const response = once(req, "response");
		req.flushHeaders();
		// Node's HTTP server emits `request` together with its automatic 100
		// Continue. The request is already admitted to a body-read, but its
		// method and arguments have not arrived yet.
		await continued;
		await server.endTurn();
		const next = await createDirectMcpServer([fixture]);
		try {
			await activate(next, [fixture], callbacks());
			const body = JSON.stringify({ jsonrpc: "2.0", id: 123, method: "tools/call", params: { name: fixture.name, arguments: {} } });
			req.end(body);
			const [res] = await response;
			const chunks: Buffer[] = [];
			for await (const chunk of res) chunks.push(chunk);
			const result = JSON.parse(Buffer.concat(chunks).toString());
			assert.equal(result.result.isError, true);
			// Even a newly arrived request using the old native configuration
			// cannot execute against either the old or the new app run.
			assert.equal((await rpc(server).call(fixture.name)).isError, true);
			assert.equal((await fetch(next.mcpServer.url, { method: "POST", headers, body })).status, 401);
			assert.equal(executions, 0);
			assert.equal((await rpc(next).call(fixture.name)).isError, false);
			assert.equal(executions, 1);
		} finally {
			await next.close();
		}
	} finally {
		await server.close();
	}
});

test("disconnect during an admitted call revokes the turn and settles the failed response boundary", { timeout: 3_000 }, async () => {
	const entered = deferred();
	const release = deferred();
	const boundary = deferred();
	const outcomes: AgentToolCallOutcome[] = [];
	const responses: boolean[] = [];
	const errors: Error[] = [];
	let runningSignal: AbortSignal | undefined;
	let executions = 0;
	const fixture = tool("fixture", async (_id, _args, signal) => {
		executions++;
		runningSignal = signal;
		entered.resolve();
		await release.promise;
		return ok;
	});
	const server = await createDirectMcpServer([fixture]);
	try {
		await activate(server, [fixture], callbacks({
			onToolEnd: outcome => { outcomes.push(outcome); },
			onTransportFailure: error => { errors.push(error); },
			onToolResponse: sent => { responses.push(sent); boundary.resolve(); },
		}));
		const headers = Object.fromEntries(server.mcpServer.headers.map(({ name, value }) => [name, value]));
		const req = request(server.mcpServer.url, { method: "POST", headers });
		req.on("error", () => {});
		req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: fixture.name, arguments: {} } }));
		await entered.promise;
		req.destroy();
		await boundary.promise;
		assert.equal(runningSignal?.aborted, true);
		assert.equal(errors.length, 1);
		assert.match(errors[0]!.message, /disconnected/);
		assert.deepEqual(responses, [false]);
		assert.equal(outcomes.length, 1);
		assert.equal(outcomes[0]?.isError, true);
		assert.equal((await rpc(server).call(fixture.name)).isError, true);
		assert.equal(executions, 1);
	} finally {
		release.resolve();
		await server.close();
	}
});

test("an observer failure after execution revokes admission and settles the response boundary", async () => {
	let executions = 0;
	const responses: boolean[] = [];
	const errors: Error[] = [];
	const fixture = tool("fixture", async () => { executions++; return ok; });
	const server = await createDirectMcpServer([fixture]);
	try {
		await activate(server, [fixture], callbacks({
			onToolEnd: () => { throw new Error("Fixture write failed"); },
			onTransportFailure: error => { errors.push(error); },
			onToolResponse: sent => { responses.push(sent); },
		}));
		const headers = Object.fromEntries(server.mcpServer.headers.map(({ name, value }) => [name, value]));
		const response = await fetch(server.mcpServer.url, {
			method: "POST", headers,
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: fixture.name, arguments: {} } }),
		});
		assert.equal(response.status, 500);
		assert.deepEqual(errors.map(error => error.message), ["Fixture write failed"]);
		assert.deepEqual(responses, [false]);
		assert.equal((await rpc(server).call(fixture.name)).isError, true);
		assert.equal(executions, 1);
	} finally {
		await server.close();
	}
});

test("MCP cancellation during beforeToolCall never starts the blocked execution", { timeout: 3_000 }, async () => {
	const entered = deferred();
	const release = deferred();
	let executions = 0;
	const fixture = tool("fixture", async () => { executions++; return ok; });
	const server = await createDirectMcpServer([fixture]);
	try {
		const client = rpc(server);
		await activate(server, [fixture], callbacks({
			beforeToolCall: async () => { entered.resolve(); await release.promise; return undefined; },
		}));
		const request = client.call("fixture", {}, 42);
		await entered.promise;
		await client.cancel(42);
		assert.equal((await request).isError, true);
		release.resolve();
		await server.endTurn();
		assert.equal(executions, 0);
	} finally {
		release.resolve();
		await server.close();
	}
});
