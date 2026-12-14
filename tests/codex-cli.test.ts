import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeReply } from "../src/agent/codex-cli.ts";

test("Codex returns text or an allowlisted tutor call for the normal agent loop", () => {
	const reply = (tool: string, args: string, text = "") => decodeReply(JSON.stringify({ text, tool, args }), ["simulation"]);
	assert.deepEqual(reply("", "", "hello"), { type: "text", text: "hello" });
	const call = reply("simulation", '{"action":"open"}');
	assert.equal(call.type, "toolCall");
	assert.deepEqual(call.arguments, { action: "open" });
	assert.throws(() => reply("unavailable", "{}"));
	for (const bad of ["[]", "null", "false", "{"]) assert.throws(() => reply("simulation", bad));
	assert.throws(() => reply("", ""));
});
