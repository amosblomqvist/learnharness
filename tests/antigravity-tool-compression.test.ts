import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Type } from "typebox";
import {
	ANTIGRAVITY_MCP_COMPRESSION_LIMIT_BYTES,
	compressAntigravityMcpTools,
	serializedMcpToolBytes,
} from "../src/agent/antigravity/tool-compression.ts";
import { createTeacherTools } from "../src/agent/tools.ts";
import { createQuerySessionsTool } from "../src/agent/tools/query-sessions.ts";
import { createGrepSessionsTool } from "../src/agent/tools/grep-sessions.ts";

describe("compressAntigravityMcpTools", () => {
	it("is a complete no-op when total tool bytes are within budget", () => {
		const tools = [
			{
				name: "alpha",
				label: "alpha",
				description: "Short tool description.",
				parameters: Type.Object({ x: Type.String({ description: "Short prop" }) }),
				execute: async () => ({ content: [], details: {} }),
			},
		];
		const res = compressAntigravityMcpTools(tools, 10_000);
		assert.equal(res.compressed, false);
		assert.equal(res.tools, tools);
		assert.equal(res.systemPromptAddendum, null);
		assert.deepEqual(res.compressedToolNames, []);
		assert.equal(res.finalBytes, res.originalBytes);
	});

	it("protects question tools (quiz, ask_user_question) while compressing secondary tools first to stay under budget", () => {
		const dummy = { chatId: "c1", chatStore: { getChat: () => undefined } as never, jobStore: {} as never, spawn: () => {} };
		const tools = [
			...Object.values(createTeacherTools(dummy, { pdf: true })),
			createQuerySessionsTool(async () => { throw new Error("unused"); }),
			createGrepSessionsTool(async () => { throw new Error("unused"); }),
		];

		const res = compressAntigravityMcpTools(tools);
		assert.equal(res.compressed, true);
		assert.ok(res.originalBytes > ANTIGRAVITY_MCP_COMPRESSION_LIMIT_BYTES);
		assert.ok(
			res.finalBytes <= ANTIGRAVITY_MCP_COMPRESSION_LIMIT_BYTES,
			`Expected finalBytes (${res.finalBytes}) <= ${ANTIGRAVITY_MCP_COMPRESSION_LIMIT_BYTES}`,
		);
		assert.equal(res.tools.length, tools.length);
		assert.ok(res.compressedToolNames.includes("query_sessions"), "secondary tool query_sessions should be compressed first");
		assert.ok(!res.compressedToolNames.includes("quiz"), "quiz schema must remain untouched when secondary tools provide enough savings");
		assert.ok(!res.compressedToolNames.includes("ask_user_question"), "ask_user_question schema must remain untouched");
		assert.ok(res.systemPromptAddendum, "full guidance must be moved into systemPrompt addendum");
		assert.match(res.systemPromptAddendum, /### `query_sessions`/);

		// Structural integrity: every tool name, required array, and property key stays intact.
		for (let i = 0; i < tools.length; i++) {
			const orig = tools[i]!;
			const next = res.tools[i]!;
			assert.equal(next.name, orig.name);
			const origSchema = orig.parameters as Record<string, unknown>;
			const nextSchema = next.parameters as Record<string, unknown>;
			assert.deepEqual(nextSchema.required, origSchema.required);
			assert.deepEqual(
				Object.keys((nextSchema.properties ?? {}) as Record<string, unknown>),
				Object.keys((origSchema.properties ?? {}) as Record<string, unknown>),
			);
			assert.ok(serializedMcpToolBytes(next) <= serializedMcpToolBytes(orig));
		}
	});

	it("still falls back to compressing question tools if non-question tools alone cannot fit the budget", () => {
		const bigQuiz = {
			name: "quiz",
			label: "quiz",
			description: `Ask a quiz question. ${"Detailed quiz guidance ".repeat(120)}`,
			parameters: Type.Object({
				question: Type.String({ description: `Prompt text. ${"More quiz rules ".repeat(40)}` }),
			}),
			execute: async () => ({ content: [], details: {} }),
		};
		const smallHelper = {
			name: "helper",
			label: "helper",
			description: `Small helper. ${"Extra words ".repeat(40)}`,
			parameters: Type.Object({ x: Type.String({ description: "Input" }) }),
			execute: async () => ({ content: [], details: {} }),
		};
		const res = compressAntigravityMcpTools([bigQuiz, smallHelper], 800);
		assert.equal(res.compressed, true);
		assert.ok(res.finalBytes <= 800);
		assert.deepEqual(res.compressedToolNames, ["helper", "quiz"]);
		assert.match(res.systemPromptAddendum ?? "", /### `quiz`/);
	});

	it("escalates to second pass when many verbose plugin tools push past single-pass savings", () => {
		const makeBigTool = (name: string) => ({
			name,
			label: name,
			description: `First sentence for ${name}. ${"Verbose guidance details ".repeat(80)}`,
			parameters: Type.Object({
				a: Type.String({ description: `Field a guidance. ${"Long field instructions ".repeat(30)}` }),
				b: Type.String({ description: `Field b guidance. ${"More field instructions ".repeat(30)}` }),
			}),
			execute: async () => ({ content: [], details: {} }),
		});
		const tools = Array.from({ length: 12 }, (_, i) => makeBigTool(`plugin_tool_${i}`));
		const res = compressAntigravityMcpTools(tools, 4_500);
		assert.equal(res.compressed, true);
		assert.ok(res.finalBytes <= 4_500, `Expected finalBytes (${res.finalBytes}) <= 4500`);
		assert.ok(res.systemPromptAddendum);
		assert.match(res.systemPromptAddendum, /plugin_tool_0/);
	});
});
