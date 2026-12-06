// A stand-in for `agy acp` in tests. It speaks ACP JSON-RPC on stdio and calls
// LearnHarness's MCP server the way agy does. FAKE_AGY_SCENARIO picks the turn:
//   "permissions": ask to run a shell command and to call the `echo` tool, call
//                  `echo`, then report both permission outcomes as text.
//   "quiz":        call the `quiz` tool and wait; the client should cancel.
//   "denied-only": ask to run a shell command, get rejected, and end the turn
//                  with zero text or LearnHarness tool calls.
import { createInterface } from "node:readline";

const scenario = process.env.FAKE_AGY_SCENARIO ?? "permissions";
const rl = createInterface({ input: process.stdin });
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const waiting = new Map();
let nextId = 900;
let mcp = null;
let pendingPrompt = null;

function ask(method, params) {
	const id = nextId++;
	send({ jsonrpc: "2.0", id, method, params });
	return new Promise((resolve) => waiting.set(id, resolve));
}

async function callTool(name, args) {
	const response = await fetch(mcp.url, {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: mcp.auth },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
	});
	return response.json();
}

const options = [
	{ optionId: "yes-once", kind: "allow_once", name: "Allow once" },
	{ optionId: "yes-always", kind: "allow_always", name: "Always allow" },
	{ optionId: "no", kind: "reject_once", name: "Reject" },
];
const chunk = (sessionId, text) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });

rl.on("line", async (line) => {
	const message = JSON.parse(line);
	if (message.id !== undefined && !message.method) {
		waiting.get(message.id)?.(message);
		waiting.delete(message.id);
		return;
	}
	if (message.method === "initialize") {
		send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1, capabilities: message.params.clientCapabilities } });
	} else if (message.method === "session/new") {
		const server = message.params.mcpServers[0];
		mcp = { url: server.url, auth: server.headers.find((h) => h.name === "Authorization").value };
		send({ jsonrpc: "2.0", id: message.id, result: { sessionId: "sess_fake", models: { currentModelId: "gemini-4-neon-medium" } } });
	} else if (message.method === "session/set_model") {
		send({ jsonrpc: "2.0", id: message.id, result: {} });
	} else if (message.method === "session/cancel") {
		if (pendingPrompt !== null) send({ jsonrpc: "2.0", id: pendingPrompt, result: { stopReason: "cancelled" } });
		pendingPrompt = null;
	} else if (message.method === "session/prompt") {
		const sessionId = message.params.sessionId;
		if (scenario === "quiz") {
			pendingPrompt = message.id;
			await callTool("quiz", { question: "2 + 2?" });
			return; // agy would keep going; the client must cancel after a question.
		}
		if (scenario === "denied-only") {
			await ask("session/request_permission", { sessionId, toolCall: { toolCallId: "t1", title: "Run shell", rawInput: { CommandLine: "Get-ChildItem mcp" } }, options });
			send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn", usage: { inputTokens: 2, outputTokens: 0 } } });
			return;
		}
		const shell = await ask("session/request_permission", { sessionId, toolCall: { toolCallId: "t1", title: "Run shell", rawInput: { CommandLine: "del C:\\notes.txt" } }, options });
		const tool = await ask("session/request_permission", { sessionId, toolCall: { toolCallId: "t2", title: "Run mcp_learnharness_echo" }, options });
		const echoed = await callTool("echo", { text: "hi" });
		const echoText = echoed.result.content[0].text;
		chunk(sessionId, `shell=${shell.result.outcome.optionId};tool=${tool.result.outcome.optionId};echo=${echoText}`);
		send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn", usage: { inputTokens: 3, outputTokens: 2 } } });
	}
});
