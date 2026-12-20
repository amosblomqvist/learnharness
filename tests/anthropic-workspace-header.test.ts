/**
 * Direct Anthropic requests honor ANTHROPIC_WORKSPACE_ID (issue #789).
 * Credentials here are synthetic; fetch is a closed local stub.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeContext, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { piEngineForSpec } from "../src/agent/models.ts";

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

function anthropicSseResponse(): Response {
	const events = [
		{ type: "message_start", message: { id: "msg_workspace", type: "message", role: "assistant", model: "claude-haiku-4-5", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } },
		{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
		{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
		{ type: "content_block_stop", index: 0 },
		{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
		{ type: "message_stop" },
	];
	return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

async function capturedRequestHeaders(
	spec: { provider: string; id: string },
	options: SimpleStreamOptions = {},
): Promise<Headers> {
	const engine = piEngineForSpec({ ...spec, thinkingLevel: "off" });
	const captured: Headers[] = [];
	globalThis.fetch = async (input, init) => {
		captured.push(new Request(input, init).headers);
		return anthropicSseResponse();
	};
	const result = await engine.streamFn(engine.model, context, options).result();
	assert.equal(result.stopReason, "stop", result.errorMessage);
	assert.equal(captured.length, 1);
	return captured[0]!;
}

describe("Anthropic workspace header (#789)", { concurrency: false }, () => {
	it("sends anthropic-workspace-id when ANTHROPIC_WORKSPACE_ID is set", async () => {
		await isolated({ ANTHROPIC_API_KEY: "dummy-anthropic-api-key", ANTHROPIC_WORKSPACE_ID: "workspace-fixture" }, async () => {
			const headers = await capturedRequestHeaders({ provider: "anthropic", id: "claude-haiku-4-5" });
			assert.equal(headers.get("anthropic-workspace-id"), "workspace-fixture");
		});
	});

	it("omits anthropic-workspace-id when ANTHROPIC_WORKSPACE_ID is unset or blank", async () => {
		await isolated({ ANTHROPIC_API_KEY: "dummy-anthropic-api-key" }, async () => {
			for (const value of [undefined, "", "   "]) {
				if (value === undefined) delete process.env.ANTHROPIC_WORKSPACE_ID;
				else process.env.ANTHROPIC_WORKSPACE_ID = value;
				const headers = await capturedRequestHeaders({ provider: "anthropic", id: "claude-haiku-4-5" });
				assert.equal(headers.get("anthropic-workspace-id"), null);
			}
		});
	});

	it("preserves explicit caller headers and workspace header, merging others", async () => {
		await isolated({ ANTHROPIC_API_KEY: "dummy-anthropic-api-key", ANTHROPIC_WORKSPACE_ID: "env-workspace" }, async () => {
			const headers = await capturedRequestHeaders({ provider: "anthropic", id: "claude-haiku-4-5" }, {
				headers: { "X-Caller": "kept", "Anthropic-Workspace-Id": "caller-workspace" },
			});
			assert.equal(headers.get("x-caller"), "kept");
			assert.equal(headers.get("anthropic-workspace-id"), "caller-workspace");
		});
	});

	it("does not leak the Anthropic workspace header to gateway anthropic-messages routes", async () => {
		await isolated({ OPENCODE_API_KEY: "dummy-opencode-key", ANTHROPIC_WORKSPACE_ID: "workspace-fixture" }, async () => {
			const headers = await capturedRequestHeaders({ provider: "opencode-go", id: "claude-haiku-5-5" });
			assert.equal(headers.get("anthropic-workspace-id"), null);
		});
	});
});
