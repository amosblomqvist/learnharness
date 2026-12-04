import type { AssistantMessage } from "@earendil-works/pi-ai";

// Private to the provider/teacher guard. Key by the native response identity,
// not a message field or tool ID that could survive projection or persistence.
const rejectedSendToUser = new WeakSet<AssistantMessage>();

export function markRejectedSendToUser(message: AssistantMessage): void {
	rejectedSendToUser.add(message);
}

export function hasRejectedSendToUser(message: AssistantMessage): boolean {
	return rejectedSendToUser.has(message);
}
