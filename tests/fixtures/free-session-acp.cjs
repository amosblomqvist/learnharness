const assert = require("node:assert/strict");
const fs = require("node:fs");
const { join } = require("node:path");
const readline = require("node:readline");

if (process.argv.includes("--version")) {
	console.log("1.5.28");
	process.exit(0);
}
const scratch = process.argv[2];
const sessionId = "free-fixture";
const record = (event) => fs.appendFileSync(join(scratch, "wire.jsonl"), `${JSON.stringify({ pid: process.pid, ...event })}\n`);
const send = (packet) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...packet })}\n`);
const reply = (id, result) => send({ id, result });
let server;
let hold;
async function mcp(method, params) {
	assert.equal(new URL(server.url).hostname, "127.0.0.1", "the fake ACP process only talks to its host's local MCP server");
	const response = await fetch(server.url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: server.headers[0].value },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
	return response.json();
}
const chunk = (text, sessionUpdate = "agent_message_chunk") => send({ method: "session/update", params: { sessionId, update: { sessionUpdate, content: { type: "text", text } } } });
function settleHeldPrompt() {
	if (!hold?.cancelled || !hold.acknowledged) return;
	clearTimeout(hold.timer);
	reply(hold.id, { stopReason: "cancelled" });
	hold = undefined;
}

readline.createInterface({ input: process.stdin }).on("line", async (line) => {
	const { id, method, params } = JSON.parse(line);
	if (method === "initialize") {
		return reply(id, { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.28" },
			agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } } });
	}
	if (method === "session/new" || method === "session/resume") {
		server = params.mcpServers?.[0];
		if (server) {
			const names = (await mcp("tools/list", {})).result.tools.map((tool) => tool.name).sort();
			record({ method, names, system: params._meta.antigravity.systemPrompt.append });
		}
		if (method === "session/resume" && fs.existsSync(join(scratch, "refuse-resume"))) {
			return send({ id, error: { code: -32603, message: "Fixture native store lost on restart" } });
		}
		return reply(id, { sessionId, configOptions: [{ id: "model", type: "select", currentValue: "fixture-model", options: [{ value: "fixture-model", name: "Fixture model" }] }] });
	}
	if (method === "session/prompt") {
		const body = params.prompt.map((block) => block.text).filter(Boolean).join("\n");
		const last = params.prompt.at(-1)?.text;
		record({ method, body });
		if (last === "FREE OPEN") {
			const ordinary = await mcp("tools/call", { name: "free_tool", arguments: {} });
			record({ method: "ordinary-tool", result: ordinary.result });
			chunk("Background reasoning only", "agent_thought_chunk");
			hold = { id, acknowledged: false, cancelled: false };
			const pose = await mcp("tools/call", { name: "ask_user_question", arguments: { question: "Which color?" } });
			const accepted = !!pose.result && !pose.result.isError;
			record({ method: "question-ack", accepted });
			hold.acknowledged = true;
			// Confirm cancellation only after the actual MCP response arrives.
			// If the host never cancels, end the fixture prompt so the test can
			// fail on the missing cancellation rather than hang.
			hold.timer = setTimeout(() => { hold = undefined; reply(id, { stopReason: accepted ? "end_turn" : "refusal" }); }, 1_000);
			return settleHeldPrompt();
		}
		if (last === "FREE STOP") {
			hold = { id, acknowledged: true, cancelled: false };
			return chunk("Retain partial free reply");
		}
		if (last === "FORBIDDEN TOOL CONTROL") {
			await mcp("tools/call", { name: "probe_done", arguments: {} });
			return reply(id, { stopReason: "end_turn" });
		}
		chunk(last === "FREE CONTINUE" ? "Continued the free turn" : last === "FREE COLD" ? "Cold free reply"
			: body.includes("Azure learner answer") ? "Saw the learner answer" : "Plain free reply");
		return reply(id, { stopReason: "end_turn", usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } });
	}
	if (method === "session/cancel") {
		record({ method });
		if (hold) { hold.cancelled = true; settleHeldPrompt(); }
	}
	if (method === "session/close") return reply(id, {});
});
