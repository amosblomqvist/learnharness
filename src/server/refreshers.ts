import { getGraph } from "../core/graph.ts";
import {
	parseRefresherResponse,
	refresherAnsweredToday,
	refresherUses,
	selectRefresher,
	type RefresherOffer,
} from "../core/refreshers.ts";
import { effectiveSettings, stores } from "./stores.ts";

/** The home's current offer, or null. A pure read over saved sessions, the
 *  graph, and earlier responses. */
export function currentRefresher(nowMs = Date.now()): RefresherOffer | null {
	if (!effectiveSettings().graph.refreshers) return null;
	const responses = stores.refresherResponseStore.read();
	if (refresherAnsweredToday(responses, nowMs)) return null;
	const { nodes, chains } = getGraph(stores.graphStore);
	if (nodes.length === 0) return null;
	const chats = stores.chatStore.listChats();
	const input = {
		nowMs,
		nodes,
		chains,
		lessons: chats
			.filter((chat) => chat.kind === "teach")
			.map((chat) => ({ chatId: chat.id, title: chat.title, learnedAtMs: Date.parse(chat.updatedAt) }))
			.filter((lesson) => Number.isFinite(lesson.learnedAtMs)),
		stoppedLessons: new Set(responses.filter((response) => response.type === "stopped").flatMap((response) => response.lessons)),
	};
	const uses = chats
		.filter((chat) => chat.kind === "practice")
		.flatMap((chat) => {
			const record = stores.chatStore.getChat(chat.id);
			return record ? refresherUses(record, nodes) : [];
		});
	return selectRefresher({ ...input, uses });
}

/** Append the learner's response, stamped here. False = malformed body. */
export function saveRefresherResponse(body: unknown): boolean {
	const response = parseRefresherResponse(body && typeof body === "object" ? { ...body, at: new Date().toISOString() } : null);
	if (!response) return false;
	stores.refresherResponseStore.append(response);
	return true;
}
