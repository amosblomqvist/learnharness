// A stand-in for `agy acp` 1.4+ in tests: it reports its models as a "model"
// select option and the selected model's thinking as a "thought_level" option,
// the way T3 Code reads them. Every request is appended to FAKE_AGY_LOG (one
// JSON line each) so a test can check what LearnHarness asked for.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const MODELS = [
	{ value: "gemini-4-carbon", name: "Gemini 4 Carbon", thinking: [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }] },
	{ value: "gemini-4-argon", name: "Gemini 4 Argon", thinking: [{ value: "high", name: "High" }, { value: "xhigh", name: "Extra high" }] },
	{ value: "gemini-3.8-flash", name: "Gemini 3.8 Flash", thinking: null },
];
let current = "gemini-4-carbon";
let thought = "medium";

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const log = (message) => { if (process.env.FAKE_AGY_LOG) appendFileSync(process.env.FAKE_AGY_LOG, `${JSON.stringify({ method: message.method, params: message.params ?? null })}\n`); };

function configOptions() {
	const model = MODELS.find((m) => m.value === current);
	return [
		{ id: "model", name: "Model", category: "model", type: "select", currentValue: current, options: MODELS.map(({ value, name }) => ({ value, name })) },
		...(model?.thinking ? [{ id: "thought_level", name: "Thinking", category: "thought_level", type: "select", currentValue: thought, options: model.thinking }] : []),
	];
}

createInterface({ input: process.stdin }).on("line", (line) => {
	const message = JSON.parse(line);
	if (message.method) log(message);
	if (message.method === "initialize") {
		send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1 } });
	} else if (message.method === "session/new") {
		send({ jsonrpc: "2.0", id: message.id, result: { sessionId: "sess_models", configOptions: configOptions() } });
	} else if (message.method === "session/set_config_option") {
		const { configId, value } = message.params;
		if (configId === "model") {
			if (!MODELS.some((m) => m.value === value) || process.env.FAKE_AGY_REFUSE === value) { send({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: `Model ${value} is not available` } }); return; }
			current = value;
			thought = MODELS.find((m) => m.value === value).thinking?.[0]?.value ?? thought;
		} else if (configId === "thought_level") {
			thought = value;
		}
		send({ jsonrpc: "2.0", id: message.id, result: { configOptions: configOptions() } });
	} else if (message.method === "session/set_model") {
		send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
	} else if (message.method === "session/prompt") {
		const sessionId = message.params.sessionId;
		if (process.env.FAKE_AGY_NEW_MODEL) {
			MODELS.push({ value: process.env.FAKE_AGY_NEW_MODEL, name: "New model", thinking: null });
			send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "config_option_update", configOptions: configOptions() } } });
		}
		send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `model=${current};thinking=${thought}` } } } });
		send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } } });
	} else if (message.id !== undefined && message.method) {
		send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
	}
});
