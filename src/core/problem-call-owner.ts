import { isOwnedImmutableData } from "./immutable-data.ts";
import type { LhMessage } from "./native-messages.ts";

// Projection and the practice dock both resolve every potential problem call,
// including ordinary quiz results. Index positions only; result batches and
// saved contracts must still be checked for each occurrence.
const owners = new WeakMap<readonly LhMessage[], Map<string, number>>();

export function problemOwnerIndex(messages: readonly LhMessage[], messageId: string): number {
	if (!isOwnedImmutableData(messages) || typeof messageId !== "string") {
		return messages.findIndex(message => message.id === messageId && message.role === "assistant");
	}
	let index = owners.get(messages);
	if (!index) {
		index = new Map();
		for (let i = 0; i < messages.length; i++) {
			const message = messages[i];
			// Keep the first assistant, like findIndex, even for repeated IDs.
			if (message?.role === "assistant" && !index.has(message.id)) index.set(message.id, i);
		}
		owners.set(messages, index);
	}
	return index.get(messageId) ?? -1;
}
