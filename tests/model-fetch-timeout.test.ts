/** Issue #303: Node fetch's 5-minute header timeout must not cut off provider
 *  requests before the 10-minute SDK timeout. */
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { connect, type AddressInfo, type Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import { Agent, getGlobalDispatcher, ProxyAgent, setGlobalDispatcher, type Dispatcher } from "undici";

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
	OPENAI_API_KEY: "dummy-openai-key",
};
fs.writeFileSync(path.join(scratch, "auth.json"), "{}");

// Imported after the isolated env is installed, matching the other model tests.
const { createModelFetch, modelFetch, modelHeadersTimeoutMs, modelRequestFetch, MODEL_SDK_DEFAULT_TIMEOUT_MS } = await import("../src/agent/model-fetch.ts");
const { piEngineForSpec } = await import("../src/agent/models.ts");
const { POST: importNotes } = await import("../app/api/graph/import/route.ts");
const { POST: abortActivity } = await import("../app/api/activity/abort/route.ts");
const { abortExtraction, extractionStatuses } = await import("../src/agent/subagents/extraction.ts");
const { stores } = await import("../src/server/stores.ts");
const { CURRENT_SETTINGS_VERSION } = await import("../src/core/settings.ts");
const { authorizeFixture } = await import("./helpers/custom-provider-auth.ts");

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

const sseHeaders = { "content-type": "text/event-stream" };
const completionSse = () => new Response(completionSseBody(), { headers: sseHeaders });
const responseSse = (event: { type: string }) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

function notesToolSse(tool: "submit_findings" | "submit_review"): string {
	const args = tool === "submit_findings"
		? { propositions: [{ id: "p1", name: "Fixture proposition", statement: "This text was imported.", aliases: [] }], chains: [] }
		: { links: [] };
	return [
		{ id: "chatcmpl_notes", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{
			index: 0, id: `call_${tool}`, type: "function", function: { name: tool, arguments: JSON.stringify(args) },
		}] }, finish_reason: null }] },
		{ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } },
	].map(event => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
}

const listen = async (server: http.Server | https.Server) => {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return (server.address() as AddressInfo).port;
};

const close = async (server: http.Server | https.Server) => {
	const closed = once(server, "close");
	server.close();
	server.closeAllConnections();
	await closed;
};

function upload(fileName: string) {
	const body = new FormData();
	body.append("files", new File(["This text was imported."], fileName));
	return importNotes(new Request("http://localhost/api/graph/import", { method: "POST", body })).then(response => response.json());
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
		assert.equal(modelHeadersTimeoutMs(Number.POSITIVE_INFINITY), modelHeadersTimeoutMs());
		assert.equal(modelHeadersTimeoutMs(Number.MAX_SAFE_INTEGER), modelHeadersTimeoutMs());
		assert.ok(modelHeadersTimeoutMs(2 ** 31 - 2) < 2 ** 31, "headroom must not overflow the timer");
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

	it("applies only to OpenAI SDK HTTP adapters and retains explicit fetch overrides", () => {
		const callerFetch = async () => new Response();
		for (const api of ["openai-completions", "openai-responses"]) {
			assert.equal(modelRequestFetch(api), modelFetch());
			assert.equal(modelRequestFetch(api, { fetch: callerFetch }), callerFetch);
			assert.notEqual(modelRequestFetch(api, { timeoutMs: 900_000 }), modelFetch());
		}
		for (const api of ["anthropic-messages", "google-generative-ai", "openai-codex-responses", "azure-openai-responses", "bedrock-converse-stream"]) {
			assert.equal(modelRequestFetch(api), undefined, api);
			assert.equal(modelRequestFetch(api, { fetch: callerFetch }), callerFetch, api);
		}
	});
});

describe("model fetch transport", { concurrency: false }, () => {
	let server: http.Server;
	let baseUrl: string;
	let hangStarted = Promise.withResolvers<void>();
	let heldNote = Promise.withResolvers<http.ServerResponse>();
	let notesRequests = 0;
	let hangingCompletions = 0;

	before(async () => {
		server = http.createServer((request, response) => {
			const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
			if (pathname === "/stream") {
				response.writeHead(200, { "content-type": "text/event-stream" });
				response.write("data: first\n\n");
				response.end("data: second\n\n");
				return;
			}
			if (pathname === "/v1/responses") {
				request.resume();
				const item = { type: "message", id: "msg_fixture", role: "assistant", status: "completed", content: [{ type: "output_text", text: "streamed", annotations: [] }] };
				response.writeHead(200, sseHeaders);
				response.end([
					{ type: "response.created", response: { id: "resp_fixture", status: "in_progress" } },
					{ type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
					{ type: "response.content_part.added", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
					{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "streamed" },
					{ type: "response.output_item.done", output_index: 0, item },
					{ type: "response.completed", response: { id: "resp_fixture", status: "completed", output: [item], usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 } } },
				].map(responseSse).join(""));
				return;
			}
			if (pathname === "/notes/chat/completions") {
				notesRequests++;
				request.setEncoding("utf8");
				let body = "";
				request.on("data", part => { body += part; });
				request.on("end", () => {
					const { tools } = JSON.parse(body) as { tools: { function: { name: string } }[] };
					if (tools.some(tool => tool.function.name === "submit_findings")) heldNote.resolve(response);
					else {
						response.writeHead(200, sseHeaders);
						response.end(notesToolSse("submit_review"));
					}
				});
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
				else hangingCompletions++;
				request.resume();
				return;
			}
			response.writeHead(404);
			response.end();
		});
		baseUrl = `http://127.0.0.1:${await listen(server)}`;
		globalThis.fetch = (input, init) => {
			assert.equal(new URL(input instanceof Request ? input.url : input).origin, baseUrl, "only the loopback fixture may receive requests");
			return originalFetch(input, init);
		};
		stores.settingsStore.writeSettings({
			version: CURRENT_SETTINGS_VERSION,
			customProvider: authorizeFixture({ id: "custom", baseUrl: `${baseUrl}/notes`, authMode: "keyless", models: [{ id: "local-test" }] }),
			models: { cheap: { model: { provider: "custom", id: "local-test" } } },
		});
	});

	after(async () => {
		globalThis.fetch = originalFetch;
		await close(server);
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

	it("keeps the SDK timeout authoritative for a hanging provider", { timeout: 5000 }, async () => {
		const engine = piEngineForSpec({ provider: "openrouter", id: "openai/gpt-4o-mini", thinkingLevel: "off" });
		const localModel = { ...engine.model, baseUrl: `${baseUrl}/hang` };
		const result = await engine.streamFn(localModel, userContext(), { timeoutMs: 600, maxRetries: 0 }).result();
		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage ?? "", /timed out/i);
		assert.doesNotMatch(result.errorMessage ?? "", /UND_ERR_HEADERS_TIMEOUT|response headers/i);
		assert.equal(hangingCompletions, 1, "no new attempt after a terminal timeout");
	});

	it("streams native OpenAI Responses through the timeout delegate without bypassing admission", { timeout: 5000 }, async () => {
		const previous = getGlobalDispatcher();
		const agent = new Agent();
		const waits: Array<Dispatcher.DispatchOptions["headersTimeout"]> = [];
		setGlobalDispatcher({ dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) {
			waits.push(options.headersTimeout);
			return agent.dispatch(options, handler);
		} } as Dispatcher);
		try {
			let admissions = 0;
			const engine = piEngineForSpec({ provider: "openai", id: "gpt-5.2", thinkingLevel: "off" }, true, undefined, undefined, () => { admissions++; });
			assert.equal(engine.model.api, "openai-responses");
			const model = { ...engine.model, baseUrl: `${baseUrl}/v1` };
			const output = engine.streamFn(model, userContext(), { timeoutMs: 4_000, maxRetries: 0 });
			const deltas: string[] = [];
			for await (const event of output) if (event.type === "text_delta") deltas.push(event.delta);
			const result = await output.result();
			assert.equal(result.stopReason, "stop", result.errorMessage);
			assert.deepEqual(deltas, ["streamed"]);
			assert.equal(admissions, 1);
			assert.deepEqual(waits, [modelHeadersTimeoutMs()]);
		} finally {
			setGlobalDispatcher(previous);
			await agent.destroy();
		}
	});

	it("a real notes import waits beyond the old header deadline and completes without extra attempts", { timeout: 15_000 }, async () => {
		const previous = getGlobalDispatcher();
		const agent = new Agent();
		// Use real Undici timers, but scale the legacy five-minute threshold
		// and the SDK-aligned wait to fit the test. The loopback server holds
		// both replies; release the import only after the control times out.
		setGlobalDispatcher({ dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) {
			const headersTimeout = (options.headersTimeout ?? 300_000) > 300_000 ? 10_000 : 50;
			return agent.dispatch({ ...options, headersTimeout }, handler);
		} } as Dispatcher);
		const start = notesRequests;
		const file = "deadline-fixture.txt";
		const imported = upload(file);
		try {
			const response = await Promise.race([heldNote.promise, imported.then(result => { throw new Error(JSON.stringify(result)); })]);
			await assert.rejects(globalThis.fetch(`${baseUrl}/hang-headers`, { signal: AbortSignal.timeout(8_000) }),
				(error: unknown) => errorCauseCode(error) === "UND_ERR_HEADERS_TIMEOUT");
			assert.equal(response.destroyed, false, "the already-sent import must outlive the legacy deadline");
			response.writeHead(200, sseHeaders);
			response.end(notesToolSse("submit_findings"));
			const { results } = await imported;
			assert.equal(results[0].outcome, "completed", JSON.stringify(results));
			assert.equal(results[0].stats.nodes, 1);
			assert.equal(notesRequests - start, 2, "one extractor and one auditor request");
		} finally {
			const job = extractionStatuses().find(run => run.label === file);
			if (job) abortExtraction(job.chatId);
			setGlobalDispatcher(previous);
			await agent.destroy();
			await imported;
		}
	});

	it("Activity END closes a waiting import and releases its activity without retry", { timeout: 5000 }, async () => {
		heldNote = Promise.withResolvers<http.ServerResponse>();
		const start = notesRequests;
		const file = "cancel-fixture.txt";
		const imported = upload(file);
		const response = await Promise.race([heldNote.promise, imported.then(result => { throw new Error(JSON.stringify(result)); })]);
		const closed = once(response, "close");
		const job = extractionStatuses().find(run => run.label === file);
		assert.ok(job);
		const cancelled = await abortActivity(new Request("http://localhost/api/activity/abort", {
			method: "POST", body: JSON.stringify({ kind: "extraction", id: job.chatId }),
		}));
		assert.equal(cancelled.status, 200);
		const { results } = await imported;
		await closed;
		assert.equal(results[0].outcome, "aborted");
		assert.equal(extractionStatuses().some(run => run.chatId === job.chatId), false);
		assert.equal(notesRequests - start, 1);
	});
});

it("uses the installed HTTPS proxy and its trust policy without bypassing certificate checks", { timeout: 5000 }, async () => {
	const previous = getGlobalDispatcher();
	const cert = fs.readFileSync(new URL("./fixtures/security-tls/cert.pem", import.meta.url));
	const key = fs.readFileSync(new URL("./fixtures/security-tls/key.pem", import.meta.url));
	let hits = 0;
	const origin = https.createServer({ cert, key }, (_request, response) => { hits++; response.end("proxied"); });
	const port = await listen(origin);
	const proxy = http.createServer();
	const tunnels = new Set<Socket>();
	let connects = 0;
	proxy.on("connect", (request, downstream, initial) => {
		// The fixture is not a general proxy: only the owned listener is reachable.
		if (request.url !== `research.invalid:${port}`) { downstream.destroy(); return; }
		connects++;
		const upstream = connect(port, "127.0.0.1", () => {
			downstream.write("HTTP/1.1 200 Connection Established\r\n\r\n");
			if (initial.length) upstream.write(initial);
			upstream.pipe(downstream).pipe(upstream);
		});
		tunnels.add(upstream);
		upstream.on("error", () => downstream.destroy());
		upstream.on("close", () => { tunnels.delete(upstream); downstream.destroy(); });
		downstream.on("error", () => upstream.destroy());
		downstream.on("close", () => upstream.destroy());
	});
	const uri = `http://127.0.0.1:${await listen(proxy)}`;
	const trusted = new ProxyAgent({ uri, requestTls: { ca: cert } });
	const untrusted = new ProxyAgent(uri);
	try {
		const fetchModel = modelFetch();
		const url = `https://research.invalid:${port}/`;
		setGlobalDispatcher(trusted);
		assert.equal(await (await fetchModel(url)).text(), "proxied");
		setGlobalDispatcher(untrusted);
		await assert.rejects(fetchModel(url), (error: unknown) => errorCauseCode(error) === "DEPTH_ZERO_SELF_SIGNED_CERT");
		assert.equal(connects, 2);
		assert.equal(hits, 1, "untrusted TLS must not send HTTP through the tunnel");
	} finally {
		setGlobalDispatcher(previous);
		for (const tunnel of tunnels) tunnel.destroy();
		await Promise.all([trusted.destroy(), untrusted.destroy(), close(proxy), close(origin)]);
	}
});
