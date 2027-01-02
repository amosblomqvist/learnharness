import type { AssistantMessage } from "@earendil-works/pi-ai";

export type SendToUserRejection = "bare-name" | "invalid-json";

// Private to the provider/teacher guard. Key by the native response identity,
// not a message field or tool ID that could survive projection or persistence.
const rejectedSendToUser = new WeakMap<AssistantMessage, SendToUserRejection>();

export function markRejectedSendToUser(message: AssistantMessage, reason: SendToUserRejection): void {
	rejectedSendToUser.set(message, reason);
}

export function rejectedSendToUserReason(message: AssistantMessage): SendToUserRejection | undefined {
	return rejectedSendToUser.get(message);
}
