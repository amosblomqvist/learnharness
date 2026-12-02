/**
 * Project instructions in the system prompt: a session's frozen instructions
 * follow its memory index as one more session-context block. A session
 * WITHOUT them composes byte-identically to before projects existed (the
 * prompt cache of every older session depends on it), and the block does
 * not follow the memory switch. Driven through the turn composition root
 * (handleChatRequest) with a capturing agent factory. Isolated LH_DATA_DIR.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-project-prompt-"));
process.env.LH_DATA_DIR = TMP;
process.env.LH_AUTH_FILE = path.join(TMP, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
// The BYOK key-presence gate reads env-first (chat-flow.test.ts's idiom).
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

import type { PiEngine } from "../src/agent/models.ts";
import type { AgentBuildOptions } from "../src/agent/teacher-agent.ts";
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { composeInstructions, createProberAgent } = await import("../src/agent/teacher-agent.ts");
const { composeSessionContext, projectContextOf } = await import("../src/core/projects.ts");

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const MEMORY = "## Learner memory (index from 2026-01-01)\n\nProfile:\n- EE undergraduate";
const INSTRUCTIONS = "Analog electronics, Tong Shibai 5th edition, exam level.";

describe("composeSessionContext (pure)", () => {
	it("without project instructions: exactly the memory text, or nothing", () => {
		assert.equal(composeSessionContext(MEMORY, undefined), MEMORY);
		assert.equal(composeSessionContext(undefined, undefined), undefined);
		assert.equal(composeSessionContext("", undefined), undefined);
	});

	it("the instructions follow the memory index under their own heading, with the prompt's separator", () => {
		const project = projectContextOf({ projectInstructions: { at: "2026-01-01T00:00:00.000Z", text: INSTRUCTIONS } })!;
		assert.equal(project, `## Project instructions\n\n${INSTRUCTIONS}`);
		assert.equal(composeSessionContext(MEMORY, project), `${MEMORY}\n\n---\n\n${project}`);
		assert.equal(composeSessionContext(undefined, project), project);
		assert.equal(projectContextOf({}), undefined);
	});
});

/** One turn through the composition root; returns the agent options the
 *  handler built and the system prompt the model received. */
async function turn(chatId: string): Promise<{ opts: AgentBuildOptions; prompt: string | undefined }> {
	const faux = createFauxCore({});
	faux.setResponses([fauxAssistantMessage([fauxText("Hello.")])]);
	let prompt: string | undefined;
	const engine: PiEngine = {
		model: faux.getModel(),
		streamFn: (model, context, options) => {
			const system = context.messages[0] as unknown as { role: string; content: string };
			prompt ??= system.role === "system" ? system.content : undefined;
			return faux.streamSimple(model, context, options);
		},
	};
	let captured: AgentBuildOptions | undefined;
	const request = new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input: { type: "text", text: "I want to learn op-amps." } }),
	});
	const ack = await handleChatRequest(request, (opts) => {
		captured = opts;
		// The production prober, built from exactly the options the handler composed.
		return createProberAgent({ chatId, chatStore, deliver: () => {}, jobStore, spawn: () => {} }, { engine, messages: opts.messages, sessionContext: opts.sessionContext });
	});
	assert.equal(ack.status, 200, await ack.clone().text());
	const handle = runningTurn(chatId);
	if (handle) await new Response(handle.subscribe()).text();
	return { opts: captured!, prompt };
}

function session(stamps: { memory?: boolean; instructions?: boolean }): string {
	const chat = chatStore.createChat("Op-amps");
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	if (stamps.memory) chatStore.saveMemorySnapshot(chat.id, { at: "2026-01-01T00:00:00.000Z", text: MEMORY });
	if (stamps.instructions) chatStore.saveProjectInstructions(chat.id, { at: "2026-01-01T00:00:00.000Z", text: INSTRUCTIONS });
	return chat.id;
}

describe("the turn composes the session context", () => {
	it("a session without project instructions: byte-identical to the memory-only prompt", async () => {
		const { opts, prompt } = await turn(session({ memory: true }));
		assert.equal(opts.sessionContext, MEMORY);
		assert.equal(prompt, `${composeInstructions("prober")}\n\n---\n\n${MEMORY}`);
	});

	it("a session with neither: no session context at all", async () => {
		const { opts, prompt } = await turn(session({}));
		assert.equal(opts.sessionContext, undefined);
		assert.equal(prompt, composeInstructions("prober"));
	});

	it("a session with both: memory, then the project instructions", async () => {
		const { opts, prompt } = await turn(session({ memory: true, instructions: true }));
		const expected = `${MEMORY}\n\n---\n\n## Project instructions\n\n${INSTRUCTIONS}`;
		assert.equal(opts.sessionContext, expected);
		assert.equal(prompt, `${composeInstructions("prober")}\n\n---\n\n${expected}`);
	});

	it("memory switched off drops the memory index but never the project instructions", async () => {
		settingsStore.writeSettings({ version: 1, memory: { enabled: false } });
		try {
			const { opts } = await turn(session({ memory: true, instructions: true }));
			assert.equal(opts.sessionContext, `## Project instructions\n\n${INSTRUCTIONS}`);
		} finally {
			fs.rmSync(path.join(TMP, "settings.json"), { force: true });
		}
	});
});
