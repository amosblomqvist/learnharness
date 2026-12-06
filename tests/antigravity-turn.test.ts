import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";

import type { Agent, AgentEvent, AgentTool } from "@earendil-works/pi-agent-core";

import { closeLiveAcpSession, createAcpFrontendAgent } from "../src/agent/antigravity/acp-agent.ts";
import { ANTIGRAVITY_MODELS } from "../src/agent/antigravity/provider.ts";

const FAKE_AGY = path.resolve("tests/fixtures/fake-agy-acp.mjs");

function tool(name: string, run: (args: { text?: string }) => string): AgentTool<any> {
	return {
		name,
		label: name,
		description: `${name} tool`,
		parameters: { type: "object", properties: { text: { type: "string" }, question: { type: "string" } } } as never,
		execute: async (_id: string, args: { text?: string }) => ({ content: [{ type: "text", text: run(args) }], details: {} }),
	};
}

/** One turn through the real ACP frontend, with the fake agy in place of the binary. */
async function runTurn(scenario: string, tools: AgentTool<any>[]) {
	const base = {
		state: {
			model: ANTIGRAVITY_MODELS.find((m) => m.id === "gemini-4-neon")!,
			thinkingLevel: "medium",
			systemPrompt: "You are a tutor.",
			tools,
			messages: [{ role: "user", content: "Teach me addition.", timestamp: 1 }],
		},
	} as unknown as Agent;
	const sent: string[] = [];
	const agent = createAcpFrontendAgent(base, {
		runAcp: (_args, options) => {
			const child = spawn(process.execPath, [FAKE_AGY], { cwd: options.cwd, env: { ...options.env, FAKE_AGY_SCENARIO: scenario }, stdio: ["pipe", "pipe", "pipe"] });
			child.stdin.on("pipe", () => {});
			const write = child.stdin.write.bind(child.stdin);
			child.stdin.write = ((chunk: string, ...rest: never[]) => { sent.push(String(chunk)); return write(chunk, ...rest); }) as typeof child.stdin.write;
			return child;
		},
	});
	const events: AgentEvent[] = [];
	agent.subscribe((event) => { events.push(event); });
	await agent.continue();
	return { events, sent, messages: base.state.messages };
}

test("a turn approves the offered LearnHarness tool once, rejects agy's shell request, and runs the tool", { timeout: 20_000 }, async () => {
	let echoed = 0;
	const { events, messages } = await runTurn("permissions", [tool("echo", (args) => { echoed++; return `echo:${args.text}`; })]);
	assert.equal(echoed, 1);
	const last = messages.at(-1) as { role: string; content: Array<{ type: string; text?: string }> };
	assert.equal(last.role, "assistant");
	assert.equal(last.content.find((block) => block.type === "text")?.text, "shell=no;tool=yes-once;echo=echo:hi");
	assert.ok(events.some((event) => event.type === "tool_execution_end" && event.toolName === "echo" && !event.isError));
});

test("posing a quiz ends agy's turn with session/cancel, and the quiz call is the turn's last word", { timeout: 20_000 }, async () => {
	const { messages, sent } = await runTurn("quiz", [tool("quiz", () => "Question shown to the learner.")]);
	assert.ok(sent.some((line) => JSON.parse(line).method === "session/cancel"));
	const assistant = messages.filter((m) => (m as { role: string }).role === "assistant").at(-1) as { content: Array<{ type: string; name?: string }> };
	assert.equal(assistant.content.at(-1)?.type, "toolCall");
	assert.equal(assistant.content.at(-1)?.name, "quiz");
});

test("a turn aborted by a denied non-LearnHarness tool with no output surfaces stopReason error", { timeout: 20_000 }, async () => {
	const { events, messages } = await runTurn("denied-only", [tool("echo", () => "ok")]);
	const last = messages.at(-1) as { role: string; stopReason?: string; errorMessage?: string; content: Array<{ type: string; text?: string }> };
	assert.equal(last.role, "assistant");
	assert.equal(last.stopReason, "error");
	assert.ok(last.errorMessage && last.errorMessage.includes("Run shell"), `Expected errorMessage naming Run shell, got: ${last.errorMessage}`);
	assert.ok(events.some((event) => event.type === "message_end" && event.message.role === "assistant" && event.message.stopReason === "error"));
});

test("a warm ACP session reuses unchanged tool schemas and restarts when a tool schema changes", { timeout: 20_000 }, async () => {
	const chatId = `chat_schema_change_${Date.now()}`;
	let spawns = 0;
	const base = {
		state: {
			model: ANTIGRAVITY_MODELS.find((m) => m.id === "gemini-4-neon")!,
			thinkingLevel: "medium",
			systemPrompt: "You are a tutor.",
			tools: [tool("echo", () => "ok")],
			messages: [{ role: "user", content: "Turn 1", timestamp: 1 }],
		},
	} as unknown as Agent;
	const agent = createAcpFrontendAgent(base, {
		chatId,
		runAcp: (_args, options) => {
			spawns++;
			return spawn(process.execPath, [FAKE_AGY], {
				cwd: options.cwd,
				env: { ...options.env, FAKE_AGY_SCENARIO: "permissions" },
				stdio: ["pipe", "pipe", "pipe"],
			});
		},
	});

	try {
		await agent.continue();
		assert.equal(spawns, 1);

		base.state.messages.push({ role: "user", content: "Turn 2", timestamp: 2 } as never);
		await agent.continue();
		assert.equal(spawns, 1);

		base.state.tools = [
			{
				name: "echo",
				label: "echo",
				description: "echo tool v2",
				parameters: {
					type: "object",
					properties: {
						text: { type: "string" },
						question: { type: "string" },
						extra: { type: "string" },
					},
				} as never,
				execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
			},
		];
		base.state.messages.push({ role: "user", content: "Turn 3", timestamp: 3 } as never);
		await agent.continue();
		assert.equal(spawns, 2);
	} finally {
		await closeLiveAcpSession(chatId);
	}
});
