/**
 * Direct Anthropic requests honor ANTHROPIC_WORKSPACE_ID (issue #789).
 * Credentials here are synthetic; fetch is a closed local stub.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { normalizeContext, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { piEngineForSpec } from "../src/agent/models.ts";
import { runPdfReaderAgent } from "../src/agent/subagents/pdf-reader.ts";

const ANTHROPIC = { provider: "anthropic", id: "claude-haiku-4-5", thinkingLevel: "off" } as const;
const KEY = { ANTHROPIC_API_KEY: "dummy-anthropic-api-key" };
const CONFIG = { ANTHROPIC_WORKSPACE_ID: "workspace-fixture" };
const WORKSPACE_HEADER = "anthropic-workspace-id";
const ANTHROPIC_ORIGIN = "https://api.anthropic.com";
const PDF_INPUT = {
	path: fileURLToPath(new URL("./fixtures/sample-3page.pdf", import.meta.url)),
	question: "Read page 1",
};

// Replacing rather than extending env isolates secondary Anthropic tokens,
// SDK base-URL overrides, profiles and the keys seam's auth.json reflection.
async function isolated<T>(env: Record<string, string>, run: () => Promise<T>): Promise<T> {
	const previous = process.env;
	const fetch = globalThis.fetch;
	process.env = { PATH: previous.PATH, NODE_ENV: "test", HOME: "/nonexistent/anthropic-workspace-test-home", ...env };
	globalThis.fetch = async () => {
		throw new Error("CLOSED: unexpected network request");
	};
	try {
		return await run();
	} finally {
		process.env = previous;
		globalThis.fetch = fetch;
	}
}

const context = normalizeContext({
	messages: [{ role: "user", content: "offline", timestamp: 1 }],
});

function anthropicSseResponse(extractPage = false): Response {
	const events = [
		{ type: "message_start", message: { id: "msg_workspace", type: "message", role: "assistant", model: ANTHROPIC.id, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } },
		{ type: "content_block_start", index: 0, content_block: extractPage
			? { type: "tool_use", id: "toolu_pdf", name: "pdf_extract", input: {} }
			: { type: "text", text: "" } },
		{ type: "content_block_delta", index: 0, delta: extractPage
			? { type: "input_json_delta", partial_json: '{"pages":"1"}' }
			: { type: "text_delta", text: "Verified (p. 1). Pages consulted: 1" } },
		{ type: "content_block_stop", index: 0 },
		{ type: "message_delta", delta: { stop_reason: extractPage ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } },
		{ type: "message_stop" },
	];
	return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

function assertRequest(request: Request, origin = ANTHROPIC_ORIGIN, pathname = "/v1/messages") {
	const url = new URL(request.url);
	assert.equal(url.origin, origin);
	assert.equal(url.pathname, pathname);
	assert.equal(request.method, "POST");
}

async function capturedRequest(
	options: SimpleStreamOptions = {},
	spec: { provider: string; id: string } = ANTHROPIC,
	baseUrl?: string,
): Promise<Request> {
	const engine = piEngineForSpec({ ...spec, thinkingLevel: "off" });
	const captured: Request[] = [];
	const result = await engine.streamFn(baseUrl ? { ...engine.model, baseUrl } : engine.model, context, {
		...options,
		fetch: async (input, init) => {
			captured.push(new Request(input, init));
			return anthropicSseResponse();
		},
	}).result();
	assert.equal(result.stopReason, "stop", result.errorMessage);
	assert.equal(captured.length, 1);
	return captured[0]!;
}

describe("Anthropic workspace header (#789)", { concurrency: false }, () => {
	it("forwards the trimmed workspace ID only on the direct API-key request", async () => {
		await isolated({ ...KEY, ANTHROPIC_WORKSPACE_ID: "  workspace-fixture  " }, async () => {
			const request = await capturedRequest({ headers: { "X-Caller": "kept" } });
			assertRequest(request);
			assert.ok(request.headers.has("x-api-key"));
			assert.ok(!request.headers.has("authorization"));
			assert.equal(request.headers.get("x-caller"), "kept");
			assert.equal(request.headers.get(WORKSPACE_HEADER), CONFIG.ANTHROPIC_WORKSPACE_ID);
			assert.equal(request.redirect, "error", "do not forward the workspace header on a redirect");
		});
	});

	it("omits the header when the workspace ID is unset or blank", async () => {
		await isolated(KEY, async () => {
			for (const value of [undefined, "", "   "]) {
				if (value === undefined) delete process.env.ANTHROPIC_WORKSPACE_ID;
				else process.env.ANTHROPIC_WORKSPACE_ID = value;
				const request = await capturedRequest();
				assert.equal(request.headers.get(WORKSPACE_HEADER), null);
				assert.equal(request.redirect, "follow");
			}
		});
	});

	it("preserves explicit workspace values and suppression regardless of casing", async () => {
		await isolated({ ...KEY, ...CONFIG }, async () => {
			for (const value of ["caller-workspace", null]) {
				const request = await capturedRequest({ headers: { "Anthropic-Workspace-Id": value } });
				assert.equal(request.headers.get(WORKSPACE_HEADER), value);
				assert.equal(request.redirect, "follow", "leave caller-supplied headers on the original fetch path");
			}
		});
	});

	it("omits the header on gateways and caller-supplied endpoints", async () => {
		await isolated({ ...KEY, ...CONFIG, OPENCODE_API_KEY: "dummy-opencode-key" }, async () => {
			const gateway = await capturedRequest({}, { provider: "opencode-go", id: "claude-haiku-5-5" });
			assertRequest(gateway, "https://opencode.ai", "/inference/go/anthropic/v1/messages");
			assert.equal(gateway.headers.get(WORKSPACE_HEADER), null);
			assert.equal(gateway.redirect, "follow");
			for (const [origin, prefix] of [["https://api.anthropic.com.example.invalid", ""], [ANTHROPIC_ORIGIN, "/proxy"]] as const) {
				const endpoint = await capturedRequest({}, ANTHROPIC, origin + prefix);
				assertRequest(endpoint, origin, prefix + "/v1/messages");
				assert.ok(endpoint.headers.has("x-api-key"));
				assert.equal(endpoint.headers.get(WORKSPACE_HEADER), null);
			}
		});
	});

	it("leaves ANTHROPIC_AUTH_TOKEN auth unchanged even when an API key is also configured", async () => {
		await isolated({ ...KEY, ...CONFIG, ANTHROPIC_AUTH_TOKEN: "dummy-bearer" }, async () => {
			const request = await capturedRequest();
			assertRequest(request);
			assert.ok(request.headers.has("authorization"));
			assert.ok(!request.headers.has("x-api-key"));
			assert.equal(request.headers.get(WORKSPACE_HEADER), null);
		});
	});

	it("skips a Claude subscription token and sends the API key with its workspace", async () => {
		await isolated({ ...KEY, ...CONFIG, ANTHROPIC_OAUTH_TOKEN: "sk-ant-oat-fixture" }, async () => {
			const request = await capturedRequest();
			assertRequest(request);
			assert.ok(!request.headers.has("authorization"));
			assert.equal(request.headers.get("x-api-key"), KEY.ANTHROPIC_API_KEY);
			assert.equal(request.headers.get(WORKSPACE_HEADER), CONFIG.ANTHROPIC_WORKSPACE_ID);
		});
	});

	it("uses the workspace only at token exchange for workload identity federation", async () => {
		const dir = await mkdtemp(join(tmpdir(), "lh-workspace-federation-"));
		try {
			const identity = join(dir, "identity.txt");
			await writeFile(identity, "fake-identity-assertion");
			await isolated({ ...CONFIG, ANTHROPIC_IDENTITY_TOKEN_FILE: identity, ANTHROPIC_ORGANIZATION_ID: "org-fixture", ANTHROPIC_FEDERATION_RULE_ID: "rule-fixture" }, async () => {
				const engine = piEngineForSpec(ANTHROPIC);
				let exchanges = 0;
				let messages = 0;
				globalThis.fetch = async (input, init) => {
					const request = new Request(input, init);
					assert.equal(request.headers.get(WORKSPACE_HEADER), null);
					if (new URL(request.url).pathname === "/v1/oauth/token") {
						assertRequest(request, ANTHROPIC_ORIGIN, "/v1/oauth/token");
						assert.equal((await request.json()).workspace_id, CONFIG.ANTHROPIC_WORKSPACE_ID);
						exchanges++;
						return Response.json({ access_token: "fake-federated-token", token_type: "Bearer", expires_in: 3600 });
					}
					assertRequest(request);
					assert.ok(request.headers.has("authorization"));
					assert.ok(!request.headers.has("x-api-key"));
					messages++;
					return anthropicSseResponse();
				};
				for (let i = 0; i < 2; i++) {
					const result = await engine.streamFn(engine.model, context, {}).result();
					assert.equal(result.stopReason, "stop", result.errorMessage);
				}
				assert.equal(exchanges, 1, "retain Pi's federated client and token reuse");
				assert.equal(messages, 2);
			});
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("sends the header on every authorized request of the real PDF reader loop", async () => {
		await isolated({ ...KEY, ...CONFIG }, async () => {
			let requests = 0;
			const engine = piEngineForSpec(ANTHROPIC, true, undefined, undefined, () => {});
			globalThis.fetch = async (input, init) => {
				const request = new Request(input, init);
				assertRequest(request);
				assert.equal(request.headers.get(WORKSPACE_HEADER), CONFIG.ANTHROPIC_WORKSPACE_ID);
				return anthropicSseResponse(++requests === 1);
			};
			const result = await runPdfReaderAgent(PDF_INPUT, { engine, maxIterations: 2 });
			assert.equal(result.brief, "Verified (p. 1). Pages consulted: 1");
			assert.deepEqual(result.pagesRead, [1]);
			assert.equal(requests, 2);
		});
	});

	it("does not bypass saved-session admission after the PDF request is prepared", async () => {
		await isolated({ ...KEY, ...CONFIG }, async () => {
			let prepared = false;
			let attempted = false;
			const engine = piEngineForSpec(ANTHROPIC, true, undefined, undefined, () => {
				if (prepared) throw new DOMException("fixture authority revoked", "AbortError");
			});
			globalThis.fetch = async () => {
				attempted = true;
				return anthropicSseResponse();
			};
			await assert.rejects(runPdfReaderAgent(PDF_INPUT, {
				engine: {
					...engine,
					streamFn: (model, transcript, options) => engine.streamFn(model, transcript, {
						...options,
						onPayload: () => { prepared = true; },
					}),
				},
				maxIterations: 1,
			}), /fixture authority revoked/);
			assert.equal(prepared, true);
			assert.equal(attempted, false);
		});
	});
});
