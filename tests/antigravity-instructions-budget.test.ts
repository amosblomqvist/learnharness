import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFauxCore } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai/utils/transcript";
import type { AgentBuildOptions } from "../src/agent/teacher-agent.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-instructions-budget-"));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const {
	CONVERSATION_TOOL_NAMES, conversationInstructions, createPracticeAgent, createProberAgent, createTeacherAgent,
} = await import("../src/agent/teacher-agent.ts");
const { ANTIGRAVITY_API, ANTIGRAVITY_PROVIDER } = await import("../src/agent/antigravity/constants.ts");
const { SEND_TO_USER_DELIVERY_RULE } = await import("../src/agent/narration-guard.ts");
const { toLlmMessages } = await import("../src/core/native-messages.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { promptOverrides } = await import("../src/store/prompt-overrides.ts");

const chatId = "synthetic-prompt-budget";
const spawn = () => assert.fail("This test must never start a job");
const jobContext = { chatId, jobStore, spawn };
const context = { ...jobContext, chatStore };
const builders = {
	prober: (opts: AgentBuildOptions) => createProberAgent({ ...context, graphStore, deliver: spawn }, opts),
	teacher: (opts: AgentBuildOptions) => createTeacherAgent(context, opts),
	practice: (opts: AgentBuildOptions) => createPracticeAgent({
		chatId, chatStore, graph: { chatStore, graphStore }, jobs: jobContext,
	}, opts),
};

test("Antigravity preflight instructions match the agents with overrides and plugin contributions", () => {
	const faux = createFauxCore({});
	const model = { ...faux.getModel(), provider: ANTIGRAVITY_PROVIDER, api: ANTIGRAVITY_API, id: "claude-synthetic-test" };
	const engine = { model, streamFn: faux.streamSimple };
	const override = "Synthetic shared instruction override.";
	promptOverrides.writeOverride("shared/10-voice.md", override);
	const switches = { "shared/10-voice.md": true };
	const inputToolNames = new Set<string>(CONVERSATION_TOOL_NAMES);

	for (const kind of ["prober", "teacher", "practice"] as const) {
		for (const explain of [false, true]) {
			const pluginText = `Synthetic plugin instructions for ${kind}.`;
			let snapshots = 0;
			const agent = builders[kind]({
				chatId, engine, promptSwitches: switches, toolToggles: { explain },
				pluginContributions: (context, reservedNames) => {
					snapshots++;
					assert.deepEqual(context, { chatId, agent: kind });
					assert.deepEqual(new Set(reservedNames), inputToolNames, `${kind}: all actual builtins must be reserved in preflight`);
					return { instructions: [pluginText], tools: [] };
				},
			});
			const prompt = getCurrentSystemPrompt(toLlmMessages(agent.state.messages));
			assert.ok(prompt.includes(override));
			assert.ok(prompt.endsWith(pluginText));
			assert.equal(prompt.includes(SEND_TO_USER_DELIVERY_RULE), kind === "teacher");
			assert.equal(prompt, conversationInstructions(kind, model, switches, [pluginText]));
			assert.equal(snapshots, 1);
		}
	}
	assert.equal(faux.state.callCount, 0);
});
