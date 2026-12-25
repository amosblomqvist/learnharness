import type { ChatRecord } from "../../../src/core/contracts.ts";
import type { LhMessage } from "../../../src/core/native-messages.ts";

export function call(id: string, name: string, args: import("@earendil-works/pi-ai").JsonObject): LhMessage {
	return {
		id,
		role: "assistant",
		timestamp: 1,
		api: "openai-completions",
		provider: "test",
		model: "synthetic",
		stopReason: "toolUse",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		content: [{ type: "toolCall", id: `call-${id}`, name, arguments: args }],
	};
}

export function syntheticSession(): ChatRecord {
	const nodes = Array.from({ length: 15 }, (_, i) => ({
		id: i === 14 ? "synthesis" : `topic-${i + 1}`,
		title: i === 14 ? "Synthesis" : `Synthetic topic ${i + 1}`,
	}));
	const tree = { nodes, edges: nodes.slice(1).map((node, i) => ({ from: nodes[i]!.id, to: node.id })), version: 1 };
	return {
		id: "chat_synthetic",
		title: "Synthetic lesson",
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
		version: 2,
		tree,
		messages: [
			call("plan", "plan_init", { mermaid: "graph TD" }),
			{
				id: "plan-result",
				role: "toolResult",
				toolCallId: "call-plan",
				toolName: "plan_init",
				timestamp: 1,
				isError: false,
				content: [{ type: "text", text: "Plan saved" }],
				details: { ok: true, tree },
			},
			...nodes.flatMap((node) => [
				call(node.id, "quiz", {
					nodeId: node.id,
					type: "check",
					question: "Synthetic check?",
					options: [
						{ label: "Yes", correct: true },
						{ label: "No", correct: false },
					],
				}),
				{
					id: `${node.id}-answer`,
					role: "toolResult" as const,
					toolCallId: `call-${node.id}`,
					toolName: "quiz",
					timestamp: 1,
					isError: false,
					content: [{ type: "text" as const, text: "Learner answered correctly" }],
					details: { correct: true },
				},
			]),
			{
				id: "stop-request",
				role: "user",
				timestamp: 2,
				content: [{ type: "text", text: "I think this is a good place to stop, mark all the topics as covered." }],
			},
		],
	};
}
