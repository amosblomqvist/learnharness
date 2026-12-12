import assert from "node:assert/strict";
import test from "node:test";
import { normalizeContext, type Api, type AssistantMessage, type Message, type Model } from "@earendil-works/pi-ai";
import { convertResponsesMessages } from "@earendil-works/pi-ai/api/openai-responses-shared";
import { transformMessages } from "@earendil-works/pi-ai/api/transform-messages";
import { piModels } from "../src/agent/models.ts";
import { chatGPTHistory, chatGPTStreamError } from "../src/agent/chatgpt-stream.ts";
import { asAgentMessages, newUserMessage, toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";

const baseOpenAIModel = piModels().getModel("openai", "gpt-5") as Model<"openai-responses">;
assert.ok(baseOpenAIModel);
const chatgptModel: Model<Api> = { ...baseOpenAIModel, provider: "chatgpt" };
const transportModel: Model<"openai-responses"> = {
	...baseOpenAIModel,
	provider: "openai",
	api: "openai-responses",
	compat: { ...baseOpenAIModel.compat, supportsDeveloperRole: true },
};

function makeAssistant(
	id: string,
	stopReason: AssistantMessage["stopReason"],
	toolCallId: string,
	toolName = "ask_user_question",
): LhMessage {
	return {
		id,
		role: "assistant",
		provider: "chatgpt",
		api: "openai-responses",
		model: baseOpenAIModel.id,
		stopReason,
		timestamp: 2,
		usage: {
			input: 10,
			output: 5,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 15,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		content: [
			{
				type: "toolCall",
				id: toolCallId,
				name: toolName,
				arguments: { question: "What would you like to learn?" },
			},
		],
	} as LhMessage;
}

function makeToolResult(id: string, toolCallId: string, toolName = "ask_user_question", text = "Linear algebra"): LhMessage {
	return {
		id,
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text }],
		isError: false,
		timestamp: 3,
	};
}

function orphanToolResultsOf(messages: readonly Message[]): Message[] {
	const emittedToolCallIds = new Set<string>();
	const orphans: Message[] = [];
	for (const msg of messages) {
		if (msg.role === "assistant") {
			for (const block of msg.content) {
				if (block.type === "toolCall") emittedToolCallIds.add(block.id);
			}
		} else if (msg.role === "toolResult") {
			if (!emittedToolCallIds.has(msg.toolCallId)) orphans.push(msg);
		}
	}
	return orphans;
}

function orphanResponsesOutputsOf(items: readonly Record<string, unknown>[]): Record<string, unknown>[] {
	const callIds = new Set<string>();
	const orphans: Record<string, unknown>[] = [];
	for (const item of items) {
		if ((item.type === "function_call" || item.type === "custom_tool_call") && typeof item.call_id === "string") {
			callIds.add(item.call_id);
		} else if ((item.type === "function_call_output" || item.type === "custom_tool_call_output") && typeof item.call_id === "string") {
			if (!callIds.has(item.call_id)) orphans.push(item);
		}
	}
	return orphans;
}

for (const stopReason of ["aborted", "error"] as const) {
	test(`issue #340: ${stopReason} assistant + toolResult leaves 0 orphan toolResults on wire`, () => {
		const history: LhMessage[] = [
			newUserMessage("learn"),
			makeAssistant("a_failed", stopReason, "call_example|fc_example", "ask_user_question"),
			makeToolResult("tr_orphan", "call_example|fc_example", "ask_user_question", "Linear algebra"),
		];
		const snapshot = structuredClone(history);

		const llm = toLlmMessages(asAgentMessages(history));
		const transformed = transformMessages(llm, chatgptModel);
		assert.deepEqual(orphanToolResultsOf(transformed), []);

		const historyCtx = chatGPTHistory(normalizeContext({ messages: llm }), chatgptModel);
		assert.deepEqual(orphanToolResultsOf(historyCtx.messages), []);

		const wireItems = convertResponsesMessages(
			transportModel,
			historyCtx,
			new Set(["openai"]),
		) as unknown as Record<string, unknown>[];
		assert.deepEqual(orphanResponsesOutputsOf(wireItems), []);

		assert.deepEqual(history, snapshot, "persisted history must not be mutated");
	});
}

test("valid stopReason: toolUse + toolResult pair is preserved intact", () => {
	const history: LhMessage[] = [
		newUserMessage("learn"),
		makeAssistant("a_ok", "toolUse", "call_valid|fc_valid", "ask_user_question"),
		makeToolResult("tr_ok", "call_valid|fc_valid", "ask_user_question", "Calculus"),
	];
	const llm = toLlmMessages(asAgentMessages(history));
	const transformed = transformMessages(llm, chatgptModel);
	assert.deepEqual(orphanToolResultsOf(transformed), []);
	assert.deepEqual(transformed.map((m) => m.role), ["user", "assistant", "toolResult"]);

	const historyCtx = chatGPTHistory(normalizeContext({ messages: llm }), chatgptModel);
	const wireItems = convertResponsesMessages(
		transportModel,
		historyCtx,
		new Set(["openai"]),
	) as unknown as Record<string, unknown>[];
	assert.deepEqual(orphanResponsesOutputsOf(wireItems), []);
	assert.ok(wireItems.some((item) => item.type === "function_call" && item.call_id === "call_valid"));
	assert.ok(wireItems.some((item) => item.type === "function_call_output" && item.call_id === "call_valid"));
});

test("reused toolCallId across failed and non-failed assistants never leaves orphans or drops valid result", () => {
	const sharedId = "call_shared|fc_shared";
	// Case A: valid assistant first, then failed assistant with same id, then toolResult
	const validFirst: LhMessage[] = [
		newUserMessage("learn"),
		makeAssistant("a_valid", "toolUse", sharedId, "ask_user_question"),
		makeAssistant("a_aborted", "aborted", sharedId, "ask_user_question"),
		makeToolResult("tr_shared", sharedId, "ask_user_question", "Geometry"),
	];
	const llmA = toLlmMessages(asAgentMessages(validFirst));
	assert.equal(llmA.filter((m) => m.role === "toolResult").length, 1);
	const transformedA = transformMessages(llmA, chatgptModel);
	assert.deepEqual(orphanToolResultsOf(transformedA), []);
	assert.ok(transformedA.some((m) => m.role === "toolResult" && JSON.stringify(m.content).includes("Geometry")));

	// Case B: failed assistant + orphan toolResult first, then valid assistant + valid toolResult reusing id
	const failedFirst: LhMessage[] = [
		newUserMessage("learn"),
		makeAssistant("a_aborted_first", "aborted", sharedId, "ask_user_question"),
		makeToolResult("tr_orphan_first", sharedId, "ask_user_question", "Stale"),
		makeAssistant("a_valid_later", "toolUse", sharedId, "ask_user_question"),
		makeToolResult("tr_valid_later", sharedId, "ask_user_question", "Fresh"),
	];
	const llmB = toLlmMessages(asAgentMessages(failedFirst));
	const transformedB = transformMessages(llmB, chatgptModel);
	assert.deepEqual(orphanToolResultsOf(transformedB), []);
	const keptResults = transformedB.filter((m) => m.role === "toolResult");
	assert.equal(keptResults.length, 1);
	assert.deepEqual(keptResults[0]!.content, [{ type: "text", text: "Fresh" }]);
});

test("chatGPTStreamError distinguishes HTTP 400 / invalid_request / orphan errors while preserving existing classifications", () => {
	for (const err of [
		"400 Bad Request",
		"http 400 invalid_request",
		"invalid_request_error: No tool call found for function call output",
		"invalid_value: orphan tool output",
	]) {
		const classified = chatGPTStreamError(err);
		assert.match(classified, /invalid|400/i, `expected invalid/400 classification for ${err}`);
		assert.doesNotMatch(classified, /Check your connection and ChatGPT usage/);
		assert.match(classified, /No API-key fallback was used\./);
	}

	assert.match(chatGPTStreamError("429 subscription_sharing_usage_limit_exceeded"), /usage limit reached/i);
	assert.match(chatGPTStreamError("401 invalid_grant"), /session expired/i);
	assert.match(chatGPTStreamError("403 eligible"), /does not permit this request/i);
	assert.match(chatGPTStreamError("Background use is off"), /background use is off/i);
	assert.match(chatGPTStreamError("scope authorization_context"), /plan permission is missing/i);
	assert.match(chatGPTStreamError("request aborted"), /cancelled or connection closed/i);
	assert.match(chatGPTStreamError("catalog missing model"), /model is unavailable/i);
	assert.match(chatGPTStreamError("incomplete terminal response"), /incomplete response/i);
	assert.match(chatGPTStreamError("network timeout"), /Check your connection and ChatGPT usage/);
});
