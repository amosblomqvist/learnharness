// Native Antigravity wire and usage output fixture. Never invokes agy or a provider.
const fs = require("node:fs");
const rl = require("node:readline");
const args = process.argv.slice(2);
const log = (entry) => fs.appendFileSync(process.env.LH_USAGE_FIXTURE_LOG, JSON.stringify(entry) + "\n");
const send = (payload) => process.stdout.write(JSON.stringify(payload) + "\n");
const gate = (key, fn) => {
	const file = process.env[key];
	const wait = () => {
		if (!file || fs.existsSync(file)) { fn(); return; }
		setTimeout(wait, 10);
	};
	wait();
};
log({ args });
if (args.length === 1 && args[0] === "--version") {
	console.log("1.5.30");
} else if (args.length === 2 && args[0] === "usage" && args[1] === "--json") {
	gate("LH_USAGE_FIXTURE_RELEASE", () => send({
		status: "SUCCESS", num_turns: 0, email: "private@example.test",
		command: { name: "usage", data: { groups: [
			{ name: "Fixture model pool", buckets: [
				{ id: "ignored", name: "Five hours", window: "5h", remaining_fraction: 0 },
				{ id: "also ignored", name: "Weekly", window: "week" },
			] },
			{ name: "Shared workspace", buckets: [] },
		] } },
	}));
} else if (args[0] === "acp") {
	const session = { sessionId: "fixture-usage-session", configOptions: [{ id: "model", type: "select", currentValue: "fixture-model", options: [{ value: "fixture-model", name: "Fixture model" }] }] };
	rl.createInterface({ input: process.stdin }).on("line", async (line) => {
		const { id, method, params } = JSON.parse(line);
		log({ method });
		const reply = (result) => send({ jsonrpc: "2.0", id, result });
		if (method === "initialize") reply({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.30" }, agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } } });
		else if (method === "session/new" || method === "session/resume") {
			const server = params.mcpServers?.[0];
			if (server) {
				const url = new URL(server.url);
				if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") throw new Error("Fixture only supports its local HTTP MCP server");
				const response = await fetch(url, {
					method: "POST",
					headers: { "content-type": "application/json", ...Object.fromEntries(server.headers.map(({ name, value }) => [name, value])) },
					body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
				});
				if (!(response.ok && Array.isArray((await response.json()).result?.tools))) throw new Error("Fixture could not list its local tools");
			}
			reply(session);
		}
		else if (method === "session/prompt") gate("LH_USAGE_FIXTURE_RESUME_PROMPT", () => {
			send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: session.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Synthetic answer" } } } });
			reply({ stopReason: "end_turn" });
		});
		else if (method === "session/close") reply({});
		else if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unsupported fixture operation" } });
	});
} else {
	process.exitCode = 2;
}
