import { createNativeChat } from "./chats.ts";
import { handleChatInput } from "./chat-handler.ts";
import { PluginHostError } from "./plugin-host.ts";

/** Create through the native store and admit an optional opening turn through
 * the native chat composition root. A rejected opening turn does not roll back
 * the already-created native record. */
export async function createNativeTeachingSession(input: { kind: "teach"; title: string; input?: string }): Promise<{ id: string }> {
	const chat = createNativeChat(input.title);
	if (input.input === undefined) return { id: chat.id };
	const response = await handleChatInput(chat.id, { type: "text", text: input.input });
	if (!response.ok) {
		const body = await response.json().catch(() => undefined) as { error?: unknown } | undefined;
		const status = response.status === 400 || response.status === 404 || response.status === 409 || response.status === 503 ? response.status : 500;
		throw new PluginHostError(status, typeof body?.error === "string" ? body.error : "Failed to start the first turn");
	}
	return { id: chat.id };
}
