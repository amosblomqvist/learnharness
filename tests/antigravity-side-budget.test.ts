import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai/utils/transcript";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { SideChatThread } from "../src/core/contracts.ts";

assert.equal(process.env.NODE_ENV, "test");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-side-budget-"));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
// A custom ACP server marker satisfies catalog readiness without a version probe.
// The teacher always uses a synthetic stream, so the marker is never launched.
process.env.LH_ANTIGRAVITY_BIN = path.join(scratch, "offline-acp-server");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
fs.writeFileSync(process.env.LH_ANTIGRAVITY_BIN, "", { mode: 0o755 });

const { chatStore } = await import("../src/store/chats.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { promptOverrides } = await import("../src/store/prompt-overrides.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { projectedContextTokens } = await import("../src/server/compaction.ts");
const { SIDE_CONTEXT_BUDGET_ERROR } = await import("../src/server/side-context-budget.ts");
const { lastAssistantUsageIndex } = await import("../src/core/compaction.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { buildAnswer, normalizeOptions, resolveCorrect } = await import("../src/core/question-core.ts");
const { newUserMessage, toLlmMessages } = await import("../src/core/native-messages.ts");
const { sideConversationEntries } = await import("../src/core/side-chat.ts");
const { buildThinkingConfigFromRawValues, writeAntigravityModelsCache } = await import("../src/agent/antigravity/models-discovery.ts");
const { resolveAntigravityRuntimeSync } = await import("../src/agent/antigravity/installation.ts");
const { antigravityTokenFilePath, ensureAntigravityProfile } = await import("../src/agent/antigravity/profile.ts");
const { ANTIGRAVITY_MAX_PROMPT_BYTES, antigravityPromptBytes, assertAntigravityPromptFits } = await import("../src/agent/antigravity/prompt-budget.ts");
const { planAntigravityPromptContext } = await import("../src/agent/antigravity/context-overflow.ts");
const { planAntigravityPromptTransfer } = await import("../src/agent/antigravity/prompt-transfer.ts");
const { ANTIGRAVITY_API } = await import("../src/agent/antigravity/constants.ts");
const { toAntigravityPromptBlocks } = await import("../src/agent/antigravity/transcript.ts");

const model = { provider: "antigravity", id: "gemini-3.1-pro" };
const contextWindow = 128_000;
const maxTokens = 4096;
const at = "2026-12-03T00:00:00Z";
const args = {
	type: "check",
	question: "Which label is correct?",
	options: [{ label: "First", value: "first" }, { label: "Second", value: "second" }],
	correctAnswer: "first",
	explanation: "Synthetic answer key.",
};
const options = normalizeOptions(args.options);

const runtime = resolveAntigravityRuntimeSync();
assert.ok(runtime);
fs.writeFileSync(antigravityTokenFilePath(ensureAntigravityProfile()), JSON.stringify({ token: "offline-fixture" }));
writeAntigravityModelsCache([{
	id: model.id, name: "Synthetic Antigravity",
	...buildThinkingConfigFromRawValues([]),
	input: ["text"], contextWindow, contextWindowSource: "explicit", maxTokens,
}], { runtime });
writeSettings({ antigravity: { enabled: true }, graph: { enabled: false } });

const isSideEntry = (message: LhMessage) => message.role === "custom" && message.customType === "side-question";
const isLearnerAnswer = (message: LhMessage) => message.role === "toolResult" && message.toolCallId === "check";

for (const [description, byteOverflow, tokenOverflow, lateByteFailure] of [
	["admits a request within both budgets", false, false, false],
	["admits combined input that requires multiple ACP prompts", true, false, false],
	["rejects a separate system prompt over the model token budget", false, true, false],
	["retains pending exchanges after a late local ACP byte refusal", false, false, true],
] as const) {
	test(`Antigravity side delivery ${description}`, async (t) => {
		const rejectedAtValidation = tokenOverflow;
		const rejected = rejectedAtValidation || lateByteFailure;
		const override = "shared/10-voice.md";
		const overriddenInstructions = "x".repeat(520_000);
		if (tokenOverflow) {
			const previous = readSettings()!;
			t.after(() => {
				promptOverrides.deleteOverride(override);
				writeSettings(previous);
			});
			promptOverrides.writeOverride(override, overriddenInstructions);
			writeSettings({ ...previous, agent: { ...previous.agent, prompts: { [override]: true } } });
		}
		const chat = chatStore.createChat("Synthetic Antigravity side admission");
		chatStore.saveSettings(chat.id, { model });
		const explanation = { ...fauxAssistantMessage("Synthetic lesson."), id: "explanation" };
		const question = {
			...fauxAssistantMessage([fauxToolCall("quiz", args, { id: "check" })], { stopReason: "toolUse" }),
			id: "question",
		};
		const original = [newUserMessage("Teach me."), explanation, question];
		chatStore.saveMessages(chat.id, original);
		const sideText = byteOverflow ? "\u6f22".repeat(13_000) : "Short clarification";
		const threads: SideChatThread[] = [{
			id: "side_explanation",
			anchor: { messageId: explanation.id, partId: "explanation-t0", blockIndex: 0, blockText: "Synthetic lesson." },
			open: true, createdAt: at,
			messages: [
				{ id: "side-question", role: "user", text: sideText, at },
				{ id: "side-reply", role: "assistant", text: sideText, at },
			],
		}];
		chatStore.updateSideChats(chat.id, () => threads);
		const thinking = byteOverflow ? "\u5b57".repeat(39_000) : "My synthetic reasoning";
		const answer = buildAnswer({
			id: "check", kind: "quiz", question: args.question, mode: "single-select", options,
			correctIndices: resolveCorrect(args.correctAnswer, options).indices, explanation: args.explanation, createdAt: at,
		}, { values: ["first"], thinking, confidence: 75 });
		const faux = createFauxCore({ api: ANTIGRAVITY_API, provider: model.provider });
		let providerCalls = 0;
		let measured = false;
		faux.appendResponses([() => {
			providerCalls++;
			if (lateByteFailure) assertAntigravityPromptFits([{ type: "text", text: "x".repeat(ANTIGRAVITY_MAX_PROMPT_BYTES + 1) }]);
			return fauxAssistantMessage("Synthetic continuation.");
		}]);
		const response = await handleChatRequest(new Request("http://offline.test/api/chat", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ chatId: chat.id, input: { type: "answer", toolCallId: "check", answer } }),
		}), (opts) => {
			assert.equal(opts.engine!.model.provider, model.provider);
			return createTeacherAgent(undefined, {
				...opts,
				tools: {},
				engine: { ...opts.engine!, streamFn: faux.streamSimple },
				validateContext: (messages) => {
					const native = messages as readonly LhMessage[];
					const projected = toLlmMessages(messages);
					const systemPrompt = getCurrentSystemPrompt(projected);
					const blocks = toAntigravityPromptBlocks(projected);
					const byteCount = antigravityPromptBytes(blocks);
					const bytesWithout = (predicate: (message: LhMessage) => boolean) =>
						antigravityPromptBytes(toAntigravityPromptBlocks(toLlmMessages(native.filter(message => !predicate(message)))));
					assert.equal(native.filter(isSideEntry).length, tokenOverflow ? 0 : 2);
					assert.equal(native.filter(isLearnerAnswer).length, 1);
					const history = native.filter((message) => (message as { role: string }).role !== "system");
					const modelBudget = contextWindow - maxTokens;
					assert.equal(projectedContextTokens(history, Math.ceil(systemPrompt.length / 4)) > modelBudget, tokenOverflow);
					if (tokenOverflow) {
						assert.ok(systemPrompt.includes(overriddenInstructions));
						assert.equal(lastAssistantUsageIndex(history), null);
						assert.ok(projectedContextTokens(history, 0) < modelBudget);
					}
					assert.ok(bytesWithout(isSideEntry) <= ANTIGRAVITY_MAX_PROMPT_BYTES);
					assert.ok(bytesWithout(isLearnerAnswer) <= ANTIGRAVITY_MAX_PROMPT_BYTES);
					assert.equal(byteCount > ANTIGRAVITY_MAX_PROMPT_BYTES, byteOverflow);
					if (byteOverflow) {
						const contextPlan = planAntigravityPromptContext(projected, projected);
						assert.equal(contextPlan.overflowed, true);
						assert.equal(contextPlan.inlineTools.length, 2);
						assert.ok(antigravityPromptBytes(contextPlan.prompt) <= ANTIGRAVITY_MAX_PROMPT_BYTES);
						const { preload, prompt } = planAntigravityPromptTransfer(blocks);
						assert.ok(preload.length > 1);
						for (const request of [...preload, prompt]) {
							assert.ok(antigravityPromptBytes(request) <= ANTIGRAVITY_MAX_PROMPT_BYTES);
						}
					}
					measured = true;
					opts.validateContext!(messages);
				},
			});
		}, { snapshot: id => chatStore.getChat(id)?.sideChats ?? [] });
		assert.equal(response.status, 200);
		const turn = runningTurn(chat.id);
		if (turn) await new Response(turn.subscribe()).text();
		assert.ok(measured, "the prepared request reached the validation boundary");
		assert.equal(providerCalls, rejectedAtValidation ? 0 : 1);

		const saved = chatStore.getChat(chat.id)!;
		assert.deepEqual(saved.messages.slice(0, original.length), original);
		assert.deepEqual(saved.sideChats, threads);
		assert.equal(saved.messages.filter(isLearnerAnswer).length, 1);
		assert.equal(saved.messages.filter(message => isLearnerAnswer(message) && JSON.stringify(message.content).includes(thinking)).length, 1);
		assert.equal(saved.messages.filter(isSideEntry).length, rejected ? 0 : 2);
		assert.equal(sideConversationEntries(saved).length, rejected ? 2 : 0);
		if (rejected) {
			const failure = saved.messages.at(-1)!;
			assert.equal(failure.role, "assistant");
			if (tokenOverflow) assert.equal(failure.errorMessage, SIDE_CONTEXT_BUDGET_ERROR);
			else assert.match(failure.errorMessage ?? "", /Antigravity context is too large to transfer safely/);
		}
	});
}

test("sideContextWindow skips local Antigravity SIDE_CONTEXT_BUDGET_ERROR failures on retry", async () => {
	const { sideContextWindow } = await import("../src/server/side-context-budget.ts");
	const reported = {
		role: "assistant" as const,
		id: "msg-ok",
		api: ANTIGRAVITY_API,
		provider: "antigravity" as const,
		model: model.id,
		content: [{ type: "text" as const, text: "ok" }],
		usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "stop" as const,
		cliContextWindow: 256_000,
		timestamp: 1,
	};
	const failed = {
		role: "assistant" as const,
		id: "msg-side-fail",
		api: ANTIGRAVITY_API,
		provider: "antigravity" as const,
		model: model.id,
		content: [],
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "error" as const,
		errorMessage: SIDE_CONTEXT_BUDGET_ERROR,
		timestamp: 2,
	};
	assert.equal(sideContextWindow([reported, failed], model, undefined, false), undefined);
	assert.equal(sideContextWindow([reported, failed], model, undefined, true), 256_000);
});
