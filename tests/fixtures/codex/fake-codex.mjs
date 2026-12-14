import { createInterface } from "node:readline";
const scenario = process.argv[2];
const send = value => process.stdout.write(JSON.stringify(value) + "\n");
createInterface({ input: process.stdin }).on("line", line => {
	const message = JSON.parse(line);
	if (!message.method) {
		if (scenario === "approvals") {
			const valid = message.id === "permissions" ? JSON.stringify(message.result) === JSON.stringify({ permissions: {}, scope: "turn" }) : message.id === "shell" ? message.result?.decision === "decline" : message.error?.code === -32601;
			if (!valid) { process.exit(2); }
			if (message.id === "unsupported") send({ method: "turn/completed", params: { threadId: "thread-1", turn: { status: "completed" } } });
		}
		return;
	}
	const reply = result => send({ id: message.id, result });
	if (message.method === "initialize") reply({});
	if (message.method === "config/read") reply({ config: { mcp_servers: { unrelated: { enabled: true } } } });
	if (message.method === "thread/start") {
		if (message.params.sandbox !== "read-only" || message.params.config["features.shell_tool"] !== false || message.params.config['mcp_servers."unrelated".enabled'] !== false) {
			send({ id: message.id, error: { message: "Default native tool controls missing" } }); return;
		}
		reply({ thread: { id: "thread-1" } });
	}
	if (message.method === "turn/start") {
		reply({ turn: { id: "turn-1" } });
		if (scenario === "hang") return;
		if (scenario === "approvals") {
			for (const [id, method] of [["permissions", "item/permissions/requestApproval"], ["shell", "item/commandExecution/requestApproval"], ["unsupported", "item/tool/requestUserInput"]]) send({ id, method, params: { threadId: "thread-1" } });
			return;
		}
		if (scenario === "crash") { process.exit(2); }
		if (scenario === "bad-json") { process.stdout.write("not json\n"); return; }
		if (scenario === "failed-turn") { send({ method: "turn/completed", params: { threadId: "thread-1", turn: { status: "failed", error: { message: "fixture failure" } } } }); return; }
		const replay = message.params.input.some(block => block.text?.includes("[tool result lookup]"));
		send({ method: "item/agentMessage/delta", params: { threadId: "thread-1", itemId: "message-1", delta: replay ? "Received tool result" : "Hello" } });
		if ((scenario === "tool" && !replay) || scenario === "undeclared") {
			send({ id: "tool-request", method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", callId: "call-1", tool: scenario === "undeclared" ? "undeclared" : "lookup", arguments: { value: "test" } } });
			return;
		}
		send({ method: "thread/tokenUsage/updated", params: { threadId: "thread-1", tokenUsage: { total: { inputTokens: 20, cachedInputTokens: 5, outputTokens: 7, totalTokens: 27 }, modelContextWindow: 200000 } } });
		send({ method: "turn/completed", params: { threadId: "thread-1", turn: { status: "completed" } } });
	}
});
