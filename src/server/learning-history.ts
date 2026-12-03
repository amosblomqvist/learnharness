import { chatStore, captureChatLearningHistory, readChatForScan } from "../store/chats.ts";
import { graphStore } from "../store/graph.ts";
import { getGraph } from "../core/graph.ts";
import { mergeLearningEvents } from "../core/learning-history.ts";

/** Portable raw history, separate from future scheduling policy. */
export function learningHistory(chatId?: string | null) {
	const records = chatId
		? [chatStore.getChat(chatId)]
		: chatStore.listChats().map((chat) => {
				const scanned = readChatForScan(chat.id);
				return scanned && scanned !== "cached" ? scanned.record : null;
			});
	if (chatId && !records[0]) return null;
	return {
		version: 1,
		exportedAt: new Date().toISOString(),
		timestampSource: "Native message timestamps; not measured viewing or active study time.",
		sessions: records.flatMap((chat) =>
			chat
				? [
						{
							id: chat.id,
							title: chat.title,
							kind: chat.kind ?? "teach",
							createdAt: chat.createdAt,
							events: mergeLearningEvents(chat.learningEvents, chat.messages),
						},
					]
				: [],
		),
		concepts: getGraph(graphStore).nodes,
		// Importing notes is not evidence of a review or successful recall.
		sources: graphStore.readSources().map(({ id, filePath, displayName, importedAt }) => ({ id, filePath, displayName, importedAt })),
	};
}

/** Run inside the server's synchronous store boundary, alongside normal writes. */
export function captureLearningHistory() {
	const chats = chatStore.listChats();
	return { chats: chats.length, capturedEvents: chats.reduce((total, chat) => total + captureChatLearningHistory(chat.id), 0) };
}
