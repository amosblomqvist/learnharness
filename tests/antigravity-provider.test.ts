import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";

import { createAntigravityProvider, createAntigravityStream } from "../src/agent/antigravity/provider.ts";
import { subscriptionLabel } from "../src/core/prices.ts";
import { SETTINGS_SECTIONS } from "../src/server/settings-body.ts";

const model = createAntigravityProvider().getModels()[0]!;
const tools = [{ name: "lookup", description: "Look up a fact", parameters: { type: "object", properties: { query: { type: "string" } } } }];
const context = normalizeContext({ systemPrompt: "Teach using the lookup tool.", tools, messages: [{ role: "user", content: "Look up a fact", timestamp: 1 }] });

function response(text: string, tool = "", args = "{}") {
	return JSON.stringify({
		event: "result",
		result: { status: "SUCCESS", structured_output: { text, tool, arguments: args },
			usage: { input_tokens: 12, output_tokens: 3, cache_read_tokens: 2, thinking_tokens: 1 } },
	});
}

test("Antigravity uses stdin and account auth, then returns a LearnHarness tool call", async (t) => {
	for (const key of ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_APPLICATION_CREDENTIALS", "LH_DESKTOP_API_SECRET"]) {
		const old = process.env[key];
		process.env[key] = "must-not-pass";
		t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
	}
	const run = createAntigravityStream(() => "/fake/agy", async (file, args, options, input) => {
		assert.equal(file, "/fake/agy");
		assert.ok(args.includes(model.id));
		assert.ok(!args.join(" ").includes("Look up a fact"));
		assert.ok(JSON.parse(input).message.content.includes("Look up a fact"));
		assert.equal(JSON.parse(args[args.indexOf("--settings") + 1]!).modelProvider, "");
		assert.ok(args.includes("--disable-slash-commands"));
		for (const key of ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_APPLICATION_CREDENTIALS", "LH_DESKTOP_API_SECRET"]) {
			assert.equal(options.env?.[key], undefined);
		}
		return response("", "lookup", '{"query":"tree"}');
	});
	const result = await (await run(model, context)).result();
	assert.equal(result.stopReason, "toolUse");
	const call = result.content[0];
	assert.ok(call?.type === "toolCall");
	assert.equal(call.name, "lookup");
	assert.deepEqual(call.arguments, { query: "tree" });
	assert.equal(result.usage.totalTokens, 16);
	assert.equal(result.usage.cost.total, 0);
	assert.equal(subscriptionLabel(`${model.provider}:${model.id}`), "Google Antigravity");
});

test("Antigravity rejects undeclared tools, invalid arguments and incomplete results", async () => {
	for (const stdout of [response("", "run_command"), response("", "lookup", "[]"), '{"event":"init"}']) {
		const run = createAntigravityStream(() => "/fake/agy", async () => stdout);
		const result = await (await run(model, context)).result();
		assert.equal(result.stopReason, "error");
		assert.deepEqual(result.content, []);
	}
});

test("Antigravity returns text, and a cancelled request does not launch the CLI", async () => {
	let launches = 0;
	const run = createAntigravityStream(() => "/fake/agy", async () => {
		launches++;
		return response("Answer");
	});
	const cancelled = await (await run(model, context, { signal: AbortSignal.abort() })).result();
	assert.equal(cancelled.stopReason, "aborted");
	assert.equal(launches, 0);
	const result = await (await run(model, context)).result();
	assert.equal(result.stopReason, "stop");
	assert.deepEqual(result.content, [{ type: "text", text: "Answer" }]);
});

test("Antigravity requires a boolean opt-in", () => {
	assert.deepEqual(SETTINGS_SECTIONS.antigravity({ enabled: true }), { ok: true, settings: { enabled: true } });
	assert.equal(SETTINGS_SECTIONS.antigravity({ enabled: "yes" }).ok, false);
});
