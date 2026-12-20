/** Issue #303: Node fetch's 5-minute header timeout must not cut off provider
 *  requests before the 10-minute SDK timeout. */
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { getBuiltinModel } from "@earendil-works/pi-ai/providers/all";
import { Agent, type Dispatcher } from "undici";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-model-fetch-"));
const originalEnv = process.env;
const originalFetch = globalThis.fetch;
process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	PATH: originalEnv.PATH,
	NODE_ENV: "test",
	HOME: scratch,
	LH_DATA_DIR: scratch,
	LH_AUTH_FILE: path.join(scratch, "auth.json"),
	OPENROUTER_API_KEY: "dummy-openrouter-key",
};
fs.writeFileSync(path.join(scratch, "auth.json"), "{}");

// Imported after the isolated env is installed, matching the other model tests.
const { createModelFetch, modelFetch, modelHeadersTimeoutMs, modelRequestFetch, MODEL_SDK_DEFAULT_TIMEOUT_MS } = await import("../src/agent/model-fetch.ts");
const { piEngineForSpec } = await import("../src/agent/models.ts");

after(() => {
	process.env = originalEnv;
	globalThis.fetch = originalFetch;
	fs.rmSync(scratch, { recursive: true, force: true });
});

function completionSseBody(text = "ok", model = "openai/gpt-4o-mini"): string {
	const events = [
		{
			id: "chatcmpl_test", object: "chat.completion.chunk", created: 1, model,
			choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
		},
		{
			id: "chatcmpl_test", object: "chat.completion.chunk", created: 1, model,
			choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
			usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
		},
	];
	return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
}

function completionSse(): Response {
	return new Response(completionSseBody(), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function requestDispatcher(init: RequestInit | undefined): unknown {
	return init && "dispatcher" in init ? init.dispatcher : undefined;
}

function errorCauseCode(error: unknown): unknown {
	if (!(error instanceof Error) || !("cause" in error)) return undefined;
	const cause: unknown = error.cause;
	return cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
}

function errorName(error: unknown): unknown {
	return error && typeof error === "object" && "name" in error ? error.name : undefined;
}

const userContext = () => normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: 1 }] });

describe("model fetch headers timeout", { concurrency: false }, () => {
	it("outlasts the SDK timeout by default and follows a larger caller timeout", () => {
		assert.equal(MODEL_SDK_DEFAULT_TIMEOUT_MS, 600_000);
		assert.ok(modelHeadersTimeoutMs() > MODEL_SDK_DEFAULT_TIMEOUT_MS);
		assert.ok(modelHeadersTimeoutMs(30_000) > MODEL_SDK_DEFAULT_TIMEOUT_MS);
		assert.ok(modelHeadersTimeoutMs(900_000) > 900_000);
		assert.equal(modelFetch(), modelFetch(0), "stable identity for the default timeout");
		assert.equal(modelFetch(30_000), modelFetch(), "shorter timeouts keep the default fetch");
		assert.notEqual(modelFetch(900_000), modelFetch(), "longer timeout uses its own fetch");
	});

	it("routes the common provider path through the dispatcher fetch", async () => {
		const initializations: Array<RequestInit | undefined> = [];
		globalThis.fetch = async (_input, init) => {
			initializations.push(init);
			return completionSse();
		};
		try {
			const engine = piEngineForSpec({ provider: "openrouter", id: "openai/gpt-4o-mini", thinkingLevel: "off" });
			const result = await engine.streamFn(engine.model, userContext(), {}).result();
			assert.equal(result.stopReason, "stop");
			assert.equal(initializations.length, 1);
			const dispatcher = requestDispatcher(initializations[0]);
			assert.ok(dispatcher && typeof dispatcher === "object" && "dispatch" in dispatcher);
			assert.equal(typeof dispatcher.dispatch, "function", "SDK request carries the model dispatcher");
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("keeps a caller-supplied fetch without adding the model dispatcher", async () => {
		let initialization: RequestInit | undefined;
		const engine = piEngineForSpec({ provider: "openrouter", id: "openai/gpt-4o-mini", thinkingLevel: "off" });
		const result = await engine.streamFn(engine.model, userContext(), {
			fetch: async (_input, init) => {
				initialization = init;
				return completionSse();
			},
		}).result();
		assert.equal(result.stopReason, "stop");
		assert.equal(requestDispatcher(initialization), undefined);
	});

	it("skips the custom fetch for Bedrock, whose adapter rejects it", () => {
		const callerFetch = async () => new Response();
		assert.equal(modelRequestFetch("bedrock-converse-stream", undefined), undefined);
		assert.equal(modelRequestFetch("openai-completions", undefined), modelFetch());
		assert.equal(modelRequestFetch("openai-completions", { fetch: callerFetch }), callerFetch);
		assert.notEqual(modelRequestFetch("openai-completions", { timeoutMs: 900_000 }), modelFetch());
	});
});

describe("model fetch transport", { concurrency: false }, () => {
	let server: http.Server;
	let baseUrl: string;
	let hangStarted = Promise.withResolvers<void>();

	before(async () => {
		server = http.createServer((request, response) => {
			const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
			if (pathname === "/stream") {
				response.writeHead(200, { "content-type": "text/event-stream" });
				response.write("data: first\n\n");
				response.end("data: second\n\n");
				return;
			}
			if (pathname === "/v1/chat/completions") {
				request.resume();
				response.writeHead(200, { "content-type": "text/event-stream" });
				response.end(completionSseBody("streamed", "local-test"));
				return;
			}
			if (pathname === "/late-headers") {
				// Keep the request open without headers; the client must time out on the real clock.
				const timer = setTimeout(() => {
					response.writeHead(200, { "content-type": "text/plain" });
					response.end("too late");
				}, 60_000);
				request.on("close", () => clearTimeout(timer));
				return;
			}
			if (pathname === "/hang-headers" || pathname === "/hang/chat/completions") {
				if (pathname === "/hang-headers") hangStarted.resolve();
				request.resume();
				return;
			}
			response.writeHead(404);
			response.end();
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const address = server.address();
		assert.ok(address && typeof address === "object");
		baseUrl = `http://127.0.0.1:${address.port}`;
	});

	after(async () => {
		const closed = once(server, "close");
		server.closeAllConnections();
		server.close();
		await closed;
	});

	it("applies the configured headers timeout through undici", async () => {
		// Undici's header timeout runs on real platform timers; it could not be
		// driven deterministically with fake timers here.
		const fetchWithShortTimeout = createModelFetch(50);
		await assert.rejects(
			fetchWithShortTimeout(`${baseUrl}/late-headers`),
			(error: unknown) => errorCauseCode(error) === "UND_ERR_HEADERS_TIMEOUT",
		);
	});

	it("preserves streaming bodies and abort signals", async () => {
		const fetchModel = modelFetch();
		const response = await fetchModel(`${baseUrl}/stream`);
		assert.equal(response.status, 200);
		assert.equal(await response.text(), "data: first\n\ndata: second\n\n");

		const controller = new AbortController();
		hangStarted = Promise.withResolvers<void>();
		const pending = fetchModel(`${baseUrl}/hang-headers`, { signal: controller.signal });
		await hangStarted.promise;
		controller.abort();
		await assert.rejects(pending, (error: unknown) => errorName(error) === "AbortError");
	});

	it("leaves an existing init.dispatcher in place", async () => {
		let dispatched = false;
		const agent = new Agent();
		const dispatcher = {
			dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) {
				dispatched = true;
				return agent.dispatch(options, handler);
			},
		} as Dispatcher;
		try {
			const init: RequestInit & { dispatcher?: unknown } = { dispatcher };
			const response = await modelFetch()(`${baseUrl}/stream`, init);
			assert.equal(await response.text(), "data: first\n\ndata: second\n\n");
			assert.equal(dispatched, true);
		} finally {
			await agent.close();
		}
	});

	it("streams a real OpenAI-compatible reply through the model fetch", async () => {
		const baseModel = getBuiltinModel("openrouter", "openai/gpt-4o-mini");
		assert.ok(baseModel);
		const localModel = { ...baseModel, id: "local-test", baseUrl: `${baseUrl}/v1` };
		const result = await streamSimple(localModel, userContext(), {
			apiKey: "dummy",
			fetch: modelFetch(),
			timeoutMs: 5_000,
		}).result();
		assert.equal(result.stopReason, "stop", result.errorMessage);
		assert.ok(result.content.some((part) => part.type === "text" && part.text === "streamed"));
	});

	it("keeps the SDK timeout authoritative for a hanging provider", async () => {
		const baseModel = getBuiltinModel("openrouter", "openai/gpt-4o-mini");
		assert.ok(baseModel);
		const localModel = { ...baseModel, id: "local-test", baseUrl: `${baseUrl}/hang` };
		const result = await streamSimple(localModel, userContext(), {
			apiKey: "dummy",
			fetch: modelFetch(300),
			timeoutMs: 300,
		}).result();
		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage ?? "", /timed out/i);
		assert.doesNotMatch(result.errorMessage ?? "", /UND_ERR_HEADERS_TIMEOUT|response headers/i);
	});
});
