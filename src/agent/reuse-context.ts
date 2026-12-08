import type { Message } from "@earendil-works/pi-ai";

/** Compare conversation content without message IDs, timestamps or usage. */
export function conversationForReuse(messages: readonly Message[]): unknown[] {
	return messages.flatMap((message): unknown[] => {
		switch (message.role) {
			case "system":
				return [];
			case "user":
			case "assistant":
				return [{ role: message.role, content: message.content }];
			case "toolResult":
				return [{
					role: message.role,
					toolCallId: message.toolCallId,
					toolName: message.toolName,
					content: message.content,
					isError: message.isError,
				}];
		}
	});
}
