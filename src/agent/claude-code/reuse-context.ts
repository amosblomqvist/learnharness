import type { Api, Message, Model, TranscriptContext } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";

/** Compare model-visible history, not app IDs, timestamps, usage, or Pi's added thinkingLevel. */
export function conversationForReuse(messages: Message[]): unknown[] {
	return messages.flatMap((message): unknown[] => {
		switch (message.role) {
			case "system": return [];
			case "user": return [{ role: message.role, content: message.content }];
			case "assistant": return [{ role: message.role, content: message.content }];
			case "toolResult": return [{
				role: message.role,
				toolCallId: message.toolCallId,
				toolName: message.toolName,
				content: message.content,
				isError: message.isError,
			}];
		}
	});
}

export function configurationForReuse(model: Model<Api>, context: TranscriptContext, effort: string | undefined): unknown {
	const systemPrompt = getCurrentSystemPrompt(context.messages);
	const tools = getCurrentTools(context.messages);
	// A refreshed CLI model list can change these labels and menu levels. The
	// child only received the model ID and effort, so it is still reusable.
	const { name: _name, thinkingLevelMap: _thinkingLevelMap, ...identity } = model;
	// The wire is JSON: TypeBox's schema symbols are not CLI configuration.
	return JSON.parse(JSON.stringify({ model: identity, effort, systemPrompt, tools })) as unknown;
}
