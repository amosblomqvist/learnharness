import assert from "node:assert/strict";
import { test } from "node:test";

import { isDeclaredLearnHarnessMcpPermission } from "../src/agent/antigravity/stream.ts";

test("agy 1.5.26 wrapper approves only declared tools on the active LearnHarness MCP session", () => {
	const declared = new Set(["quiz", "explain"]);
	const rawInput = { ServerName: "learnharness", ToolName: "quiz", Arguments: {} };
	const toolCall = { name: "call_mcp_tool", rawInput };
	const agrees = { is_mcp_tool_call: true, mcp: { server: "learnharness", tool: "quiz" } };

	assert.equal(isDeclaredLearnHarnessMcpPermission({ sessionId: "active", toolCall }, declared, "active"), true);
	assert.equal(isDeclaredLearnHarnessMcpPermission({
		sessionId: "active",
		toolCall: { ...toolCall, rawInput: JSON.stringify(rawInput), args: rawInput, _meta: agrees },
	}, declared, "active"), true);
	assert.equal(isDeclaredLearnHarnessMcpPermission({
		sessionId: "active", toolCall: { name: "call_mcp_tool", args: rawInput },
	}, declared, "active"), true);

	assert.equal(isDeclaredLearnHarnessMcpPermission({ sessionId: "other", toolCall }, declared, "active"), false);
	assert.equal(isDeclaredLearnHarnessMcpPermission({ toolCall }, declared, "active"), false);
	for (const request of [
		{ ...toolCall, rawInput: { ...rawInput, ServerName: "other" } },
		{ ...toolCall, rawInput: { ...rawInput, ToolName: "other" } },
		{ ...toolCall, rawInput: { ToolName: "quiz" } },
		{ ...toolCall, args: { ...rawInput, ToolName: "explain" } },
		{ ...toolCall, args: "not a JSON object" },
		{ ...toolCall, _meta: { ...agrees, mcp: { ...agrees.mcp, tool: "explain" } } },
		{ ...toolCall, _meta: { ...agrees, mcp: { ...agrees.mcp, server: "other" } } },
		{ ...toolCall, _meta: { ...agrees, is_mcp_tool_call: false } },
	]) {
		assert.equal(isDeclaredLearnHarnessMcpPermission({ sessionId: "active", toolCall: request }, declared, "active"), false);
	}
});
