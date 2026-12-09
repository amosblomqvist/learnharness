import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import test from "node:test";
import type { AgentTool, AgentToolCallOutcome, AgentToolUpdateCallback } from "@earendil-works/pi-agent-core";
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

function tool(name: string, execute: AgentTool<any>["execute"]): AgentTool<any> {
	return { name, label: name, description: name, parameters: Type.Object({}), execute };
}

const ok = { content: [{ type: "text" as const, text: "done" }], details: { saved: true } };

test("direct MCP requires its private bearer token and refuses foreign origins", async () => {
	let executions = 0;
	const fixture = tool("fixture", async () => { executions++; return ok; });
	const server = await createDirectMcpServer([fixture]);
	try {
		assert.equal(new URL(server.mcpServer.url).hostname, "127.0.0.1");
		server.beginTurn([fixture], callbacks());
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

test("authenticated oversized MCP bodies are rejected before tool execution", { timeout: 5_000 }, async () => {
	let executions = 0;
	const fixture = tool("fixture", async () => { executions++; return ok; });
	const server = await createDirectMcpServer([fixture]);
	try {
		server.beginTurn([fixture], callbacks());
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
		// The same limit applies to actual bytes, not only Content-Length.
		const chunked = request(server.mcpServer.url, { method: "POST", headers: { ...headers, "Transfer-Encoding": "chunked" } });
		const chunkedResponse = once(chunked, "response");
		chunked.end(Buffer.alloc(oversized, 0x20));
		const [second] = await chunkedResponse;
		assert.equal(second.statusCode, 413);
		second.resume();
		assert.equal(executions, 0);
		assert.equal((await rpc(server).call(fixture.name)).isError, false);
		assert.equal(executions, 1);
	} finally {
		await server.close();
	}
});

test("direct MCP uses native argument preparation, validation, hooks and result semantics", async () => {
	const calls: string[] = [];
	const outcomes: AgentToolCallOutcome[] = [];
	const fixture: AgentTool<any> = {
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
		server.beginTurn([fixture], callbacks({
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
		assert.equal((await client.call("effect")).isError, true);
		server.beginTurn(tools, callbacks({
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
		server.beginTurn([slow], callbacks({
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
			nextServer.beginTurn([next], callbacks({ onToolEnd: () => { nextEnds++; } }));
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
		server.beginTurn([fixture], callbacks());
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
			next.beginTurn([fixture], callbacks());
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
		server.beginTurn([fixture], callbacks({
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
		server.beginTurn([fixture], callbacks({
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
		server.beginTurn([fixture], callbacks({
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
